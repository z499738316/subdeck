/*
 * `/cc` 公开网关的路由组（P5）。
 *
 * 顺序、方法约束、错误体协议与 server.js 1.34.1 内联实现一致：
 * 非对话入口先于对话入口；非对话错误统一 OpenAI 风格，messages 入口保持
 * Anthropic 风格；count_tokens 不计入 AI 报错通知。
 */
import { HttpError } from '../../../errors.js';
import { AI_CORS_HEADERS, MAX_ASR_BODY_BYTES } from '../constants.js';
import { assertNonChatAggregateBudget } from '../usage/budget.js';
import { sendAnthropicError, sendOpenAiError } from '../errors.js';
import { handleChatCompletionsRequest } from '../handlers/chat.js';
import { handleCountTokensRequest } from '../handlers/count-tokens.js';
import { handleImageGenerationRequest, handleModerationRequest } from '../handlers/images.js';
import { handleMessagesRequest } from '../handlers/messages.js';
import { handleResponsesRequest } from '../handlers/responses.js';
import { handleAudioSpeechRequest } from '../handlers/speech.js';
import { handleAudioTranscriptionRequest } from '../handlers/transcription.js';
import {
  handleVideoContentRequest,
  handleVideoCreateRequest,
  handleVideoQueryRequest,
} from '../handlers/video.js';
import {
  applyAiUsage,
  createAiGatewayFailureReporter,
  gatewayFailureFields,
  recordGatewayError,
  recordGatewayRequestBody,
  recordGatewayUsage,
  setUpstreamContext,
} from './usage-context.js';
import { acquireAsrCapacity } from '../state.js';
import { validateAnthropicVersionHeader } from '../protocol/validate.js';
import { handleEmbeddingsRequest, handleRerankRequest } from '../providers/nonchat-io.js';
import { parseMultipartContentType } from '../providers/multipart.js';

async function readRequestBody(gw, sendError) {
  try {
    return await gw.ctx.readJson(gw.req, gw.ctx.aiBodyLimit);
  } catch (err) {
    sendError(
      gw.res,
      err instanceof HttpError ? err.status : 400,
      err.message || '请求体不合法',
      AI_CORS_HEADERS,
    );
    return undefined;
  }
}

async function runJsonRoute(gw, path, handler) {
  if (gw.rest !== path) return false;
  if (gw.req.method !== 'POST') {
    gw.methodNotAllowed('POST, OPTIONS');
    return true;
  }
  const body = await readRequestBody(gw, sendOpenAiError);
  if (body === undefined) return true;
  recordGatewayRequestBody(gw.res, body, gw.ctx.setAccessContext);
  await gw.runNonChat(handler, { body, runtime: gw.ctx.gatewayRuntime });
  return true;
}

/*
 * 准入必须在读取 25MB body 之前完成：
 * 1) 聚合预算先查，超预算直接 429，不占内存、不占并发名额；
 * 2) 全局并发/在途字节上限，超限返回可读 503 + Retry-After。
 * handled=true 表示已经写出响应，调用方不再读 body。
 */
function acquireTranscriptionCapacity(gw, req, res) {
  try {
    assertNonChatAggregateBudget(gw.aggregate);
  } catch (err) {
    req.resume();
    gw.sendGatewayFailure(err);
    return { handled: true, releaseAsr: null };
  }
  const releaseAsr = acquireAsrCapacity(Number(req.headers['content-length'] || 0));
  if (!releaseAsr) {
    req.resume();
    sendOpenAiError(
      res,
      503,
      'ASR 并发已满，请稍后重试',
      { ...AI_CORS_HEADERS, 'Retry-After': '2' },
      { code: 'asr_capacity_exceeded' },
    );
    return { handled: true, releaseAsr: null };
  }
  return { handled: false, releaseAsr };
}

async function runTranscriptionRoute(gw) {
  const { req, res } = gw;
  if (gw.rest !== '/v1/audio/transcriptions') return false;
  if (req.method !== 'POST') {
    gw.methodNotAllowed('POST, OPTIONS');
    return true;
  }
  const contentType = String(req.headers['content-type'] || '');
  // 与 handler 复用同一严格解析器；缺 boundary 415，参数歧义 400，均在读 body 前拒绝。
  const parsedContentType = parseMultipartContentType(contentType);
  if (!parsedContentType.ok) {
    req.resume();
    sendOpenAiError(res, parsedContentType.status, parsedContentType.message, AI_CORS_HEADERS);
    return true;
  }
  const capacity = acquireTranscriptionCapacity(gw, req, res);
  if (capacity.handled) return true;
  try {
    let rawBody;
    try {
      rawBody = await gw.ctx.readRawBody(req, MAX_ASR_BODY_BYTES, {
        timeoutMs: gw.ctx.asrBodyReadTimeoutMs,
      });
    } catch (err) {
      sendOpenAiError(
        res,
        err instanceof HttpError ? err.status : 400,
        err.message || '请求体不合法',
        AI_CORS_HEADERS,
      );
      return true;
    }
    await gw.runNonChat(handleAudioTranscriptionRequest, {
      rawBody,
      contentType: parsedContentType.contentType,
      runtime: gw.ctx.gatewayRuntime,
    });
    return true;
  } finally {
    capacity.releaseAsr();
  }
}

async function runVideoTokenRoute(gw, pattern, handler) {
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
  await gw.runNonChat(handler, { token, runtime: gw.ctx.gatewayRuntime });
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

async function runOpenAiRoute(gw, handler, extra = {}) {
  const { req, res, aggregate, rest, requestId, ctx } = gw;
  if (req.method !== 'POST') {
    sendOpenAiError(res, 405, 'Method Not Allowed', {
      ...AI_CORS_HEADERS,
      Allow: 'POST, OPTIONS',
    });
    return;
  }
  const body = await readRequestBody(gw, sendOpenAiError);
  if (body === undefined) return;
  recordGatewayRequestBody(res, body, ctx.setAccessContext, { stream: body?.stream === true });

  const controller = new AbortController();
  res.on('close', () => controller.abort());
  const notifyFailure = createAiGatewayFailureReporter({ aggregate, body, requestId, res });
  let upstreamInfo = null;
  try {
    await handler({
      res,
      aggregate,
      body,
      clientHeaders: req.headers,
      signal: controller.signal,
      runtime: gw.ctx.gatewayRuntime,
      onUpstream: (upstream) => {
        upstreamInfo = upstream;
        setUpstreamContext(res, upstream, ctx.setAccessContext);
      },
      onUsage: (usage) => {
        applyAiUsage(res, usage, ctx.setAccessContext);
        recordGatewayUsage({
          aggregate,
          upstreamInfo,
          usage,
          path: rest,
          res,
          setAccessContext: ctx.setAccessContext,
        });
        if (usage?.detail?.stream_error === true) {
          notifyFailure({ streamError: true, clientStatus: 200, upstreamStatus: 0 });
        }
      },
      ...extra,
    });
  } catch (err) {
    if (controller.signal.aborted) return;
    recordGatewayError(res, err, ctx.setAccessContext);
    gw.sendGatewayFailure(err);
    notifyFailure(gatewayFailureFields(err));
  }
}

/**
 * messages 入口请求体上下文：count_tokens 是辅助计数（失败回退本地估算），
 * 不进入 AI 报错通知口径，也没有客户端流式语义；只对 messages 记录流式意图。
 */
function recordMessagesBody(res, rest, body, setAccessContext) {
  const countTokensOnly = rest.endsWith('/count_tokens');
  recordGatewayRequestBody(
    res,
    body,
    setAccessContext,
    countTokensOnly ? {} : { stream: body?.stream === true },
  );
  return countTokensOnly;
}

/* messages 入口的费用定格写入：抽出来只为控制 runMessagesRoute 的函数行数。 */
function recordMessagesUsage({ aggregate, upstreamInfo, usage, rest, res, ctx }) {
  recordGatewayUsage({
    aggregate,
    upstreamInfo,
    usage,
    path: rest,
    res,
    setAccessContext: ctx.setAccessContext,
  });
}

async function runMessagesRoute(gw) {
  const { req, res, aggregate, rest, requestId, ctx } = gw;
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
  const countTokensOnly = recordMessagesBody(res, rest, body, ctx.setAccessContext);

  const controller = new AbortController();
  res.on('close', () => controller.abort());
  let upstreamInfo = null;
  const onUpstream = (upstream) => {
    upstreamInfo = upstream;
    setUpstreamContext(res, upstream, ctx.setAccessContext, false);
  };
  const notifyFailure = countTokensOnly
    ? null
    : createAiGatewayFailureReporter({ aggregate, body, requestId, res });
  const onUsage = (usage) => {
    applyAiUsage(res, usage, ctx.setAccessContext);
    if (!countTokensOnly) {
      recordMessagesUsage({ aggregate, upstreamInfo, usage, rest, res, ctx });
    }
    if (notifyFailure && usage?.detail?.stream_error === true) {
      notifyFailure({ streamError: true, clientStatus: 200, upstreamStatus: 0 });
    }
  };
  try {
    const handler = countTokensOnly ? handleCountTokensRequest : handleMessagesRequest;
    await handler({
      res,
      aggregate,
      body,
      clientHeaders: req.headers,
      signal: controller.signal,
      onUpstream,
      onUsage,
      runtime: gw.ctx.gatewayRuntime,
    });
  } catch (err) {
    if (controller.signal.aborted) return;
    recordGatewayError(res, err, ctx.setAccessContext);
    gw.sendGatewayFailure(err);
    if (notifyFailure) notifyFailure(gatewayFailureFields(err));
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
