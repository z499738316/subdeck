import { buildAiEndpointUrl, estimateAnthropicTokens } from '../../../shared/ai/protocol/index.js';
import { sendAnthropicError } from '../errors.js';
import { upstreamRedactValues } from '../http.js';
import { captureUpstreamRequestId, createUsageMetrics } from '../protocol/metrics.js';
import { createReportOnce } from '../protocol/report-once.js';
import { validateAnthropicMessagesBody } from '../protocol/validate.js';
import { requestWithFailover } from '../routing/failover.js';
import { streamAnthropicUpstream, streamOpenAiUpstream } from '../stream/anthropic.js';
import { sendNonStreaming } from '../stream/nonstream.js';

/** 按上游协议选择流式实现；Anthropic 入站始终输出 Anthropic Messages 事件。 */
async function streamMessagesResponse(context) {
  const { response, res, model, body, signal, redactValues, secrets, metrics, wire } = context;
  if (wire === 'openai') {
    await streamOpenAiUpstream(response, res, {
      model,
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

function messagesReport({ res, stream, metrics, body, onUsage, model, upstreamModel }) {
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

/** 上游已就绪：按协议转换/直通并把客户端可见模型名回填为命中条目的逻辑名。 */
async function forwardMessagesUpstream(context) {
  const { res, aggregate, body, clientHeaders, signal, onUpstream, onUsage, runtime } = context;
  const stream = body.stream === true;
  const metrics = createUsageMetrics({ isStream: stream, requestType: 'messages' });
  const {
    response,
    resource,
    apiKey,
    endpoint,
    wire,
    model: hitModel,
    upstreamModel,
  } = await requestWithFailover(aggregate, {
    body,
    stream,
    clientHeaders,
    signal,
    onUpstream,
    runtime,
  });
  captureUpstreamRequestId(response, metrics);
  const redactValues = upstreamRedactValues(
    resource.ai,
    buildAiEndpointUrl(resource.ai.baseUrl, endpoint.path),
  );
  const secrets = apiKey ? [apiKey] : [];
  // 客户端可见名是命中条目的对外名（映射）；上游已按命中行 model 发送。
  const model = hitModel || resource.ai.model;

  const report = messagesReport({ res, stream, metrics, body, onUsage, model, upstreamModel });
  try {
    if (stream) {
      await streamMessagesResponse({
        response,
        res,
        model,
        body,
        signal,
        redactValues,
        secrets,
        metrics,
        wire,
      });
    } else {
      await sendNonStreaming(response, resource, res, {
        model,
        redactValues,
        secrets,
        metrics,
        upstreamWire: wire,
      });
    }
  } finally {
    report();
  }
}

/**
 * 处理 POST /ai/<slug>/v1/messages。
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
  runtime,
}) {
  const validationError = validateAnthropicMessagesBody(body);
  if (validationError) {
    sendAnthropicError(res, 400, validationError);
    return;
  }
  await forwardMessagesUpstream({
    res,
    aggregate,
    body,
    clientHeaders,
    signal,
    onUpstream,
    onUsage,
    runtime,
  });
}
