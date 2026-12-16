/*
 * B5a `/ai` 公开网关分发（3.0）：严格前缀、逐方法 hijack、runtime 注入。
 * 协议面与旧实现逐字节一致；本文件不 import 旧 db/crypto/settings/logs/通知。
 */
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { isAggregateExpired } from '../../../shared/aggregate-expiry.js';
import { HttpError } from '../../../infra/errors.js';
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
import { cleanKeyName } from '../../b3b/aggregates/access-keys/model.js';
import { QUOTA_ERROR_CODES, createGatewayQuota } from './quota.js';
import { createRequestLog } from './access-log.js';
import type { AccessLogWriter, NodeResponseLike } from './access-log.js';
import { createSendFailure } from './dispatch-errors.js';
import type { SendGatewayError } from './dispatch-errors.js';
import { handleChatRoutes, handleNonChatRoutes } from './dispatch-routes.js';
import type {
  BuildContextInput,
  GatewayContext,
  GatewayRequestLike,
  GatewayRuntime,
  MultipartRequest,
  QuotaStateApi,
  SamplingHooks,
} from './dispatch-routes.js';

const PROBE_PATH = '/api/hello';

type DispatchFunction = (
  req: GatewayRequestLike,
  res: NodeResponseLike,
  rawUrl: string,
  fastifyRequest: MultipartRequest,
) => unknown;

type RootRequestInput = Omit<BuildContextInput, 'rest' | 'aggregate'> & {
  tracker: unknown;
  sampling: SamplingHooks | null;
};

interface DispatchDeps {
  runtime: GatewayRuntime;
  accessLogWriter: AccessLogWriter;
  quota: QuotaStateApi;
  sampling: SamplingHooks | null;
}

// 计入 RPM/并发/密钥统计的 AI 路由；网关信息、/v1/models、视频查询/下载、探活与 OPTIONS 排除。
function isQuotaCountedRoute(rest: string) {
  if (!rest) return false;
  if (rest === '/v1/models' || rest.startsWith('/v1/models/')) return false;
  if (/^\/v1\/videos\/[^/]+$/.test(rest)) return false;
  if (/^\/v1\/videos\/[^/]+\/content$/.test(rest)) return false;
  return true;
}

// 会消耗 token 额度（TPM）的入口；count_tokens 与语音/图像/视频不计 TPM。
const TOKEN_QUOTA_ROUTES = new Set([
  '/v1/chat/completions',
  '/v1/responses',
  '/v1/responses/compact',
  '/v1/messages',
  '/v1/embeddings',
  '/v1/rerank',
  '/v1/moderations',
]);

function quotaError(code: string, retryAfter: unknown) {
  const seconds = Math.min(60, Math.max(1, Number(retryAfter) || 1));
  const message =
    code === QUOTA_ERROR_CODES.rpm
      ? `访问密钥请求频率超限，请 ${seconds} 秒后重试`
      : code === QUOTA_ERROR_CODES.tpm
        ? `访问密钥 Token 速率超限，请 ${seconds} 秒后重试`
        : '访问密钥并发超限，请 1 秒后重试';
  return new HttpError(429, message, {
    code,
    headers: { ...AI_CORS_HEADERS, 'Retry-After': String(seconds) },
    error: { code, retryAfter: seconds },
  });
}

function enforceAccessQuota(gw: GatewayContext) {
  const key = gw.accessKey;
  if (!key || !key.quota || !key.quota.enabled) {
    if (key) gw.quotaState.forget(key.id);
    return null;
  }
  // 预算优先：配额启用时先做一次聚合预算预检；命中即返回预算错误。
  try {
    const block = gw.runtime.checkBudgetScope({
      scopeType: 'aggregate',
      scopeId: gw.aggregate?.id || 0,
      name: gw.aggregate?.name || '',
      budget: gw.aggregate?.config?.budget,
      tokenBudget: true,
    });
    if (block) return gw.runtime.budgetHttpError(block);
  } catch {
    /* 预算检查异常按未命中处理，不阻断配额判定 */
  }
  const decision = gw.quotaState.checkAndAcquire({
    keyId: key.id,
    quota: key.quota,
    checkTpm: Boolean(gw.quotaTokenRoute),
  });
  // 拒绝分支（ok=false）的三个 return 都带 code/retryAfter；这里的 '' 仅为类型收窄，不改变运行期。
  if (!decision.ok) return quotaError(decision.code || '', decision.retryAfter);
  const slot = decision.slot;
  if (slot) {
    const release = () => gw.quotaState.release(slot);
    gw.res.once('finish', release);
    gw.res.once('close', release);
  }
  return null;
}

function rawPathname(rawUrl: string) {
  const text = String(rawUrl ?? '');
  const index = text.indexOf('?');
  return index < 0 ? text : text.slice(0, index);
}

function rawQuery(rawUrl: string) {
  const text = String(rawUrl ?? '');
  const index = text.indexOf('?');
  return index < 0 ? '' : text.slice(index + 1);
}

function safeEqualText(expected: unknown, actual: unknown) {
  const left = Buffer.from(String(expected ?? ''));
  const right = Buffer.from(String(actual ?? ''));
  if (left.length !== right.length || left.length === 0) return false;
  return timingSafeEqual(left, right);
}

function parseTarget(pathname: string) {
  const match = pathname.match(/^\/ai\/([A-Za-z0-9._-]+)(\/.*)?$/);
  if (!match) return null;
  const slug = match[1];
  let rest = match[2] || '';
  if (rest.endsWith('/')) rest = rest.replace(/\/+$/, '');
  return { slug, rest };
}

/** sendOpenAiError/sendAnthropicError 的 JS 入参 seam：errorExtra 在 checkJs:false 下被推断为 null，运行期接收对象。 */
type VendorErrorSender = (...args: unknown[]) => void;
const sendOpenAiErrorSeam = sendOpenAiError as VendorErrorSender;
const sendAnthropicErrorSeam = sendAnthropicError as VendorErrorSender;

/** createAbortTracker 的 JS 入参 seam：默认值把回调形参推断为 null，运行期接收函数。 */
type AbortTrackerSeam = (...args: unknown[]) => ReturnType<typeof createAbortTracker>;
const createAbortTrackerSeam = createAbortTracker as AbortTrackerSeam;

export function isOpenAiInbound(rest: string) {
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

function methodNotAllowed(gw: GatewayContext, allow: string) {
  sendOpenAiError(gw.res, 405, 'Method Not Allowed', { ...AI_CORS_HEADERS, Allow: allow });
}

function sendModelsMethodNotAllowed(gw: GatewayContext) {
  sendAnthropicError(gw.res, 405, 'Method Not Allowed', {
    ...AI_CORS_HEADERS,
    Allow: 'GET, HEAD',
  });
}

function sendModelList(gw: GatewayContext) {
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

function sendSingleModel(gw: GatewayContext) {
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

function sendHeadJson(res: NodeResponseLike) {
  res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
  res.end();
}

function handleModelRoutes(gw: GatewayContext) {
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
  quotaState,
}: BuildContextInput) {
  const queryToken = new URLSearchParams(rawQuery(rawUrl)).get('token') || '';
  const sendGatewayError: SendGatewayError = (status, message, headers = {}, errorExtra = null) => {
    const extra = { ...headers, 'request-id': requestId, 'x-request-id': requestId };
    if (isOpenAiInbound(restOf(pathname))) {
      sendOpenAiErrorSeam(res, status, message, extra, errorExtra);
    } else {
      sendAnthropicErrorSeam(res, status, message, extra, errorExtra);
    }
  };
  const nonChatInbound =
    isOpenAiInbound(rest) &&
    rest !== '/v1/chat/completions' &&
    rest !== '/v1/responses' &&
    rest !== '/v1/responses/compact';
  const gw: GatewayContext = {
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
    quotaState,
    accessKey: null,
    quotaTokenRoute: false,
    queryToken,
    openAiInbound: isOpenAiInbound(rest),
    nonChatInbound,
    sendGatewayError,
    sendGatewayFailure: createSendFailure(nonChatInbound, sendGatewayError),
    methodNotAllowed: (allow: string) => methodNotAllowed(gw, allow),
  };
  return gw;
}

function restOf(pathname: string) {
  const target = parseTarget(pathname);
  return target ? target.rest : '';
}

function sendProbe(gw: GatewayContext) {
  const { req, res, log } = gw;
  log.setContext({ variant: PROBE_PATH });
  res.writeHead(200, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(req.method === 'HEAD' ? undefined : JSON.stringify({ ok: true }));
}

function authorize(gw: GatewayContext) {
  const credentials = collectGatewayTokens(gw.req.headers, gw.queryToken);
  if (typeof gw.runtime.authenticateAggregate === 'function') {
    const result = gw.runtime.authenticateAggregate(gw.aggregate, credentials);
    return { credentials, authorized: Boolean(result.allowed), key: result.key || null };
  }
  const authorized = credentials.some((token) => safeEqualText(gw.aggregate.accessToken, token));
  return { credentials, authorized, key: null };
}

function markAccessKey(gw: GatewayContext) {
  const key = gw.accessKey;
  if (!key) return;
  gw.log.setContext({
    detail: { access_key_id: Number(key.id), access_key_name: cleanKeyName(key.name) || undefined },
  });
  if (typeof gw.runtime.recordAccessKeyUsage === 'function') {
    gw.runtime.recordAccessKeyUsage(key.id);
  }
}

async function handleTargetRequest(gw: GatewayContext) {
  const { req, rest } = gw;
  const { credentials, authorized, key } = authorize(gw);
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
  gw.accessKey = key;
  gw.quotaTokenRoute = TOKEN_QUOTA_ROUTES.has(rest);
  // 采样决策在鉴权通过后、预算/配额拒绝之前做：预算 429 也按网关拒绝类别采样。
  gw.samplingCollector = null;
  if (gw.sampling && typeof gw.sampling.begin === 'function') {
    try {
      gw.samplingCollector = gw.sampling.begin({
        requestId: gw.requestId,
        aggregateId: gw.aggregate?.id || 0,
        aggregateName: gw.aggregate?.name || '',
        rest,
        method: req.method,
        res: gw.res,
        tracker: gw.tracker,
      });
    } catch {
      gw.samplingCollector = null;
    }
  }
  if (key && isQuotaCountedRoute(rest)) {
    markAccessKey(gw);
    const rejection = enforceAccessQuota(gw);
    if (rejection) {
      gw.sendGatewayFailure(rejection);
      return;
    }
  }
  await dispatchAuthorized(gw);
}

function dispatchAuthorized(gw: GatewayContext) {
  if (handleModelRoutes(gw)) return;
  return handleNonChatRoutes(gw).then((done) => {
    if (done) return;
    return handleChatRoutes(gw).then((chatDone) => {
      if (!chatDone) gw.sendGatewayError(404, 'Not Found', AI_CORS_HEADERS);
    });
  });
}

function sendFamilyNotFound(res: NodeResponseLike, requestId: string, rest: string) {
  const extra = {
    ...AI_CORS_HEADERS,
    'Cache-Control': 'no-store',
    'request-id': requestId,
    'x-request-id': requestId,
  };
  if (isOpenAiInbound(rest)) sendOpenAiError(res, 404, 'Not Found', extra);
  else sendAnthropicError(res, 404, 'Not Found', extra);
}

function sendRootNotFound(res: NodeResponseLike, requestId: string) {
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
  quotaState,
  tracker,
  sampling,
}: RootRequestInput) {
  if (pathname === '/ai' || pathname === '/ai/') {
    sendRootNotFound(res, requestId);
    return;
  }
  const target = parseTarget(pathname);
  if (!target) {
    sendFamilyNotFound(res, requestId, '');
    return;
  }
  const { slug, rest } = target;
  log.setContext({ slug, variant: rest || 'info' });
  const aggregate = runtime.findAggregateBySlugAndKind(slug, 'ai');
  // 零密钥（none）与停用/到期同样 404；全停用（all_disabled）放行到鉴权，
  // 由统一 401 路径返回与错误密钥逐字节一致的拒绝，探活无凭据仍 200。
  const usable =
    aggregate &&
    aggregate.enabled &&
    !isAggregateExpired(aggregate.expiresAt) &&
    aggregate.accessKeyState !== 'none';
  if (!usable) {
    // 聚合不可用先于鉴权；错误信封按路径所属协议家族选择（旧实现 parity）。
    sendFamilyNotFound(res, requestId, rest);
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
    quotaState,
  });
  gw.tracker = tracker;
  gw.sampling = sampling;
  await handleTargetRequest(gw);
}

function ccBaseHeaders(requestId: string) {
  return {
    ...AI_CORS_HEADERS,
    'request-id': requestId,
    'x-request-id': requestId,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
  };
}

async function runDispatch(
  req: GatewayRequestLike,
  res: NodeResponseLike,
  rawUrl: string,
  fastifyRequest: MultipartRequest,
  deps: DispatchDeps,
) {
  const { runtime, accessLogWriter, quota, sampling } = deps;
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
  const tracker = createAbortTrackerSeam({
    onCandidate: (candidate: unknown) => recordGatewayCandidate(res, candidate, log.setContext),
    onUpstreamKey: (key: unknown) => recordGatewayUpstreamKey(res, key, log.setContext),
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
        quotaState: quota,
        tracker,
        sampling,
      }),
    );
  } catch {
    if (!res.headersSent) {
      const target = parseTarget(rawPathname(rawUrl));
      const extra = { ...AI_CORS_HEADERS, 'request-id': requestId, 'x-request-id': requestId };
      if (target && isOpenAiInbound(target.rest)) sendOpenAiError(res, 500, '网关内部错误', extra);
      else sendAnthropicError(res, 500, '网关内部错误', extra);
    } else if (!res.writableEnded) {
      res.end();
    }
  }
}

export function createCcDispatcher({
  runtime,
  accessLogWriter,
  quotaState = null,
  sampling = null,
}: {
  runtime?: GatewayRuntime;
  accessLogWriter: AccessLogWriter;
  quotaState?: QuotaStateApi | null;
  sampling?: SamplingHooks | null;
}) {
  if (!runtime || typeof runtime.findAggregateBySlugAndKind !== 'function') {
    throw new Error('CC dispatcher 需要 B5a gateway runtime');
  }
  // 配额状态由组合根注入（管理端删除密钥/关闭配额时共用同一实例）；
  // 未注入时按 dispatcher 实例持有（单进程内固定窗口）；重启/重建实例即清零。
  const quota = quotaState || createGatewayQuota({ now: runtime.now });
  const dispatch: DispatchFunction = (req, res, rawUrl, fastifyRequest) =>
    runDispatch(req, res, rawUrl, fastifyRequest, { runtime, accessLogWriter, quota, sampling });
  return Object.assign(dispatch, { quotaState: quota });
}
