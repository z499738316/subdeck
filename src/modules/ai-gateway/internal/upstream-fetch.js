import { AiUpstreamError } from '../errors.js';
import { outboundFetch } from '../../../infra/outbound-http.js';
import { activeAbortTracker } from '../abort-tracker.js';
import {
  ERROR_BODY_LIMIT,
  ERROR_BODY_TIMEOUT_MS,
  MAX_UPSTREAM_BYTES,
  UPSTREAM_TIMEOUT_MS,
} from '../constants.js';
import {
  buildUpstreamUrl,
  guardUpstreamUrl,
  mapUpstreamFailure,
  nonChatRetryable,
  nonChatUpstreamStatus,
  rawRequestHeaders,
  readLimitedText,
  requestHeaders,
  safeRetryAfter,
  sanitizeUpstreamError,
  upstreamRedactValues,
  upstreamSecretCandidates,
} from './http-primitives.js';

function createUpstreamAbort(timeoutMs, signal) {
  const controller = new AbortController();
  const state = { timedOut: false };
  const timer = setTimeout(
    () => {
      state.timedOut = true;
      controller.abort();
    },
    Math.max(1000, Number(timeoutMs) || UPSTREAM_TIMEOUT_MS),
  );
  if (typeof timer.unref === 'function') timer.unref();

  const signals = [controller.signal];
  if (signal) signals.push(signal);
  const combined =
    signals.length > 1 && typeof AbortSignal.any === 'function'
      ? AbortSignal.any(signals)
      : controller.signal;
  return { timer, state, combined };
}

/** 生命周期观测失败不能影响上游请求本身。 */
function notifyAbortTracker(notify) {
  try {
    const tracker = activeAbortTracker();
    if (tracker) notify(tracker);
  } catch {
    /* 观测失败不影响上游请求 */
  }
}

async function fetchWithAbort(
  url,
  options,
  { timer, state, signal, keyInfo = null, fetchImpl = null },
) {
  let response;
  try {
    // 真正调用 fetch 前记录本次密钥标识与尝试次数；收到响应头即记状态（含失败状态）。
    notifyAbortTracker((tracker) => {
      if (keyInfo) tracker.upstreamKeySelected(keyInfo);
      tracker.upstreamRequestSent();
    });
    response = await (fetchImpl || outboundFetch)(url, options);
  } catch (err) {
    if (signal?.aborted) throw err;
    if (state.timedOut) {
      throw new AiUpstreamError('上游接口响应超时', {
        status: 504,
        retryable: true,
      });
    }
    throw new AiUpstreamError('无法连接上游接口，请检查地址与网络', {
      status: 502,
      retryable: true,
    });
  } finally {
    clearTimeout(timer);
  }
  notifyAbortTracker((tracker) => tracker.upstreamHeadersReceived(response.status));
  return response;
}

async function assertNoRedirect(response) {
  if (response.status < 300 || response.status >= 400) return;
  await readLimitedText(response, 1024, { timeoutMs: ERROR_BODY_TIMEOUT_MS }).catch(() => '');
  throw new AiUpstreamError('上游返回重定向，请直接填写最终接口地址', {
    status: 502,
    upstreamStatus: response.status,
    retryable: true,
  });
}

async function assertDeclaredSize(response, maxBytes, message) {
  const declared = Number(response.headers.get('content-length') || 0);
  if (declared <= maxBytes) return;
  await response.body?.cancel().catch(() => {});
  throw new AiUpstreamError(message, {
    status: 502,
    upstreamStatus: response.status,
    retryable: true,
  });
}

async function throwJsonUpstreamFailure(response, { apiKey, redactValues }) {
  if (response.ok) return;
  const text = await readLimitedText(response, ERROR_BODY_LIMIT, {
    timeoutMs: ERROR_BODY_TIMEOUT_MS,
  }).catch(() => '');
  const detail = sanitizeUpstreamError(text, upstreamSecretCandidates(apiKey), redactValues);
  const mapped = mapUpstreamFailure(response.status);
  throw new AiUpstreamError(mapped.message, {
    status: mapped.status,
    upstreamStatus: response.status,
    retryable: mapped.retryable,
    detail,
    retryAfter:
      mapped.status === 429
        ? safeRetryAfter(response.headers.get('retry-after'), { integerOnly: true })
        : '',
  });
}

/**
 * 调用一个上游。只等待响应头（流式响应不设整体超时），返回原始 Response。
 * 禁止自动跟随重定向，避免把 API Key 带到未知地址。
 */
export async function fetchAiUpstream({
  ai,
  apiKey,
  body,
  stream,
  clientHeaders = {},
  signal,
  timeoutMs = UPSTREAM_TIMEOUT_MS,
  endpoint = 'messages',
  endpointPath = '',
  method = 'POST',
  wire = ai?.protocol,
  keyInfo = null,
  fetchImpl = null,
}) {
  const url = buildUpstreamUrl(ai, endpoint, endpointPath);
  const redactValues = upstreamRedactValues(ai, url);
  const target = await guardUpstreamUrl(ai, url);

  const abort = createUpstreamAbort(timeoutMs, signal);
  const httpMethod = String(method || 'POST').toUpperCase();
  const hasBody = httpMethod !== 'GET' && httpMethod !== 'HEAD';
  const headers = requestHeaders(ai, apiKey, { stream, clientHeaders, wire });
  if (hasBody) headers['content-type'] = 'application/json';

  const response = await fetchWithAbort(
    target,
    {
      method: httpMethod,
      headers,
      body: hasBody ? JSON.stringify(body) : undefined,
      redirect: 'manual',
      signal: abort.combined,
    },
    { ...abort, signal, keyInfo, fetchImpl },
  );

  await assertNoRedirect(response);
  await throwJsonUpstreamFailure(response, { apiKey, redactValues });
  await assertDeclaredSize(response, MAX_UPSTREAM_BYTES, '上游响应超过 32 MB 限制');
  return response;
}

/** 非对话状态映射：适配器 statusMap > badGatewayStatuses > 通用 4xx 保留。 */
function rawFailureStatus(response, { badGatewayStatuses, statusMap }) {
  const forceBadGateway =
    Array.isArray(badGatewayStatuses) && badGatewayStatuses.includes(response.status);
  if (statusMap && Object.hasOwn(statusMap, response.status)) {
    return Number(statusMap[response.status]) || 502;
  }
  return forceBadGateway ? 502 : nonChatUpstreamStatus(response.status);
}

/** 429 尽量透传上游 Retry-After；只接受单行短值，避免头注入。 */
function rawRetryHeaders(response, mappedStatus) {
  const retryAfter = safeRetryAfter(response.headers.get('retry-after'));
  return mappedStatus === 429 && retryAfter ? { 'retry-after': retryAfter } : null;
}

async function throwRawUpstreamFailure(
  response,
  { apiKey, redactValues, authFailureHint, badGatewayStatuses, statusMap },
) {
  if (response.ok) return;
  const text = await readLimitedText(response, ERROR_BODY_LIMIT, {
    timeoutMs: ERROR_BODY_TIMEOUT_MS,
  }).catch(() => '');
  const detail = sanitizeUpstreamError(text, upstreamSecretCandidates(apiKey), redactValues);
  const authFailure = response.status === 401 || response.status === 403;
  const hint = authFailure && authFailureHint ? `；${authFailureHint}` : '';
  // 适配器可把上游状态映射成网关契约状态（例如 v1/v3/minimax 413/422→400）。
  const mappedStatus = rawFailureStatus(response, { badGatewayStatuses, statusMap });
  throw new AiUpstreamError(`AI 上游返回错误（HTTP ${response.status}）${hint}`, {
    status: mappedStatus,
    upstreamStatus: response.status,
    retryable: nonChatRetryable(response.status),
    detail,
    headers: rawRetryHeaders(response, mappedStatus),
  });
}

/**
 * 非对话上游转发：支持原始字节与 multipart，不序列化 JSON。
 * 与 fetchAiUpstream 共用 SSRF / 禁止重定向 / 脱敏策略；不改动对话链路。
 */
export async function fetchAiUpstreamRaw({
  ai,
  apiKey,
  body = null,
  contentType = '',
  clientHeaders = {},
  signal,
  timeoutMs = UPSTREAM_TIMEOUT_MS,
  endpointPath = '',
  method = 'POST',
  maxResponseBytes = MAX_UPSTREAM_BYTES,
  accept = 'application/json',
  headers: extraHeaders = null,
  authorization = true,
  authFailureHint = '',
  badGatewayStatuses = null,
  statusMap = null,
  keyInfo = null,
  fetchImpl = null,
}) {
  void clientHeaders;
  const url = buildUpstreamUrl(ai, 'messages', endpointPath);
  const redactValues = upstreamRedactValues(ai, url);
  const target = await guardUpstreamUrl(ai, url);

  const abort = createUpstreamAbort(timeoutMs, signal);
  const httpMethod = String(method || 'POST').toUpperCase();
  const hasBody = body != null && httpMethod !== 'GET' && httpMethod !== 'HEAD';
  const isFormData = typeof FormData !== 'undefined' && body instanceof FormData;
  const headers = rawRequestHeaders(ai, apiKey, {
    contentType: isFormData ? '' : hasBody ? contentType || 'application/octet-stream' : '',
    accept,
    authorization,
    extraHeaders,
  });

  const response = await fetchWithAbort(
    target,
    {
      method: httpMethod,
      headers,
      body: hasBody ? body : undefined,
      redirect: 'manual',
      signal: abort.combined,
    },
    { ...abort, signal, keyInfo, fetchImpl },
  );

  await assertNoRedirect(response);
  await throwRawUpstreamFailure(response, {
    apiKey,
    redactValues,
    authFailureHint,
    badGatewayStatuses,
    statusMap,
  });
  const limitMb = Math.round(maxResponseBytes / (1024 * 1024));
  await assertDeclaredSize(response, maxResponseBytes, `上游响应超过 ${limitMb} MB 限制`);
  return response;
}
