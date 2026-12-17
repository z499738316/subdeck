import { aiBillingScopeForRow, aiEffectivePricingForRow } from '../../../shared/ai/models.js';
import { NONCHAT_TIMEOUTS } from '../constants.js';
import { readResponseText, releaseUpstreamDeadline } from '../http.js';
import { NONCHAT_ENTRIES } from '../routing/candidates.js';
import { requestNonChatWithFailover } from '../routing/nonchat.js';
import { writeWithBackpressure } from '../stream/backpressure.js';
import type { AiModelResource, AiModelRow } from '../../../types/ai.js';

/** 写 JSON/文本响应的最小 sink（Node ServerResponse 满足）。 */
interface JsonResponseSink {
  writeHead(statusCode: number, headers: Record<string, string>): unknown;
  end(chunk?: unknown): unknown;
}

/** 上游 JSON 响应视图：fetch Response 与测试注入对象都按 headers.get 使用。 */
interface UpstreamJsonResponse {
  status?: number;
  headers: { get(name: string): string | null };
}

/** 上游响应体（流式）；测试注入 seam 的 cancel/reader 允许缺失。 */
interface BinaryChunkReader {
  read(): Promise<{ done: boolean; value?: Uint8Array }>;
  cancel(): Promise<unknown>;
  releaseLock?(): void;
}

interface BinaryBodyStream extends AsyncIterable<Uint8Array> {
  cancel?(): Promise<unknown>;
  getReader?(): BinaryChunkReader;
}

interface BinaryUpstreamResponse {
  status?: number;
  headers: { get(name: string): string | null };
  body: BinaryBodyStream;
}

/** 写二进制响应的最小 sink（Node ServerResponse 满足）。 */
interface BinaryResponseSink {
  destroyed: boolean;
  writableEnded: boolean;
  writeHead(statusCode: number, headers: Record<string, string>): unknown;
  once(event: string, listener: () => void): unknown;
  end(): unknown;
  destroy(): unknown;
}

interface StreamBinaryOptions {
  /** 沿用 32MB（TTS）或 512MB（视频内容）上限；缺省与 base 相同（不限）。 */
  maxBytes?: number;
  fallbackContentType?: string;
  idleMs?: unknown;
  onError?: () => void;
}

interface BinaryBodySource {
  next(): Promise<{ done: boolean; value?: Uint8Array }>;
  cancel(): void;
  release(): void;
}

interface BinaryStreamOutcome {
  completed: boolean;
  timedOut: boolean;
  clientClosed: boolean;
}

/** 上游 JSON 载荷视图：字段来自不可信上游响应，读取方自行 typeof/Array.isArray 守卫。 */
interface NonChatPayloadView {
  usage?: {
    prompt_tokens?: unknown;
    input_tokens?: unknown;
    seconds?: unknown;
    duration?: unknown;
  } | null;
  model?: unknown;
  id?: unknown;
  data?: unknown;
  results?: unknown;
  embeddings?: unknown;
  [key: string]: unknown;
}

/** 资源视图：网关注入的资源对象里本文件读取的 ai 字段。 */
interface NonChatResourceView {
  ai?: AiModelResource | null;
}

interface ReportNonChatUsageOptions {
  onUsage?: unknown;
  requestType: string;
  resource?: NonChatResourceView | null;
  model?: unknown;
  upstreamModel?: unknown;
  payload?: NonChatPayloadView | null;
  units?: unknown;
  estimated?: boolean;
  costUnknown?: boolean;
}

interface NonChatHandlerOptions {
  res: JsonResponseSink;
  aggregate: unknown;
  body?: { model?: unknown } | null;
  clientHeaders?: Record<string, string | string[] | undefined>;
  signal?: AbortSignal;
  onUpstream?: unknown;
  onUsage?: unknown;
  runtime?: unknown;
}

export function sendJsonText(
  res: JsonResponseSink,
  status: number,
  text: string,
  contentType = 'application/json; charset=utf-8',
) {
  res.writeHead(status, {
    'content-type': contentType || 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(text);
}

function parseJsonObject(text: string): NonChatPayloadView | null {
  try {
    const value = JSON.parse(text);
    return value && typeof value === 'object' ? value : null;
  } catch {
    return null;
  }
}

/**
 * 只有成功响应才会调用；单位用量与用量估算标记都写入访问日志 detail。
 * 非对话请求一律进入计数：即使无法取得精确用量，也记录 requests/未知费用，
 * 不能静默丢弃（否则报表与预算会低估调用量）。
 * 计费只按命中行 pricing（无集群默认）：行 configured=true 才可能已知费用。
 */
export function nonChatCostUnknown(
  resource: NonChatResourceView | null | undefined,
  unit: unknown,
  quantity: unknown,
  row: AiModelRow | null = null,
) {
  if (!row) return !(Number(quantity) > 0);
  const pricing = aiEffectivePricingForRow(resource?.ai, row);
  if (pricing.configured) {
    if (pricing.mode === 'per_request') return false;
    if (pricing.mode === 'per_unit' || pricing.mode === 'expression') {
      const billingUnit = aiBillingScopeForRow(resource?.ai, row).unit;
      // 按次兜底时永远可算，不产生未知费用。
      if (billingUnit === 'requests') return false;
      if (billingUnit !== unit) return true;
    }
  }
  return !(Number(quantity) > 0);
}

export function reportNonChatUsage({
  onUsage,
  requestType,
  resource,
  model,
  upstreamModel = '',
  payload,
  units = null,
  estimated = false,
  costUnknown = false,
}: ReportNonChatUsageOptions) {
  if (typeof onUsage !== 'function') return;
  const upstreamUsage = payload?.usage;
  const rawInputTokens = Number(upstreamUsage?.prompt_tokens ?? upstreamUsage?.input_tokens);
  const inputTokens =
    Number.isFinite(rawInputTokens) && rawInputTokens > 0 ? Math.floor(rawInputTokens) : 0;
  const unitDetail: Record<string, unknown> = {
    ...(units && typeof units === 'object' ? units : {}),
    requests: 1,
  };
  // 非对话 token 类型（embedding/rerank/moderation）的 prompt_tokens 也进入单位用量。
  if (inputTokens > 0 && !(Number(unitDetail.tokens) > 0)) {
    unitDetail.tokens = inputTokens;
  }
  const detail: Record<string, unknown> = { request_type: requestType, units: unitDetail };
  if (estimated) detail.usage_estimated = true;
  if (costUnknown) detail.cost_unknown = true;
  // 上游响应体回显的模型名只进 detail，不覆盖 upstream_model 的「实际发送名」语义。
  const sentModel = String(upstreamModel || resource?.ai?.model || '').slice(0, 120);
  const payloadModel = payload?.model;
  const responseModel = typeof payloadModel === 'string' ? payloadModel.trim().slice(0, 120) : '';
  if (responseModel && responseModel !== sentModel) {
    detail.upstream_response_model = responseModel;
  }
  try {
    onUsage({
      model,
      upstreamModel: sentModel,
      inputTokens,
      outputTokens: 0,
      isStream: false,
      firstByteMs: 0,
      detail,
      record: true,
    });
  } catch {
    /* 访问日志失败不能影响网关响应 */
  }
}

export function upstreamJsonContentType(response: UpstreamJsonResponse) {
  const type = String(response.headers.get('content-type') || '');
  if (!type) return 'application/json; charset=utf-8';
  if (/^application\/json\b/i.test(type)) return 'application/json; charset=utf-8';
  return type;
}

function openBinaryBody(body: BinaryBodyStream): BinaryBodySource {
  if (typeof body.getReader === 'function') {
    const reader = body.getReader();
    return {
      next: () => reader.read(),
      cancel: () => {
        try {
          void reader.cancel()?.catch?.(() => {});
        } catch {
          /* 已结束 */
        }
      },
      release: () => {
        try {
          reader.releaseLock?.();
        } catch {
          /* 已释放 */
        }
      },
    };
  }
  const iterator = body[Symbol.asyncIterator]();
  return {
    next: async () => {
      const result = await iterator.next();
      return { done: result.done === true, value: result.value };
    },
    cancel: () => {
      try {
        void body.cancel?.()?.catch?.(() => {});
      } catch {
        /* 已结束 */
      }
    },
    release: () => {},
  };
}

function streamIdleLimit(value: unknown) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : 120_000;
}

function readBinaryWithIdle(
  source: BinaryBodySource,
  idleMs: number,
  state: { timer: ReturnType<typeof setTimeout> | null },
) {
  if (!idleMs) return source.next();
  return new Promise<{ done: boolean; value?: Uint8Array }>((resolve, reject) => {
    state.timer = setTimeout(() => {
      const error = new Error('上游流式响应空闲超时');
      error.name = 'StreamIdleError';
      reject(error);
    }, idleMs);
    if (typeof state.timer.unref === 'function') state.timer.unref();
    source.next().then(resolve, reject);
  }).finally(() => {
    if (state.timer) clearTimeout(state.timer);
    state.timer = null;
  });
}

async function pumpBinaryBody(
  source: BinaryBodySource,
  res: BinaryResponseSink,
  { maxBytes, idleMs }: { maxBytes?: number; idleMs: number },
): Promise<BinaryStreamOutcome> {
  const timerState: { timer: ReturnType<typeof setTimeout> | null } = { timer: null };
  let total = 0;
  let clientClosed = false;
  res.once('close', () => {
    clientClosed = true;
    source.cancel();
  });
  try {
    while (true) {
      if (res.destroyed || res.writableEnded || clientClosed) {
        source.cancel();
        return { completed: false, timedOut: false, clientClosed: true };
      }
      const step = await readBinaryWithIdle(source, idleMs, timerState);
      if (step.done) break;
      const buffer = Buffer.from(step.value ?? new Uint8Array());
      total += buffer.length;
      if (maxBytes !== undefined && total > maxBytes) {
        source.cancel();
        res.destroy();
        return { completed: false, timedOut: false, clientClosed: false };
      }
      // 背压等待 drain 或 close：客户端断开时 close 立即收尾，不能只等 drain。
      if (!(await writeWithBackpressure(res, buffer))) {
        source.cancel();
        if (!res.destroyed) res.destroy();
        return { completed: false, timedOut: false, clientClosed: true };
      }
    }
    res.end();
    return { completed: true, timedOut: false, clientClosed: false };
  } catch (err) {
    source.cancel();
    const timedOut = (err as { name?: unknown } | null | undefined)?.name === 'StreamIdleError';
    const clientGone = clientClosed || res.destroyed === true;
    if (!res.writableEnded && !res.destroyed) res.destroy();
    return { completed: false, timedOut, clientClosed: clientGone };
  } finally {
    if (timerState.timer) clearTimeout(timerState.timer);
    source.release();
  }
}

/** 把上游二进制响应流式转发；沿用 32MB（TTS）或 512MB（视频内容）上限。 */
export async function streamUpstreamBinary(
  response: BinaryUpstreamResponse,
  res: BinaryResponseSink,
  {
    maxBytes,
    fallbackContentType = 'application/octet-stream',
    idleMs,
    onError,
  }: StreamBinaryOptions = {},
): Promise<BinaryStreamOutcome> {
  releaseUpstreamDeadline(response);
  const headers: Record<string, string> = { 'cache-control': 'no-store' };
  const contentType = response.headers.get('content-type');
  headers['content-type'] = contentType || fallbackContentType;
  const contentLength = response.headers.get('content-length');
  if (contentLength) headers['content-length'] = contentLength;
  res.writeHead(response.status || 200, headers);

  const source = openBinaryBody(response.body);
  const outcome = await pumpBinaryBody(source, res, {
    maxBytes,
    idleMs: streamIdleLimit(idleMs),
  });
  if (!outcome.completed && !outcome.clientClosed) onError?.();
  return outcome;
}

export async function readJsonUpstream(response: UpstreamJsonResponse) {
  const text = await readResponseText(response);
  return { text, payload: parseJsonObject(text) };
}

export async function handleEmbeddingsRequest({
  res,
  aggregate,
  body,
  clientHeaders,
  signal,
  onUpstream,
  onUsage,
  runtime,
}: NonChatHandlerOptions) {
  const outcome = await requestNonChatWithFailover(aggregate, {
    model: body?.model,
    modelTypes: NONCHAT_ENTRIES.embeddings.modelTypes,
    endpointType: NONCHAT_ENTRIES.embeddings.endpointType,
    entryLabel: NONCHAT_ENTRIES.embeddings.label,
    body,
    contentType: 'application/json',
    timeoutMs: NONCHAT_TIMEOUTS.embeddings,
    signal,
    clientHeaders,
    onUpstream,
    runtime,
  });
  // routing/nonchat.js 的契约是「返回结果对象或抛错」；该守卫只收窄 void 分支（不可达）。
  if (!outcome) throw new TypeError('非对话上游未返回结果');
  const { response, resource, model, upstreamModel, row } = outcome;
  const { text, payload } = await readJsonUpstream(response);
  const promptTokens = Math.max(0, Number(payload?.usage?.prompt_tokens) || 0);
  reportNonChatUsage({
    onUsage,
    requestType: 'embeddings',
    resource,
    model,
    upstreamModel,
    payload,
    units: promptTokens > 0 ? { tokens: promptTokens } : null,
    estimated: promptTokens <= 0,
    costUnknown: nonChatCostUnknown(resource, 'tokens', promptTokens, row),
  });
  sendJsonText(res, response.status, text, upstreamJsonContentType(response));
}

export async function handleRerankRequest({
  res,
  aggregate,
  body,
  clientHeaders,
  signal,
  onUpstream,
  onUsage,
  runtime,
}: NonChatHandlerOptions) {
  const outcome = await requestNonChatWithFailover(aggregate, {
    model: body?.model,
    modelTypes: NONCHAT_ENTRIES.rerank.modelTypes,
    endpointType: NONCHAT_ENTRIES.rerank.endpointType,
    entryLabel: NONCHAT_ENTRIES.rerank.label,
    body,
    contentType: 'application/json',
    timeoutMs: NONCHAT_TIMEOUTS.rerank,
    signal,
    clientHeaders,
    onUpstream,
    runtime,
  });
  // routing/nonchat.js 的契约是「返回结果对象或抛错」；该守卫只收窄 void 分支（不可达）。
  if (!outcome) throw new TypeError('非对话上游未返回结果');
  const { response, resource, model, upstreamModel, row } = outcome;
  const { text, payload } = await readJsonUpstream(response);
  const promptTokens = Math.max(0, Number(payload?.usage?.prompt_tokens) || 0);
  reportNonChatUsage({
    onUsage,
    requestType: 'rerank',
    resource,
    model,
    upstreamModel,
    payload,
    units: promptTokens > 0 ? { tokens: promptTokens } : null,
    estimated: promptTokens <= 0,
    costUnknown: nonChatCostUnknown(resource, 'tokens', promptTokens, row),
  });
  sendJsonText(res, response.status, text, upstreamJsonContentType(response));
}
