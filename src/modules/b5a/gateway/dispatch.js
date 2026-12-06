/*
 * B5a `/cc` 公开网关分发（3.0）：严格前缀、逐方法 hijack、runtime 注入。
 * 协议面与旧实现逐字节一致；本文件不 import 旧 db/crypto/settings/logs/通知。
 */
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { isAggregateExpired } from '../../../shared/aggregate-expiry.js';
import {
  AI_CORS_HEADERS,
  collectGatewayTokens,
  createAbortTracker,
  gatewayModelList,
  recordGatewayCandidate,
  recordGatewayUpstreamKey,
  runWithAbortTracker,
  sendAnthropicError,
  sendGatewayInfo as sendGatewayInfoCore,
  sendOpenAiError,
} from '../../ai-gateway/core.js';
import { createRequestLog } from './access-log.js';
import { createSendFailure } from './dispatch-errors.js';
import { handleChatRoutes, handleNonChatRoutes } from './dispatch-routes.js';

const PROBE_PATH = '/api/hello';

function rawPathname(rawUrl) {
  const text = String(rawUrl ?? '');
  const index = text.indexOf('?');
  return index < 0 ? text : text.slice(0, index);
}

function rawQuery(rawUrl) {
  const text = String(rawUrl ?? '');
  const index = text.indexOf('?');
  return index < 0 ? '' : text.slice(index + 1);
}

function safeEqualText(expected, actual) {
  const left = Buffer.from(String(expected ?? ''));
  const right = Buffer.from(String(actual ?? ''));
  if (left.length !== right.length || left.length === 0) return false;
  return timingSafeEqual(left, right);
}

function parseTarget(pathname) {
  const match = pathname.match(/^\/(?:cc|ai)\/([A-Za-z0-9._-]+)(\/.*)?$/);
  if (!match) return null;
  const slug = match[1];
  let rest = match[2] || '';
  if (rest.endsWith('/')) rest = rest.replace(/\/+$/, '');
  return { slug, rest };
}

export function isOpenAiInbound(rest) {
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

function methodNotAllowed(gw, allow) {
  sendOpenAiError(gw.res, 405, 'Method Not Allowed', { ...AI_CORS_HEADERS, Allow: allow });
}

function sendModelsMethodNotAllowed(gw) {
  sendAnthropicError(gw.res, 405, 'Method Not Allowed', {
    ...AI_CORS_HEADERS,
    Allow: 'GET, HEAD',
  });
}

function sendModelList(gw) {
  const { res, aggregate, runtime } = gw;
  const data = gatewayModelList(aggregate, runtime.lookupResource, runtime.hasEnabledKey);
  res.writeHead(200, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(
    JSON.stringify({
      object: 'list',
      data,
      has_more: false,
      first_id: data[0]?.id ?? null,
      last_id: data[data.length - 1]?.id ?? null,
    }),
  );
}

function sendSingleModel(gw) {
  const { res, rest, aggregate, runtime } = gw;
  let modelId;
  try {
    modelId = decodeURIComponent(rest.slice('/v1/models/'.length));
  } catch {
    sendAnthropicError(res, 400, '模型 ID 不合法', AI_CORS_HEADERS);
    return;
  }
  const model = gatewayModelList(aggregate, runtime.lookupResource, runtime.hasEnabledKey).find(
    (item) => item.id === modelId,
  );
  if (!model) {
    sendAnthropicError(res, 404, '模型不存在', AI_CORS_HEADERS);
    return;
  }
  res.writeHead(200, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(model));
}

function sendHeadJson(res) {
  res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
  res.end();
}

function handleModelRoutes(gw) {
  const { req, rest, aggregate, runtime } = gw;
  if (!rest) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendModelsMethodNotAllowed(gw);
      return true;
    }
    if (req.method === 'HEAD') {
      sendHeadJson(gw.res);
      return true;
    }
    sendGatewayInfoCore(gw.res, aggregate, runtime.lookupResource);
    return true;
  }
  if (rest === '/v1/models') {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendModelsMethodNotAllowed(gw);
      return true;
    }
    if (req.method === 'HEAD') {
      sendHeadJson(gw.res);
      return true;
    }
    sendModelList(gw);
    return true;
  }
  if (!rest.startsWith('/v1/models/')) return false;
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendModelsMethodNotAllowed(gw);
    return true;
  }
  sendSingleModel(gw);
  return true;
}

function buildGatewayContext({
  req,
  res,
  rawUrl,
  pathname,
  rest,
  aggregate,
  requestId,
  runtime,
  log,
  fastifyRequest,
}) {
  const queryToken = new URLSearchParams(rawQuery(rawUrl)).get('token') || '';
  const sendGatewayError = (status, message, headers = {}, errorExtra = null) => {
    const extra = { ...headers, 'request-id': requestId, 'x-request-id': requestId };
    if (isOpenAiInbound(restOf(pathname))) {
      sendOpenAiError(res, status, message, extra, errorExtra);
    } else {
      sendAnthropicError(res, status, message, extra, errorExtra);
    }
  };
  const gw = {
    req,
    res,
    fastifyRequest,
    rawUrl,
    pathname,
    rest,
    aggregate,
    requestId,
    runtime,
    log,
    queryToken,
    openAiInbound: isOpenAiInbound(rest),
    nonChatInbound:
      isOpenAiInbound(rest) &&
      rest !== '/v1/chat/completions' &&
      rest !== '/v1/responses' &&
      rest !== '/v1/responses/compact',
  };
  gw.sendGatewayError = sendGatewayError;
  gw.sendGatewayFailure = createSendFailure(gw.nonChatInbound, sendGatewayError);
  gw.methodNotAllowed = (allow) => methodNotAllowed(gw, allow);
  return gw;
}

function restOf(pathname) {
  const target = parseTarget(pathname);
  return target ? target.rest : '';
}

function sendProbe(gw) {
  const { req, res, log } = gw;
  log.setContext({ variant: PROBE_PATH });
  res.writeHead(200, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(req.method === 'HEAD' ? undefined : JSON.stringify({ ok: true }));
}

function authorize(gw) {
  const credentials = collectGatewayTokens(gw.req.headers, gw.queryToken);
  const authorized = credentials.some((token) => safeEqualText(gw.aggregate.accessToken, token));
  return { credentials, authorized };
}

async function handleTargetRequest(gw) {
  const { req, rest } = gw;
  const { credentials, authorized } = authorize(gw);
  if (rest === PROBE_PATH && (req.method === 'GET' || req.method === 'HEAD')) {
    if (credentials.length > 0 && !authorized) {
      gw.sendGatewayError(401, '无效的网关访问密钥', {
        ...AI_CORS_HEADERS,
        'WWW-Authenticate': 'Bearer',
      });
      return;
    }
    sendProbe(gw);
    return;
  }
  if (!authorized) {
    gw.sendGatewayError(401, '无效的网关访问密钥', {
      ...AI_CORS_HEADERS,
      'WWW-Authenticate': 'Bearer',
    });
    return;
  }
  await dispatchAuthorized(gw);
}

function dispatchAuthorized(gw) {
  if (handleModelRoutes(gw)) return;
  return handleNonChatRoutes(gw).then((done) => {
    if (done) return;
    return handleChatRoutes(gw).then((chatDone) => {
      if (!chatDone) gw.sendGatewayError(404, 'Not Found', AI_CORS_HEADERS);
    });
  });
}

function sendRootNotFound(res, requestId) {
  sendAnthropicError(res, 404, 'Not Found', {
    'Cache-Control': 'no-store',
    'request-id': requestId,
    'x-request-id': requestId,
  });
}

async function handleRootRequest({
  req,
  res,
  rawUrl,
  pathname,
  requestId,
  runtime,
  log,
  fastifyRequest,
}) {
  if (['/cc', '/cc/', '/ai', '/ai/'].includes(pathname)) {
    sendRootNotFound(res, requestId);
    return;
  }
  const target = parseTarget(pathname);
  if (!target) {
    sendAnthropicError(res, 404, 'Not Found', {
      ...AI_CORS_HEADERS,
      'Cache-Control': 'no-store',
      'request-id': requestId,
      'x-request-id': requestId,
    });
    return;
  }
  const { slug, rest } = target;
  log.setContext({ slug, variant: rest || 'info' });
  const aggregate = runtime.findAggregateBySlugAndKind(slug, 'ai');
  const usable =
    aggregate &&
    aggregate.enabled &&
    !isAggregateExpired(aggregate.expiresAt) &&
    Boolean(aggregate.accessToken);
  if (!usable) {
    // 聚合不可用先于鉴权；错误信封按路径所属协议家族选择（旧实现 parity）。
    const extra = {
      ...AI_CORS_HEADERS,
      'Cache-Control': 'no-store',
      'request-id': requestId,
      'x-request-id': requestId,
    };
    if (isOpenAiInbound(rest)) sendOpenAiError(res, 404, 'Not Found', extra);
    else sendAnthropicError(res, 404, 'Not Found', extra);
    return;
  }
  log.setContext({ targetId: aggregate.id, targetName: aggregate.name, slug: aggregate.slug });
  const gw = buildGatewayContext({
    fastifyRequest,
    req,
    res,
    rawUrl,
    pathname,
    rest,
    aggregate,
    requestId,
    runtime,
    log,
  });
  await handleTargetRequest(gw);
}

function ccBaseHeaders(requestId) {
  return {
    ...AI_CORS_HEADERS,
    'request-id': requestId,
    'x-request-id': requestId,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
  };
}

export function createCcDispatcher({ runtime, accessLogWriter }) {
  if (!runtime || typeof runtime.findAggregateBySlugAndKind !== 'function') {
    throw new Error('CC dispatcher 需要 B5a gateway runtime');
  }
  return async function dispatch(req, res, rawUrl, fastifyRequest) {
    const requestId = randomUUID();
    for (const [key, value] of Object.entries(ccBaseHeaders(requestId))) {
      res.setHeader(key, value);
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }
    const log = createRequestLog({ request: req, res, writer: accessLogWriter, now: runtime.now });
    log.setRequestId(requestId);
    log.setContext({
      kind: 'ai',
      targetType: 'aggregate',
      slug: '',
      variant: 'unknown',
      detail: { request_id: requestId },
    });
    const tracker = createAbortTracker({
      onCandidate: (candidate) => recordGatewayCandidate(res, candidate, log.setContext),
      onUpstreamKey: (key) => recordGatewayUpstreamKey(res, key, log.setContext),
    });
    log.setLifecycle(tracker);
    tracker.enter();
    try {
      await runWithAbortTracker(tracker, () =>
        handleRootRequest({
          req,
          res,
          rawUrl,
          pathname: rawPathname(rawUrl),
          requestId,
          runtime,
          log,
          fastifyRequest,
        }),
      );
    } catch {
      if (!res.headersSent) {
        const target = parseTarget(rawPathname(rawUrl));
        const extra = { ...AI_CORS_HEADERS, 'request-id': requestId, 'x-request-id': requestId };
        if (target && isOpenAiInbound(target.rest))
          sendOpenAiError(res, 500, '网关内部错误', extra);
        else sendAnthropicError(res, 500, '网关内部错误', extra);
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  };
}
