/*
 * Chat Completions 客户端工厂（3.0-B3a 参数化）。
 *
 * 请求构造、3xx 拒绝、超时与错误映射只有这一份实现；readAiConfig 与响应体
 * 上限由调用方注入。旧门面 upstream.js 用旧设置绑定默认客户端；3.0 AI 连接
 * 测试用 3.0 设置与固定安全错误映射。本文件不 import 旧 db/settings。
 */
import { HttpError } from '../../infra/errors.js';
import { outboundFetch, trustedTarget } from '../../infra/outbound-http.js';

export const AGENT_REQUEST_TIMEOUT_MS = 120_000;

/** AI 设置视图：apiKey/model/baseUrl 由调用方注入的 readAiConfig 提供。 */
type AiConfigView = {
  apiKey?: unknown;
  model?: unknown;
  baseUrl?: unknown;
};

/** 网络异常的只读视图（code 来自底层传输/Node 错误）。 */
type ErrorCodeView = {
  code?: unknown;
  cause?: { code?: unknown } | null;
};

/** 归一化后的工具调用（arguments 恒为字符串）。 */
type NormalizedToolCall = {
  id: string;
  name: string;
  arguments: string;
};

/** 上游响应体 reader 视图：done=true 时不再读取 value，循环先判 done。 */
type ChatReader = {
  read: () => Promise<{ done: boolean; value: Uint8Array }>;
  cancel: () => Promise<unknown>;
  releaseLock: () => void;
};

/** 上游响应体视图。 */
type ChatBody = {
  getReader: () => ChatReader;
  cancel: () => Promise<unknown>;
};

/** 上游响应视图：注入 fetch/outboundFetch 运行期均返回该形状。 */
type ChatResponse = {
  status: number;
  ok: boolean;
  body: ChatBody | null;
  text: () => Promise<string>;
};

/** 请求 init 视图：按既有字段宽松接收，便于注入 stub 与统一出站的 RequestInit 形态。 */
type ChatRequestInit = {
  method?: unknown;
  headers?: unknown;
  body?: unknown;
  redirect?: unknown;
  signal?: unknown;
};

/** 注入 fetch 端口：返回形态由传输实现决定，使用处按 ChatResponse 收窄。 */
type ChatFetch = (input: unknown, init?: ChatRequestInit) => unknown;

/** 请求载荷（键序与 base 一致）。 */
type ChatPayload = {
  model: unknown;
  messages: unknown;
  temperature: number;
  stream: boolean;
  max_tokens?: number;
  tools?: unknown;
  tool_choice?: unknown;
};

/** 上游 choices[0] 视图（只读取既有字段）。 */
type ChatChoiceView = {
  finish_reason?: unknown;
  message?: {
    content?: unknown;
    tool_calls?: unknown;
    reasoning_content?: unknown;
  } | null;
};

/** 单次调用入参。 */
type ChatCompletionRequest = {
  messages: unknown;
  timeoutMs?: number;
  maxTokens?: number;
  tools?: unknown;
  toolChoice?: unknown;
  signal?: AbortSignal | null;
};

/** 单次调用结果。 */
type ChatResult = {
  content: string;
  toolCalls: NormalizedToolCall[];
  finishReason: unknown;
  usage: unknown;
  model: unknown;
};

/** createChatClient 入参视图。 */
type ChatClientOptions = {
  readAiConfig?: (...args: unknown[]) => unknown;
  maxResponseBytes?: number;
  fetchImpl?: ChatFetch;
};

/*
 * 连接失败的固定类别（AC-H03）：只按错误码归类，不透传 cause.message，
 * 避免把端点解析地址/端口带进界面、日志或审计。
 */
const NETWORK_ERROR_CATEGORIES = [
  {
    label: '域名解析失败',
    codes: ['ENOTFOUND', 'EAI_AGAIN', 'EAI_NONAME', 'EAI_FAIL', 'EAI_NODATA'],
  },
  { label: '连接被拒绝', codes: ['ECONNREFUSED'] },
  {
    label: '连接超时',
    codes: [
      'ETIMEDOUT',
      'ESOCKETTIMEDOUT',
      'UND_ERR_CONNECT_TIMEOUT',
      'UND_ERR_HEADERS_TIMEOUT',
      'UND_ERR_BODY_TIMEOUT',
    ],
  },
];
const TLS_ERROR_CODES = new Set([
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'CERT_UNTRUSTED',
  'HOSTNAME_MISMATCH',
  'EPROTO',
]);
const TLS_ERROR_PREFIXES = ['CERT_', 'ERR_TLS_', 'ERR_SSL_'];

function connectionErrorLabel(err: unknown) {
  // 异常对象边界：base 用可选链读取 code/cause.code，这里保持读同一组字段。
  const view = err as ErrorCodeView | null | undefined;
  const codes = [view?.code, view?.cause?.code].filter(
    (code): code is string => typeof code === 'string',
  );
  if (codes.includes('ERR_TRUSTED_TARGET')) return '接口地址无效';
  if (
    codes.some(
      (code) =>
        TLS_ERROR_CODES.has(code) || TLS_ERROR_PREFIXES.some((prefix) => code.startsWith(prefix)),
    )
  ) {
    return '证书或 TLS 校验失败';
  }
  for (const category of NETWORK_ERROR_CATEGORIES) {
    if (codes.some((code) => category.codes.includes(code))) return category.label;
  }
  return '其它网络错误';
}

function chatEndpoint(baseUrl: unknown) {
  const base = String(baseUrl || '')
    .trim()
    .replace(/\/+$/, '');
  if (/\/chat\/completions$/i.test(base)) return base;
  return `${base}/chat/completions`;
}

function normalizeToolCalls(rawCalls: unknown): NormalizedToolCall[] {
  if (!Array.isArray(rawCalls)) return [];
  return rawCalls
    .map((call, index) => {
      const fn = call?.function || {};
      const name = String(fn.name || call?.name || '').trim();
      let args = fn.arguments ?? call?.arguments ?? {};
      if (typeof args !== 'string') {
        try {
          args = JSON.stringify(args ?? {});
        } catch {
          args = '{}';
        }
      }
      return {
        id: String(call?.id || `call_${index + 1}`),
        name,
        arguments: args,
      };
    })
    .filter((call) => call.name);
}

function messageContent(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part.text === 'string') return part.text;
        return '';
      })
      .join('');
  }
  return '';
}

export function addUsage(total: unknown, usage: unknown) {
  if (!usage || typeof usage !== 'object') return total;
  // 边界：调用方传入的累计 usage 是既有累加对象（数字/原值混合），base 直接浅拷贝并按字段累加。
  const next: Record<string, unknown> = total ? { ...(total as Record<string, unknown>) } : {};
  for (const [key, value] of Object.entries(usage)) {
    if (typeof value === 'number') {
      next[key] = typeof next[key] === 'number' ? (next[key] as number) + value : value;
    } else {
      next[key] = value;
    }
  }
  return next;
}

export function isToolsUnsupported(err: unknown) {
  if (!(err instanceof HttpError)) return false;
  const message = String(err.message || '');
  if (!/\b(400|422)\b/.test(message)) return false;
  return /tools?|tool_choice|function[_ ]?call|functions|unsupported|not supported|不支持|非法参数|invalid/i.test(
    message,
  );
}

function buildChatPayload({
  config,
  messages,
  maxTokens,
  tools,
  toolChoice,
}: {
  config: AiConfigView;
  messages: unknown;
  maxTokens?: number;
  tools?: unknown;
  toolChoice?: unknown;
}) {
  const payload: ChatPayload = {
    model: config.model,
    messages,
    temperature: 0.2,
    stream: false,
  };
  if (maxTokens) payload.max_tokens = maxTokens;
  if (Array.isArray(tools) && tools.length) {
    payload.tools = tools;
    if (toolChoice) payload.tool_choice = toolChoice;
  }
  return payload;
}

function clientAbortedError() {
  const error: Error & { code?: string } = new Error('客户端已断开');
  error.code = 'CLIENT_ABORTED';
  return error;
}

/** 合并调用方超时与客户端断开 signal；断开时 fetch/流读取一并中止。 */
function requestSignal(timeoutMs: number, signal?: AbortSignal | null) {
  const timeout = AbortSignal.timeout(timeoutMs);
  if (!signal) return timeout;
  return typeof AbortSignal.any === 'function' ? AbortSignal.any([timeout, signal]) : signal;
}

async function postChatCompletion(
  endpoint: unknown,
  apiKey: unknown,
  payload: ChatPayload,
  timeoutMs: number,
  fetchImpl: ChatFetch,
  signal?: AbortSignal | null,
): Promise<ChatResponse> {
  if (signal?.aborted) throw clientAbortedError();
  let response: ChatResponse;
  try {
    // AI 上游地址来自管理员配置：沿用既有「恒允许本机/局域网」口径，
    // 由统一传输把本次解析结果绑定到连接；仍保持 redirect:'manual' 拒绝 3xx。
    const target = trustedTarget(endpoint);
    // 边界：注入 fetch / outboundFetch 的返回形态由传输实现决定（base 同样直接读取）。
    response = (await fetchImpl(target, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(payload),
      redirect: 'manual',
      signal: requestSignal(timeoutMs, signal),
    })) as ChatResponse;
  } catch (err) {
    // 客户端断开优先于超时/网络错误，路由层据此静默收尾、不写成功审计。
    if (signal?.aborted) throw clientAbortedError();
    // 异常对象边界：只按既有 name 分支判定超时/中止。
    const view = err as { name?: unknown } | null | undefined;
    if (view?.name === 'TimeoutError' || view?.name === 'AbortError') {
      throw new HttpError(504, 'AI 接口请求超时，请检查接口地址或网络');
    }
    // 固定文案 + 固定类别：不回显原 URL、cause.message（可能含解析地址/端口）或 API Key。
    throw new HttpError(502, `无法连接 AI 接口：${connectionErrorLabel(err)}`);
  }
  // 任何 3xx 一律拒绝：不跟随、不读 body，避免把 Key/对话发往未校验目标。
  if (response.status >= 300 && response.status < 400) {
    if (response.body) await response.body.cancel().catch(() => {});
    throw new HttpError(502, `AI 接口返回重定向（HTTP ${response.status}），已拒绝跟随`);
  }
  return response;
}

async function readTextLimited(response: ChatResponse, maxBytes: number) {
  if (!maxBytes || !response.body) return response.text();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new HttpError(502, 'AI 接口响应体过大，已拒绝读取');
      }
      chunks.push(value);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* 已取消/已释放 */
    }
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder('utf-8').decode(merged);
}

function throwResponseError(status: number, text: string) {
  let detail: unknown = text;
  try {
    // 边界：上游错误体 JSON（仅取既有 error.message/message 兜底）。
    const parsed = JSON.parse(text) as { error?: { message?: unknown }; message?: unknown } | null;
    detail = parsed?.error?.message || parsed?.message || text;
  } catch {
    /* 保留原始文本 */
  }
  const short = String(detail || '')
    .replace(/\s+/g, ' ')
    .slice(0, 300);
  if (status === 401 || status === 403) {
    throw new HttpError(502, `AI 接口拒绝访问（${status}），请检查 API Key：${short}`);
  }
  if (status === 404) {
    throw new HttpError(502, `AI 接口路径不存在（404），请检查 baseURL 是否包含 /v1：${short}`);
  }
  throw new HttpError(502, `AI 接口返回 ${status}：${short}`);
}

function assertUsableContent({
  choice,
  message,
  content,
  toolCalls,
}: {
  choice: ChatChoiceView | null | undefined;
  message: NonNullable<ChatChoiceView['message']>;
  content: string;
  toolCalls: NormalizedToolCall[];
}) {
  if (content.trim() || toolCalls.length) return;
  const reasoning = message.reasoning_content;
  if (choice?.finish_reason === 'length' && typeof reasoning === 'string' && reasoning.trim()) {
    throw new HttpError(
      502,
      'AI 模型只返回了推理过程，没有给出正文（输出额度被推理耗尽）；请提高输出上限或换用非推理模型',
    );
  }
  throw new HttpError(502, 'AI 接口未返回有效内容');
}

function parseChatResponse(text: string, config: AiConfigView): ChatResult {
  let data: { choices?: ChatChoiceView[]; usage?: unknown; model?: unknown };
  try {
    // 边界：上游 Chat Completions JSON，字段由下方视图读取。
    data = JSON.parse(text);
  } catch {
    throw new HttpError(502, 'AI 接口返回了无法解析的内容');
  }

  const choice = data?.choices?.[0];
  const message = choice?.message || {};
  const toolCalls = normalizeToolCalls(message.tool_calls);
  const content = messageContent(message.content);
  assertUsableContent({ choice, message, content, toolCalls });

  return {
    content,
    toolCalls,
    finishReason: choice?.finish_reason || '',
    usage: data.usage || null,
    model: data.model || config.model,
  };
}

export function createChatClient({
  readAiConfig,
  maxResponseBytes = 0,
  fetchImpl = outboundFetch,
}: ChatClientOptions) {
  if (typeof readAiConfig !== 'function') throw new Error('createChatClient 需要 readAiConfig');

  return async function callChatCompletions({
    messages,
    timeoutMs = AGENT_REQUEST_TIMEOUT_MS,
    maxTokens,
    tools,
    toolChoice,
    signal = null,
  }: ChatCompletionRequest): Promise<ChatResult> {
    if (signal?.aborted) throw clientAbortedError();
    // 边界：readAiConfig 由调用方注入，返回既有 AI 设置对象（apiKey/model/baseUrl）。
    const config = readAiConfig() as AiConfigView;
    if (!config.apiKey) {
      throw new HttpError(400, '尚未配置 AI API Key，请先到「设置」中填写');
    }
    if (!config.model) {
      throw new HttpError(400, '尚未配置 AI 模型，请先到「设置」中填写');
    }

    const endpoint = chatEndpoint(config.baseUrl);
    const payload = buildChatPayload({ config, messages, maxTokens, tools, toolChoice });
    const response = await postChatCompletion(
      endpoint,
      config.apiKey,
      payload,
      timeoutMs,
      fetchImpl,
      signal,
    );
    const text = await readTextLimited(response, maxResponseBytes);
    if (!response.ok) throwResponseError(response.status, text);
    return parseChatResponse(text, config);
  };
}
