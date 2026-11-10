import { readSseRawBlocks } from '../../../shared/ai/protocol/index.js';
import { AiUpstreamError } from '../errors.js';
import { readResponseText } from '../http.js';
import { sanitizeSseErrorBlock } from '../sanitize.js';
import { writeWithBackpressure } from './backpressure.js';
import {
  beginSseResponse,
  isEventStreamResponse,
  parseUpstreamJsonText,
  readUpstreamJson,
  writeSyntheticSse,
} from './common.js';

/** 从 Responses SSE 的 response.completed 帧采集 usage。 */
export function captureResponsesSseBlock(block, metrics) {
  if (!metrics) return;
  metrics.markFirstByte();
  if (!block.includes('"usage"') && !block.includes('response.completed')) return;
  const dataLine = block.split('\n').find((line) => line.startsWith('data:'));
  if (!dataLine) return;
  try {
    const event = JSON.parse(dataLine.slice(5).trim());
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

/** 逐块转发 Responses 原始 SSE：只对错误块脱敏，正常块保持原始字节形态。 */
async function pumpResponsesPassthrough(body, res, ctx) {
  let sawFrame = false;
  for await (const block of readSseRawBlocks(body)) {
    sawFrame = true;
    captureResponsesSseBlock(block, ctx.metrics);
    if (ctx.signal?.aborted || res.destroyed) break;
    const safe = sanitizeSseErrorBlock(block, ctx.redactValues, ctx.secrets);
    if (!(await writeWithBackpressure(res, safe || `${block}\n\n`))) break;
  }
  if (!sawFrame && !res.destroyed) {
    await writeWithBackpressure(res, responsesErrorFrame());
  }
}

/**
 * Responses 直通：非流式原样返回 JSON；流式原样转发 SSE，只做错误帧脱敏。
 * 上游忽略 stream=true 直接返回 JSON 时，合成一个 response.completed 帧。
 */
export async function streamResponsesPassthrough(
  response,
  res,
  { signal, redactValues = [], secrets = [], metrics = null } = {},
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
    });
    if (!res.writableEnded && !res.destroyed) res.end();
  } catch {
    if (!signal?.aborted && !res.destroyed) {
      await writeWithBackpressure(res, responsesErrorFrame());
      res.end();
    }
  }
}

export async function sendResponsesNonStreaming(
  response,
  res,
  { redactValues = [], secrets = [], metrics = null } = {},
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
