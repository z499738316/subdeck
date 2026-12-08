/*
 * B5a `/ai` 路由组：模型信息、非对话、对话与 JSON/ASR/视频读写。
 * 与 dispatch.js 共享 gw 上下文（已鉴权、已绑定 runtime 与访问日志）。
 */
import { HttpError } from '../../../infra/errors.js';
import {
  AiUpstreamError,
  AI_CORS_HEADERS,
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
import { readJsonBody } from './body.js';

const JSON_LIMIT = 32 * 1024 * 1024;

function sampleUpstream(gw, upstream) {
  gw.samplingCollector?.setSampleFields({
    resourceId: upstream?.resource?.id || 0,
    resourceName: upstream?.resource?.name || '',
  });
}

function sampleUsage(gw, usage) {
  gw.samplingCollector?.setUsage(usage);
}

export function notifyContext(gw) {
  return {
    applyUsage: (usage) => applyAiUsage(gw.res, usage, gw.log.setContext),
    recordUsage: (args) =>
      recordGatewayUsage({
        ...args,
        setAccessContext: gw.log.setContext,
        recordUsage: gw.runtime.recordAiUsage,
      }),
  };
}

/**
 * 客户端在响应完成前断开时，不写 ai_usage_counters、不补费用键。
 * 正常完成（writableFinished）后的 close 事件不算断开。
 */
function clientAborted(controller, res) {
  return controller.signal.aborted && !res.writableFinished;
}

/** TPM 入账：只在 token 类型入口且该密钥启用 TPM 时累计输入+输出（结束时一次）。 */
function recordQuotaUsage(gw, usage) {
  if (!gw.accessKey || !gw.quotaTokenRoute) return;
  const quota = gw.accessKey.quota;
  if (!quota?.enabled || !quota.tpm) return;
  const measured =
    Math.max(0, Number(usage?.inputTokens) || 0) + Math.max(0, Number(usage?.outputTokens) || 0);
  const estimated = Math.max(0, Number(usage?.quotaTokens) || 0);
  const tokens = measured > 0 ? measured : estimated;
  if (tokens > 0) gw.quotaState?.recordUsage(gw.accessKey.id, tokens);
}

export async function runNonChat(gw, handler, options = {}) {
  const { req, res, aggregate, rest, requestId, runtime, log } = gw;
  const controller = new AbortController();
  res.on('close', () => controller.abort());
  let upstreamInfo = null;
  const notifyFailure = createAiGatewayFailureReporter({
    aggregate,
    body: options.body || null,
    requestId,
    res,
    notifyFailure: runtime.recordGatewayFailure,
  });
  const usageReporter = notifyContext(gw);
  try {
    await handler({
      res,
      aggregate,
      clientHeaders: req.headers,
      signal: controller.signal,
      runtime,
      onUpstream: (upstream) => {
        upstreamInfo = upstream;
        setUpstreamContext(res, upstream, log.setContext);
        sampleUpstream(gw, upstream);
      },
      onUsage: (usage) => {
        sampleUsage(gw, usage);
        recordQuotaUsage(gw, usage);
        if (clientAborted(controller, res)) return;
        usageReporter.applyUsage(usage);
        usageReporter.recordUsage({
          aggregate,
          upstreamInfo,
          usage,
          path: rest,
        });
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

export async function readRequestBody(gw, fail) {
  try {
    return await readJsonBody(gw.req, JSON_LIMIT);
  } catch (err) {
    fail(
      gw.res,
      err instanceof HttpError ? err.status : 400,
      err.message || '请求体不合法',
      AI_CORS_HEADERS,
    );
    return undefined;
  }
}

export async function runJsonRoute(gw, path, handler) {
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

function acquireTranscriptionCapacity(gw) {
  try {
    gw.runtime.assertAggregateBudget(gw.aggregate);
  } catch (err) {
    gw.req.resume();
    gw.sendGatewayFailure(err);
    return { handled: true, releaseAsr: null };
  }
  const releaseAsr = gw.runtime.state.acquireAsrCapacity(
    Number(gw.req.headers['content-length'] || 0),
  );
  if (!releaseAsr) {
    gw.req.resume();
    sendOpenAiError(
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

async function readAsrParts(gw) {
  const fields = new Map();
  let file = null;
  for await (const part of gw.fastifyRequest.parts()) {
    if (part.type === 'file') {
      if (file) throw new HttpError(400, 'multipart 只允许一个文件');
      file = {
        fieldname: part.fieldname,
        filename: part.filename,
        mimetype: part.mimetype,
        buffer: await part.toBuffer(),
      };
    } else {
      if (part.fieldname === 'model' && fields.has('model')) {
        throw new HttpError(400, 'multipart 中 model 字段重复，无法确定路由模型');
      }
      fields.set(part.fieldname, part.value);
    }
  }
  return { fields, file };
}

export async function runTranscriptionRoute(gw) {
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
    let parsed;
    try {
      parsed = await readAsrParts(gw);
    } catch (err) {
      const code = err?.code;
      const status =
        err instanceof HttpError
          ? err.status
          : code === 'FST_REQ_FILE_TOO_LARGE' || code === 'FST_FILES_LIMIT'
            ? 413
            : 400;
      sendOpenAiError(
        res,
        status,
        err instanceof HttpError ? err.message : '请求体不合法',
        AI_CORS_HEADERS,
      );
      return true;
    }
    if (!parsed.file) {
      sendOpenAiError(res, 400, 'multipart 缺少文件字段', AI_CORS_HEADERS);
      return true;
    }
    await runNonChat(gw, handleAudioTranscriptionRequest, parsed);
    return true;
  } finally {
    capacity.releaseAsr();
  }
}

export async function runVideoTokenRoute(gw, pattern, handler) {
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

export async function handleNonChatRoutes(gw) {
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

function createOpenAiCallbacks(gw, { controller, notifyFailure }) {
  const { res, aggregate, rest, runtime, log } = gw;
  let upstreamInfo = null;
  const onUpstream = (upstream) => {
    upstreamInfo = upstream;
    setUpstreamContext(res, upstream, log.setContext);
    sampleUpstream(gw, upstream);
  };
  const onUsage = (usage) => {
    sampleUsage(gw, usage);
    recordQuotaUsage(gw, usage);
    if (clientAborted(controller, res)) return;
    applyAiUsage(res, usage, log.setContext);
    recordGatewayUsage({
      aggregate,
      upstreamInfo,
      usage,
      path: rest,
      setAccessContext: log.setContext,
      recordUsage: runtime.recordAiUsage,
    });
    if (usage?.detail?.stream_error === true) {
      notifyFailure({ streamError: true, clientStatus: 200, upstreamStatus: 0 });
    }
  };
  return { onUpstream, onUsage, signal: controller.signal };
}

export async function runOpenAiRoute(gw, handler, extra = {}) {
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
  res.on('close', () => controller.abort());
  const notifyFailure = createAiGatewayFailureReporter({
    aggregate,
    body,
    requestId,
    res,
    notifyFailure: runtime.recordGatewayFailure,
  });
  const callbacks = createOpenAiCallbacks(gw, { controller, notifyFailure });
  try {
    await handler({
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

function createMessagesCallbacks(gw, { body, countTokensOnly, controller }) {
  const { res, aggregate, rest, requestId, runtime, log } = gw;
  let upstreamInfo = null;
  const onUpstream = (upstream) => {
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
  const onUsage = (usage) => {
    sampleUsage(gw, usage);
    recordQuotaUsage(gw, usage);
    if (clientAborted(controller, res)) return;
    applyAiUsage(res, usage, log.setContext);
    if (!countTokensOnly) {
      recordGatewayUsage({
        aggregate,
        upstreamInfo,
        usage,
        path: rest,
        setAccessContext: log.setContext,
        recordUsage: runtime.recordAiUsage,
      });
    }
    if (notifyFailure && usage?.detail?.stream_error === true) {
      notifyFailure({ streamError: true, clientStatus: 200, upstreamStatus: 0 });
    }
  };
  return { onUpstream, onUsage, notifyFailure, signal: controller.signal };
}

export async function runMessagesRoute(gw) {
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
  res.on('close', () => controller.abort());
  const callbacks = createMessagesCallbacks(gw, { body, countTokensOnly, controller });
  try {
    const handler = countTokensOnly ? handleCountTokensRequest : handleMessagesRequest;
    await handler({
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

export async function handleChatRoutes(gw) {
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
