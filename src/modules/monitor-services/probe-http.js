/*
 * HTTP(S) 探测（R-02/R-03/R-08/R-14）。
 *
 * 手动逐跳重定向（≤5），每跳重新解析并校验地址；连接固定使用已校验 IP，
 * Host/SNI 仍为原域名，不在连接阶段二次 DNS。只 GET/HEAD，固定 UA/Accept，
 * 无 Cookie/Authorization/自定义头/请求体，不使用系统代理；TLS 默认校验且不可关闭。
 *
 * 4.10.0 起支持可选响应断言：判定顺序固定为状态码 → 响应时间 → 响应头 →
 * 正文，只有配置正文断言（包含/不包含/JSON）且前三步全部通过后才读取正文，
 * 且请求带 `Accept-Encoding: identity`；正文读取上限 256 KiB（UTF-8 字节），
 * 超限立即 destroy 并判 `body_too_large`；压缩/非 UTF-8 判 `body_undecodable`；
 * 读取共用探测总 deadline；不保存、不记录正文。无断言时保持 4.9.0 行为
 * （响应头到达即 destroy，不读正文）。
 */
import http from 'node:http';
import https from 'node:https';
import { VERSION } from '../../infra/config.js';
import {
  MAX_BODY_BYTES,
  evaluateBodyAssertions,
  evaluateHeaderAssertion,
  hasBodyAssertions,
} from './assertions.js';
import { normalizeHostname, parseIpv4, parseIpv6 } from './target-guard.js';
import { classifyError, familyOf, revalidateTarget } from './validation.js';

export const MAX_REDIRECTS = 5;
export const USER_AGENT = `Subdeck-Monitor/${VERSION}`;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const TEXT_DECODER = new TextDecoder('utf-8', { fatal: true });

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
    failureReason: '',
    slowLimitMs: null,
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

function requestOptions(url, resolvedAddress, method, deps, wantBody) {
  const isHttps = url.protocol === 'https:';
  const hostname = normalizeHostname(url.hostname);
  const headers = { Host: url.host, 'User-Agent': USER_AGENT, Accept: '*/*' };
  // 只有需要读取正文时要求不压缩；其余配置保持 4.9.0 请求头。
  if (wantBody) headers['Accept-Encoding'] = 'identity';
  const options = {
    host: resolvedAddress.address,
    family: resolvedAddress.family || familyOf(resolvedAddress.address),
    port: url.port ? Number(url.port) : isHttps ? 443 : 80,
    path: `${url.pathname || '/'}${url.search}`,
    method,
    headers,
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

function bodyError(errorType) {
  return { ok: false, errorType };
}

/** 响应体读取：按字节上限累计，压缩/超限/不可解码直接失败；不保留正文。 */
function createBodyReader(res) {
  const chunks = [];
  let total = 0;
  let settled = false;
  let settle = () => {};
  const promise = new Promise((resolve) => {
    settle = resolve;
  });
  const destroy = () => {
    try {
      res.destroy();
    } catch {
      /* ignore */
    }
  };
  const finish = (value) => {
    if (settled) return;
    settled = true;
    settle(value);
  };
  // 先结算目标错误再销毁连接：destroy 会触发 aborted/error，若先销毁会被
  // 映射成 reset 并覆盖 body_too_large/timeout（4.10.0 返工 D1）。
  const fail = (errorType) => {
    finish(bodyError(errorType));
    destroy();
  };
  const contentEncoding = String(res.headers?.['content-encoding'] || '').toLowerCase();
  if (contentEncoding && contentEncoding !== 'identity') {
    fail('body_undecodable');
    return { promise, fail };
  }
  const declared = Number(res.headers?.['content-length']);
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    fail('body_too_large');
    return { promise, fail };
  }
  res.on('data', (chunk) => {
    if (settled) return;
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > MAX_BODY_BYTES) {
      fail('body_too_large');
      return;
    }
    chunks.push(buffer);
  });
  res.on('end', () => {
    try {
      finish({ ok: true, text: TEXT_DECODER.decode(Buffer.concat(chunks)) });
    } catch {
      finish(bodyError('body_undecodable'));
    }
  });
  res.on('aborted', () => finish(bodyError('reset')));
  res.on('error', () => finish(bodyError('reset')));
  return { promise, fail };
}

function onTimeout(state) {
  const error = new Error('request timeout');
  error.code = 'ETIMEDOUT';
  state.clearTimer();
  // 先结算 timeout 再销毁：销毁触发的 aborted/error 不得覆盖 timeout（D1）。
  state.bodyReader?.fail('timeout');
  state.finish({ errorType: 'timeout' });
  try {
    state.request?.destroy(error);
  } catch {
    /* ignore */
  }
}

function finishWithoutBody(state, res, info) {
  state.clearTimer();
  state.finish(info);
  res.destroy();
}

function startBodyRead(state, res, info) {
  state.bodyReader = createBodyReader(res);
  void state.bodyReader.promise.then(() => state.clearTimer());
  state.finish({ ...info, readBody: () => state.bodyReader.promise });
}

function onResponse(state, res, context) {
  const statusCode = Number(res.statusCode) || 0;
  const headers = res.headers;
  const responseMs = Math.max(0, Math.round(nowMs(context.deps) - context.hopStart));
  const certExpiresAt = context.isHttps ? certExpiryOf(res) : null;
  const redirect = REDIRECT_STATUSES.has(statusCode);
  res.on('error', () => {});
  const info = { statusCode, headers, certExpiresAt, responseMs, redirect };
  if (!context.wantBody || redirect) {
    finishWithoutBody(state, res, info);
    return;
  }
  // 判定顺序固定：状态码 → 响应时间 → 响应头；全部通过后才读取正文。
  // 状态码不符或 slow 时立即断开、正文消费为 0（B-1 红线 / AC-02）。
  if (statusCode !== context.expectedStatus) {
    finishWithoutBody(state, res, info);
    return;
  }
  const slowLimit = Number.isInteger(context.config?.maxResponseMs)
    ? context.config.maxResponseMs
    : null;
  if (slowLimit !== null && responseMs > slowLimit) {
    finishWithoutBody(state, res, info);
    return;
  }
  if (!evaluateHeaderAssertion(context.config, headers).ok) {
    finishWithoutBody(state, res, info);
    return;
  }
  startBodyRead(state, res, info);
}

function onRequestError(state, err) {
  state.clearTimer();
  state.bodyReader?.fail('reset');
  state.finish({ errorType: classifyError(err) });
}

function requestHop(
  url,
  resolved,
  method,
  deadline,
  deps,
  { wantBody, hopStart, expectedStatus, config },
) {
  return new Promise((resolve) => {
    const timeout = Math.max(1, deadline - nowMs(deps));
    const isHttps = url.protocol === 'https:';
    const requestFn = isHttps
      ? deps?.httpsRequest || https.request
      : deps?.httpRequest || http.request;
    const state = {
      settled: false,
      timer: null,
      request: null,
      bodyReader: null,
      finish(value) {
        if (state.settled) return;
        state.settled = true;
        resolve(value);
      },
      clearTimer() {
        if (state.timer) clearTimeout(state.timer);
        state.timer = null;
      },
    };
    state.timer = setTimeout(() => onTimeout(state), timeout);
    if (typeof state.timer.unref === 'function') state.timer.unref();
    try {
      const options = requestOptions(url, resolved.addresses[0], method, deps, wantBody);
      state.request = requestFn(options, (res) =>
        onResponse(state, res, {
          isHttps,
          deps,
          hopStart,
          wantBody,
          expectedStatus,
          config,
        }),
      );
      state.request.on('error', (err) => onRequestError(state, err));
      state.request.end();
    } catch (err) {
      state.clearTimer();
      state.finish({ errorType: classifyError(err) });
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

function finalResult(outcome, matchesStatus) {
  return {
    ok: matchesStatus,
    responseMs: outcome.responseMs,
    errorType: matchesStatus ? '' : 'http_status',
    httpStatus: outcome.statusCode,
    certExpiresAt: outcome.certExpiresAt || null,
    failureReason: '',
    slowLimitMs: null,
  };
}

/** 断言失败结果（errorType 只取 content_mismatch / slow）。 */
function assertionFailure(outcome, errorType, failureReason, slowLimitMs = null) {
  return {
    ok: false,
    responseMs: outcome.responseMs,
    errorType,
    httpStatus: outcome.statusCode,
    certExpiresAt: outcome.certExpiresAt || null,
    failureReason,
    slowLimitMs,
  };
}

/** 最终响应断言评估：状态码 → 响应时间 → 响应头 → 正文；首个失败即返回。 */
async function evaluateFinalResponse(outcome, expectedStatus, config, wantBody) {
  if (outcome.statusCode !== expectedStatus) return finalResult(outcome, false);
  const slowLimit = Number.isInteger(config.maxResponseMs) ? config.maxResponseMs : null;
  if (slowLimit !== null && outcome.responseMs > slowLimit) {
    return assertionFailure(outcome, 'slow', '', slowLimit);
  }
  const header = evaluateHeaderAssertion(config, outcome.headers);
  if (!header.ok) return assertionFailure(outcome, 'content_mismatch', header.reason);
  if (wantBody) {
    const body = await outcome.readBody();
    if (!body.ok) {
      // 读取阶段超时/连接重置保持既有错误类别；其余按内容不可校验处理。
      if (body.errorType === 'timeout' || body.errorType === 'reset') {
        return { ...assertionFailure(outcome, body.errorType, ''), httpStatus: outcome.statusCode };
      }
      return assertionFailure(outcome, 'content_mismatch', body.errorType);
    }
    const content = evaluateBodyAssertions(config, body.text);
    if (!content.ok) return assertionFailure(outcome, 'content_mismatch', content.reason);
  }
  return finalResult(outcome, true);
}

/**
 * 单次探测尝试（含重定向链）。deps: { resolver, httpRequest, httpsRequest, ca, now }。
 * 返回 { ok, responseMs, errorType, httpStatus, certExpiresAt, redirects, failureReason, slowLimitMs }。
 */
export async function probeHttp(target, options = {}) {
  const {
    method = 'GET',
    expectedStatus = 200,
    timeoutMs = 10_000,
    deps = {},
    assertions = {},
  } = options;
  const httpMethod = String(method || 'GET').toUpperCase();
  const config = assertions && typeof assertions === 'object' ? assertions : {};
  const wantBody = httpMethod !== 'HEAD' && hasBodyAssertions(config);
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
    const outcome = await requestHop(url, resolved, httpMethod, deadline, deps, {
      wantBody,
      hopStart,
      expectedStatus,
      config,
    });
    if (outcome.errorType) return failure(outcome.errorType, redirects);
    if (outcome.redirect || REDIRECT_STATUSES.has(outcome.statusCode)) {
      if (redirects >= MAX_REDIRECTS) return failure('redirect', redirects);
      const next = resolveRedirect(current, outcome.headers?.location);
      if (!next.ok) return failure(next.errorType, redirects);
      redirects += 1;
      current = next.url;
      continue;
    }
    const result = await evaluateFinalResponse(outcome, expectedStatus, config, wantBody);
    return { ...result, redirects };
  }
  return failure('redirect', redirects);
}
