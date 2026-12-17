/*
 * B5a `/ai` 路由组：模型信息、非对话、对话与 JSON/ASR/视频读写。
 * 与 dispatch.js 共享 gw 上下文（已鉴权、已绑定 runtime 与访问日志）。
 */
import { HttpError } from '../../../infra/errors.js';
import {
  AiUpstreamError,
  AI_CORS_HEADERS,
  ASR_READ_TIMEOUT_MS,
  MAX_ASR_BODY_BYTES,
  runtimeTimeout,
  applyAiUsage,
  createAiGatewayFailureReporter,
  gatewayFailureFields,
  handleAudioSpeechRequest,
  handleAudioTranscriptionRequest,
  handleChatCompletionsRequest,
  handleCountTokensRequest,
  handleEmbeddingsRequest,
  handleImageGenerationRequest,
  handleMessagesRequest,
  handleModerationRequest,
  handleRerankRequest,
  handleResponsesRequest,
  handleVideoContentRequest,
  handleVideoCreateRequest,
  handleVideoQueryRequest,
  recordGatewayError,
  recordGatewayRequestBody,
  recordGatewayUsage,
  sendAnthropicError,
  sendOpenAiError,
  setUpstreamContext,
  validateAnthropicVersionHeader,
} from '../../ai-gateway/core.js';
import {
  markAttributionError,
  markAttributionStreamError,
  notifyStreamErrorAttribution,
} from '../../ai-gateway/attribution-tracker.js';
import { readAsrMultipart, readJsonBody } from './body.js';
import type { AsrUploadFile, AsrUploadPart, AsrUploadParts } from './body.js';
import type { NodeRequestLike, NodeResponseLike, RequestLog } from './access-log.js';
import type { SendGatewayError } from './dispatch-errors.js';
import type { createGatewayQuota } from './quota.js';
import type { createB5aGatewayRuntime } from './runtime.js';

const JSON_LIMIT = 32 * 1024 * 1024;

/** ASR 具体路由使用的 Fastify multipart 请求 seam。 */
export interface MultipartRequest {
  parts(): AsyncIterable<AsrUploadPart>;
}

/** 网关请求 seam：Node 请求流 + 头 + resume（body.ts 复用同一结构）。 */
export interface GatewayRequestLike extends NodeRequestLike, AsyncIterable<Buffer> {
  method: string;
  headers: Record<string, string | string[] | undefined>;
  resume(): void;
  destroy(error?: Error): void;
}

/** 采样 collector/hooks seam（由 ai-gateway sampling 服务注入）。 */
export type SamplingCollector = {
  setRequestBody(body: unknown): void;
  setSampleFields(fields: Record<string, unknown>): void;
  setUsage(usage: unknown): void;
};

export type SamplingHooks = { begin(input: Record<string, unknown>): SamplingCollector };

export type GatewayRuntime = ReturnType<typeof createB5aGatewayRuntime>;
export type GatewayAggregate = NonNullable<
  ReturnType<GatewayRuntime['findAggregateBySlugAndKind']>
>;
export type QuotaStateApi = ReturnType<typeof createGatewayQuota>;
type AccessKeyInfo = ReturnType<GatewayRuntime['authenticateAggregate']>['key'];

export interface BuildContextInput {
  req: GatewayRequestLike;
  res: NodeResponseLike;
  rawUrl: string;
  pathname: string;
  rest: string;
  aggregate: GatewayAggregate;
  requestId: string;
  runtime: GatewayRuntime;
  log: RequestLog;
  fastifyRequest: MultipartRequest;
  quotaState: QuotaStateApi;
}

export interface GatewayContext extends BuildContextInput {
  accessKey: AccessKeyInfo;
  quotaTokenRoute: boolean;
  queryToken: string;
  openAiInbound: boolean;
  nonChatInbound: boolean;
  sendGatewayError: SendGatewayError;
  sendGatewayFailure: (err: unknown) => void;
  methodNotAllowed: (allow: string) => void;
  tracker?: unknown;
  sampling?: SamplingHooks | null;
  samplingCollector?: SamplingCollector | null;
}

/** 上游/usage 回调的宽松输入（字段由网关 core 既有清洗写入访问日志）。 */
type UpstreamInfo = {
  resource?: { id?: unknown; name?: unknown; slug?: unknown } | null;
  model?: unknown;
  [key: string]: unknown;
};

type UsageInfo = {
  inputTokens?: unknown;
  outputTokens?: unknown;
  quotaTokens?: unknown;
  detail?: { stream_error?: unknown } | null;
  [key: string]: unknown;
};

/** 路由 handler seam（网关 core 的 handle*Request，参数为注入上下文）。 */
type RouteHandler = (...args: never[]) => unknown;

/** 请求体错误发送 seam（sendOpenAiError/sendAnthropicError 的运行期签名）。 */
type BodyErrorSender = typeof sendOpenAiError;

type AsrReleaseFn = (() => void) & { adjust?: (nextBytes: unknown) => void };

type RouteOptions = {
  body?: unknown;
  fields?: Map<string, unknown>;
  file?: AsrUploadFile | null;
  token?: string;
  compact?: boolean;
};
/** sendOpenAiError 的 JS 入参 seam：errorExtra 在 checkJs:false 下被推断为 null，运行期接收对象。 */
const sendOpenAiErrorSeam = sendOpenAiError as (...args: unknown[]) => void;
function sampleUpstream(gw: GatewayContext, upstream: UpstreamInfo | null) {
  gw.samplingCollector?.setSampleFields({
    resourceId: upstream?.resource?.id || 0,
    resourceName: upstream?.resource?.name || '',
  });
}

function sampleUsage(gw: GatewayContext, usage: UsageInfo | null) {
  gw.samplingCollector?.setUsage(usage);
}

export function notifyContext(gw: GatewayContext) {
  return {
    applyUsage: (usage: UsageInfo | null) => applyAiUsage(gw.res, usage, gw.log.setContext),
    recordUsage: (args: Record<string, unknown>) =>
      recordGatewayUsage({
        ...args,
        accessKeyId: gw.accessKey?.id,
        setAccessContext: gw.log.setContext,
        recordUsage: gw.runtime.recordAiUsage,
      } as Parameters<typeof recordGatewayUsage>[0]),
  };
}

/**
 * 客户端在响应完成前断开时，不写 ai_usage_counters、不补费用键。
 * 正常完成（writableFinished）后的 close 事件不算断开。
 */
function clientAborted(controller: AbortController, res: GatewayContext['res']) {
  return controller.signal.aborted && !res.writableFinished && !res.writableEnded;
}

/** 正常 finish 后 close 不再中止上游；仅客户端提前断开才 abort。 */
function trackClientAbort(res: GatewayContext['res'], controller: AbortController) {
  let finished = false;
  res.once('finish', () => {
    finished = true;
  });
  res.on('close', () => {
    if (!finished) controller.abort();
  });
}

/** TPM 入账：只在 token 类型入口且该密钥启用 TPM 时累计输入+输出（结束时一次）。 */
function recordQuotaUsage(gw: GatewayContext, usage: UsageInfo | null) {
  if (!gw.accessKey || !gw.quotaTokenRoute) return;
  const quota = gw.accessKey.quota;
  if (!quota?.enabled || !quota.tpm) return;
  const measured =
    Math.max(0, Number(usage?.inputTokens) || 0) + Math.max(0, Number(usage?.outputTokens) || 0);
  const estimated = Math.max(0, Number(usage?.quotaTokens) || 0);
  const tokens = measured > 0 ? measured : estimated;
  if (tokens > 0) gw.quotaState?.recordUsage(gw.accessKey.id, tokens);
}

export async function runNonChat(
  gw: GatewayContext,
  handler: RouteHandler,
  options: RouteOptions = {},
) {
  const { req, res, aggregate, rest, requestId, runtime, log } = gw;
  const controller = new AbortController();
  trackClientAbort(res, controller);
  let upstreamInfo: UpstreamInfo | null = null;
  const notifyFailure = createAiGatewayFailureReporter({
    aggregate,
    body: options.body || null,
    requestId,
    res,
    notifyFailure: runtime.recordGatewayFailure,
  });
  const usageReporter = notifyContext(gw);
  try {
    await (handler as (value: object) => unknown)({
      res,
      aggregate,
      clientHeaders: req.headers,
      signal: controller.signal,
      runtime,
      onUpstream: (upstream: UpstreamInfo) => {
        upstreamInfo = upstream;
        setUpstreamContext(res, upstream, log.setContext);
        sampleUpstream(gw, upstream);
      },
      onUsage: (usage: UsageInfo) => {
        sampleUsage(gw, usage);
        recordQuotaUsage(gw, usage);
        if (clientAborted(controller, res)) return;
        usageReporter.applyUsage(usage);
        if (usage?.detail?.stream_error !== true) {
          usageReporter.recordUsage({
            aggregate,
            upstreamInfo,
            usage,
            path: rest,
          });
        }
      },
      onStreamError: () => {
        markAttributionStreamError();
        log.setContext({ detail: { stream_error: true } });
      },
      ...options,
    });
  } catch (err) {
    if (controller.signal.aborted) return;
    recordGatewayError(res, err, log.setContext);
    gw.sendGatewayFailure(err);
    if (upstreamInfo || err instanceof AiUpstreamError) {
      notifyFailure(gatewayFailureFields(err));
    }
  }
}

export async function readRequestBody(
  gw: GatewayContext,
  fail: BodyErrorSender,
): Promise<Record<string, unknown> | undefined> {
  try {
    return await readJsonBody(gw.req, JSON_LIMIT);
  } catch (err) {
    fail(
      gw.res,
      err instanceof HttpError ? err.status : 400,
      (err as { message?: unknown } | null | undefined)?.message || '请求体不合法',
      AI_CORS_HEADERS,
    );
    return undefined;
  }
}

export async function runJsonRoute(gw: GatewayContext, path: string, handler: RouteHandler) {
  if (gw.rest !== path) return false;
  if (gw.req.method !== 'POST') {
    gw.methodNotAllowed('POST, OPTIONS');
    return true;
  }
  const body = await readRequestBody(gw, sendOpenAiError);
  if (body === undefined) return true;
  gw.samplingCollector?.setRequestBody(body);
  recordGatewayRequestBody(gw.res, body, gw.log.setContext);
  await runNonChat(gw, handler, { body });
  return true;
}

type TranscriptionCapacity =
  { handled: true; releaseAsr: null } | { handled: false; releaseAsr: AsrReleaseFn };

function acquireTranscriptionCapacity(gw: GatewayContext): TranscriptionCapacity {
  try {
    gw.runtime.assertAggregateBudget(gw.aggregate);
  } catch (err) {
    gw.req.resume();
    markAttributionError(err);
    gw.sendGatewayFailure(err);
    return { handled: true, releaseAsr: null };
  }
  const releaseAsr = gw.runtime.state.acquireAsrCapacity(
    Number(gw.req.headers['content-length'] || 0),
  ) as AsrReleaseFn | null;
  if (!releaseAsr) {
    gw.req.resume();
    sendOpenAiErrorSeam(
      gw.res,
      503,
      'ASR 并发已满，请稍后重试',
      { ...AI_CORS_HEADERS, 'Retry-After': '2' },
      { code: 'asr_capacity_exceeded' },
    );
    return { handled: true, releaseAsr: null };
  }
  return { handled: false, releaseAsr };
}

export async function runTranscriptionRoute(gw: GatewayContext) {
  const { req, res } = gw;
  if (gw.rest !== '/v1/audio/transcriptions') return false;
  if (req.method !== 'POST') {
    gw.methodNotAllowed('POST, OPTIONS');
    return true;
  }
  const contentType = String(req.headers['content-type'] || '');
  if (!/^multipart\/form-data\b/i.test(contentType) || !/;\s*boundary=/i.test(contentType)) {
    req.resume();
    sendOpenAiError(res, 415, 'ASR 上传必须使用 multipart/form-data', AI_CORS_HEADERS);
    return true;
  }
  const capacity = acquireTranscriptionCapacity(gw);
  if (capacity.handled) return true;
  try {
    let parsed: AsrUploadParts;
    try {
      parsed = await readAsrMultipart(gw.fastifyRequest, gw.req, {
        maxBytes: MAX_ASR_BODY_BYTES,
        timeoutMs: runtimeTimeout(gw.runtime, 'asrRead', ASR_READ_TIMEOUT_MS),
        onBytes: (total) => capacity.releaseAsr?.adjust?.(total),
      });
    } catch (err) {
      const code = (err as { code?: unknown } | null | undefined)?.code;
      const extra =
        err instanceof HttpError && err.status === 408 ? { code: 'asr_upload_timeout' } : null;
      const status =
        err instanceof HttpError ? err.status : code === 'FST_REQ_FILE_TOO_LARGE' ? 413 : 400;
      const message =
        err instanceof HttpError
          ? err.message
          : code === 'FST_REQ_FILE_TOO_LARGE'
            ? '请求体过大'
            : code === 'FST_FILES_LIMIT'
              ? 'multipart 只允许一个文件'
              : '请求体不合法';
      sendOpenAiError(res, status, message, AI_CORS_HEADERS, extra);
      return true;
    }
    if (!parsed.file) {
      sendOpenAiError(res, 400, 'multipart 缺少文件字段', AI_CORS_HEADERS);
      return true;
    }
    await runNonChat(gw, handleAudioTranscriptionRequest, parsed);
    return true;
  } finally {
    capacity.releaseAsr?.();
  }
}

export async function runVideoTokenRoute(
  gw: GatewayContext,
  pattern: RegExp,
  handler: RouteHandler,
) {
  const match = gw.rest.match(pattern);
  if (!match) return false;
  if (gw.req.method !== 'GET') {
    gw.methodNotAllowed('GET, OPTIONS');
    return true;
  }
  let token;
  try {
    token = decodeURIComponent(match[1]);
  } catch {
    token = '';
  }
  await runNonChat(gw, handler, { token });
  return true;
}

export async function handleNonChatRoutes(gw: GatewayContext) {
  if (await runJsonRoute(gw, '/v1/embeddings', handleEmbeddingsRequest)) return true;
  if (await runJsonRoute(gw, '/v1/rerank', handleRerankRequest)) return true;
  if (await runJsonRoute(gw, '/v1/audio/speech', handleAudioSpeechRequest)) return true;
  if (await runTranscriptionRoute(gw)) return true;
  if (await runJsonRoute(gw, '/v1/images/generations', handleImageGenerationRequest)) return true;
  if (await runJsonRoute(gw, '/v1/moderations', handleModerationRequest)) return true;
  if (await runVideoTokenRoute(gw, /^\/v1\/videos\/([^/]+)\/content$/, handleVideoContentRequest))
    return true;
  if (await runVideoTokenRoute(gw, /^\/v1\/videos\/([^/]+)$/, handleVideoQueryRequest)) return true;
  if (await runJsonRoute(gw, '/v1/videos', handleVideoCreateRequest)) return true;
  return false;
}

function createOpenAiCallbacks(
  gw: GatewayContext,
  {
    controller,
    notifyFailure,
  }: {
    controller: AbortController;
    notifyFailure: (fields: Record<string, unknown>) => unknown;
  },
) {
  const { res, aggregate, rest, runtime, log } = gw;
  let upstreamInfo: UpstreamInfo | null = null;
  const onUpstream = (upstream: UpstreamInfo) => {
    upstreamInfo = upstream;
    setUpstreamContext(res, upstream, log.setContext);
    sampleUpstream(gw, upstream);
  };
  const onUsage = (usage: UsageInfo) => {
    sampleUsage(gw, usage);
    recordQuotaUsage(gw, usage);
    if (clientAborted(controller, res)) return;
    applyAiUsage(res, usage, log.setContext);
    if (usage?.detail?.stream_error !== true) {
      recordGatewayUsage({
        aggregate,
        upstreamInfo,
        usage,
        path: rest,
        accessKeyId: gw.accessKey?.id,
        setAccessContext: log.setContext,
        recordUsage: runtime.recordAiUsage,
      } as Parameters<typeof recordGatewayUsage>[0]);
    }
    if (usage?.detail?.stream_error === true) notifyStreamErrorAttribution(notifyFailure);
  };
  return { onUpstream, onUsage, signal: controller.signal };
}

export async function runOpenAiRoute(
  gw: GatewayContext,
  handler: RouteHandler,
  extra: RouteOptions = {},
) {
  const { req, res, aggregate, requestId, runtime, log } = gw;
  if (req.method !== 'POST') {
    sendOpenAiError(res, 405, 'Method Not Allowed', {
      ...AI_CORS_HEADERS,
      Allow: 'POST, OPTIONS',
    });
    return;
  }
  const body = await readRequestBody(gw, sendOpenAiError);
  if (body === undefined) return;
  gw.samplingCollector?.setRequestBody(body);
  recordGatewayRequestBody(res, body, log.setContext, { stream: body?.stream === true });

  const controller = new AbortController();
  trackClientAbort(res, controller);
  const notifyFailure = createAiGatewayFailureReporter({
    aggregate,
    body,
    requestId,
    res,
    notifyFailure: runtime.recordGatewayFailure,
  });
  const callbacks = createOpenAiCallbacks(gw, { controller, notifyFailure });
  try {
    await (handler as (value: object) => unknown)({
      res,
      aggregate,
      body,
      clientHeaders: req.headers,
      signal: controller.signal,
      runtime,
      onUpstream: callbacks.onUpstream,
      onUsage: callbacks.onUsage,
      ...extra,
    });
  } catch (err) {
    if (controller.signal.aborted) return;
    recordGatewayError(res, err, log.setContext);
    gw.sendGatewayFailure(err);
    notifyFailure(gatewayFailureFields(err));
  }
}

function createMessagesCallbacks(
  gw: GatewayContext,
  {
    body,
    countTokensOnly,
    controller,
  }: {
    body: Record<string, unknown> | undefined;
    countTokensOnly: boolean;
    controller: AbortController;
  },
) {
  const { res, aggregate, rest, requestId, runtime, log } = gw;
  let upstreamInfo: UpstreamInfo | null = null;
  const onUpstream = (upstream: UpstreamInfo) => {
    upstreamInfo = upstream;
    setUpstreamContext(res, upstream, log.setContext, false);
    sampleUpstream(gw, upstream);
  };
  const notifyFailure = countTokensOnly
    ? null
    : createAiGatewayFailureReporter({
        aggregate,
        body,
        requestId,
        res,
        notifyFailure: runtime.recordGatewayFailure,
      });
  const onUsage = (usage: UsageInfo) => {
    sampleUsage(gw, usage);
    recordQuotaUsage(gw, usage);
    if (clientAborted(controller, res)) return;
    applyAiUsage(res, usage, log.setContext);
    if (!countTokensOnly && usage?.detail?.stream_error !== true) {
      recordGatewayUsage({
        aggregate,
        upstreamInfo,
        usage,
        path: rest,
        accessKeyId: gw.accessKey?.id,
        setAccessContext: log.setContext,
        recordUsage: runtime.recordAiUsage,
      } as Parameters<typeof recordGatewayUsage>[0]);
    }
    if (usage?.detail?.stream_error === true) notifyStreamErrorAttribution(notifyFailure);
  };
  return { onUpstream, onUsage, notifyFailure, signal: controller.signal };
}

export async function runMessagesRoute(gw: GatewayContext) {
  const { req, res, aggregate, rest, runtime } = gw;
  if (req.method !== 'POST') {
    sendAnthropicError(res, 405, 'Method Not Allowed', {
      ...AI_CORS_HEADERS,
      Allow: 'POST, OPTIONS',
    });
    return;
  }
  const versionError = validateAnthropicVersionHeader(req.headers['anthropic-version']);
  if (versionError) {
    sendAnthropicError(res, 400, versionError, AI_CORS_HEADERS);
    return;
  }
  const body = await readRequestBody(gw, sendAnthropicError);
  if (body === undefined) return;
  gw.samplingCollector?.setRequestBody(body);
  const countTokensOnly = rest.endsWith('/count_tokens');
  recordGatewayRequestBody(
    res,
    body,
    gw.log.setContext,
    countTokensOnly ? {} : { stream: body?.stream === true },
  );
  const controller = new AbortController();
  trackClientAbort(res, controller);
  const callbacks = createMessagesCallbacks(gw, { body, countTokensOnly, controller });
  try {
    const handler: RouteHandler = countTokensOnly
      ? handleCountTokensRequest
      : handleMessagesRequest;
    await (handler as (value: object) => unknown)({
      res,
      aggregate,
      body,
      clientHeaders: req.headers,
      runtime,
      onUpstream: callbacks.onUpstream,
      onUsage: callbacks.onUsage,
      signal: callbacks.signal,
    });
  } catch (err) {
    if (controller.signal.aborted) return;
    recordGatewayError(res, err, gw.log.setContext);
    gw.sendGatewayFailure(err);
    if (callbacks.notifyFailure) callbacks.notifyFailure(gatewayFailureFields(err));
  }
}

export async function handleChatRoutes(gw: GatewayContext) {
  if (gw.rest === '/v1/chat/completions') {
    await runOpenAiRoute(gw, handleChatCompletionsRequest);
    return true;
  }
  if (gw.rest === '/v1/responses' || gw.rest === '/v1/responses/compact') {
    await runOpenAiRoute(gw, handleResponsesRequest, {
      compact: gw.rest === '/v1/responses/compact',
    });
    return true;
  }
  if (gw.rest === '/v1/messages' || gw.rest === '/v1/messages/count_tokens') {
    await runMessagesRoute(gw);
    return true;
  }
  return false;
}
