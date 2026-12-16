import {
  buildAiEndpoint,
  buildAiEndpointUrl,
  defaultAnthropicVersion,
  normalizeAiAuthMode,
} from '../../../shared/ai/protocol/index.js';
import { assertSafeUrl } from '../../tvbox/core/index.js';
import { AiUpstreamError } from '../errors.js';
import { ERROR_BODY_LIMIT, GATEWAY_USER_AGENT, MAX_UPSTREAM_BYTES } from '../constants.js';
import type { AiModelResource } from '../../../types/ai.js';

/** 上游响应读取 seam：真实 Response 与测试注入对象都按 body.getReader 形状使用。 */
interface UpstreamBodyReader {
  read(): Promise<ReadableStreamReadResult<Uint8Array>>;
  cancel(): Promise<unknown>;
  releaseLock?(): void;
}

interface UpstreamResponseLike {
  body?: { getReader(): UpstreamBodyReader } | null;
}

interface ReadTextOptions {
  timeoutMs?: number;
}

/** 上游请求剩余总 deadline 句柄（响应头后仍覆盖响应体读取）。 */
interface UpstreamDeadlineEntry {
  deadlineAt: number;
  controller: AbortController;
  state: { timedOut: boolean };
  release: () => void;
}

const UPSTREAM_DEADLINES = new WeakMap<object, UpstreamDeadlineEntry>();

export function registerUpstreamDeadline(response: unknown, entry: UpstreamDeadlineEntry) {
  if (response && (typeof response === 'object' || typeof response === 'function')) {
    UPSTREAM_DEADLINES.set(response as object, entry);
  }
}

function upstreamDeadlineOf(response: unknown) {
  if (!response || (typeof response !== 'object' && typeof response !== 'function')) return null;
  return UPSTREAM_DEADLINES.get(response as object) || null;
}

export function remainingUpstreamMs(response: unknown) {
  const entry = upstreamDeadlineOf(response);
  return entry ? Math.max(0, entry.deadlineAt - Date.now()) : undefined;
}

export function releaseUpstreamDeadline(response: unknown) {
  upstreamDeadlineOf(response)?.release();
}

export function abortUpstreamResponse(response: unknown) {
  const entry = upstreamDeadlineOf(response);
  if (!entry || entry.controller.signal.aborted) return;
  entry.controller.abort();
}

/** 读取运行时注入的超时覆盖（测试可缩短；默认值由调用方给）。 */
export function runtimeTimeout(
  runtime: unknown,
  key: 'chat' | 'nonChat' | 'countTokens' | 'streamIdle' | 'asrRead',
  fallback: number,
) {
  const value = (runtime as { timeouts?: Record<string, unknown> } | null | undefined)?.timeouts?.[
    key
  ];
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : fallback;
}

interface RequestHeaderOptions {
  stream?: unknown;
  clientHeaders?: Record<string, string | string[] | undefined>;
  wire?: unknown;
}

interface RawHeaderOptions {
  contentType?: string;
  accept?: string;
  authorization?: unknown;
  extraHeaders?: Record<string, unknown> | null;
}

interface SafeRetryAfterOptions {
  integerOnly?: boolean;
}

export function requestHeaders(
  ai: AiModelResource | null | undefined,
  apiKey: string | null | undefined,
  { stream, clientHeaders = {}, wire = ai?.protocol }: RequestHeaderOptions = {},
) {
  const headers: Record<string, string> = {
    accept: stream ? 'text/event-stream' : 'application/json',
    'user-agent': GATEWAY_USER_AGENT,
  };
  /*
   * 鉴权方式只保留 auto / none：none 不发送；其余（含历史 x-api-key / bearer、
   * 空值与未知值）一律按本次实际端点的协议选择，避免旧值造成显式覆盖。
   * 非 Anthropic（含无法识别的 wire）按 OpenAI 系发送 Bearer 作为防御性回退。
   */
  if (apiKey && normalizeAiAuthMode(ai?.auth) !== 'none') {
    if (wire === 'anthropic') headers['x-api-key'] = apiKey;
    else headers.authorization = `Bearer ${apiKey}`;
  }
  if (wire === 'anthropic') {
    headers['anthropic-version'] = defaultAnthropicVersion(clientHeaders['anthropic-version']);
    const beta = clientHeaders['anthropic-beta'];
    if (beta) headers['anthropic-beta'] = String(beta).slice(0, 2048);
  }
  return headers;
}

export function upstreamBodyTimeoutError() {
  return new AiUpstreamError('上游响应读取超时', {
    status: 504,
    retryable: true,
  });
}

function effectiveReadDeadline(response: unknown, timeoutMs: number) {
  const entry = upstreamDeadlineOf(response);
  const localDeadline = timeoutMs > 0 ? Date.now() + timeoutMs : 0;
  if (!entry) return localDeadline;
  if (!localDeadline) return entry.deadlineAt;
  return Math.min(localDeadline, entry.deadlineAt);
}

function readChunkWithDeadline(
  reader: UpstreamBodyReader,
  deadline: number,
  state: { timer: ReturnType<typeof setTimeout> | null },
) {
  if (!deadline) return reader.read();
  const remaining = deadline - Date.now();
  if (remaining <= 0) return Promise.reject(upstreamBodyTimeoutError());
  return new Promise<ReadableStreamReadResult<Uint8Array>>((resolve, reject) => {
    state.timer = setTimeout(() => reject(upstreamBodyTimeoutError()), remaining);
    if (typeof state.timer.unref === 'function') state.timer.unref();
    reader.read().then(resolve, reject);
  }).finally(() => {
    if (state.timer) clearTimeout(state.timer);
    state.timer = null;
  });
}

export async function readLimitedText(
  response: unknown,
  limit = ERROR_BODY_LIMIT,
  { timeoutMs = 0 }: ReadTextOptions = {},
) {
  // 边界：上游响应对象来自 fetch/测试注入；base 同样直接读取 body.getReader。
  const source = response as UpstreamResponseLike;
  const entry = upstreamDeadlineOf(response);
  if (!source.body) {
    entry?.release();
    return '';
  }
  const reader = source.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  const deadline = effectiveReadDeadline(response, timeoutMs);
  const timerState: { timer: ReturnType<typeof setTimeout> | null } = { timer: null };
  try {
    while (true) {
      const { done, value } = await readChunkWithDeadline(reader, deadline, timerState);
      if (done) break;
      const chunk = Buffer.from(value);
      total += chunk.length;
      if (total >= limit) {
        chunks.push(chunk.subarray(0, Math.max(0, limit - (total - chunk.length))));
        await reader.cancel().catch(() => {});
        break;
      }
      chunks.push(chunk);
    }
  } catch (err) {
    await reader.cancel().catch(() => {});
    const timedOut = Boolean(entry?.state.timedOut) || (deadline > 0 && Date.now() >= deadline);
    if (timedOut && !(err instanceof AiUpstreamError && err.status === 504)) {
      throw upstreamBodyTimeoutError();
    }
    throw err;
  } finally {
    if (timerState.timer) clearTimeout(timerState.timer);
    entry?.release();
    if (typeof reader.releaseLock === 'function') reader.releaseLock();
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** 读取非流式上游响应，超过上限时立即中止，避免无上限占用内存。 */
export async function readResponseText(
  response: unknown,
  limit = MAX_UPSTREAM_BYTES,
  options: ReadTextOptions = {},
) {
  const text = await readLimitedText(response, limit + 1, options);
  if (Buffer.byteLength(text, 'utf8') > limit) {
    throw new AiUpstreamError(`上游响应超过 ${Math.round(limit / (1024 * 1024))} MB 限制`, {
      status: 502,
      retryable: false,
    });
  }
  return text;
}

/** 派生需要从客户端可见错误中抹掉的上游地址与主机候选值。 */
export function upstreamRedactValues(
  ai: AiModelResource | null | undefined,
  endpointUrl: unknown = '',
) {
  const values = new Set<string>();
  const add = (value: unknown) => {
    const text = String(value || '').trim();
    if (text) values.add(text);
  };
  add(String(ai?.baseUrl || '').replace(/\/+$/, ''));
  let parsed: URL | null;
  try {
    parsed = new URL(String(endpointUrl || ai?.baseUrl || ''));
  } catch {
    parsed = null;
  }
  if (parsed) {
    add(parsed.href);
    add(parsed.origin);
    add(parsed.host);
    add(parsed.hostname);
    // assertSafeUrl 在提示文本里使用去掉方括号的 IPv6 主机名。
    add(parsed.hostname.replace(/^\[|\]$/g, ''));
  }
  // 先替换长串（完整 URL、host:port），避免短串 host 提前替换后残留端口。
  return [...values].sort((a, b) => b.length - a.length);
}

/** 转义正则元字符，确保脱敏候选只按字面量匹配。 */
export function escapeRegExp(value: unknown) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 派生必须从上下游文本中抹掉的密钥候选。
 * 火山 v1/v3 的 Key 是 `appid|access_token`：上游回显时经常只带第二段 token，
 * 因此两段都要单独参与脱敏，不能只登记完整组合串。
 */
export function upstreamSecretCandidates(apiKey: unknown) {
  const key = String(apiKey || '');
  if (!key) return [];
  const secrets = new Set([key]);
  for (const part of key.split('|')) {
    const value = part.trim();
    if (value) secrets.add(value);
  }
  return [...secrets];
}

/**
 * 大小写不敏感地替换单个上游地址候选。
 * 主机类候选（不含 :// 与 /）按主机名标签边界匹配，避免极短主机名
 * 误伤 failure、main、chain 等普通单词；完整 URL 候选直接字面量替换。
 */
export function replaceRedactValue(text: string, candidate: string) {
  const escaped = escapeRegExp(candidate);
  const pattern =
    candidate.includes('://') || candidate.includes('/')
      ? escaped
      : `(?<![A-Za-z0-9-])${escaped}(?![A-Za-z0-9-])`;
  return text.replace(new RegExp(pattern, 'gi'), '[redacted-upstream]');
}

/**
 * 清理上游错误文本：移除已知密钥、常见密钥格式、上游地址并截断。
 * `maxLength` 仅供服务端回包层二次脱敏时保留既有长度口径，默认仍为 300。
 */
export function sanitizeUpstreamError(
  text: unknown,
  secrets: ReadonlyArray<unknown> = [],
  redactValues: ReadonlyArray<unknown> = [],
  maxLength: unknown = 300,
) {
  let value = String(text || '');
  // 密钥替换保持区分大小写，避免改动既有 [redacted] 行为。
  for (const secret of secrets) {
    if (secret) value = value.split(String(secret)).join('[redacted]');
  }
  const redactions = [
    ...new Set(redactValues.map((item) => String(item || '')).filter(Boolean)),
  ].sort((a, b) => b.length - a.length);
  for (const item of redactions) {
    value = replaceRedactValue(value, item);
  }
  value = value
    // 火山 v1 用 `Authorization: Bearer;token`（分号，不是空格）；两种形式都覆盖。
    .replace(/Bearer\s*;\s*[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    // 只剩 `Bearer;` 没有值：避免把鉴权方案本身回显成可疑内容。
    .replace(/Bearer\s*;\s*(?=[\s"',}]|$)/gi, 'Bearer [redacted]')
    .replace(/sk-[A-Za-z0-9_-]{6,}/g, '[redacted]')
    .replace(
      /((?:x-api-access-key|x-api-app-id)\s*["']?\s*[:=]\s*["']?)[^"'\s,}]+/gi,
      '$1[redacted]',
    )
    .replace(/(api[_-]?key\s*["']?\s*[:=]\s*["']?)[^"'\s,}]+/gi, '$1[redacted]')
    // app.token / token / access_token 字段：JSON 与 `key: value` 文本两种形态。
    .replace(/((?:app\.)?token\s*["']?\s*[:=]\s*["']?)[^"'\s,}]+/gi, '$1[redacted]')
    .replace(/\s+/g, ' ')
    .trim();
  const limit = Number(maxLength) > 0 ? Number(maxLength) : 300;
  if (value.length > limit) value = `${value.slice(0, limit)}…`;
  return value || '上游请求失败';
}

/** 429 Retry-After：只接受单行短值；对话入口额外要求整数秒（防超长/异常值透传）。 */
export function safeRetryAfter(
  value: unknown,
  { integerOnly = false }: SafeRetryAfterOptions = {},
) {
  const text = String(value || '').trim();
  if (!text || text.length > 64 || /[\r\n]/.test(text)) return '';
  if (integerOnly && !/^\d{1,10}$/.test(text)) return '';
  return text;
}

/**
 * 上游状态码 → 面向网关客户端的错误。
 * - 400/422 是客户端可修正的参数错误：保留 400，并停止故障转移；
 * - 401/403/404 是网关侧的上游配置问题，对客户端统一为 502，仍允许切换模型；
 * - 429 保留限流，408/504 归为超时，其余 5xx 统一为 502。
 * 对客户端只返回通用错误，上游详情放在 detail 字段供管理端测试连接排障。
 */
export function mapUpstreamFailure(status: unknown) {
  const code = Number(status);
  if (code === 400 || code === 422) {
    return {
      status: 400,
      retryable: false,
      message: `上游拒绝了请求参数（HTTP ${code}）`,
    };
  }
  if (code === 401 || code === 403 || code === 404) {
    return {
      status: 502,
      retryable: true,
      message: `AI 上游认证或接口地址配置有误（HTTP ${code}）`,
    };
  }
  if (code === 429) {
    return {
      status: 429,
      retryable: true,
      message: 'AI 上游请求过于频繁，请稍后重试（HTTP 429）',
    };
  }
  if (code === 408 || code === 504) {
    return {
      status: 504,
      retryable: true,
      message: `AI 上游请求超时（HTTP ${code}）`,
    };
  }
  return {
    status: 502,
    retryable: true,
    message: `AI 上游暂时不可用（HTTP ${code}）`,
  };
}

/**
 * 非对话上游统一使用 OpenAI 风格 Bearer 鉴权；auth=none 时不发送任何鉴权头。
 * 与 requestHeaders 分开，避免影响既有对话链路（accept / content-type 语义不同）。
 */
export function rawRequestHeaders(
  ai: AiModelResource | null | undefined,
  apiKey: string | null | undefined,
  {
    contentType = '',
    accept = 'application/json',
    authorization = true,
    extraHeaders = null,
  }: RawHeaderOptions = {},
) {
  const headers: Record<string, string> = {
    accept,
    'user-agent': GATEWAY_USER_AGENT,
  };
  if (apiKey && authorization && normalizeAiAuthMode(ai?.auth) !== 'none') {
    headers.authorization = `Bearer ${apiKey}`;
  }
  if (contentType) headers['content-type'] = contentType;
  if (extraHeaders && typeof extraHeaders === 'object') {
    for (const [key, value] of Object.entries(extraHeaders)) {
      if (value === undefined || value === null || value === '') continue;
      headers[String(key).toLowerCase()] = String(value);
    }
  }
  return headers;
}

/**
 * 非对话入口保留上游 4xx 状态码，5xx 统一 502；超时类状态转 504。
 * 与对话链路的 mapUpstreamFailure 分开，满足 v3「保留上游状态码和错误体」。
 */
export function nonChatUpstreamStatus(status: unknown) {
  const code = Number(status) || 0;
  if (code === 408 || code === 504) return 504;
  if (code >= 400 && code < 500) return code;
  return 502;
}

export function nonChatRetryable(status: unknown) {
  const code = Number(status) || 0;
  return (
    code === 401 || code === 403 || code === 408 || code === 429 || code === 504 || code >= 500
  );
}

/** 构造上游 URL；endpointPath 优先，否则按 endpoint 枚举拼接。 */
export function buildUpstreamUrl(ai: AiModelResource, endpoint: string, endpointPath: string) {
  return endpointPath
    ? buildAiEndpointUrl(ai.baseUrl, endpointPath)
    : buildAiEndpoint(ai.baseUrl, ai.protocol, endpoint);
}

/**
 * 校验 URL 目标地址（SSRF 防护）并返回携带本次解析结果的 URL。
 * 2026-11-26 用户口径：AI 上游恒允许本机/局域网（allowPrivate 恒 true）；
 * 协议仅 http/https、禁止 userinfo 等非私网校验仍由 assertSafeUrl 执行。
 * 统一出站传输读取返回标记，把同一份解析结果绑定到连接。
 */
export async function guardUpstreamUrl(ai: AiModelResource | null | undefined, url: unknown) {
  return assertSafeUrl(url, { allowPrivate: true });
}
