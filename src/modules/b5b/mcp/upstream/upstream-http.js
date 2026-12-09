/**
 * MCP 上游 HTTP 出站基础件（3.0-B5b）：错误类型、超时、逐跳安全校验与手动重定向跟随。
 *
 * 所有请求经注入的 deps.fetchImpl 发出；每跳重定向都重新 assertSafeTarget，
 * 跨源剥离与方法改写口径与 shared/redirect-headers 一致。
 */
import { buildRedirectRequest, isFollowableRedirect } from '../../../../shared/redirect-headers.js';
import { assertSafeUrl } from '../../../tvbox/core/index.js';
import { sanitizeUpstreamMessage } from '../text.js';
import { MCP_PROTOCOL_VERSION, MCP_REDIRECT_LIMIT } from './constants.js';

export { MCP_REDIRECT_LIMIT };

export class UpstreamError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'UpstreamError';
    this.code = code;
  }
}

export function sanitizeMessage(value) {
  // 与 lastError/网关错误共用同一脱敏实现，覆盖裸 host/IP、authorization/api_key 等形态。
  return sanitizeUpstreamMessage(value, 200);
}

export function toUpstreamError(err, fallback = 'upstream_unavailable') {
  if (err instanceof UpstreamError) return err;
  const aborted = err?.name === 'AbortError' || err?.code === 'ABORT_ERR';
  return new UpstreamError(aborted ? 'upstream_timeout' : fallback, sanitizeMessage(err?.message));
}

export function isTimeout(err) {
  return err?.name === 'AbortError' || err?.code === 'ABORT_ERR' || err?.code === 'ETIMEDOUT';
}

export function withTimeout(ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1, ms));
  if (typeof timer.unref === 'function') timer.unref();
  return { controller, done: () => clearTimeout(timer) };
}

export async function assertSafeTarget(
  url,
  { allowPrivate, protocols = ['http:', 'https:'], lookup } = {},
) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new UpstreamError('upstream_unavailable', '上游 URL 不合法');
  }
  if (!protocols.includes(parsed.protocol)) {
    throw new UpstreamError('upstream_unavailable', '上游 URL 协议不支持');
  }
  if (parsed.username || parsed.password) {
    throw new UpstreamError('upstream_unavailable', '上游 URL 不允许包含账号密码');
  }
  const probe =
    parsed.protocol === 'ws:'
      ? `http://${parsed.host}${parsed.pathname}${parsed.search}`
      : parsed.protocol === 'wss:'
        ? `https://${parsed.host}${parsed.pathname}${parsed.search}`
        : parsed.toString();
  try {
    // 返回携带本次解析结果的 URL：HTTP/SSE 出站直接用它建立连接。
    const options = { allowPrivate: Boolean(allowPrivate) };
    if (typeof lookup === 'function') options.lookup = lookup;
    return await assertSafeUrl(probe, options);
  } catch {
    throw new UpstreamError('upstream_unavailable', '上游地址被安全策略拒绝');
  }
}

/** 跨源后允许保留的系统默认头（白名单的值来源；不含用户配置值）。 */
export function systemHeaders(protocolVersion = MCP_PROTOCOL_VERSION) {
  return {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    'mcp-protocol-version': protocolVersion,
  };
}

/** 等待 endpoint 的超时拒绝；预先标记已处理，事件流请求失败后 close() 不会产生未处理的拒绝。 */
export function endpointTimeout(signal) {
  const promise = new Promise((_, reject) => {
    signal.addEventListener(
      'abort',
      () => reject(new UpstreamError('upstream_timeout', '等待上游 endpoint 事件超时')),
      { once: true },
    );
  });
  promise.catch(() => null);
  return promise;
}

export async function discardBody(response) {
  try {
    await response.body?.cancel();
  } catch {
    /* ignore */
  }
}

/**
 * 发出 MCP 上游 HTTP 请求并手动跟随重定向。
 *
 * - 只跟随 301/302/303/307/308；其他 3xx 或缺 Location 原样返回给调用方按非 2xx 处理。
 * - 最多跟随 MCP_REDIRECT_LIMIT 次：第 N 次重定向的响应可以成功；第 N+1 次重定向
 *   在发出前就报“上游重定向次数过多”，不会再发请求。
 * - 每一跳发出前做 assertSafeTarget；方法/body 按 fetch 规范改写；跨源后只带系统默认头，
 *   一旦剥离不再恢复（后续每跳基于当前头）。
 * - 返回 { response, crossOrigin }：crossOrigin 表示全程是否离开过 url 的源（含首跳本身跨源）。
 */
export async function fetchUpstream(
  deps,
  url,
  { allowPrivate, method, headers, body, signal, crossOrigin = false },
) {
  const fetchImpl = deps?.fetchImpl;
  if (typeof fetchImpl !== 'function') {
    throw new UpstreamError('upstream_unavailable', '缺少上游 fetch 实现');
  }
  let request = { url, method, headers, body };
  let leftOrigin = crossOrigin;
  for (let redirects = 0; ; redirects += 1) {
    // 每一跳（含首跳与重连后的 POST）都在发出前独立校验并固定该跳地址：
    // 不依赖建会话时的一次校验，DNS 在长会话中变化也不会连到新地址。
    const target = await assertSafeTarget(request.url, { allowPrivate, lookup: deps.dnsLookup });
    const response = await fetchImpl(target, {
      method: request.method,
      headers: request.headers,
      body: request.body,
      redirect: 'manual',
      signal,
    });
    if (!isFollowableRedirect(response.status)) return { response, crossOrigin: leftOrigin };
    const location = response.headers.get('location');
    if (!location) return { response, crossOrigin: leftOrigin };
    await discardBody(response);
    if (redirects >= MCP_REDIRECT_LIMIT) {
      throw new UpstreamError('upstream_protocol_error', '上游重定向次数过多');
    }
    let nextUrl;
    try {
      nextUrl = new URL(location, request.url).toString();
    } catch {
      throw new UpstreamError('upstream_unavailable', '上游 URL 不合法');
    }
    const next = buildRedirectRequest({
      status: response.status,
      fromUrl: request.url,
      toUrl: nextUrl,
      method: request.method,
      headers: request.headers,
      body: request.body,
      safeDefaults: systemHeaders(deps.MCP_PROTOCOL_VERSION),
    });
    if (next.crossOrigin) leftOrigin = true;
    request = { url: nextUrl, method: next.method, headers: next.headers, body: next.body };
  }
}
