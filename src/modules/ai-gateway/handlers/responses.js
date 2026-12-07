import { buildAiEndpointUrl, estimateAnthropicTokens } from '../../../shared/ai/protocol/index.js';
import { sendOpenAiError } from '../errors.js';
import { upstreamRedactValues } from '../http.js';
import { captureUpstreamRequestId, createUsageMetrics } from '../protocol/metrics.js';
import { createReportOnce } from '../protocol/report-once.js';
import { normalizeClientModel } from '../routing/candidates.js';
import { requestWithFailover } from '../routing/failover.js';
import { sendResponsesNonStreaming, streamResponsesPassthrough } from '../stream/responses.js';

/** 入站校验：失败时已写出 OpenAI 错误响应，返回 false。 */
function validateResponsesRequest(res, aggregate, body) {
  void aggregate;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    sendOpenAiError(res, 400, '请求体必须是 JSON 对象');
    return false;
  }
  if (body.input == null) {
    sendOpenAiError(res, 400, '请求体必须包含 input 字段');
    return false;
  }
  // Responses 协议要求 model；所有模式都按客户端 model 精确匹配 mappings。
  if (!normalizeClientModel(body.model)) {
    sendOpenAiError(res, 400, 'model 必须是非空字符串', {}, { param: 'model' });
    return false;
  }
  return true;
}

/** 同协议流式/非流式的一次性 usage 上报（中断时按入站估算）。 */
function responsesReport({ res, stream, metrics, body, onUsage, model, upstreamModel }) {
  return createReportOnce({
    res,
    stream,
    metrics,
    estimate: () => estimateAnthropicTokens(body),
    onUsage,
    model,
    upstreamModel,
  });
}

/**
 * 处理 POST /ai/<slug>/v1/responses 与 /v1/responses/compact。
 * 只做同端点直通：没有配置对应端点的模型不会参与本次请求。
 */
export async function handleResponsesRequest({
  res,
  aggregate,
  body,
  clientHeaders = {},
  signal,
  onUpstream,
  onUsage,
  compact = false,
  runtime,
}) {
  if (!validateResponsesRequest(res, aggregate, body)) return;
  const inbound = compact ? 'responses-compact' : 'responses';
  const stream = body.stream === true;
  const metrics = createUsageMetrics({
    isStream: stream,
    requestType: compact ? 'responses_compact' : 'responses',
  });
  const { response, resource, apiKey, endpoint, model, upstreamModel } = await requestWithFailover(
    aggregate,
    {
      body,
      stream,
      clientHeaders,
      signal,
      inbound,
      onUpstream,
      runtime,
    },
  );
  captureUpstreamRequestId(response, metrics);
  const redactValues = upstreamRedactValues(
    resource.ai,
    buildAiEndpointUrl(resource.ai.baseUrl, endpoint.path),
  );
  const secrets = apiKey ? [apiKey] : [];

  const report = responsesReport({ res, stream, metrics, body, onUsage, model, upstreamModel });
  try {
    if (stream) {
      await streamResponsesPassthrough(response, res, {
        signal,
        redactValues,
        secrets,
        metrics,
      });
    } else {
      await sendResponsesNonStreaming(response, res, { redactValues, secrets, metrics });
    }
  } finally {
    report();
  }
}
