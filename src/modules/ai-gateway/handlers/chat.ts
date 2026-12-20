import {
  buildAiEndpointUrl,
  estimateAnthropicTokens,
  openAiToAnthropicRequest,
} from '../../../shared/ai/protocol/index.js';
import type { AiEndpointConfig, AiModelResource, AiOpenAiRequest } from '../../../types/ai.js';
import { STREAM_IDLE_TIMEOUT_MS } from '../constants.js';
import { sendOpenAiError } from '../errors.js';
import { runtimeTimeout, upstreamRedactValues } from '../http.js';
import { captureUpstreamRequestId, createUsageMetrics } from '../protocol/metrics.js';
import { createReportOnce } from '../protocol/report-once.js';
import { normalizeClientModel } from '../routing/candidates.js';
import { requestWithFailover } from '../routing/failover.js';
import { sendOpenAiNonStreaming } from '../stream/nonstream.js';
import { streamAnthropicToOpenAi, streamOpenAiPassthrough } from '../stream/openai.js';

/** 响应写出 seam：Node http.ServerResponse 与测试注入对象都满足的网关子集。 */
interface HandlerResponse {
  headersSent: boolean;
  writableEnded: boolean;
  writeHead(statusCode: number, headers: Record<string, string>): unknown;
  end(chunk?: unknown): unknown;
}

/** OpenAI Chat Completions 入站体：只声明本文件读取/转发的字段。 */
interface ChatRequestBody extends AiOpenAiRequest {
  stream_options?: { include_usage?: unknown } | null;
}

type UsageMetrics = ReturnType<typeof createUsageMetrics>;

interface ChatHandlerOptions {
  res: HandlerResponse;
  aggregate: unknown;
  body?: ChatRequestBody | null;
  clientHeaders?: Record<string, string | string[] | undefined>;
  signal?: AbortSignal;
  onUpstream?: unknown;
  onUsage?: unknown;
  runtime?: unknown;
}

interface ChatForwardContext {
  res: HandlerResponse;
  aggregate: unknown;
  body: ChatRequestBody;
  clientHeaders: Record<string, string | string[] | undefined>;
  signal?: AbortSignal;
  onUpstream?: unknown;
  onUsage?: unknown;
  runtime?: unknown;
}

interface ChatStreamContext {
  response: Response;
  res: HandlerResponse;
  body: ChatRequestBody;
  model: string;
  includeUsage: boolean;
  signal?: AbortSignal;
  redactValues: string[];
  secrets: string[];
  metrics: UsageMetrics;
  wire: unknown;
  idleMs: number;
}

interface ChatReportOptions {
  res: HandlerResponse;
  stream: boolean;
  metrics: UsageMetrics;
  body: ChatRequestBody;
  onUsage?: unknown;
  model: string;
  upstreamModel?: unknown;
}

/** 失败转移成功结果视图：字段来自 routing/failover.js 的成功返回。 */
interface FailoverOutcome {
  response: Response;
  resource: { ai: AiModelResource };
  apiKey?: string | null;
  endpoint: AiEndpointConfig;
  wire: unknown;
  model: string;
  upstreamModel: unknown;
}

interface FailoverOptions {
  body: ChatRequestBody;
  stream: boolean;
  clientHeaders?: Record<string, string | string[] | undefined>;
  signal?: AbortSignal;
  inbound?: string;
  onUpstream?: unknown;
  runtime?: unknown;
}

interface StreamPassthroughOptions {
  model?: string;
  signal?: AbortSignal;
  redactValues?: string[];
  secrets?: string[];
  includeUsage?: boolean;
  metrics?: UsageMetrics | null;
  idleMs?: number;
}

interface StreamAnthropicToOpenAiOptions extends StreamPassthroughOptions {
  model?: string;
  inputTokens?: number;
}

interface SendOpenAiNonStreamingOptions {
  model?: string;
  redactValues?: string[];
  secrets?: string[];
  metrics?: UsageMetrics | null;
  upstreamWire?: unknown;
}

/*
 * routing/stream 的 10c JS seam：checkJs:false 把默认值形参推断为 never[]/null，
 * 运行期接受实际值；这里只收窄调用面，不改变实现。
 */
type RequestWithFailoverSeam = (
  aggregate: unknown,
  options?: FailoverOptions,
) => Promise<FailoverOutcome | void>;
type StreamPassthroughSeam = (
  response: unknown,
  res: unknown,
  options?: StreamPassthroughOptions,
) => Promise<void>;
type StreamAnthropicToOpenAiSeam = (
  response: unknown,
  res: unknown,
  options?: StreamAnthropicToOpenAiOptions,
) => Promise<void>;
type SendOpenAiNonStreamingSeam = (
  response: unknown,
  resource: unknown,
  res: unknown,
  options?: SendOpenAiNonStreamingOptions,
) => Promise<void>;

const requestWithFailoverSeam = requestWithFailover as RequestWithFailoverSeam;
const streamOpenAiPassthroughSeam = streamOpenAiPassthrough as StreamPassthroughSeam;
const streamAnthropicToOpenAiSeam = streamAnthropicToOpenAi as StreamAnthropicToOpenAiSeam;
const sendOpenAiNonStreamingSeam = sendOpenAiNonStreaming as SendOpenAiNonStreamingSeam;

/** 入站校验：失败时已写出 OpenAI 错误响应，返回 false。 */
function validateChatRequest(
  res: HandlerResponse,
  aggregate: unknown,
  body: ChatRequestBody | null | undefined,
): body is ChatRequestBody {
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
async function streamChatResponse(context: ChatStreamContext) {
  const {
    response,
    res,
    body,
    model,
    includeUsage,
    signal,
    redactValues,
    secrets,
    metrics,
    idleMs,
  } = context;
  if (context.wire === 'openai') {
    await streamOpenAiPassthroughSeam(response, res, {
      model,
      signal,
      redactValues,
      secrets,
      includeUsage,
      metrics,
      idleMs,
    });
    return;
  }
  await streamAnthropicToOpenAiSeam(response, res, {
    model,
    inputTokens: estimateAnthropicTokens(openAiToAnthropicRequest(body, undefined)),
    includeUsage,
    signal,
    redactValues,
    secrets,
    metrics,
    idleMs,
  });
}

function chatReport({
  res,
  stream,
  metrics,
  body,
  onUsage,
  model,
  upstreamModel,
}: ChatReportOptions) {
  return createReportOnce({
    res,
    stream,
    metrics,
    estimate: () => estimateAnthropicTokens(openAiToAnthropicRequest(body, undefined)),
    onUsage,
    model,
    upstreamModel,
  });
}

/** 上游已就绪：流式/非流式回写客户端，日志用逻辑模型名 + 实际发送的上游名。 */
async function forwardChatUpstream(context: ChatForwardContext) {
  const { res, aggregate, body, clientHeaders, signal, onUpstream, onUsage, runtime } = context;
  const stream = body.stream === true;
  const requestedModel = typeof body.model === 'string' ? body.model : '';
  // request_type 用 'chat_completions' 标识 OpenAI 入站（路径尾段 completions 单独看有歧义）。
  const metrics = createUsageMetrics({ isStream: stream, requestType: 'chat_completions' });
  const outcome = await requestWithFailoverSeam(aggregate, {
    body,
    stream,
    clientHeaders,
    signal,
    inbound: 'openai',
    onUpstream,
    runtime,
  });
  // routing/failover.js 的契约是「返回结果对象或抛错」；该守卫只收窄 void 分支（不可达）。
  if (!outcome) throw new TypeError('对话上游未返回结果');
  const { response, resource, apiKey, endpoint, wire, model: hitModel, upstreamModel } = outcome;
  captureUpstreamRequestId(response, metrics);
  const ai = resource.ai;
  // 客户端可见名是命中条目的对外名（映射）；上游已按命中行 model 发送。
  const model = hitModel || requestedModel;
  const redactValues = upstreamRedactValues(ai, buildAiEndpointUrl(ai.baseUrl, endpoint.path));
  const secrets: string[] = apiKey ? [apiKey] : [];
  const includeUsage = body.stream_options?.include_usage === true;

  const report = chatReport({ res, stream, metrics, body, onUsage, model, upstreamModel });
  let failed = false;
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
        idleMs: runtimeTimeout(runtime, 'streamIdle', STREAM_IDLE_TIMEOUT_MS),
      });
    } else {
      await sendOpenAiNonStreamingSeam(response, resource, res, {
        model,
        redactValues,
        secrets,
        metrics,
        upstreamWire: wire,
      });
    }
  } catch (err) {
    failed = true;
    throw err;
  } finally {
    if (!failed) report();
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
}: ChatHandlerOptions) {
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
