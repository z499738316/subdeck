import { buildAiEndpointUrl, estimateAnthropicTokens } from '../../../shared/ai/protocol/index.js';
import type { AiEndpointConfig, AiModelResource } from '../../../types/ai.js';
import { STREAM_IDLE_TIMEOUT_MS } from '../constants.js';
import { sendOpenAiError } from '../errors.js';
import { runtimeTimeout, upstreamRedactValues } from '../http.js';
import { captureUpstreamRequestId, createUsageMetrics } from '../protocol/metrics.js';
import { createReportOnce } from '../protocol/report-once.js';
import { normalizeClientModel } from '../routing/candidates.js';
import { requestWithFailover } from '../routing/failover.js';
import { sendResponsesNonStreaming, streamResponsesPassthrough } from '../stream/responses.js';

/** 响应写出 seam：Node http.ServerResponse 与测试注入对象都满足的网关子集。 */
interface HandlerResponse {
  headersSent: boolean;
  writableEnded: boolean;
  writeHead(statusCode: number, headers: Record<string, string>): unknown;
  end(chunk?: unknown): unknown;
}

/** OpenAI Responses 入站体：只声明本文件读取/转发的字段。 */
interface ResponsesRequestBody {
  model?: unknown;
  input?: unknown;
  stream?: unknown;
}

type UsageMetrics = ReturnType<typeof createUsageMetrics>;

interface ResponsesHandlerOptions {
  res: HandlerResponse;
  aggregate: unknown;
  body?: ResponsesRequestBody | null;
  clientHeaders?: Record<string, string | string[] | undefined>;
  signal?: AbortSignal;
  onUpstream?: unknown;
  onUsage?: unknown;
  compact?: boolean;
  runtime?: unknown;
}

interface ResponsesReportOptions {
  res: HandlerResponse;
  stream: boolean;
  metrics: UsageMetrics;
  body: ResponsesRequestBody;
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
  model: string;
  upstreamModel: unknown;
}

interface FailoverOptions {
  body: ResponsesRequestBody;
  stream: boolean;
  clientHeaders?: Record<string, string | string[] | undefined>;
  signal?: AbortSignal;
  inbound?: string;
  onUpstream?: unknown;
  runtime?: unknown;
}

interface StreamResponsesOptions {
  model?: string;
  signal?: AbortSignal;
  redactValues?: string[];
  secrets?: string[];
  metrics?: UsageMetrics | null;
  idleMs?: number;
}

interface SendResponsesNonStreamingOptions {
  model?: string;
  redactValues?: string[];
  secrets?: string[];
  metrics?: UsageMetrics | null;
}

/*
 * routing/stream 的 10c JS seam：checkJs:false 把默认值形参推断为 never[]/null，
 * 运行期接受实际值；这里只收窄调用面，不改变实现。
 */
type RequestWithFailoverSeam = (
  aggregate: unknown,
  options?: FailoverOptions,
) => Promise<FailoverOutcome | void>;
type StreamResponsesPassthroughSeam = (
  response: unknown,
  res: unknown,
  options?: StreamResponsesOptions,
) => Promise<void>;
type SendResponsesNonStreamingSeam = (
  response: unknown,
  res: unknown,
  options?: SendResponsesNonStreamingOptions,
) => Promise<void>;

const requestWithFailoverSeam = requestWithFailover as RequestWithFailoverSeam;
const streamResponsesPassthroughSeam = streamResponsesPassthrough as StreamResponsesPassthroughSeam;
const sendResponsesNonStreamingSeam = sendResponsesNonStreaming as SendResponsesNonStreamingSeam;

/** 入站校验：失败时已写出 OpenAI 错误响应，返回 false。 */
function validateResponsesRequest(
  res: HandlerResponse,
  aggregate: unknown,
  body: ResponsesRequestBody | null | undefined,
): body is ResponsesRequestBody {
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
function responsesReport({
  res,
  stream,
  metrics,
  body,
  onUsage,
  model,
  upstreamModel,
}: ResponsesReportOptions) {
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
}: ResponsesHandlerOptions) {
  if (!validateResponsesRequest(res, aggregate, body)) return;
  const inbound = compact ? 'responses-compact' : 'responses';
  const stream = body.stream === true;
  const metrics = createUsageMetrics({
    isStream: stream,
    requestType: compact ? 'responses_compact' : 'responses',
  });
  const outcome = await requestWithFailoverSeam(aggregate, {
    body,
    stream,
    clientHeaders,
    signal,
    inbound,
    onUpstream,
    runtime,
  });
  // routing/failover.js 的契约是「返回结果对象或抛错」；该守卫只收窄 void 分支（不可达）。
  if (!outcome) throw new TypeError('对话上游未返回结果');
  const { response, resource, apiKey, endpoint, model, upstreamModel } = outcome;
  captureUpstreamRequestId(response, metrics);
  const redactValues = upstreamRedactValues(
    resource.ai,
    buildAiEndpointUrl(resource.ai.baseUrl, endpoint.path),
  );
  const secrets: string[] = apiKey ? [apiKey] : [];

  const report = responsesReport({ res, stream, metrics, body, onUsage, model, upstreamModel });
  let failed = false;
  try {
    if (stream) {
      await streamResponsesPassthroughSeam(response, res, {
        model,
        signal,
        redactValues,
        secrets,
        metrics,
        idleMs: runtimeTimeout(runtime, 'streamIdle', STREAM_IDLE_TIMEOUT_MS),
      });
    } else {
      await sendResponsesNonStreamingSeam(response, res, { model, redactValues, secrets, metrics });
    }
  } catch (err) {
    failed = true;
    throw err;
  } finally {
    if (!failed) report();
  }
}
