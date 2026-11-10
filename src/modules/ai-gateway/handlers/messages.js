import { buildAiEndpointUrl, estimateAnthropicTokens } from '../../../shared/ai/protocol/index.js';
import { sendAnthropicError } from '../errors.js';
import { upstreamRedactValues } from '../http.js';
import { captureUpstreamRequestId, createUsageMetrics, reportUsage } from '../protocol/metrics.js';
import { validateAnthropicMessagesBody } from '../protocol/validate.js';
import { requestWithFailover } from '../routing/failover.js';
import { streamAnthropicUpstream, streamOpenAiUpstream } from '../stream/anthropic.js';
import { sendNonStreaming } from '../stream/nonstream.js';

/** 按上游协议选择流式实现；Anthropic 入站始终输出 Anthropic Messages 事件。 */
async function streamMessagesResponse(context) {
  const { response, res, resource, body, signal, redactValues, secrets, metrics, wire } = context;
  if (wire === 'openai') {
    await streamOpenAiUpstream(response, res, {
      model: resource.ai.model,
      inputTokens: estimateAnthropicTokens(body),
      signal,
      redactValues,
      secrets,
      metrics,
    });
    return;
  }
  await streamAnthropicUpstream(response, res, { signal, redactValues, secrets, metrics });
}

/**
 * 处理 POST /cc/<slug>/v1/messages。
 * 客户端始终收到 Anthropic Messages 格式。
 */
export async function handleMessagesRequest({
  res,
  aggregate,
  body,
  clientHeaders = {},
  signal,
  onUpstream,
  onUsage,
}) {
  const validationError = validateAnthropicMessagesBody(body);
  if (validationError) {
    sendAnthropicError(res, 400, validationError);
    return;
  }
  const stream = body.stream === true;
  const metrics = createUsageMetrics({ isStream: stream, requestType: 'messages' });
  const { response, resource, apiKey, endpoint, wire } = await requestWithFailover(aggregate, {
    body,
    stream,
    clientHeaders,
    signal,
    onUpstream,
  });
  captureUpstreamRequestId(response, metrics);
  const redactValues = upstreamRedactValues(
    resource.ai,
    buildAiEndpointUrl(resource.ai.baseUrl, endpoint.path),
  );
  const secrets = apiKey ? [apiKey] : [];

  if (stream) {
    await streamMessagesResponse({
      response,
      res,
      resource,
      body,
      signal,
      redactValues,
      secrets,
      metrics,
      wire,
    });
    reportUsage(onUsage, metrics, { model: resource.ai.model });
    return;
  }

  await sendNonStreaming(response, resource, res, {
    model: resource.ai.model,
    redactValues,
    secrets,
    metrics,
    upstreamWire: wire,
  });
  reportUsage(onUsage, metrics, { model: resource.ai.model });
}
