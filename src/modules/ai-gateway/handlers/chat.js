import {
  buildAiEndpointUrl,
  estimateAnthropicTokens,
  openAiToAnthropicRequest,
} from '../../../shared/ai/protocol/index.js';
import { sendOpenAiError } from '../errors.js';
import { upstreamRedactValues } from '../http.js';
import { captureUpstreamRequestId, createUsageMetrics, reportUsage } from '../protocol/metrics.js';
import { isNormalStrategy, normalizeClientModel } from '../routing/candidates.js';
import { requestWithFailover } from '../routing/failover.js';
import { sendOpenAiNonStreaming } from '../stream/nonstream.js';
import { streamAnthropicToOpenAi, streamOpenAiPassthrough } from '../stream/openai.js';

/** 入站校验：失败时已写出 OpenAI 错误响应，返回 false。 */
function validateChatRequest(res, aggregate, body) {
  if (!body || typeof body !== 'object' || !Array.isArray(body.messages) || !body.messages.length) {
    sendOpenAiError(res, 400, '请求体必须包含非空的 messages 数组');
    return false;
  }
  // 常规策略必须靠客户端 model 选上游；first / weighted 仍忽略客户端 model。
  if (isNormalStrategy(aggregate) && !normalizeClientModel(body.model)) {
    sendOpenAiError(res, 400, 'model 必须是非空字符串', {}, { param: 'model' });
    return false;
  }
  return true;
}

/** 按上游协议选择流式实现；OpenAI 入站始终输出 Chat Completions chunk。 */
async function streamChatResponse(context) {
  const { response, res, body, model, includeUsage, signal, redactValues, secrets, metrics } =
    context;
  if (context.wire === 'openai') {
    await streamOpenAiPassthrough(response, res, {
      signal,
      redactValues,
      secrets,
      includeUsage,
      metrics,
    });
    return;
  }
  await streamAnthropicToOpenAi(response, res, {
    model,
    inputTokens: estimateAnthropicTokens(openAiToAnthropicRequest(body)),
    includeUsage,
    signal,
    redactValues,
    secrets,
    metrics,
  });
}

/**
 * 处理 POST /cc/<slug>/v1/chat/completions。
 * 客户端始终收到 OpenAI Chat Completions 格式；上游可以是两种协议。
 */
export async function handleChatCompletionsRequest({
  res,
  aggregate,
  body,
  clientHeaders = {},
  signal,
  onUpstream,
  onUsage,
}) {
  if (!validateChatRequest(res, aggregate, body)) return;
  const stream = body.stream === true;
  const requestedModel = typeof body.model === 'string' ? body.model : '';
  // request_type 用 'chat_completions' 标识 OpenAI 入站（路径尾段 completions 单独看有歧义）。
  const metrics = createUsageMetrics({ isStream: stream, requestType: 'chat_completions' });
  const { response, resource, apiKey, endpoint, wire } = await requestWithFailover(aggregate, {
    body,
    stream,
    clientHeaders,
    signal,
    inbound: 'openai',
    onUpstream,
  });
  captureUpstreamRequestId(response, metrics);
  const ai = resource.ai;
  const model = ai.model || requestedModel;
  const redactValues = upstreamRedactValues(ai, buildAiEndpointUrl(ai.baseUrl, endpoint.path));
  const secrets = apiKey ? [apiKey] : [];
  const includeUsage = body.stream_options?.include_usage === true;

  if (stream) {
    await streamChatResponse({
      response,
      res,
      body,
      model,
      includeUsage,
      signal,
      redactValues,
      secrets,
      metrics,
      wire,
    });
    reportUsage(onUsage, metrics, { model });
    return;
  }

  await sendOpenAiNonStreaming(response, resource, res, {
    model,
    redactValues,
    secrets,
    metrics,
    upstreamWire: wire,
  });
  reportUsage(onUsage, metrics, { model });
}
