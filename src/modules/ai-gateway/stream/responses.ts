import { readSseRawBlocks } from '../../../shared/ai/protocol/index.js';
import { AiUpstreamError } from '../errors.js';
import { abortUpstreamResponse, readResponseText, releaseUpstreamDeadline } from '../http.js';
import type { createUsageMetrics } from '../protocol/metrics.js';
import { sanitizeSseErrorBlock } from '../sanitize.js';
import { writeWithBackpressure } from './backpressure.js';
import {
  beginSseResponse,
  isEventStreamResponse,
  parseUpstreamJsonText,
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

/** Responses usage 行视图：只用于指标采集，字段仍是不可信值。 */
interface ResponsesUsageView {
  input_tokens?: unknown;
  output_tokens?: unknown;
  cached_tokens?: unknown;
  input_tokens_details?: { cached_tokens?: unknown } | null;
}

/** response.completed 帧视图；response 缺失时回落到事件本身（与 base 一致）。 */
interface ResponsesBodyView {
  usage?: ResponsesUsageView | null;
  model?: unknown;
}

interface ResponsesSseEvent extends ResponsesBodyView {
  response?: ResponsesBodyView | null;
}

interface ResponsesPumpContext {
  signal?: AbortSignal;
  redactValues: ReadonlyArray<unknown>;
  secrets: ReadonlyArray<unknown>;
  metrics: UsageMetrics | null;
  idleMs: number;
  onAbort: () => void;
}

interface StreamResponsesOptions {
  signal?: AbortSignal;
  redactValues?: ReadonlyArray<unknown>;
  secrets?: ReadonlyArray<unknown>;
  metrics?: UsageMetrics | null;
  idleMs?: unknown;
}

interface ResponsesBlockInfo {
  failed: boolean;
  completed: boolean;
}

interface SendResponsesNonStreamingOptions {
  redactValues?: ReadonlyArray<unknown>;
  secrets?: ReadonlyArray<unknown>;
  metrics?: UsageMetrics | null;
}

/** 从 Responses SSE 的 response.completed 帧采集 usage。 */
function captureResponsesSseBlock(block: string, metrics: UsageMetrics | null) {
  if (!metrics) return;
  metrics.markFirstByte();
  if (!block.includes('"usage"') && !block.includes('response.completed')) return;
  const dataLine = block.split('\n').find((line) => line.startsWith('data:'));
  if (!dataLine) return;
  try {
    // 边界：SSE 帧来自不可信 JSON；非对象与 base 的可选链访问同样不产生采集。
    const event = JSON.parse(dataLine.slice(5).trim()) as ResponsesSseEvent;
    const response = event?.response && typeof event.response === 'object' ? event.response : event;
    metrics.captureResponsesUsage(response?.usage);
    metrics.captureUpstreamModel(response?.model);
  } catch {
    /* 指标采集失败不影响流转发 */
  }
}

/** Responses 流式错误帧（event + data 两行），与旧实现逐字一致。 */
function responsesErrorFrame() {
  return `event: error\ndata: ${JSON.stringify({
    type: 'error',
    error: { type: 'api_error', message: '上游流式响应中断' },
  })}\n\n`;
}

function parseBlockInfo(block: string): ResponsesBlockInfo {
  let event = '';
  let dataType = '';
  for (const line of block.split('\n')) {
    if (line.startsWith('event:')) event = line.slice(6).trim().toLowerCase();
    else if (line.startsWith('data:')) {
      const raw = line.slice(5).trim();
      if (!raw || raw === '[DONE]') continue;
      try {
        const parsed = JSON.parse(raw) as { type?: unknown };
        if (typeof parsed?.type === 'string') dataType = parsed.type.trim().toLowerCase();
      } catch {
        /* 非 JSON 块保持透传，由脱敏函数处理 */
      }
    }
  }
  const failed =
    event === 'error' ||
    event === 'response.failed' ||
    event === 'response.incomplete' ||
    dataType === 'error' ||
    dataType === 'response.failed' ||
    dataType === 'response.incomplete';
  const completed =
    event === 'response.completed' ||
    event === 'response.done' ||
    dataType === 'response.completed' ||
    dataType === 'response.done';
  return { failed, completed };
}

/** 逐块转发 Responses 原始 SSE：失败事件/提前断流转固定脱敏错误帧，正常块原样转发。 */
async function pumpResponsesPassthrough(
  body: ReadableStream<Uint8Array>,
  res: ResponseWriter,
  ctx: ResponsesPumpContext,
) {
  let sawFrame = false;
  let completed = false;
  for await (const block of readSseRawBlocks(body, { idleMs: ctx.idleMs })) {
    sawFrame = true;
    captureResponsesSseBlock(block, ctx.metrics);
    if (ctx.signal?.aborted || res.destroyed) return;
    const info = parseBlockInfo(block);
    if (info.failed) {
      if (ctx.metrics) ctx.metrics.streamError = true;
      ctx.onAbort();
      await writeWithBackpressure(res, responsesErrorFrame());
      return;
    }
    if (info.completed) completed = true;
    const safe = sanitizeSseErrorBlock(block, ctx.redactValues, ctx.secrets);
    if (!(await writeWithBackpressure(res, safe || `${block}\n\n`))) return;
  }
  if (ctx.signal?.aborted || res.destroyed) return;
  if (!sawFrame || !completed) {
    if (ctx.metrics) ctx.metrics.streamError = true;
    ctx.onAbort();
    await writeWithBackpressure(res, responsesErrorFrame());
  }
}

/**
 * Responses 直通：非流式原样返回 JSON；流式原样转发 SSE，只做错误帧脱敏。
 * 上游忽略 stream=true 直接返回 JSON 时，合成一个 response.completed 帧。
 */
export async function streamResponsesPassthrough(
  response: Response,
  res: ResponseWriter,
  { signal, redactValues = [], secrets = [], metrics = null, idleMs }: StreamResponsesOptions = {},
) {
  if (!isEventStreamResponse(response)) {
    const data = await readUpstreamJson(response, { metrics, secrets, redactValues });
    metrics?.captureResponsesUsage(data?.usage);
    metrics?.captureUpstreamModel(data?.model);
    await writeSyntheticSse(
      res,
      `event: response.completed\ndata: ${JSON.stringify({
        type: 'response.completed',
        response: data,
      })}\n\n`,
    );
    return;
  }

  releaseUpstreamDeadline(response);
  if (!response.body) {
    throw new AiUpstreamError('上游没有返回响应内容', { status: 502, retryable: false });
  }
  beginSseResponse(res);

  try {
    await pumpResponsesPassthrough(response.body, res, {
      signal,
      redactValues,
      secrets,
      metrics,
      idleMs: resolveStreamIdle(idleMs),
      onAbort: () => abortUpstreamResponse(response),
    });
    if (!res.writableEnded && !res.destroyed) res.end();
  } catch {
    if (!signal?.aborted && !res.destroyed) {
      if (metrics) metrics.streamError = true;
      abortUpstreamResponse(response);
      await writeWithBackpressure(res, responsesErrorFrame());
      res.end();
    }
  }
}

export async function sendResponsesNonStreaming(
  response: Response,
  res: ResponseWriter,
  { redactValues = [], secrets = [], metrics = null }: SendResponsesNonStreamingOptions = {},
) {
  const text = await readResponseText(response);
  metrics?.markFirstByte();
  const data = parseUpstreamJsonText(text, { secrets, redactValues });
  metrics?.captureResponsesUsage(data?.usage);
  metrics?.captureUpstreamModel(data?.model);
  res.writeHead(200, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  // 直通原样返回，保留 Responses 的全部字段，避免网关改写带来兼容风险。
  res.end(text);
}
