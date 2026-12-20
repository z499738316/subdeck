import { hasMeaningfulUpstreamError } from '../../../shared/ai/protocol/index.js';
import { isPlainObject } from '../../../shared/object.js';
import { STREAM_IDLE_TIMEOUT_MS } from '../constants.js';
import type { AiJsonObject, AiOpenAiUsage, AiTokenUsage } from '../../../types/ai.js';
import { AiUpstreamError } from '../errors.js';
import { readResponseText, sanitizeUpstreamError } from '../http.js';
import { isNonStreamErrorPayload } from '../internal/error-payload.js';
import type { createUsageMetrics } from '../protocol/metrics.js';
import { SSE_HEADERS, writeWithBackpressure } from './backpressure.js';

/** 响应写出视窗：Node http ServerResponse 与 handler 的结构性 seam 均可传入。 */
interface ResponseWriter {
  writableEnded: boolean;
  destroyed: boolean;
  writeHead(status: number, headers: Record<string, string>): unknown;
  write(text: string): boolean;
  end(chunk?: string): unknown;
  flushHeaders?(): unknown;
  on(event: string, fn: () => void): unknown;
  off(event: string, fn: () => void): unknown;
}

type UsageMetrics = ReturnType<typeof createUsageMetrics>;

/** 三种协议 usage 字段的交叉视图；各读取方只取自己协议对应的字段。 */
type UpstreamUsage = AiTokenUsage & AiOpenAiUsage;

/** OpenAI chunk 读取视图：error/usage/choices 与 AiOpenAiChunk 一致，另读上游回显的 model。 */
interface OpenAiChunkView {
  error?: string | AiJsonObject;
  usage?: AiOpenAiUsage | null;
  choices?: unknown;
  model?: unknown;
}

/** 非流式上游 JSON 的读取视图；字段仍是不可信值，读取方保留原有运行期守卫。 */
interface UpstreamJson {
  usage?: UpstreamUsage | null;
  model?: unknown;
  stop_reason?: unknown;
  choices?: unknown;
  error?: { message?: unknown } | null;
  message?: unknown;
}

interface ParseUpstreamJsonOptions {
  secrets?: ReadonlyArray<unknown>;
  redactValues?: ReadonlyArray<unknown>;
}

interface ReadUpstreamJsonOptions extends ParseUpstreamJsonOptions {
  metrics?: UsageMetrics | null;
}

/** 上游是否声明了 SSE；上游忽略 stream=true 返回 JSON 时走合成帧分支。 */
function isEventStreamResponse(response: Response) {
  return String(response.headers.get('content-type') || '')
    .toLowerCase()
    .includes('text/event-stream');
}

/**
 * 上游 HTTP 200 的 JSON 也可能是错误对象，统一按上游错误响应处理；
 * 客户端只看到通用 502，脱敏后的上游详情留给管理端排障。
 */
function upstreamPayloadError(
  data: UpstreamJson,
  secrets: ReadonlyArray<unknown> = [],
  redactValues: ReadonlyArray<unknown> = [],
) {
  const raw = data?.error?.message ?? data?.error ?? data?.message ?? '上游返回错误';
  return new AiUpstreamError('AI 上游返回错误响应', {
    status: 502,
    retryable: false,
    detail: sanitizeUpstreamError(String(raw), secrets, redactValues),
  });
}

/** 解析非流式上游 JSON 文本；解析失败或 200 错误体都抛出上游错误。 */
function parseUpstreamJsonText(
  text: string,
  { secrets = [], redactValues = [] }: ParseUpstreamJsonOptions = {},
): UpstreamJson {
  let data: UpstreamJson;
  try {
    // 边界：上游 JSON；数组/标量与错误体的运行期判定仍由下方守卫完成。
    data = JSON.parse(text) as UpstreamJson;
  } catch {
    throw new AiUpstreamError('上游返回了无法解析的响应', { status: 502, retryable: false });
  }
  if (isNonStreamErrorPayload(data)) throw upstreamPayloadError(data, secrets, redactValues);
  return data;
}

/** 读取并解析非流式上游响应；markFirstByte 对应“收到完整响应体”的时点。 */
async function readUpstreamJson(
  response: Response,
  { metrics = null, secrets = [], redactValues = [] }: ReadUpstreamJsonOptions = {},
): Promise<UpstreamJson> {
  const text = await readResponseText(response);
  metrics?.markFirstByte();
  return parseUpstreamJsonText(text, { secrets, redactValues });
}

/** 上游返回 JSON 但客户端要 SSE 时，合成一段 SSE 输出。 */
async function writeSyntheticSse(res: ResponseWriter, text: string) {
  res.writeHead(200, SSE_HEADERS);
  await writeWithBackpressure(res, text);
  res.end();
}

/** 写入 SSE 响应头并尽快 flush，避免代理缓冲住首帧。 */
function beginSseResponse(res: ResponseWriter) {
  res.writeHead(200, SSE_HEADERS);
  if (typeof res.flushHeaders === 'function') res.flushHeaders();
}

/**
 * OpenAI 流式 chunk 的指标采集与中途错误打标（透传与转换路径共用）。
 * 具名 error 事件帧即使 error 被重建成空对象也按错误计；占位
 * error:null/{code:0} 的正常 chunk 不会被 hasMeaningfulUpstreamError 命中。
 * usage 通常在末帧，部分上游放倒数第二帧：逐帧 last-wins 采集天然覆盖两种。
 */
function markOpenAiChunkMetrics(
  chunk: OpenAiChunkView,
  eventName: string,
  metrics: UsageMetrics | null,
) {
  if (!metrics) return;
  if (
    eventName.toLowerCase() === 'error' ||
    hasMeaningfulUpstreamError(chunk?.error) ||
    (typeof chunk?.error === 'string' && chunk.error.trim() !== '')
  ) {
    metrics.streamError = true;
  }
  metrics.captureOpenAiUsage(chunk?.usage);
  metrics.captureUpstreamModel(chunk?.model);
  metrics.captureStopReason(
    (chunk?.choices as Array<{ finish_reason?: unknown }> | null | undefined)?.[0]?.finish_reason,
  );
}

function resolveStreamIdle(value: unknown) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : STREAM_IDLE_TIMEOUT_MS;
}

/**
 * 直通响应 model 回写：对象上已存在 model 字段（含 null/空串）时覆写为命中条目的
 * 对外名；上游未携带 model 时不新增字段（保持直通保真）。必须在指标采集之后调用。
 */
function overrideExistingModel(target: unknown, model: unknown): boolean {
  if (typeof model !== 'string' || !model || !isPlainObject(target)) return false;
  if (!Object.hasOwn(target, 'model')) return false;
  target.model = model;
  return true;
}

/**
 * 合成 SSE 分支：合成帧本身恒带 model 字段（chat chunk / anthropic message_start），
 * 因此把上游 JSON 对象的 model 直接写为对外名；非对象保持原样。
 */
function applySyntheticModel(target: unknown, model: unknown): void {
  if (typeof model !== 'string' || !model || !isPlainObject(target)) return;
  target.model = model;
}

export {
  applySyntheticModel,
  beginSseResponse,
  isEventStreamResponse,
  markOpenAiChunkMetrics,
  overrideExistingModel,
  parseUpstreamJsonText,
  readUpstreamJson,
  resolveStreamIdle,
  writeSyntheticSse,
};
