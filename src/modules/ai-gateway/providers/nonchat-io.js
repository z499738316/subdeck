import { aiDefaultBillingUnit } from '../../../shared/ai/protocol/index.js';
import { NONCHAT_TIMEOUTS } from '../constants.js';
import { readResponseText } from '../http.js';
import { NONCHAT_ENTRIES } from '../routing/candidates.js';
import { requestNonChatWithFailover } from '../routing/nonchat.js';

export function sendJsonText(res, status, text, contentType = 'application/json; charset=utf-8') {
  res.writeHead(status, {
    'content-type': contentType || 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(text);
}

export function parseJsonObject(text) {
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
 */
export function nonChatCostUnknown(resource, unit, quantity) {
  const pricing = resource?.ai?.pricing;
  if (pricing?.configured) {
    if (pricing.mode === 'per_request') return false;
    if (pricing.mode === 'per_unit') {
      const billingUnit = pricing.unit || aiDefaultBillingUnit(resource?.ai?.modelType || 'chat');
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
  payload,
  units = null,
  estimated = false,
  costUnknown = false,
}) {
  if (typeof onUsage !== 'function') return;
  const upstreamUsage = payload?.usage;
  const rawInputTokens = Number(upstreamUsage?.prompt_tokens ?? upstreamUsage?.input_tokens);
  const inputTokens =
    Number.isFinite(rawInputTokens) && rawInputTokens > 0 ? Math.floor(rawInputTokens) : 0;
  const unitDetail = {
    ...(units && typeof units === 'object' ? units : {}),
    requests: 1,
  };
  // 非对话 token 类型（embedding/rerank/moderation）的 prompt_tokens 也进入单位用量。
  if (inputTokens > 0 && !(Number(unitDetail.tokens) > 0)) {
    unitDetail.tokens = inputTokens;
  }
  const detail = { request_type: requestType, units: unitDetail };
  if (estimated) detail.usage_estimated = true;
  if (costUnknown) detail.cost_unknown = true;
  try {
    onUsage({
      model,
      upstreamModel:
        typeof payload?.model === 'string'
          ? payload.model.slice(0, 120)
          : String(resource?.ai?.model || '').slice(0, 120),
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

export function upstreamJsonContentType(response) {
  return String(response.headers.get('content-type') || 'application/json; charset=utf-8');
}

/** 把上游二进制响应流式转发；沿用 32MB（TTS）或 512MB（视频内容）上限。 */
export async function streamUpstreamBinary(
  response,
  res,
  { maxBytes, fallbackContentType = 'application/octet-stream' } = {},
) {
  const headers = { 'cache-control': 'no-store' };
  const contentType = response.headers.get('content-type');
  headers['content-type'] = contentType || fallbackContentType;
  const contentLength = response.headers.get('content-length');
  if (contentLength) headers['content-length'] = contentLength;
  res.writeHead(response.status || 200, headers);

  let total = 0;
  const cancel = () => {
    try {
      response.body?.cancel?.().catch(() => {});
    } catch {
      /* 已结束 */
    }
  };
  res.once('close', cancel);
  try {
    for await (const chunk of response.body) {
      const buffer = Buffer.from(chunk);
      total += buffer.length;
      if (total > maxBytes) {
        cancel();
        res.destroy();
        return;
      }
      if (!res.write(buffer)) {
        await new Promise((resolve) => res.once('drain', resolve));
      }
    }
    res.end();
  } catch {
    cancel();
    if (!res.writableEnded) res.destroy();
  }
}

export async function readJsonUpstream(response) {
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
}) {
  const { response, resource } = await requestNonChatWithFailover(aggregate, {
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
  });
  const { text, payload } = await readJsonUpstream(response);
  const promptTokens = Math.max(0, Number(payload?.usage?.prompt_tokens) || 0);
  reportNonChatUsage({
    onUsage,
    requestType: 'embeddings',
    resource,
    model: body?.model,
    payload,
    units: promptTokens > 0 ? { tokens: promptTokens } : null,
    estimated: promptTokens <= 0,
    costUnknown: nonChatCostUnknown(resource, 'tokens', promptTokens),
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
}) {
  const { response, resource } = await requestNonChatWithFailover(aggregate, {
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
  });
  const { text, payload } = await readJsonUpstream(response);
  const promptTokens = Math.max(0, Number(payload?.usage?.prompt_tokens) || 0);
  reportNonChatUsage({
    onUsage,
    requestType: 'rerank',
    resource,
    model: body?.model,
    payload,
    units: promptTokens > 0 ? { tokens: promptTokens } : null,
    estimated: promptTokens <= 0,
    costUnknown: nonChatCostUnknown(resource, 'tokens', promptTokens),
  });
  sendJsonText(res, response.status, text, upstreamJsonContentType(response));
}
