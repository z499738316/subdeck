import { buildAiEndpointUrl, estimateAnthropicTokens } from '../../../shared/ai/protocol/index.js';
import type { AiAnthropicRequest, AiEndpointConfig } from '../../../types/ai.js';
import { STREAM_IDLE_TIMEOUT_MS } from '../constants.js';
import { sendAnthropicError } from '../errors.js';
import { runtimeTimeout, upstreamRedactValues } from '../http.js';
import { captureUpstreamRequestId, createUsageMetrics } from '../protocol/metrics.js';
import { createReportOnce } from '../protocol/report-once.js';
import { validateAnthropicMessagesBody } from '../protocol/validate.js';
import { requestWithFailover } from '../routing/failover.js';
import { streamAnthropicUpstream, streamOpenAiUpstream } from '../stream/anthropic.js';
import { sendNonStreaming } from '../stream/nonstream.js';

/** 响应写出 seam：Node http.ServerResponse 与测试注入对象都满足的网关子集。 */
interface HandlerResponse {
  headersSent: boolean;
  writableEnded: boolean;
  writeHead(statusCode: number, headers: Record<string, string>): unknown;
  end(chunk?: unknown): unknown;
}

type UsageMetrics = ReturnType<typeof createUsageMetrics>;

interface MessagesHandlerOptions {
  res: HandlerResponse;
  aggregate: unknown;
  body: AiAnthropicRequest;
  clientHeaders?: Record<string, string | string[] | undefined>;
  signal?: AbortSignal;
  onUpstream?: unknown;
  onUsage?: unknown;
  runtime?: unknown;
}

interface MessagesForwardContext {
  res: HandlerResponse;
  aggregate: unknown;
  body: AiAnthropicRequest;
  clientHeaders: Record<string, string | string[] | undefined>;
  signal?: AbortSignal;
  onUpstream?: unknown;
  onUsage?: unknown;
  runtime?: unknown;
}

interface MessagesStreamContext {
  response: Response;
  res: HandlerResponse;
  model: string | undefined;
  body: AiAnthropicRequest;
  signal?: AbortSignal;
  redactValues: string[];
  secrets: string[];
  metrics: UsageMetrics;
  wire: unknown;
  idleMs: number;
}

interface MessagesReportOptions {
  res: HandlerResponse;
  stream: boolean;
  metrics: UsageMetrics;
  body: AiAnthropicRequest;
  onUsage?: unknown;
  model?: string;
  upstreamModel?: unknown;
}

/** 失败转移成功结果视图：字段来自 routing/failover.js 的成功返回。 */
interface FailoverOutcome {
  response: Response;
  resource: { ai: { model?: string; baseUrl?: unknown } };
  apiKey?: string | null;
  endpoint: AiEndpointConfig;
  wire: unknown;
  model: string;
  upstreamModel: unknown;
}

interface FailoverOptions {
  body: AiAnthropicRequest;
  stream: boolean;
  clientHeaders?: Record<string, string | string[] | undefined>;
  signal?: AbortSignal;
  onUpstream?: unknown;
  runtime?: unknown;
}

interface StreamAnthropicOptions {
  model?: string;
  signal?: AbortSignal;
  redactValues?: string[];
  secrets?: string[];
  metrics?: UsageMetrics | null;
  idleMs?: number;
}

interface StreamOpenAiUpstreamOptions extends StreamAnthropicOptions {
  model?: string;
  inputTokens?: number;
}

interface SendNonStreamingOptions {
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
type StreamOpenAiUpstreamSeam = (
  response: unknown,
  res: unknown,
  options?: StreamOpenAiUpstreamOptions,
) => Promise<void>;
type StreamAnthropicUpstreamSeam = (
  response: unknown,
  res: unknown,
  options?: StreamAnthropicOptions,
) => Promise<void>;
type SendNonStreamingSeam = (
  response: unknown,
  resource: unknown,
  res: unknown,
  options?: SendNonStreamingOptions,
) => Promise<void>;

const requestWithFailoverSeam = requestWithFailover as RequestWithFailoverSeam;
const streamOpenAiUpstreamSeam = streamOpenAiUpstream as StreamOpenAiUpstreamSeam;
const streamAnthropicUpstreamSeam = streamAnthropicUpstream as StreamAnthropicUpstreamSeam;
const sendNonStreamingSeam = sendNonStreaming as SendNonStreamingSeam;

/** 按上游协议选择流式实现；Anthropic 入站始终输出 Anthropic Messages 事件。 */
async function streamMessagesResponse(context: MessagesStreamContext) {
  const { response, res, model, body, signal, redactValues, secrets, metrics, wire, idleMs } =
    context;
  if (wire === 'openai') {
    await streamOpenAiUpstreamSeam(response, res, {
      model,
      inputTokens: estimateAnthropicTokens(body),
      signal,
      redactValues,
      secrets,
      metrics,
      idleMs,
    });
    return;
  }
  await streamAnthropicUpstreamSeam(response, res, {
    model,
    signal,
    redactValues,
    secrets,
    metrics,
    idleMs,
  });
}

function messagesReport({
  res,
  stream,
  metrics,
  body,
  onUsage,
  model,
  upstreamModel,
}: MessagesReportOptions) {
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
async function forwardMessagesUpstream(context: MessagesForwardContext) {
  const { res, aggregate, body, clientHeaders, signal, onUpstream, onUsage, runtime } = context;
  const stream = body.stream === true;
  const requestedModel = typeof body.model === 'string' ? body.model : '';
  const metrics = createUsageMetrics({ isStream: stream, requestType: 'messages' });
  const outcome = await requestWithFailoverSeam(aggregate, {
    body,
    stream,
    clientHeaders,
    signal,
    onUpstream,
    runtime,
  });
  // routing/failover.js 的契约是「返回结果对象或抛错」；该守卫只收窄 void 分支（不可达）。
  if (!outcome) throw new TypeError('对话上游未返回结果');
  const { response, resource, apiKey, endpoint, wire, model: hitModel, upstreamModel } = outcome;
  captureUpstreamRequestId(response, metrics);
  const redactValues = upstreamRedactValues(
    resource.ai,
    buildAiEndpointUrl(resource.ai.baseUrl, endpoint.path),
  );
  const secrets: string[] = apiKey ? [apiKey] : [];
  // 客户端可见名是命中条目的对外名（映射）；上游已按命中行 model 发送。
  // 兜底口径 = 客户端请求名（非字符串/缺失按空串），与 chat 侧逐字一致。
  const model = hitModel || requestedModel;

  const report = messagesReport({ res, stream, metrics, body, onUsage, model, upstreamModel });
  let failed = false;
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
        idleMs: runtimeTimeout(runtime, 'streamIdle', STREAM_IDLE_TIMEOUT_MS),
      });
    } else {
      await sendNonStreamingSeam(response, resource, res, {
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
}: MessagesHandlerOptions) {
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
