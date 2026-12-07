import {
  buildAiEndpointUrl,
  estimateAnthropicTokens,
  openAiToAnthropicRequest,
} from '../../../shared/ai/protocol/index.js';
import { sendOpenAiError } from '../errors.js';
import { upstreamRedactValues } from '../http.js';
import { captureUpstreamRequestId, createUsageMetrics } from '../protocol/metrics.js';
import { createReportOnce } from '../protocol/report-once.js';
import { normalizeClientModel } from '../routing/candidates.js';
import { requestWithFailover } from '../routing/failover.js';
import { sendOpenAiNonStreaming } from '../stream/nonstream.js';
import { streamAnthropicToOpenAi, streamOpenAiPassthrough } from '../stream/openai.js';

/** 入站校验：失败时已写出 OpenAI 错误响应，返回 false。 */
function validateChatRequest(res, aggregate, body) {
  void aggregate;
  if (!body || typeof body !== 'object' || !Array.isArray(body.messages) || !body.messages.length) {
    sendOpenAiError(res, 400, '请求体必须包含非空的 messages 数组');
    return false;
  }
  // Chat Completions 协议要求 model；所有模式都按客户端 model 精确匹配 mappings。
  if (!normalizeClientModel(body.model)) {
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

function chatReport({ res, stream, metrics, body, onUsage, model, upstreamModel }) {
  return createReportOnce({
    res,
    stream,
    metrics,
    estimate: () => estimateAnthropicTokens(openAiToAnthropicRequest(body)),
    onUsage,
    model,
    upstreamModel,
  });
}

/** 上游已就绪：流式/非流式回写客户端，日志用逻辑模型名 + 实际发送的上游名。 */
async function forwardChatUpstream(context) {
  const { res, aggregate, body, clientHeaders, signal, onUpstream, onUsage, runtime } = context;
  const stream = body.stream === true;
  const requestedModel = typeof body.model === 'string' ? body.model : '';
  // request_type 用 'chat_completions' 标识 OpenAI 入站（路径尾段 completions 单独看有歧义）。
  const metrics = createUsageMetrics({ isStream: stream, requestType: 'chat_completions' });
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
    inbound: 'openai',
    onUpstream,
    runtime,
  });
  captureUpstreamRequestId(response, metrics);
  const ai = resource.ai;
  // 客户端可见名是命中条目的对外名（映射）；上游已按命中行 model 发送。
  const model = hitModel || requestedModel;
  const redactValues = upstreamRedactValues(ai, buildAiEndpointUrl(ai.baseUrl, endpoint.path));
  const secrets = apiKey ? [apiKey] : [];
  const includeUsage = body.stream_options?.include_usage === true;

  const report = chatReport({ res, stream, metrics, body, onUsage, model, upstreamModel });
  try {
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
    } else {
      await sendOpenAiNonStreaming(response, resource, res, {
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
 * 处理 POST /ai/<slug>/v1/chat/completions。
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
  runtime,
}) {
  if (!validateChatRequest(res, aggregate, body)) return;
  await forwardChatUpstream({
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
