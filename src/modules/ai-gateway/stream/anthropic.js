import {
  OpenAiToAnthropicStream,
  anthropicMessageToSse,
  openAiResponseToAnthropic,
  readSseEvents,
  readSseRawBlocks,
  sseEvent,
} from '../../../shared/ai/protocol/index.js';
import { AiUpstreamError } from '../errors.js';
import { captureAnthropicSseBlock } from '../protocol/metrics.js';
import {
  isSseKeepAliveFrame,
  sanitizeOpenAiErrorChunk,
  sanitizeSseErrorBlock,
} from '../sanitize.js';
import { writeWithBackpressure } from './backpressure.js';
import {
  beginSseResponse,
  isEventStreamResponse,
  markOpenAiChunkMetrics,
  readUpstreamJson,
  writeSyntheticSse,
} from './common.js';

/** Anthropic 上游流式错误帧统一用固定文案；写完即结束响应。 */
async function writeAnthropicStreamError(res, message) {
  await writeWithBackpressure(
    res,
    sseEvent('error', { type: 'error', error: { type: 'api_error', message } }),
  );
  res.end();
}

/**
 * 逐块转发 Anthropic 原始 SSE：只对错误块脱敏，正常块保持原始字节形态。
 * 中途 error 帧打标（detail.stream_error，只记布尔不记报文）：sanitize 降级
 * 错误的输出必带 `event: error` 行；正常块的未知行剔除/注释脱敏改写不带。
 */
async function pumpAnthropicRawSse(body, res, { signal, redactValues, secrets, metrics }) {
  try {
    for await (const block of readSseRawBlocks(body)) {
      captureAnthropicSseBlock(block, metrics);
      if (signal?.aborted || res.destroyed) break;
      const safe = sanitizeSseErrorBlock(block, redactValues, secrets);
      if (safe && metrics && /^event:[ \t]*error[ \t]*$/im.test(safe)) {
        metrics.streamError = true;
      }
      const out = safe || `${block}\n\n`;
      if (!(await writeWithBackpressure(res, out))) break;
    }
    if (!res.writableEnded && !res.destroyed) res.end();
  } catch {
    if (signal?.aborted || res.destroyed) return;
    if (!res.writableEnded) {
      await writeAnthropicStreamError(res, '上游流式响应中断');
    }
  }
}

export async function streamAnthropicUpstream(
  response,
  res,
  { signal, redactValues = [], secrets = [], metrics = null } = {},
) {
  if (!isEventStreamResponse(response)) {
    // 上游忽略了 stream=true，返回了普通 JSON：合成 SSE。
    const message = await readUpstreamJson(response, { metrics, secrets, redactValues });
    metrics?.captureAnthropicUsage(message?.usage);
    metrics?.captureUpstreamModel(message?.model);
    metrics?.captureStopReason(message?.stop_reason);
    await writeSyntheticSse(res, anthropicMessageToSse(message));
    return;
  }

  beginSseResponse(res);
  if (!response.body) {
    await writeAnthropicStreamError(res, '上游没有返回响应内容');
    return;
  }
  await pumpAnthropicRawSse(response.body, res, { signal, redactValues, secrets, metrics });
}

/** 处理一帧 OpenAI chunk：返回 false 表示调用方应停止读取。 */
async function handleOpenAiStreamFrame(frame, res, converter, ctx) {
  ctx.metrics?.markFirstByte();
  if (ctx.signal?.aborted || res.destroyed) return false;
  let chunk;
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
  chunk = sanitizeOpenAiErrorChunk(chunk, ctx.redactValues, ctx.secrets, frame.event);
  markOpenAiChunkMetrics(chunk, frame.event, ctx.metrics);
  const out = converter.pushChunk(chunk);
  if (out && !(await writeWithBackpressure(res, out))) return false;
  return !converter.finished;
}

async function pumpOpenAiToAnthropic(body, res, converter, ctx) {
  let sawFrame = false;
  let sawDone = false;
  const stream = readSseEvents(body, {
    withEvent: true,
    onDone: () => {
      sawDone = true;
    },
  });
  for await (const frame of stream) {
    sawFrame = true;
    if (!(await handleOpenAiStreamFrame(frame, res, converter, ctx))) break;
  }
  if (ctx.signal?.aborted || res.destroyed) return;
  if (!sawFrame && !sawDone) {
    // 响应头声明 text/event-stream 但没有任何事件行：典型是代理把 JSON
    // 错误体误标成 SSE，不能静默结束成空成功。
    await writeWithBackpressure(res, converter.error('上游流式响应中断'));
    return;
  }
  await writeWithBackpressure(res, converter.finish());
}

export async function streamOpenAiUpstream(
  response,
  res,
  { model, requestId, inputTokens, signal, redactValues = [], secrets = [], metrics = null } = {},
) {
  if (!isEventStreamResponse(response)) {
    const data = await readUpstreamJson(response, { metrics, secrets, redactValues });
    metrics?.captureOpenAiUsage(data?.usage);
    metrics?.captureUpstreamModel(data?.model);
    metrics?.captureStopReason(data?.choices?.[0]?.finish_reason);
    await writeSyntheticSse(res, anthropicMessageToSse(openAiResponseToAnthropic(data, { model })));
    return;
  }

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
    });
  } catch {
    if (!signal?.aborted && !res.destroyed) {
      await writeWithBackpressure(res, converter.error('上游流式响应中断'));
    }
  } finally {
    if (!res.writableEnded && !res.destroyed) res.end();
  }
}
