import {
  OpenAiToAnthropicStream,
  anthropicMessageToSse,
  openAiResponseToAnthropic,
  readSseEvents,
  readSseRawBlocks,
  sseEvent,
} from '../../../shared/ai/protocol/index.js';
import type { AiSseEvent } from '../../../types/ai.js';
import { isPlainObject } from '../../../shared/object.js';
import { AiUpstreamError } from '../errors.js';
import { abortUpstreamResponse, releaseUpstreamDeadline } from '../http.js';
import { captureAnthropicSseBlock } from '../protocol/metrics.js';
import type { createUsageMetrics } from '../protocol/metrics.js';
import {
  isSseKeepAliveFrame,
  sanitizeOpenAiErrorChunk,
  sanitizeSseErrorBlock,
} from '../sanitize.js';
import { writeWithBackpressure } from './backpressure.js';
import {
  applySyntheticModel,
  beginSseResponse,
  isEventStreamResponse,
  markOpenAiChunkMetrics,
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

interface AnthropicStreamOptions {
  model?: unknown;
  signal?: AbortSignal;
  redactValues?: ReadonlyArray<unknown>;
  secrets?: ReadonlyArray<unknown>;
  metrics?: UsageMetrics | null;
  idleMs?: unknown;
}

interface StreamOpenAiUpstreamOptions extends AnthropicStreamOptions {
  model?: unknown;
  requestId?: string;
  inputTokens?: unknown;
}

interface AnthropicPumpContext {
  model?: unknown;
  signal?: AbortSignal;
  redactValues: ReadonlyArray<unknown>;
  secrets: ReadonlyArray<unknown>;
  metrics: UsageMetrics | null;
  idleMs: number;
  onAbort: () => void;
}

/** Anthropic 上游流式错误帧统一用固定文案；写完即结束响应。 */
async function writeAnthropicStreamError(res: ResponseWriter, message: string) {
  await writeWithBackpressure(
    res,
    sseEvent('error', { type: 'error', error: { type: 'api_error', message } }),
  );
  res.end();
}

/**
 * 仅把 Anthropic message_start 帧的 message.model 改写为对外名，其余行与事件保持原样。
 * data 解析失败、非 message_start 或缺少 message/model 时原样返回（不得当作错误）。
 */
function rewriteAnthropicStartModel(text: string, model: unknown): string {
  if (typeof model !== 'string' || !model) return text;
  const lines = text.split('\n');
  const dataIndex = lines.findIndex((line) => line.startsWith('data:'));
  if (dataIndex < 0) return text;
  let event: unknown;
  try {
    event = JSON.parse(lines[dataIndex].slice(5).trim());
  } catch {
    return text;
  }
  if (!isPlainObject(event) || event.type !== 'message_start') return text;
  const message = event.message;
  if (!isPlainObject(message) || !Object.hasOwn(message, 'model')) return text;
  message.model = model;
  lines[dataIndex] = `data: ${JSON.stringify(event)}`;
  return lines.join('\n');
}

/**
 * 逐块转发 Anthropic 原始 SSE：只对错误块脱敏，正常块保持原始字节形态；
 * 唯一例外是 message_start 帧的 message.model 回写为命中条目的对外名。
 * 中途 error 帧打标（detail.stream_error，只记布尔不记报文）：sanitize 降级
 * 错误的输出必带 `event: error` 行；正常块的未知行剔除/注释脱敏改写不带。
 */
async function pumpAnthropicRawSse(
  body: ReadableStream<Uint8Array>,
  res: ResponseWriter,
  { model, signal, redactValues, secrets, metrics, idleMs, onAbort }: AnthropicPumpContext,
) {
  try {
    for await (const block of readSseRawBlocks(body, { idleMs })) {
      captureAnthropicSseBlock(block, metrics);
      if (signal?.aborted || res.destroyed) break;
      const safe = sanitizeSseErrorBlock(block, redactValues, secrets);
      if (safe && metrics && /^event:[ \t]*error[ \t]*$/im.test(safe)) {
        metrics.streamError = true;
      }
      const out = rewriteAnthropicStartModel(safe || `${block}\n\n`, model);
      if (!(await writeWithBackpressure(res, out))) break;
    }
    if (!res.writableEnded && !res.destroyed) res.end();
  } catch {
    if (signal?.aborted || res.destroyed) return;
    if (metrics) metrics.streamError = true;
    onAbort();
    if (!res.writableEnded) {
      await writeAnthropicStreamError(res, '上游流式响应中断');
    }
  }
}

export async function streamAnthropicUpstream(
  response: Response,
  res: ResponseWriter,
  {
    model,
    signal,
    redactValues = [],
    secrets = [],
    metrics = null,
    idleMs,
  }: AnthropicStreamOptions = {},
) {
  if (!isEventStreamResponse(response)) {
    // 上游忽略了 stream=true，返回了普通 JSON：合成 SSE。
    const message = await readUpstreamJson(response, { metrics, secrets, redactValues });
    metrics?.captureAnthropicUsage(message?.usage);
    metrics?.captureUpstreamModel(message?.model);
    metrics?.captureStopReason(message?.stop_reason);
    // 合成 SSE 前把 model 回写为对外名（采集上游回显之后）。
    applySyntheticModel(message, model);
    await writeSyntheticSse(res, anthropicMessageToSse(message));
    return;
  }

  releaseUpstreamDeadline(response);
  beginSseResponse(res);
  if (!response.body) {
    if (metrics) metrics.streamError = true;
    await writeAnthropicStreamError(res, '上游没有返回响应内容');
    return;
  }
  await pumpAnthropicRawSse(response.body, res, {
    model,
    signal,
    redactValues,
    secrets,
    metrics,
    idleMs: resolveStreamIdle(idleMs),
    onAbort: () => abortUpstreamResponse(response),
  });
}

/** 处理一帧 OpenAI chunk：返回 false 表示调用方应停止读取。 */
async function handleOpenAiStreamFrame(
  frame: AiSseEvent,
  res: ResponseWriter,
  converter: OpenAiToAnthropicStream,
  ctx: AnthropicPumpContext,
) {
  ctx.metrics?.markFirstByte();
  if (ctx.signal?.aborted || res.destroyed) return false;
  let chunk: unknown;
  try {
    chunk = JSON.parse(frame.data);
  } catch {
    // `data: ping` 等纯文本心跳不是错误，跳过即可，不能截断后续正常内容。
    if (isSseKeepAliveFrame(frame)) return true;
    // 非 JSON 或空 data 的 `event: error` 不能静默丢弃，否则客户端会把中断当成正常结束。
    if (frame.event.toLowerCase() === 'error' || frame.data) {
      if (ctx.metrics) ctx.metrics.streamError = true;
      await writeWithBackpressure(res, converter.error('上游流式响应中断'));
      return false;
    }
    return true;
  }
  // 不论错误字段是什么形状，都先经过白名单重建；普通 chunk 原样返回。
  const sanitized = sanitizeOpenAiErrorChunk(chunk, ctx.redactValues, ctx.secrets, frame.event);
  markOpenAiChunkMetrics(sanitized, frame.event, ctx.metrics);
  const out = converter.pushChunk(sanitized);
  if (out && !(await writeWithBackpressure(res, out))) return false;
  return !converter.finished;
}

async function pumpOpenAiToAnthropic(
  body: ReadableStream<Uint8Array>,
  res: ResponseWriter,
  converter: OpenAiToAnthropicStream,
  ctx: AnthropicPumpContext,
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
    if (!(await handleOpenAiStreamFrame(frame as AiSseEvent, res, converter, ctx))) break;
  }
  if (ctx.signal?.aborted || res.destroyed) return;
  if (!sawFrame && !sawDone) {
    // 响应头声明 text/event-stream 但没有任何事件行：典型是代理把 JSON
    // 错误体误标成 SSE，不能静默结束成空成功。
    if (ctx.metrics) ctx.metrics.streamError = true;
    ctx.onAbort();
    await writeWithBackpressure(res, converter.error('上游流式响应中断'));
    return;
  }
  await writeWithBackpressure(res, converter.finish());
}

export async function streamOpenAiUpstream(
  response: Response,
  res: ResponseWriter,
  {
    model,
    requestId,
    inputTokens,
    signal,
    redactValues = [],
    secrets = [],
    metrics = null,
    idleMs,
  }: StreamOpenAiUpstreamOptions = {},
) {
  if (!isEventStreamResponse(response)) {
    const data = await readUpstreamJson(response, { metrics, secrets, redactValues });
    metrics?.captureOpenAiUsage(data?.usage);
    metrics?.captureUpstreamModel(data?.model);
    metrics?.captureStopReason(
      (data?.choices as Array<{ finish_reason?: unknown }> | null | undefined)?.[0]?.finish_reason,
    );
    await writeSyntheticSse(res, anthropicMessageToSse(openAiResponseToAnthropic(data, { model })));
    return;
  }

  releaseUpstreamDeadline(response);
  if (!response.body) {
    throw new AiUpstreamError('上游没有返回响应内容', { status: 502, retryable: false });
  }
  beginSseResponse(res);
  const converter = new OpenAiToAnthropicStream({ model, requestId, inputTokens });
  await writeWithBackpressure(res, converter.start());

  try {
    await pumpOpenAiToAnthropic(response.body, res, converter, {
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
