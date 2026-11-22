import { assertSafeUrl } from '../../../tvbox.js';
import { classifyProbeError, classifySafeUrlError } from './errors.js';
import { parseSubscriptionUserInfo } from './userinfo.js';

const MAX_REDIRECTS = 5;

function clampText(value, max) {
  return String(value ?? '')
    .trim()
    .slice(0, max);
}

function makeProbeOutcome({
  host,
  redirects,
  kind,
  errorCode,
  httpStatus,
  ttfbMs,
  contentType,
  userinfo,
}) {
  return {
    status: kind ? 'failed' : 'ok',
    kind,
    errorCode,
    httpStatus,
    ttfbMs,
    host,
    contentType,
    userinfo,
    redirects,
  };
}

function prepareProbe(deps, url, { ua, timeoutMs }) {
  const initial = deps.firstUrlLine(url);
  const started = Date.now();
  const deadline = started + Math.max(1, Number(timeoutMs) || deps.PROBE_TIMEOUT_MS);
  const host = deps.hostOf(initial);
  const userAgent = deps.sanitizeUserAgent(ua) || deps.DEFAULT_SUBSCRIPTION_UA;
  return { initial, started, deadline, host, userAgent };
}

async function prepareInitialUrl(initial, host, allowPrivate) {
  try {
    return { current: await assertSafeUrl(initial, { allowPrivate }) };
  } catch (err) {
    return {
      outcome: makeProbeOutcome({
        host,
        redirects: 0,
        kind: classifySafeUrlError(err),
        errorCode: '',
        httpStatus: 0,
        ttfbMs: 0,
        contentType: '',
        userinfo: parseSubscriptionUserInfo(''),
      }),
    };
  }
}

async function requestProbeHop(context) {
  const { current, started, deadline, host, userAgent, redirects } = context;
  const remaining = deadline - Date.now();
  if (remaining <= 0) {
    return {
      outcome: makeProbeOutcome({
        host,
        redirects,
        kind: 'timeout',
        errorCode: '',
        httpStatus: 0,
        ttfbMs: 0,
        contentType: '',
        userinfo: parseSubscriptionUserInfo(''),
      }),
    };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), remaining);
  let response;
  try {
    response = await fetch(current.href, {
      method: 'GET',
      redirect: 'manual',
      headers: { 'user-agent': userAgent },
      signal: controller.signal,
    });
  } catch (err) {
    clearTimeout(timer);
    const classification = classifyProbeError(err);
    return {
      outcome: makeProbeOutcome({
        host,
        redirects,
        kind: classification.kind,
        errorCode: classification.errorCode,
        httpStatus: 0,
        ttfbMs: 0,
        contentType: '',
        userinfo: parseSubscriptionUserInfo(''),
      }),
    };
  } finally {
    clearTimeout(timer);
  }
  const ttfbMs = Date.now() - started;
  const contentType = clampText(response.headers.get('content-type'), 200);
  return { response, ttfbMs, contentType };
}

function redirectOutcome(response, context, kind) {
  return {
    outcome: makeProbeOutcome({
      host: context.host,
      redirects: context.redirects,
      kind,
      errorCode: '',
      httpStatus: response.status,
      ttfbMs: context.ttfbMs,
      contentType: context.contentType,
      userinfo: parseSubscriptionUserInfo(''),
    }),
  };
}

async function followProbeRedirect(response, context) {
  if (response.body) await response.body.cancel().catch(() => {});
  if (context.redirects >= MAX_REDIRECTS) return redirectOutcome(response, context, 'redirects');
  const location = response.headers.get('location');
  if (!location) return redirectOutcome(response, context, 'redirects');
  try {
    const current = await assertSafeUrl(new URL(location, context.current).href, {
      allowPrivate: context.allowPrivate,
    });
    return { follow: true, current };
  } catch (err) {
    return redirectOutcome(response, context, classifySafeUrlError(err));
  }
}

async function finalProbeOutcome(response, context) {
  // 收到最终响应头即取消正文，不下载订阅内容。
  if (response.body) await response.body.cancel().catch(() => {});
  const ok = response.status >= 200 && response.status < 300;
  return makeProbeOutcome({
    host: context.host,
    redirects: context.redirects,
    kind: ok ? '' : response.status >= 500 ? 'http_5xx' : 'http_4xx',
    errorCode: '',
    httpStatus: response.status,
    ttfbMs: context.ttfbMs,
    contentType: context.contentType,
    userinfo: parseSubscriptionUserInfo(ok ? response.headers.get('subscription-userinfo') : ''),
  });
}

/**
 * 对单个订阅地址做只读探测。
 * 返回 status = ok | failed，失败时 kind 为稳定错误枚举。
 */
export async function probeSubscriptionUrlWithDeps(
  deps,
  url,
  { ua = '', allowPrivate = false, timeoutMs = deps.PROBE_TIMEOUT_MS } = {},
) {
  const prepared = prepareProbe(deps, url, { ua, timeoutMs });
  const initial = await prepareInitialUrl(prepared.initial, prepared.host, allowPrivate);
  if (initial.outcome) return initial.outcome;
  let current = initial.current;
  let redirects = 0;
  while (true) {
    const context = { ...prepared, current, redirects, allowPrivate };
    const hop = await requestProbeHop(context);
    if (hop.outcome) return hop.outcome;
    const responseContext = { ...context, ttfbMs: hop.ttfbMs, contentType: hop.contentType };
    if ([301, 302, 303, 307, 308].includes(hop.response.status)) {
      const redirect = await followProbeRedirect(hop.response, responseContext);
      if (redirect.outcome) return redirect.outcome;
      current = redirect.current;
      redirects += 1;
      continue;
    }
    return finalProbeOutcome(hop.response, responseContext);
  }
}
