import { hasMeaningfulUpstreamError } from '../../../shared/ai/protocol/index.js';
import { AiUpstreamError } from '../errors.js';
import { readResponseText, sanitizeUpstreamError } from '../http.js';
import { isNonStreamErrorPayload } from '../internal/error-payload.js';
import { SSE_HEADERS, writeWithBackpressure } from './backpressure.js';

/** 上游是否声明了 SSE；上游忽略 stream=true 返回 JSON 时走合成帧分支。 */
function isEventStreamResponse(response) {
  return String(response.headers.get('content-type') || '')
    .toLowerCase()
    .includes('text/event-stream');
}

/**
 * 上游 HTTP 200 的 JSON 也可能是错误对象，统一按上游错误响应处理；
 * 客户端只看到通用 502，脱敏后的上游详情留给管理端排障。
 */
function upstreamPayloadError(data, secrets = [], redactValues = []) {
  const raw = data?.error?.message ?? data?.error ?? data?.message ?? '上游返回错误';
  return new AiUpstreamError('AI 上游返回错误响应', {
    status: 502,
    retryable: false,
    detail: sanitizeUpstreamError(String(raw), secrets, redactValues),
  });
}

/** 解析非流式上游 JSON 文本；解析失败或 200 错误体都抛出上游错误。 */
function parseUpstreamJsonText(text, { secrets = [], redactValues = [] } = {}) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new AiUpstreamError('上游返回了无法解析的响应', { status: 502, retryable: false });
  }
  if (isNonStreamErrorPayload(data)) throw upstreamPayloadError(data, secrets, redactValues);
  return data;
}

/** 读取并解析非流式上游响应；markFirstByte 对应“收到完整响应体”的时点。 */
async function readUpstreamJson(
  response,
  { metrics = null, secrets = [], redactValues = [] } = {},
) {
  const text = await readResponseText(response);
  metrics?.markFirstByte();
  return parseUpstreamJsonText(text, { secrets, redactValues });
}

/** 上游返回 JSON 但客户端要 SSE 时，合成一段 SSE 输出。 */
async function writeSyntheticSse(res, text) {
  res.writeHead(200, SSE_HEADERS);
  await writeWithBackpressure(res, text);
  res.end();
}

/** 写入 SSE 响应头并尽快 flush，避免代理缓冲住首帧。 */
function beginSseResponse(res) {
  res.writeHead(200, SSE_HEADERS);
  if (typeof res.flushHeaders === 'function') res.flushHeaders();
}

/**
 * OpenAI 流式 chunk 的指标采集与中途错误打标（透传与转换路径共用）。
 * 具名 error 事件帧即使 error 被重建成空对象也按错误计；占位
 * error:null/{code:0} 的正常 chunk 不会被 hasMeaningfulUpstreamError 命中。
 * usage 通常在末帧，部分上游放倒数第二帧：逐帧 last-wins 采集天然覆盖两种。
 */
function markOpenAiChunkMetrics(chunk, eventName, metrics) {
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
  metrics.captureStopReason(chunk?.choices?.[0]?.finish_reason);
}

export {
  beginSseResponse,
  isEventStreamResponse,
  markOpenAiChunkMetrics,
  parseUpstreamJsonText,
  readUpstreamJson,
  writeSyntheticSse,
};
