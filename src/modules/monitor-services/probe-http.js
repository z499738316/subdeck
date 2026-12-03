/*
 * HTTP(S) 探测（R-02/R-03/R-08）。
 *
 * 手动逐跳重定向（≤5），每跳重新解析并校验地址；连接固定使用已校验 IP，
 * Host/SNI 仍为原域名，不在连接阶段二次 DNS。只 GET/HEAD，固定 UA/Accept，
 * 无 Cookie/Authorization/自定义头/请求体，不使用系统代理；响应头到达即判定，
 * 不读取/保存正文（远低于 64 KiB 上限），TLS 默认校验且不可关闭。
 */
import http from 'node:http';
import https from 'node:https';
import { VERSION } from '../../infra/config.js';
import { normalizeHostname, parseIpv4, parseIpv6 } from './target-guard.js';
import { classifyError, familyOf, revalidateTarget } from './validation.js';

export const MAX_REDIRECTS = 5;
export const USER_AGENT = `Subdeck-Monitor/${VERSION}`;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function nowMs(deps) {
  return typeof deps?.now === 'function' ? deps.now() : Date.now();
}

function failure(errorType, redirects = 0) {
  return {
    ok: false,
    responseMs: null,
    errorType,
    httpStatus: 0,
    certExpiresAt: null,
    redirects,
  };
}

function certExpiryOf(res) {
  try {
    const cert = res.socket?.getPeerCertificate?.();
    if (!cert || !cert.valid_to) return null;
    const parsed = Date.parse(cert.valid_to);
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
  } catch {
    return null;
  }
}

function requestOptions(url, resolvedAddress, method, deps) {
  const isHttps = url.protocol === 'https:';
  const hostname = normalizeHostname(url.hostname);
  const options = {
    host: resolvedAddress.address,
    family: resolvedAddress.family || familyOf(resolvedAddress.address),
    port: url.port ? Number(url.port) : isHttps ? 443 : 80,
    path: `${url.pathname || '/'}${url.search}`,
    method,
    headers: { Host: url.host, 'User-Agent': USER_AGENT, Accept: '*/*' },
    agent: false,
    rejectUnauthorized: true,
  };
  if (isHttps) {
    if (parseIpv4(hostname) === null && parseIpv6(hostname) === null) {
      options.servername = hostname;
    }
    if (deps?.ca) options.ca = deps.ca;
  }
  return options;
}

function requestHop(url, resolved, method, deadline, deps) {
  return new Promise((resolve) => {
    const timeout = Math.max(1, deadline - nowMs(deps));
    const isHttps = url.protocol === 'https:';
    const requestFn = isHttps
      ? deps?.httpsRequest || https.request
      : deps?.httpRequest || http.request;
    let settled = false;
    let timer = null;
    let request = null;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(value);
    };
    timer = setTimeout(() => {
      const error = new Error('request timeout');
      error.code = 'ETIMEDOUT';
      try {
        request?.destroy(error);
      } catch {
        /* ignore */
      }
      finish({ errorType: 'timeout' });
    }, timeout);
    if (typeof timer.unref === 'function') timer.unref();
    try {
      const options = requestOptions(url, resolved.addresses[0], method, deps);
      request = requestFn(options, (res) => {
        const statusCode = Number(res.statusCode) || 0;
        const headers = res.headers;
        const certExpiresAt = isHttps ? certExpiryOf(res) : null;
        res.on('error', () => {});
        // 不读取正文：销毁响应即可，满足 ≤64 KiB 且不保存正文。
        res.destroy();
        finish({ statusCode, headers, certExpiresAt });
      });
      request.on('error', (err) => finish({ errorType: classifyError(err) }));
      request.end();
    } catch (err) {
      finish({ errorType: classifyError(err) });
    }
  });
}

/** 计算重定向目标；拒绝非 http(s)、userinfo、fragment、控制字符与超长。 */
export function resolveRedirect(current, location) {
  if (typeof location !== 'string' || !location.trim()) return { ok: false, errorType: 'redirect' };
  // eslint-disable-next-line no-control-regex -- 拒绝 Location 中的控制字符
  if (/[\u0000-\u001f\u007f]/.test(location) || location.length > 2000) {
    return { ok: false, errorType: 'redirect' };
  }
  let next;
  try {
    next = new URL(location, current);
  } catch {
    return { ok: false, errorType: 'redirect' };
  }
  if (next.protocol !== 'http:' && next.protocol !== 'https:') {
    return { ok: false, errorType: 'redirect' };
  }
  if (next.username || next.password) return { ok: false, errorType: 'redirect' };
  if (next.hash) return { ok: false, errorType: 'redirect' };
  if (!next.hostname) return { ok: false, errorType: 'redirect' };
  return { ok: true, url: next.toString() };
}

/**
 * 单次探测尝试（含重定向链）。deps: { resolver, httpRequest, httpsRequest, ca, now }。
 * 返回 { ok, responseMs, errorType, httpStatus, certExpiresAt, redirects }。
 */
export async function probeHttp(target, options = {}) {
  const { method = 'GET', expectedStatus = 200, timeoutMs = 10_000, deps = {} } = options;
  const deadline = nowMs(deps) + timeoutMs;
  let current = String(target);
  let redirects = 0;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const remaining = deadline - nowMs(deps);
    if (remaining <= 0) return failure('timeout', redirects);
    const hopStart = nowMs(deps);
    const resolved = await revalidateTarget('http', current, {
      resolver: deps.resolver,
      timeoutMs: remaining,
    });
    if (!resolved.ok) return failure(resolved.errorType, redirects);
    let url;
    try {
      url = new URL(current);
    } catch {
      return failure('invalid_target', redirects);
    }
    const outcome = await requestHop(url, resolved, method, deadline, deps);
    if (outcome.errorType) return failure(outcome.errorType, redirects);
    if (REDIRECT_STATUSES.has(outcome.statusCode)) {
      if (redirects >= MAX_REDIRECTS) return failure('redirect', redirects);
      const next = resolveRedirect(current, outcome.headers?.location);
      if (!next.ok) return failure(next.errorType, redirects);
      redirects += 1;
      current = next.url;
      continue;
    }
    const ok = outcome.statusCode === expectedStatus;
    return {
      ok,
      responseMs: Math.max(0, Math.round(nowMs(deps) - hopStart)),
      errorType: ok ? '' : 'http_status',
      httpStatus: outcome.statusCode,
      certExpiresAt: outcome.certExpiresAt || null,
      redirects,
    };
  }
  return failure('redirect', redirects);
}
