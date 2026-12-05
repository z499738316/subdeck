import { aiBillingScopeForRow, aiEffectivePricingForRow } from '../../../shared/ai/models.js';
import { NONCHAT_TIMEOUTS } from '../constants.js';
import { readResponseText } from '../http.js';
import { NONCHAT_ENTRIES } from '../routing/candidates.js';
import { requestNonChatWithFailover } from '../routing/nonchat.js';
import { writeWithBackpressure } from '../stream/backpressure.js';

export function sendJsonText(res, status, text, contentType = 'application/json; charset=utf-8') {
  res.writeHead(status, {
    'content-type': contentType || 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(text);
}

function parseJsonObject(text) {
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
export function nonChatCostUnknown(resource, unit, quantity, row = null) {
  if (!row) return !(Number(quantity) > 0);
  const pricing = aiEffectivePricingForRow(resource?.ai, row);
  if (pricing.configured) {
    if (pricing.mode === 'per_request') return false;
    if (pricing.mode === 'per_unit') {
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
  // 上游响应体回显的模型名只进 detail，不覆盖 upstream_model 的「实际发送名」语义。
  const sentModel = String(upstreamModel || resource?.ai?.model || '').slice(0, 120);
  const responseModel =
    typeof payload?.model === 'string' ? payload.model.trim().slice(0, 120) : '';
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

export function upstreamJsonContentType(response) {
  const type = String(response.headers.get('content-type') || '');
  if (!type) return 'application/json; charset=utf-8';
  if (/^application\/json\b/i.test(type)) return 'application/json; charset=utf-8';
  return type;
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
      if (res.destroyed || res.writableEnded) {
        cancel();
        return;
      }
      const buffer = Buffer.from(chunk);
      total += buffer.length;
      if (total > maxBytes) {
        cancel();
        res.destroy();
        return;
      }
      // 背压等待 drain 或 close：客户端断开时 close 立即收尾，不能只等 drain。
      if (!(await writeWithBackpressure(res, buffer))) {
        cancel();
        if (!res.destroyed) res.destroy();
        return;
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
  runtime,
}) {
  const { response, resource, model, upstreamModel, row } = await requestNonChatWithFailover(
    aggregate,
    {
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
    },
  );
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
}) {
  const { response, resource, model, upstreamModel, row } = await requestNonChatWithFailover(
    aggregate,
    {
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
    },
  );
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
