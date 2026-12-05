/*
 * `/cc` 公开网关分发（P5，自 server.js 1.34.1 内联实现等价迁移）。
 *
 * 只做路由/鉴权/访问日志编排，业务 handler 在 handlers/ 与 providers/。
 * 外部依赖由 createAiGatewayHandler 注入，模块不 import server.js：
 * - readJson / readRawBody / aiBodyLimit / asrBodyReadTimeoutMs（请求体）；
 * - trackAccess / setAccessContext（访问日志）；
 * - findAggregateBySlugAndKind / safeEqual（聚合与密钥校验）。
 * recordAiUsage / recordAiGatewayFailure 属本模块依赖，直接在 usage-context.js
 * import，不重复注入。
 */
import { HttpError } from '../../../errors.js';
import { errText, moduleLogger } from '../../../infra/logger.js';
import { isAggregateExpired } from '../../../shared/aggregate-expiry.js';
import { createLegacyGatewayRuntime } from '../legacy-runtime.js';
import { createAbortTracker, runWithAbortTracker } from '../abort-tracker.js';
import { AI_CORS_HEADERS } from '../constants.js';
import { AiUpstreamError, sendAnthropicError, sendOpenAiError } from '../errors.js';
import { sanitizeUpstreamError } from '../http.js';
import { sendGatewayInfo, sendModel, sendModels } from '../models.js';
import { collectGatewayTokens, setGatewayRequestId } from '../protocol/validate.js';
import { handleChatRoutes, handleNonChatRoutes } from './routes.js';
import {
  applyAiUsage,
  createAiGatewayFailureReporter,
  gatewayFailureFields,
  recordGatewayCandidate,
  recordGatewayError,
  recordGatewayUsage,
  recordGatewayUpstreamKey,
  setUpstreamContext,
} from './usage-context.js';

function parseGatewayTarget(pathname) {
  const match = pathname.match(/^\/cc\/([A-Za-z0-9._-]+)(\/.*)?$/);
  if (!match) return null;
  const slug = match[1];
  let rest = match[2] || '';
  if (rest.endsWith('/')) rest = rest.replace(/\/+$/, '');
  return { slug, rest };
}

function isOpenAiInbound(rest) {
  return (
    rest === '/v1/chat/completions' ||
    rest === '/v1/responses' ||
    rest === '/v1/responses/compact' ||
    rest === '/v1/embeddings' ||
    rest === '/v1/rerank' ||
    rest === '/v1/audio/speech' ||
    rest === '/v1/audio/transcriptions' ||
    rest === '/v1/images/generations' ||
    rest === '/v1/moderations' ||
    rest === '/v1/videos' ||
    rest.startsWith('/v1/videos/')
  );
}

// 未知异常只记兜底文案 + 去 URL、截断的错误摘要，不记请求头/请求体/上游地址；logger 可注入（测试用）。
const LOG_MODULE = 'ai-gateway';
const gatewayLogger = moduleLogger(LOG_MODULE);

export function createSendGatewayFailure({
  nonChatInbound,
  sendGatewayError,
  logger = gatewayLogger,
}) {
  return (err, fallbackMessage = '网关内部错误') => {
    if (err instanceof AiUpstreamError || err instanceof HttpError) {
      const budgetHeaders = err?.extra?.headers || {};
      const errorExtra = err?.extra?.error || null;
      // 非对话入口按 v3 要求让客户端读到脱敏后的上游错误体；上限 2KB。
      // 这里再做一次模式脱敏兜底：不依赖各上游适配器是否正确传入 secrets。
      const detail =
        nonChatInbound && err instanceof AiUpstreamError && err.detail
          ? sanitizeUpstreamError(String(err.detail), [], [], 2048)
          : '';
      const message = detail ? `${err.message}：${detail}` : err.message;
      sendGatewayError(err.status, message, { ...AI_CORS_HEADERS, ...budgetHeaders }, errorExtra);
      return;
    }
    moduleLogger(LOG_MODULE, logger).error(fallbackMessage, { error: errText(err) });
    sendGatewayError(500, fallbackMessage, AI_CORS_HEADERS);
  };
}

function createGatewayState({ req, res, query, slug, rest, requestId, ctx }) {
  const openAiInbound = isOpenAiInbound(rest);
  const nonChatInbound =
    openAiInbound &&
    rest !== '/v1/chat/completions' &&
    rest !== '/v1/responses' &&
    rest !== '/v1/responses/compact';
  const sendGatewayError = (status, message, headers = {}, errorExtra = null) => {
    if (openAiInbound) sendOpenAiError(res, status, message, headers, errorExtra);
    else sendAnthropicError(res, status, message, headers, errorExtra);
  };
  const sendGatewayFailure = createSendGatewayFailure({ nonChatInbound, sendGatewayError });
  const aggregate = ctx.findAggregateBySlugAndKind(slug, 'ai');
  if (
    !aggregate ||
    !aggregate.enabled ||
    isAggregateExpired(aggregate.expiresAt) ||
    !aggregate.accessToken
  ) {
    sendGatewayError(404, 'Not Found', { ...AI_CORS_HEADERS, 'Cache-Control': 'no-store' });
    return null;
  }
  ctx.setAccessContext(res, {
    targetType: 'aggregate',
    targetId: aggregate.id,
    targetName: aggregate.name,
    slug: aggregate.slug,
    variant: rest || 'info',
  });
  return {
    req,
    res,
    query,
    slug,
    rest,
    requestId,
    ctx,
    aggregate,
    openAiInbound,
    nonChatInbound,
    sendGatewayError,
    sendGatewayFailure,
  };
}

function authorizeGateway(gw) {
  const { req, query, aggregate, ctx } = gw;
  // 多个认证头可以同时存在；任意一个匹配聚合访问密钥即视为通过。
  const providedTokens = collectGatewayTokens(req.headers, query.get('token') || '');
  if (providedTokens.some((token) => ctx.safeEqual(aggregate.accessToken, token))) return true;
  gw.sendGatewayError(401, '无效的网关访问密钥', {
    ...AI_CORS_HEADERS,
    'WWW-Authenticate': 'Bearer',
  });
  return false;
}

const GATEWAY_PROBE_PATH = '/api/hello';

/* 连接预热探测：Claude Code 每个进程启动时发一次 HEAD/GET /api/hello，不带凭据、不读响应。 */
function isGatewayProbe(gw) {
  return gw.rest === GATEWAY_PROBE_PATH && (gw.req.method === 'HEAD' || gw.req.method === 'GET');
}

/* 四处凭据（x-api-key / Authorization: Bearer / x-access-token / ?token=）都没有非空值才算没带。 */
function hasGatewayCredentials(gw) {
  return collectGatewayTokens(gw.req.headers, gw.query.get('token') || '').length > 0;
}

/* 探活响应不返回聚合信息；CORS 与请求关联头已在 dispatchGatewayRequest 开头写好。 */
function sendGatewayProbe(gw) {
  gw.res.writeHead(200, {
    'content-type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  if (gw.req.method === 'HEAD') {
    gw.res.end();
    return;
  }
  gw.res.end(JSON.stringify({ ok: true }));
}

function createRouteRuntime(gw) {
  const { req, res, aggregate, rest, requestId, ctx, sendGatewayFailure } = gw;
  const runNonChat = async (handler, options = {}) => {
    const controller = new AbortController();
    res.on('close', () => controller.abort());
    let upstreamInfo = null;
    const notifyFailure = createAiGatewayFailureReporter({
      aggregate,
      body: options.body || null,
      requestId,
      res,
    });
    try {
      await handler({
        res,
        aggregate,
        clientHeaders: req.headers,
        signal: controller.signal,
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
        },
        ...options,
      });
    } catch (err) {
      if (controller.signal.aborted) return;
      recordGatewayError(res, err, ctx.setAccessContext);
      sendGatewayFailure(err);
      // 纯客户端/路由错误（未触达上游）不进入 AI 报错通知。
      if (upstreamInfo || err instanceof AiUpstreamError) {
        notifyFailure(gatewayFailureFields(err));
      }
    }
  };
  const methodNotAllowed = (allow) => {
    sendOpenAiError(res, 405, 'Method Not Allowed', { ...AI_CORS_HEADERS, Allow: allow });
  };
  return { runNonChat, methodNotAllowed };
}

function sendModelsMethodNotAllowed(res) {
  sendAnthropicError(res, 405, 'Method Not Allowed', {
    ...AI_CORS_HEADERS,
    Allow: 'GET, HEAD',
  });
}

function handleModelRoutes(gw) {
  const { req, res, rest, aggregate } = gw;
  if (!rest) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendModelsMethodNotAllowed(res);
      return true;
    }
    if (req.method === 'HEAD') {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end();
      return true;
    }
    sendGatewayInfo(res, aggregate);
    return true;
  }
  if (rest === '/v1/models') {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendModelsMethodNotAllowed(res);
      return true;
    }
    if (req.method === 'HEAD') {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end();
      return true;
    }
    sendModels(res, aggregate);
    return true;
  }
  if (!rest.startsWith('/v1/models/')) return false;
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendModelsMethodNotAllowed(res);
    return true;
  }
  sendModel(res, aggregate, rest.slice('/v1/models/'.length));
  return true;
}

async function dispatchGatewayRequest(req, res, pathname, query, ctx, tracker) {
  // 每个网关请求都带可关联的请求 ID，便于客户端错误上报与服务端排障。
  const requestId = setGatewayRequestId(res);
  for (const [key, value] of Object.entries(AI_CORS_HEADERS)) res.setHeader(key, value);
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return true;
  }

  ctx.trackAccess(req, res);
  // 生命周期只用于 499 排障：进入网关即建立起点，之后只在里程碑更新内存状态。
  ctx.setAccessLifecycle(res, tracker);
  tracker.enter();
  ctx.setAccessContext(res, {
    kind: 'ai',
    targetType: 'aggregate',
    slug: '',
    variant: 'unknown',
    detail: { request_id: requestId },
  });

  const target = parseGatewayTarget(pathname);
  if (!target) {
    sendAnthropicError(res, 404, 'Not Found', AI_CORS_HEADERS);
    return true;
  }
  const { slug, rest } = target;
  ctx.setAccessContext(res, { slug, variant: rest || 'info' });

  const gw = createGatewayState({ req, res, query, slug, rest, requestId, ctx });
  if (!gw) return true;
  // 探测豁免只覆盖「HEAD/GET + 规范化后恰为 /api/hello」这一格，且在聚合状态检查之后：
  // 聚合不存在 / 停用 / 已到期 / 无访问密钥仍回 404。带了凭据照常校验，
  // 通过后同样回探活响应（不再落到路由的 404）。
  if (isGatewayProbe(gw)) {
    if (hasGatewayCredentials(gw) && !authorizeGateway(gw)) return true;
    sendGatewayProbe(gw);
    return true;
  }
  if (!authorizeGateway(gw)) return true;
  Object.assign(gw, createRouteRuntime(gw));

  if (handleModelRoutes(gw)) return true;
  if (await handleNonChatRoutes(gw)) return true;
  if (await handleChatRoutes(gw)) return true;
  gw.sendGatewayError(404, 'Not Found', AI_CORS_HEADERS);
  return true;
}

async function handleAiGateway(req, res, pathname, query, ctx) {
  if (pathname !== '/cc' && !pathname.startsWith('/cc/')) return false;
  const tracker = createAbortTracker({
    onCandidate: (candidate) => recordGatewayCandidate(res, candidate, ctx.setAccessContext),
    onUpstreamKey: (key) => recordGatewayUpstreamKey(res, key, ctx.setAccessContext),
  });
  return runWithAbortTracker(tracker, () =>
    dispatchGatewayRequest(req, res, pathname, query, ctx, tracker),
  );
}

export function createAiGatewayHandler(deps) {
  const runtime = deps.gatewayRuntime || createLegacyGatewayRuntime(deps.runtime);
  const context = { ...deps, gatewayRuntime: runtime };
  return {
    handleAiGateway: (req, res, pathname, query) =>
      handleAiGateway(req, res, pathname, query, context),
  };
}
