import {
  AnthropicToOpenAiStream,
  anthropicResponseToOpenAi,
  openAiCompletionToSse,
  readSseEvents,
} from '../../../shared/ai/protocol/index.js';
import type { AiAnthropicSseEvent, AiSseEvent } from '../../../types/ai.js';
import { AiUpstreamError } from '../errors.js';
import { abortUpstreamResponse, releaseUpstreamDeadline } from '../http.js';
import {
  hasPlaceholderErrorWithMessage,
  hasUpstreamErrorPayload,
} from '../internal/error-payload.js';
import type { createUsageMetrics } from '../protocol/metrics.js';
import { isSseKeepAliveFrame, sanitizeErrorText, sanitizeOpenAiErrorChunk } from '../sanitize.js';
import { STREAM_ERROR_MESSAGE, writeWithBackpressure } from './backpressure.js';
import {
  applySyntheticModel,
  beginSseResponse,
  isEventStreamResponse,
  markOpenAiChunkMetrics,
  overrideExistingModel,
  readUpstreamJson,
  resolveStreamIdle,
  writeSyntheticSse,
} from './common.js';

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

interface OpenAiPassthroughOptions {
  model?: unknown;
  signal?: AbortSignal;
  redactValues?: ReadonlyArray<unknown>;
  secrets?: ReadonlyArray<unknown>;
  includeUsage?: unknown;
  metrics?: UsageMetrics | null;
  idleMs?: unknown;
}

interface StreamAnthropicToOpenAiOptions extends OpenAiPassthroughOptions {
  model?: unknown;
  inputTokens?: unknown;
}

interface OpenAiPumpContext {
  model?: unknown;
  signal?: AbortSignal;
  redactValues: ReadonlyArray<unknown>;
  secrets: ReadonlyArray<unknown>;
  metrics: UsageMetrics | null;
  idleMs: number;
  onAbort: () => void;
}

/** OpenAI 直通路径的错误帧：字段顺序与旧实现逐字一致。 */
function passthroughErrorFrame(type: string) {
  return `data: ${JSON.stringify({
    error: { message: '上游流式响应中断', type },
  })}\n\n`;
}

/** 处理一帧直通 chunk：返回 false 表示调用方应停止读取。 */
async function handlePassthroughFrame(
  frame: AiSseEvent,
  res: ResponseWriter,
  ctx: OpenAiPumpContext,
) {
  ctx.metrics?.markFirstByte();
  if (ctx.signal?.aborted || res.destroyed) return false;
  let chunk: unknown;
  try {
    chunk = JSON.parse(frame.data);
  } catch {
    // 心跳帧（如 `data: ping`）直接跳过，不当作截断，也不转发给客户端。
    if (isSseKeepAliveFrame(frame)) return true;
    // 空 data 的 `event: error` 要转成错误帧；非空非 JSON data 无法安全透传，
    // 也不能静默丢弃，否则客户端会把截断流当成正常结束。
    if (frame.event.toLowerCase() === 'error' || frame.data) {
      if (ctx.metrics) ctx.metrics.streamError = true;
      await writeWithBackpressure(res, passthroughErrorFrame('api_error'));
      return false;
    }
    return true;
  }
  // 透传路径也不能信任未识别的错误形状，统一先剥离未知字段。
  const sanitized = sanitizeOpenAiErrorChunk(chunk, ctx.redactValues, ctx.secrets, frame.event);
  markOpenAiChunkMetrics(sanitized, frame.event, ctx.metrics);
  // 指标采集之后再把 model 回写为命中条目的对外名（上游无 model 的帧不新增字段）。
  overrideExistingModel(sanitized, ctx.model);
  return writeWithBackpressure(res, `data: ${JSON.stringify(sanitized)}\n\n`);
}

async function pumpOpenAiPassthrough(
  body: ReadableStream<Uint8Array>,
  res: ResponseWriter,
  ctx: OpenAiPumpContext,
) {
  let sawFrame = false;
  let sawDone = false;
  const stream = readSseEvents(body, {
    withEvent: true,
    onDone: () => {
      sawDone = true;
    },
    idleMs: ctx.idleMs,
  });
  for await (const frame of stream) {
    sawFrame = true;
    if (!(await handlePassthroughFrame(frame as AiSseEvent, res, ctx))) break;
  }
  if (ctx.metrics?.streamError && !ctx.signal?.aborted) ctx.onAbort();
  if (ctx.signal?.aborted || res.destroyed) return;
  if (!sawFrame && !sawDone) {
    // 响应头声明 text/event-stream 但没有任何事件行：典型是代理把 JSON
    // 错误体误标成 SSE，不能只回 [DONE] 静默成空成功。
    if (ctx.metrics) ctx.metrics.streamError = true;
    ctx.onAbort();
    await writeWithBackpressure(res, passthroughErrorFrame('api_error'));
  }
  await writeWithBackpressure(res, 'data: [DONE]\n\n');
}

export async function streamOpenAiPassthrough(
  response: Response,
  res: ResponseWriter,
  {
    model,
    signal,
    redactValues = [],
    secrets = [],
    includeUsage = false,
    metrics = null,
    idleMs,
  }: OpenAiPassthroughOptions = {},
) {
  if (!isEventStreamResponse(response)) {
    const data = await readUpstreamJson(response, { metrics, secrets, redactValues });
    metrics?.captureOpenAiUsage(data?.usage);
    metrics?.captureUpstreamModel(data?.model);
    metrics?.captureStopReason(
      (data?.choices as Array<{ finish_reason?: unknown }> | null | undefined)?.[0]?.finish_reason,
    );
    // 合成 SSE 前把 model 回写为对外名（采集上游回显之后）。
    applySyntheticModel(data, model);
    await writeSyntheticSse(res, openAiCompletionToSse(data, { includeUsage }));
    return;
  }

  releaseUpstreamDeadline(response);
  if (!response.body) {
    throw new AiUpstreamError('上游没有返回响应内容', { status: 502, retryable: false });
  }
  beginSseResponse(res);

  try {
    await pumpOpenAiPassthrough(response.body, res, {
      model,
      signal,
      redactValues,
      secrets,
      metrics,
      idleMs: resolveStreamIdle(idleMs),
      onAbort: () => abortUpstreamResponse(response),
    });
  } catch {
    if (!signal?.aborted && !res.destroyed) {
      if (metrics) metrics.streamError = true;
      abortUpstreamResponse(response);
      await writeWithBackpressure(res, `${passthroughErrorFrame('server_error')}data: [DONE]\n\n`);
    }
  } finally {
    if (!res.writableEnded && !res.destroyed) res.end();
  }
}

/**
 * Anthropic 事件是否可以转换成 OpenAI chunk：无 event 行且不是合法
 * Anthropic 事件（对象且带字符串 type）的 data 无法确认用途，可能夹带上游
 * 密钥或地址，统一降级；具名事件下的数组/标量同样不能转换。
 */
function isAnthropicConvertibleEvent(frame: AiSseEvent, event: AiAnthropicSseEvent) {
  if (
    frame.event.toLowerCase() === 'error' ||
    event?.type === 'error' ||
    hasUpstreamErrorPayload(event) ||
    hasPlaceholderErrorWithMessage(event)
  ) {
    return false;
  }
  const plainEvent = Boolean(event && typeof event === 'object' && !Array.isArray(event));
  if (!plainEvent) return false;
  return Boolean(frame.event) || typeof event.type === 'string';
}

/** 从无法转换的帧里取出可脱敏的错误文案（允许列表之外的内容一律不回显）。 */
function rawFrameErrorMessage(event: AiAnthropicSseEvent) {
  const error = event?.error;
  if (typeof event === 'string') return event;
  if (typeof error === 'string') return error;
  if (
    error &&
    typeof error === 'object' &&
    !Array.isArray(error) &&
    typeof error.message === 'string'
  ) {
    return error.message;
  }
  if (typeof event?.message === 'string') return event.message;
  return '';
}

/** message_start 带 input/cache tokens 与实际模型名；message_delta 的 output_tokens 是累计值。 */
function captureAnthropicEventMetrics(event: AiAnthropicSseEvent, metrics: UsageMetrics | null) {
  if (!metrics) return;
  if (event?.type === 'message_start') {
    metrics.captureAnthropicUsage(event.message?.usage);
    metrics.captureUpstreamModel(event.message?.model);
  } else if (event?.type === 'message_delta') {
    metrics.captureAnthropicUsage(event.usage);
  }
}

/** 处理一帧 Anthropic 事件：返回 false 表示调用方应停止读取。 */
async function handleAnthropicToOpenAiFrame(
  frame: AiSseEvent,
  res: ResponseWriter,
  converter: AnthropicToOpenAiStream,
  ctx: OpenAiPumpContext,
) {
  ctx.metrics?.markFirstByte();
  if (ctx.signal?.aborted || res.destroyed) return false;
  // parse 失败分支必然返回，event 不会被读取；初始值只用于满足确定赋值。
  let event: AiAnthropicSseEvent = {};
  let parsed = true;
  try {
    // 边界：SSE 帧来自不可信 JSON；非对象由 isAnthropicConvertibleEvent 的运行期守卫拒绝。
    event = JSON.parse(frame.data) as AiAnthropicSseEvent;
  } catch {
    parsed = false;
  }
  if (!parsed) {
    // 心跳帧（如 `data: ping`）没有协议语义，跳过即可。
    if (isSseKeepAliveFrame(frame)) return true;
    // 空 data 的 `event: error` 不能静默跳过；非空非 JSON data 无法转换，
    // 同样降级为通用错误，避免客户端把截断流当成空成功。
    if (frame.event.toLowerCase() === 'error' || frame.data) {
      if (ctx.metrics) ctx.metrics.streamError = true;
      await writeWithBackpressure(res, converter.error('上游流式响应中断'));
      return false;
    }
    return true;
  }
  if (!isAnthropicConvertibleEvent(frame, event)) {
    // 中途错误帧/无法转换帧的降级输出，打标进日志 detail（只记布尔）。
    if (ctx.metrics) ctx.metrics.streamError = true;
    const raw = rawFrameErrorMessage(event);
    const safe = sanitizeErrorText(raw, ctx.secrets, ctx.redactValues) || STREAM_ERROR_MESSAGE;
    await writeWithBackpressure(res, converter.error(safe));
    return false;
  }
  captureAnthropicEventMetrics(event, ctx.metrics);
  const out = converter.pushEvent(event);
  if (out && !(await writeWithBackpressure(res, out))) return false;
  return !converter.finished;
}

async function pumpAnthropicToOpenAi(
  body: ReadableStream<Uint8Array>,
  res: ResponseWriter,
  converter: AnthropicToOpenAiStream,
  ctx: OpenAiPumpContext,
) {
  let sawFrame = false;
  let sawDone = false;
  const stream = readSseEvents(body, {
    withEvent: true,
    onDone: () => {
      sawDone = true;
    },
    idleMs: ctx.idleMs,
  });
  for await (const frame of stream) {
    sawFrame = true;
    if (!(await handleAnthropicToOpenAiFrame(frame as AiSseEvent, res, converter, ctx))) break;
  }
  if (ctx.metrics?.streamError && !ctx.signal?.aborted) ctx.onAbort();
  if (ctx.signal?.aborted || res.destroyed) return;
  if (!sawFrame && !sawDone) {
    if (ctx.metrics) ctx.metrics.streamError = true;
    ctx.onAbort();
    await writeWithBackpressure(res, converter.error('上游流式响应中断'));
    return;
  }
  await writeWithBackpressure(res, converter.finish());
}

export async function streamAnthropicToOpenAi(
  response: Response,
  res: ResponseWriter,
  {
    model,
    inputTokens = 0,
    includeUsage = false,
    signal,
    redactValues = [],
    secrets = [],
    metrics = null,
    idleMs,
  }: StreamAnthropicToOpenAiOptions = {},
) {
  if (!isEventStreamResponse(response)) {
    const message = await readUpstreamJson(response, { metrics, secrets, redactValues });
    metrics?.captureAnthropicUsage(message?.usage);
    metrics?.captureUpstreamModel(message?.model);
    const data = anthropicResponseToOpenAi(message, { model });
    await writeSyntheticSse(res, openAiCompletionToSse(data, { includeUsage }));
    return;
  }

  releaseUpstreamDeadline(response);
  if (!response.body) {
    throw new AiUpstreamError('上游没有返回响应内容', { status: 502, retryable: false });
  }
  beginSseResponse(res);
  const converter = new AnthropicToOpenAiStream({ model, inputTokens, includeUsage });
  await writeWithBackpressure(res, converter.start());

  try {
    await pumpAnthropicToOpenAi(response.body, res, converter, {
      signal,
      redactValues,
      secrets,
      metrics,
      idleMs: resolveStreamIdle(idleMs),
      onAbort: () => abortUpstreamResponse(response),
    });
  } catch {
    if (!signal?.aborted && !res.destroyed) {
      if (metrics) metrics.streamError = true;
      abortUpstreamResponse(response);
      await writeWithBackpressure(res, converter.error('上游流式响应中断'));
    }
  } finally {
    if (!res.writableEnded && !res.destroyed) res.end();
  }
}
