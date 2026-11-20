import { createHash } from 'node:crypto';
import { db, findResourceById, listResourcesByKind } from './db.js';
import { HttpError } from './errors.js';
import { sha1, randomToken } from './infra/crypto.js';
import { assertSafeUrl } from './tvbox.js';
import {
  LEGADO_BOOK_SOURCE_KIND,
  mergeBookSources,
  parseBookSourceDocument,
} from './legado.js';
import { readBookSourceCheckSettings } from './settings.js';
import { dispatchEvent } from './notifications.js';
import { errText, moduleLogger } from './infra/logger.js';

/*
 * D3 书源可达性体检（1.24.0）
 *
 * 只做网络层探测：不执行书源 JS、不解析搜索/目录/正文规则，不修改书源。
 * 结果分三态：pass / suspect / unknown。拿不准一律 unknown，宁可漏报不误报。
 *
 * 安全约束：
 * - 只允许 http/https，逐跳复用 assertSafeUrl，默认阻止内网/本机；
 * - 只发送 User-Agent，不发送 Cookie/Authorization/Referer 或其他 header；
 * - 数据库只存 source_hash、host、名称、状态与指标，不存完整 URL/header/正文；
 * - 响应正文最多读取 2 MB 用于字节计数与前 64 KB 特征嗅探，随后丢弃。
 */

export const BOOK_SOURCE_CHECK_STATUSES = ['pass', 'suspect', 'unknown'];
export const BOOK_SOURCE_CHECK_MAX_SOURCES = 200;
export const BOOK_SOURCE_CHECK_MAX_REQUESTS = 800;
export const BOOK_SOURCE_CHECK_HISTORY_LIMIT = 10;
export const BOOK_SOURCE_EXPIRE_DAYS = 30;

export const DEFAULT_BOOK_SOURCE_UA = 'Sub-Deck-HealthCheck/1.0';
export const BOOK_SOURCE_KEY_PLACEHOLDER = '%E6%B5%8B%E8%AF%95';
const MAX_URL_LENGTH = 2048;
const MAX_UA_LENGTH = 512;
const BODY_LIMIT = 2 * 1024 * 1024;
const SNIFF_LIMIT = 64 * 1024;
const MAX_REDIRECTS = 5;
const STATUS_LABELS = {
  pass: '通过',
  suspect: '疑似失效',
  unknown: '未知',
  unchecked: '未体检',
  disabled: '不参与',
};

export const REASON_META = {
  dns_error: { label: 'DNS 解析失败', status: 'suspect' },
  tls_error: { label: 'TLS 握手失败', status: 'suspect' },
  connect_error: { label: '连接失败', status: 'suspect' },
  connect_timeout: { label: '连接超时', status: 'suspect' },
  redirects: { label: '重定向次数过多', status: 'suspect' },
  http_404: { label: '页面不存在（404）', status: 'suspect' },
  http_410: { label: '页面已删除（410）', status: 'suspect' },
  http_5xx: { label: '服务器错误（5xx）', status: 'suspect' },
  http_401: { label: '需要登录（401）', status: 'unknown' },
  http_403: { label: '拒绝访问（403）', status: 'unknown' },
  rate_limited: { label: '请求过于频繁（429）', status: 'unknown' },
  http_4xx: { label: '其他客户端错误（4xx）', status: 'unknown' },
  http_3xx: { label: '其他重定向（3xx）', status: 'unknown' },
  redirect_error: { label: '重定向地址缺失或无效', status: 'unknown' },
  empty_body: { label: '响应为空', status: 'unknown' },
  login_or_captcha: { label: '登录页 / 验证码', status: 'unknown' },
  js_challenge: { label: 'JS / WAF 挑战', status: 'unknown' },
  blocked_private: { label: '内网 / 本机地址已阻止', status: 'unknown' },
  invalid_url: { label: '地址无效', status: 'unknown' },
  no_probe_target: { label: '没有可探测的 http(s) 地址', status: 'unknown' },
  l2_unbuildable: { label: '搜索地址无法构造', status: 'unknown' },
  l1_failed_l2_ok: { label: '首页失败但搜索可达', status: 'unknown' },
  cancelled: { label: '已取消', status: 'unknown' },
  incomplete: { label: '未完成（总超时/中断）', status: 'unknown' },
  resource_parse_error: { label: '合集内容无法解析', status: 'unknown' },
};

export function reasonLabel(code) {
  return REASON_META[code]?.label || '';
}

export function statusLabel(value) {
  return STATUS_LABELS[value] || '未知';
}

const DEFAULT_TIMING = {
  requestTimeoutMs: 10 * 1000,
  sourceBudgetMs: 30 * 1000,
  runBudgetMs: 5 * 60 * 1000,
  retryDelayMs: 2000,
  hostIntervalMs: 1000,
  manualCooldownMs: 5 * 60 * 1000,
  singleCooldownMs: 5 * 60 * 1000,
  autoInitialDelayMs: 60 * 1000,
  autoTickMs: 60 * 1000,
};
let timing = { ...DEFAULT_TIMING };

export function setBookSourceCheckTimingForTest(next = {}) {
  const merged = { ...timing };
  for (const key of Object.keys(DEFAULT_TIMING)) {
    if (Number.isFinite(next[key]) && next[key] >= 0) merged[key] = next[key];
  }
  timing = merged;
}

export function resetBookSourceCheckTimingForTest() {
  timing = { ...DEFAULT_TIMING };
}

/* ------------------------------------------------------------------ */
/* 基础工具                                                            */
/* ------------------------------------------------------------------ */

function nowIso() {
  return new Date().toISOString();
}

function isoFrom(ms) {
  return new Date(ms).toISOString();
}

function clampText(value, max) {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max); // eslint-disable-line no-control-regex -- 有意匹配 C0 控制字符与 DEL
}

function isHtmlType(value) {
  const type = String(value || '').toLowerCase();
  return !type || type.startsWith('text/html') || type.startsWith('application/xhtml+xml');
}

function safeHost(value) {
  try {
    return new URL(String(value)).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function sleep(ms, signal) {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const onAbort = () => {
      cleanup();
      const err = new Error('aborted');
      err.name = 'AbortError';
      reject(err);
    };
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    if (signal?.aborted) return onAbort();
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function classifySafeUrlError(err) {
  const message = String(err?.message || '');
  if (message.includes('内网') || message.includes('本地网络')) return 'blocked_private';
  if (message.includes('无法解析')) return 'dns_error';
  return 'invalid_url';
}

function classifyFetchError(err) {
  const cause = err?.cause || err;
  const code = String(cause?.code || err?.code || '').toUpperCase();
  if (code.includes('ENOTFOUND') || code.includes('EAI_AGAIN')) return 'dns_error';
  if (
    code.includes('CERT') ||
    code.includes('TLS') ||
    code.includes('SSL') ||
    code === 'EPROTO' ||
    code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' ||
    code === 'DEPTH_ZERO_SELF_SIGNED_CERT'
  ) {
    return 'tls_error';
  }
  if (code.includes('TIMEOUT') || code === 'ETIMEDOUT') return 'connect_timeout';
  return 'connect_error';
}

function httpReason(status) {
  const code = Number(status) || 0;
  if (code === 401) return { status: 'unknown', reasonCode: 'http_401' };
  if (code === 403) return { status: 'unknown', reasonCode: 'http_403' };
  if (code === 429) return { status: 'unknown', reasonCode: 'rate_limited' };
  if (code === 404) return { status: 'suspect', reasonCode: 'http_404' };
  if (code === 410) return { status: 'suspect', reasonCode: 'http_410' };
  if (code >= 500 && code <= 599) return { status: 'suspect', reasonCode: 'http_5xx' };
  if (code >= 300 && code <= 399) return { status: 'unknown', reasonCode: 'http_3xx' };
  return { status: 'unknown', reasonCode: 'http_4xx' };
}

function isRetryable(result) {
  if (!result) return false;
  if (result.incomplete || result.cancelled) return false;
  if (['dns_error', 'tls_error', 'connect_error', 'connect_timeout', 'http_5xx'].includes(result.reasonCode)) {
    return true;
  }
  return false;
}

function hashOf(url) {
  return sha1(String(url ?? '').trim());
}

/* ------------------------------------------------------------------ */
/* 探测构造：UA、L1、L2                                                 */
/* ------------------------------------------------------------------ */

export function parseBookSourceUserAgent(item) {
  let header = item?.header;
  if (typeof header === 'string') {
    const text = header.trim();
    if (!text || text.startsWith('@js') || text.startsWith('<js')) return DEFAULT_BOOK_SOURCE_UA;
    try {
      header = JSON.parse(text);
    } catch {
      return DEFAULT_BOOK_SOURCE_UA;
    }
  }
  if (!header || typeof header !== 'object' || Array.isArray(header)) {
    return DEFAULT_BOOK_SOURCE_UA;
  }
  let ua = '';
  for (const [key, value] of Object.entries(header)) {
    if (key.toLowerCase() !== 'user-agent') continue;
    if (typeof value === 'string') ua = value;
    break;
  }
  ua = ua.replace(/[\r\n]/g, '').trim();
  return ua ? ua.slice(0, MAX_UA_LENGTH) : DEFAULT_BOOK_SOURCE_UA;
}

function analyzeL1(urlValue) {
  const url = String(urlValue ?? '').trim();
  const base = {
    ok: false,
    reasonCode: 'no_probe_target',
    url: '',
    host: '',
  };
  if (!url) return base;
  if (url.length > MAX_URL_LENGTH) return base;
  if (/[\u0000-\u001f\u007f]/.test(url)) return base; // eslint-disable-line no-control-regex -- 有意匹配 C0 控制字符与 DEL，拒绝含控制字符的 URL
  if (url.includes('{{') || /@js|<js/i.test(url)) return base;

  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return { ...base, reasonCode: 'invalid_url' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return base;
  if (parsed.username || parsed.password) {
    return { ...base, reasonCode: 'invalid_url', host: parsed.hostname.toLowerCase() };
  }
  return { ok: true, reasonCode: '', url, host: parsed.hostname.toLowerCase() };
}

function analyzeL2(searchValue) {
  const search = String(searchValue ?? '').trim();
  if (!search || /@js|<js/i.test(search)) {
    return { applicable: false, unbuildable: false, url: '', host: '' };
  }
  const placeholders = [...search.matchAll(/\{\{([^{}]*)\}\}/g)];
  if (!placeholders.length) return { applicable: false, unbuildable: false, url: '', host: '' };
  if (placeholders.some((match) => match[1] !== 'key' && match[1] !== 'page')) {
    return { applicable: false, unbuildable: false, url: '', host: '' };
  }
  if (!/^https?:\/\//i.test(search)) {
    // 相对地址或非 http(s) 的 searchUrl 不做 base 拼接，按仅站点处理。
    return { applicable: false, unbuildable: false, url: '', host: '' };
  }

  const built = search
    .replace(/\{\{key\}\}/g, BOOK_SOURCE_KEY_PLACEHOLDER)
    .replace(/\{\{page\}\}/g, '1');
  let parsed;
  try {
    parsed = new URL(built);
  } catch {
    return { applicable: true, unbuildable: true, url: '', host: '' };
  }
  if (
    built.length > MAX_URL_LENGTH ||
    /[\u0000-\u001f\u007f]/.test(built) || // eslint-disable-line no-control-regex -- 有意匹配 C0 控制字符与 DEL，拒绝含控制字符的 URL
    (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
    parsed.username ||
    parsed.password
  ) {
    return { applicable: true, unbuildable: true, url: '', host: '' };
  }
  return {
    applicable: true,
    unbuildable: false,
    url: built,
    host: parsed.hostname.toLowerCase(),
  };
}

/** 分析一条书源可探测的 L1/L2 地址；不发起请求。 */
export function analyzeBookSourceTarget(item) {
  const l1 = analyzeL1(item?.bookSourceUrl);
  const l2 = analyzeL2(item?.searchUrl);
  const probeLevel = l2.applicable || l2.unbuildable ? 'site_search' : 'site';
  return {
    l1,
    l2,
    probeLevel,
    probeable: l1.ok,
    reasonCode: l1.ok ? '' : l1.reasonCode,
  };
}

/* ------------------------------------------------------------------ */
/* 响应体读取与挑战特征                                                */
/* ------------------------------------------------------------------ */

async function readBodyLimited(response, { deadlineAt = 0, signal } = {}) {
  if (!response.body) {
    return { bytes: 0, truncated: false, sample: '' };
  }
  const reader = response.body.getReader();
  const sampleParts = [];
  let sampleBytes = 0;
  let total = 0;
  let truncated = false;
  try {
    while (true) {
      if (signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
      if (deadlineAt && Date.now() >= deadlineAt) {
        throw Object.assign(new Error('deadline'), { name: 'AbortError', deadline: true });
      }
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value);
      total += chunk.length;
      if (sampleBytes < SNIFF_LIMIT) {
        const part = chunk.subarray(0, SNIFF_LIMIT - sampleBytes);
        sampleParts.push(part);
        sampleBytes += part.length;
      }
      if (total >= BODY_LIMIT) {
        truncated = true;
        await reader.cancel().catch(() => {});
        break;
      }
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* ignore */
    }
  }
  return {
    bytes: total,
    truncated,
    sample: Buffer.concat(sampleParts).toString('utf8').slice(0, SNIFF_LIMIT),
  };
}

export function detectBookSourceChallenge(sample, finalUrl, contentType) {
  if (!isHtmlType(contentType) || !sample) return '';
  const lower = sample.toLowerCase();
  const pathname = (() => {
    try {
      return new URL(finalUrl).pathname.toLowerCase();
    } catch {
      return '';
    }
  })();
  const loginPath = /\/(login|signin|sign-in|passport|sso)(\/|$)/.test(pathname) ||
    /\/(auth|account)\/login/.test(pathname);
  const loginText = ['请先登录', '请登录后', '登录后查看', 'login required', 'please sign in'];
  const captcha = ['captcha', '验证码', '人机验证', '滑动验证', '安全验证'];
  const jsChallenge = [
    '__cf_chl',
    'cf-challenge',
    'cf_chl_opt',
    'challenge-platform',
    'just a moment...',
    'attention required! | cloudflare',
    'enable javascript',
    'javascript is required',
    '请开启 javascript',
    '请启用 javascript',
  ];
  if (loginPath || loginText.some((item) => lower.includes(item)) || captcha.some((item) => lower.includes(item))) {
    return 'login_or_captcha';
  }
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(sample);
  const titleText = titleMatch ? titleMatch[1].replace(/<[^>]*>/g, '').trim() : '';
  const visible = sample
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const shell = !titleText && visible.length < 50 && /<script/i.test(sample);
  if (jsChallenge.some((item) => lower.includes(item)) || shell) return 'js_challenge';
  return '';
}

/* ------------------------------------------------------------------ */
/* 单地址探测                                                          */
/* ------------------------------------------------------------------ */

function abortOutcome({ cancelled, incomplete, sourceTimedOut, runTimedOut, hopTimedOut }) {
  if (cancelled) return { kind: 'unknown', reasonCode: 'cancelled', httpStatus: 0 };
  if (incomplete || sourceTimedOut || runTimedOut) {
    return { kind: 'unknown', reasonCode: 'incomplete', httpStatus: 0 };
  }
  if (hopTimedOut) return { kind: 'suspect', reasonCode: 'connect_timeout', httpStatus: 0 };
  return { kind: 'suspect', reasonCode: 'connect_error', httpStatus: 0 };
}

// 单请求定时器可能先于单条/批次预算定时器 1–2ms 触发；由“谁先到期”决定分类会漂移，
// 因此预算受限的 hop 超时一律按预算中止记录，只有真正的 requestTimeout 才是 connect_timeout。
function hopAbortOutcome(url, redirects, budgetBound) {
  const abort = budgetBound ? { incomplete: true } : { hopTimedOut: true };
  return { ...abortOutcome(abort), redirects, host: safeHost(url), attempts: 1 };
}

async function fetchWithRedirects(url, options) {
  const {
    userAgent,
    deadlineAt,
    signal,
    state,
    isCancelled,
    isRunTimedOut,
    isSourceTimedOut,
  } = options;
  let current = url;
  let redirects = 0;
  // deadlineAt 可能是单条预算，也可能是批次预算（两者取小）。
  // 只有命中批次预算时才标记 timedOut，单条超时仍按 incomplete/suspect 记录。
  const runDeadlineAt = Number(state?.runDeadlineAt) || 0;
  const deadlineMarksRun = Boolean(runDeadlineAt && deadlineAt && deadlineAt >= runDeadlineAt);
  const markRunDeadline = () => {
    if (deadlineMarksRun && state) state.timedOut = true;
  };

  while (true) {
    if (isCancelled()) return { ...abortOutcome({ cancelled: true }), redirects };
    if (isRunTimedOut() || isSourceTimedOut()) {
      return { ...abortOutcome({ incomplete: true }), redirects };
    }
    if (deadlineAt && Date.now() >= deadlineAt) {
      markRunDeadline();
      return { ...abortOutcome({ incomplete: true }), redirects };
    }
    if (state && state.requestCount >= state.requestLimit) {
      state.capReached = true;
      return { ...abortOutcome({ incomplete: true }), redirects };
    }

    let safe;
    try {
      safe = await assertSafeUrl(current, { allowPrivate: false });
    } catch (err) {
      const reasonCode = classifySafeUrlError(err);
      return {
        kind: reasonCode === 'dns_error' ? 'suspect' : 'unknown',
        reasonCode,
        httpStatus: 0,
        redirects,
        host: safeHost(current),
        attempts: 0,
      };
    }

    if (state) {
      state.requestCount += 1;
      try {
        await reserveHostSlot(safe.hostname, state, signal);
      } catch {
        return { ...abortOutcome({ cancelled: isCancelled(), incomplete: true }), redirects };
      }
    } else {
      try {
        await reserveHostSlot(safe.hostname, options.pacing || new Map(), signal, options.hostIntervalMs);
      } catch {
        return { ...abortOutcome({ cancelled: isCancelled(), incomplete: true }), redirects };
      }
    }

    const remaining = deadlineAt ? deadlineAt - Date.now() : timing.requestTimeoutMs;
    if (remaining <= 0) {
      markRunDeadline();
      return { ...abortOutcome({ incomplete: true }), redirects };
    }
    const controller = new AbortController();
    let hopTimedOut = false;
    const timeoutMs = Math.max(1, Math.min(timing.requestTimeoutMs, remaining));
    // 定时器被预算截短时，到期原因只能是预算，而不是单请求超时。
    const budgetBound = remaining <= timing.requestTimeoutMs;
    const timer = setTimeout(() => {
      hopTimedOut = true;
      markRunDeadline();
      controller.abort();
    }, timeoutMs);
    const onAbort = () => controller.abort();
    if (signal?.aborted) onAbort();
    else signal?.addEventListener('abort', onAbort, { once: true });

    let response;
    try {
      response = await fetch(current, {
        method: 'GET',
        redirect: 'manual',
        headers: { 'user-agent': userAgent },
        signal: controller.signal,
      });
    } catch (err) {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (hopTimedOut) return hopAbortOutcome(current, redirects, budgetBound);
      const outcome = abortOutcome({
        cancelled: isCancelled(),
        incomplete: isRunTimedOut() || isSourceTimedOut(),
      });
      if (outcome.reasonCode === 'cancelled' || outcome.reasonCode === 'incomplete') {
        return { ...outcome, redirects, host: safeHost(current), attempts: 1 };
      }
      const reasonCode = classifyFetchError(err);
      return {
        kind: ['dns_error', 'tls_error', 'connect_error', 'connect_timeout'].includes(reasonCode)
          ? 'suspect'
          : 'suspect',
        reasonCode,
        httpStatus: 0,
        redirects,
        host: safeHost(current),
        attempts: 1,
      };
    }

    try {
      const status = Number(response.status) || 0;
      const contentType = response.headers.get('content-type') || '';

      if ([301, 302, 303, 307, 308].includes(status)) {
        if (response.body) await response.body.cancel().catch(() => {});
        if (redirects >= MAX_REDIRECTS) {
          return {
            kind: 'suspect',
            reasonCode: 'redirects',
            httpStatus: status,
            redirects,
            host: safeHost(current),
            attempts: 1,
          };
        }
        const location = response.headers.get('location');
        if (!location) {
          return {
            kind: 'unknown',
            reasonCode: 'redirect_error',
            httpStatus: status,
            redirects,
            host: safeHost(current),
            attempts: 1,
          };
        }
        let nextUrl;
        try {
          nextUrl = new URL(location, current).href;
        } catch {
          return {
            kind: 'unknown',
            reasonCode: 'redirect_error',
            httpStatus: status,
            redirects,
            host: safeHost(current),
            attempts: 1,
          };
        }
        try {
          await assertSafeUrl(nextUrl, { allowPrivate: false });
        } catch (err) {
          const reasonCode = classifySafeUrlError(err);
          return {
            kind: reasonCode === 'dns_error' ? 'suspect' : 'unknown',
            reasonCode,
            httpStatus: status,
            redirects,
            host: safeHost(current),
            attempts: 1,
          };
        }
        current = nextUrl;
        redirects += 1;
        continue;
      }

      const body = await readBodyLimited(response, { deadlineAt, signal: controller.signal });
      const finalHost = safeHost(current);
      const challenge = detectBookSourceChallenge(body.sample, current, contentType);
      if (challenge) {
        return {
          kind: 'unknown',
          reasonCode: challenge,
          httpStatus: status,
          redirects,
          host: finalHost,
          bodyBytes: body.bytes,
          truncated: body.truncated,
          attempts: 1,
        };
      }
      if (status >= 200 && status < 300) {
        if (body.bytes < 1) {
          return {
            kind: 'unknown',
            reasonCode: 'empty_body',
            httpStatus: status,
            redirects,
            host: finalHost,
            bodyBytes: 0,
            truncated: false,
            attempts: 1,
          };
        }
        return {
          kind: 'pass',
          reasonCode: '',
          httpStatus: status,
          redirects,
          host: finalHost,
          bodyBytes: body.bytes,
          truncated: body.truncated,
          attempts: 1,
        };
      }
      if (status >= 300 && status < 400) {
        // 不可跟随的 3xx（300/304/305/306 等）按 §4.3.2“其他 3xx”归 http_3xx；
        // 301/302/303/307/308 缺 Location 或 Location 无效已在上面归 redirect_error。
        const judged = httpReason(status);
        return {
          kind: judged.status,
          reasonCode: judged.reasonCode,
          httpStatus: status,
          redirects,
          host: finalHost,
          bodyBytes: body.bytes,
          truncated: body.truncated,
          attempts: 1,
        };
      }
      const judged = httpReason(status);
      return {
        kind: judged.status,
        reasonCode: judged.reasonCode,
        httpStatus: status,
        redirects,
        host: finalHost,
        bodyBytes: body.bytes,
        truncated: body.truncated,
        attempts: 1,
      };
    } catch (err) {
      if (hopTimedOut) return hopAbortOutcome(current, redirects, budgetBound);
      const outcome = abortOutcome({
        cancelled: isCancelled(),
        incomplete: isRunTimedOut() || isSourceTimedOut(),
        sourceTimedOut: Boolean(err?.deadline),
      });
      if (outcome.reasonCode === 'cancelled' || outcome.reasonCode === 'incomplete') {
        return { ...outcome, redirects, host: safeHost(current), attempts: 1 };
      }
      const reasonCode = classifyFetchError(err);
      return {
        kind: 'suspect',
        reasonCode,
        httpStatus: 0,
        redirects,
        host: safeHost(current),
        attempts: 1,
      };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }
}

async function reserveHostSlot(host, state, signal, intervalMs = timing.hostIntervalMs) {
  const key = String(host || '').toLowerCase();
  if (!key) return;
  const now = Date.now();
  const next = Math.max(now, state.hostNext?.get(key) || 0);
  if (state.hostNext) state.hostNext.set(key, next + intervalMs);
  const wait = next - now;
  if (wait > 0) await sleep(wait, signal);
}

/**
 * 探测一条已构造的地址。失败按 §4.3 判定并最多重试 1 次。
 * 返回值不包含完整 URL。
 */
export async function probeBookSourceUrl(url, options = {}) {
  const userAgent = options.userAgent || DEFAULT_BOOK_SOURCE_UA;
  const started = Date.now();
  const deadlineAt = options.deadlineAt || started + timing.sourceBudgetMs;
  const signal = options.signal || null;
  const state = options.state || null;
  const pacing = options.pacing || new Map();
  const isCancelled = () => Boolean(options.isCancelled?.());
  const isRunTimedOut = () => Boolean(options.isRunTimedOut?.());
  const isSourceTimedOut = () => Boolean(options.isSourceTimedOut?.());

  let attempts = 0;
  let last = null;
  while (attempts < 2) {
    attempts += 1;
    last = await fetchWithRedirects(url, {
      userAgent,
      deadlineAt,
      signal,
      state,
      pacing,
      isCancelled,
      isRunTimedOut,
      isSourceTimedOut,
    });
    last.attempts = attempts;
    if (!isRetryable(last)) break;
    if (attempts >= 2) break;
    if (isCancelled() || isRunTimedOut() || isSourceTimedOut()) break;
    const wait = Math.min(timing.retryDelayMs, Math.max(0, deadlineAt - Date.now()));
    if (wait <= 0) break;
    try {
      await sleep(wait, signal);
    } catch {
      break;
    }
  }
  return last;
}

/**
 * L1 × L2 组合判定（§4.3.4）。传入 probeBookSourceUrl 的结果。
 */
export function combineBookSourceProbes({ l1, l2, l2Applicable = false, l2Unbuildable = false }) {
  const base = {
    status: 'unknown',
    reasonCode: 'no_probe_target',
    stage: 'l1',
    probeLevel: 'site',
    httpStatusL1: 0,
    httpStatusL2: 0,
    attemptsL1: 0,
    attemptsL2: 0,
    redirects: 0,
    bodyBytes: 0,
    truncated: false,
    host: '',
    l2Host: '',
  };
  if (!l1) return base;

  const l1Host = l1.host || '';
  const level = l2Applicable || l2Unbuildable ? 'site_search' : 'site';
  const merged = {
    ...base,
    host: l1Host,
    probeLevel: level,
    httpStatusL1: Number(l1.httpStatus) || 0,
    attemptsL1: Number(l1.attempts) || 0,
    redirects: Number(l1.redirects) || 0,
    bodyBytes: Number(l1.bodyBytes) || 0,
    truncated: Boolean(l1.truncated),
    status: l1.kind,
    reasonCode: l1.reasonCode || '',
    stage: 'l1',
  };
  if (l1.kind === 'pass') {
    if (l2Unbuildable) {
      return { ...merged, status: 'unknown', reasonCode: 'l2_unbuildable', stage: 'l2' };
    }
    if (!l2Applicable) {
      return { ...merged, status: 'pass', reasonCode: '', stage: 'l1', probeLevel: 'site' };
    }
    if (!l2) {
      return { ...merged, status: 'unknown', reasonCode: 'incomplete', stage: 'l2' };
    }
    return {
      ...merged,
      status: l2.kind,
      reasonCode: l2.reasonCode || '',
      stage: 'l2',
      httpStatusL2: Number(l2.httpStatus) || 0,
      attemptsL2: Number(l2.attempts) || 0,
      redirects: Number(l2.redirects) || 0,
      bodyBytes: Number(l2.bodyBytes) || 0,
      truncated: Boolean(l2.truncated),
      l2Host: l2.host || '',
    };
  }

  if (l1.kind === 'suspect') {
    const hardHttp = ['http_404', 'http_410', 'http_5xx'].includes(l1.reasonCode);
    if (hardHttp && l2Unbuildable) {
      return { ...merged, status: 'unknown', reasonCode: 'l2_unbuildable', stage: 'l2', probeLevel: 'site_search' };
    }
    if (hardHttp && l2Applicable && l2) {
      if (l2.kind === 'pass') {
        return {
          ...merged,
          status: 'unknown',
          reasonCode: 'l1_failed_l2_ok',
          stage: 'l2',
          probeLevel: 'site_search',
          httpStatusL2: Number(l2.httpStatus) || 0,
          attemptsL2: Number(l2.attempts) || 0,
          l2Host: l2.host || '',
        };
      }
      if (l2.kind === 'suspect') {
        return {
          ...merged,
          status: 'suspect',
          reasonCode: l1.reasonCode,
          stage: 'l1',
          probeLevel: 'site_search',
          httpStatusL2: Number(l2.httpStatus) || 0,
          attemptsL2: Number(l2.attempts) || 0,
          l2Host: l2.host || '',
        };
      }
      return {
        ...merged,
        status: 'unknown',
        reasonCode: l2.reasonCode || 'unknown',
        stage: 'l2',
        probeLevel: 'site_search',
        httpStatusL2: Number(l2.httpStatus) || 0,
        attemptsL2: Number(l2.attempts) || 0,
        bodyBytes: Number(l2.bodyBytes) || 0,
        truncated: Boolean(l2.truncated),
        l2Host: l2.host || '',
      };
    }
    return { ...merged, status: 'suspect', reasonCode: l1.reasonCode, stage: 'l1' };
  }

  return { ...merged, status: 'unknown', reasonCode: l1.reasonCode || 'incomplete', stage: 'l1' };
}

/* ------------------------------------------------------------------ */
/* 书源全集与数据库                                                    */
/* ------------------------------------------------------------------ */

function parseResourceSources(resource) {
  try {
    const parsed = parseBookSourceDocument(resource.content, `书源「${resource.name}」`);
    if (parsed.errors.length) {
      return { error: true, sources: [] };
    }
    return { error: false, sources: parsed.items };
  } catch {
    return { error: true, sources: [] };
  }
}

/**
 * 解析所有书源合集，得到跨合集去重后的书源清单。
 * URL 与原始 header 只用于本次运行内的探测，不写入数据库。
 */
export function buildBookSourceUniverse({ resourceIds = null, includeDisabledResources = false } = {}) {
  const allResources = listResourcesByKind(LEGADO_BOOK_SOURCE_KIND);
  const selected = [];
  let parseErrors = 0;
  const byHash = new Map();
  const collections = [];

  for (const resource of allResources) {
    const selectedById =
      Array.isArray(resourceIds) && resourceIds.length
        ? resourceIds.includes(resource.id)
        : !Array.isArray(resourceIds) || resourceIds === null
          ? true
          : false;
    if (Array.isArray(resourceIds) && resourceIds.length) {
      if (!selectedById) continue;
    } else if (!includeDisabledResources && !resource.enabled) {
      continue;
    }
    selected.push(resource);
  }

  for (const resource of selected) {
    const parsed = parseResourceSources(resource);
    collections.push({
      id: resource.id,
      name: resource.name,
      enabled: Boolean(resource.enabled),
      parseError: parsed.error,
      sourceCount: parsed.sources.length,
    });
    if (parsed.error) {
      parseErrors += 1;
      continue;
    }
    for (const item of parsed.sources) {
      const url = String(item.bookSourceUrl ?? '').trim();
      if (!url) continue;
      const hash = hashOf(url);
      const entry = byHash.get(hash);
      const collection = { id: resource.id, name: resource.name, enabled: Boolean(resource.enabled) };
      if (entry) {
        if (!entry.collections.some((candidate) => candidate.id === collection.id)) {
          entry.collections.push(collection);
        }
        if (item.enabled !== false && entry.disabled) {
          entry.item = item;
          entry.disabled = false;
          entry.name = clampText(item.bookSourceName, 200) || entry.name;
          entry.group = clampText(item.bookSourceGroup, 200) || entry.group;
        }
        continue;
      }
      byHash.set(hash, {
        hash,
        url,
        item,
        name: clampText(item.bookSourceName, 200) || clampText(url, 200),
        group: clampText(item.bookSourceGroup, 200),
        disabled: item.enabled === false,
        collections: [collection],
      });
    }
  }

  return {
    sources: [...byHash.values()],
    resources: selected,
    collections,
    parseErrorCount: parseErrors,
    disabledResourceCount: selected.filter((resource) => !resource.enabled).length,
  };
}

function rowToCheck(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    runId: row.run_id || '',
    hash: row.source_hash,
    name: row.source_name || '',
    group: row.source_group || '',
    host: row.host || '',
    l2Host: row.l2_host || '',
    status: row.status,
    reasonCode: row.reason_code || '',
    reasonLabel: reasonLabel(row.reason_code),
    stage: row.stage || '',
    probeLevel: row.probe_level || 'site',
    httpStatusL1: Number(row.http_status_l1) || 0,
    httpStatusL2: Number(row.http_status_l2) || 0,
    attemptsL1: Number(row.attempts_l1) || 0,
    attemptsL2: Number(row.attempts_l2) || 0,
    redirects: Number(row.redirects) || 0,
    elapsedMs: Number(row.elapsed_ms) || 0,
    bodyBytes: Number(row.body_bytes) || 0,
    truncated: Boolean(row.truncated),
    trigger: row.trigger || '',
    checkedAt: row.checked_at,
  };
}

function insertCheckRow(result) {
  const at = nowIso();
  const info = db
    .prepare(
      `INSERT INTO book_source_checks
        (run_id, source_hash, source_name, source_group, host, l2_host, status,
         reason_code, stage, probe_level, http_status_l1, http_status_l2,
         attempts_l1, attempts_l2, redirects, elapsed_ms, body_bytes, truncated,
         trigger, checked_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      result.runId || '',
      result.hash,
      result.name || '',
      result.group || '',
      result.host || '',
      result.l2Host || '',
      result.status,
      result.reasonCode || '',
      result.stage || '',
      result.probeLevel || 'site',
      Number(result.httpStatusL1) || 0,
      Number(result.httpStatusL2) || 0,
      Number(result.attemptsL1) || 0,
      Number(result.attemptsL2) || 0,
      Number(result.redirects) || 0,
      Number(result.elapsedMs) || 0,
      Number(result.bodyBytes) || 0,
      result.truncated ? 1 : 0,
      result.trigger || 'batch',
      at,
      at
    );
  return Number(info.lastInsertRowid);
}

function latestRows() {
  return db
    .prepare(
      `SELECT c.* FROM book_source_checks c
       JOIN (SELECT source_hash, MAX(id) AS id FROM book_source_checks GROUP BY source_hash) m
         ON m.id = c.id`
    )
    .all();
}

function latestSingleRows() {
  return db
    .prepare(
      `SELECT c.* FROM book_source_checks c
       JOIN (
         SELECT source_hash, MAX(id) AS id FROM book_source_checks
         WHERE trigger = 'single' GROUP BY source_hash
       ) m ON m.id = c.id`
    )
    .all();
}

function rowIsExpired(row, now = Date.now()) {
  const at = Date.parse(row?.checked_at || '');
  if (!Number.isFinite(at)) return false;
  return now - at > BOOK_SOURCE_EXPIRE_DAYS * 24 * 3600 * 1000;
}

/** 最新结果中仍在 30 天内、状态为 suspect 的 source_hash 集合。 */
export function getActiveSuspectHashes(now = Date.now()) {
  const set = new Set();
  for (const row of latestRows()) {
    if (row.status === 'suspect' && !rowIsExpired(row, now)) set.add(row.source_hash);
  }
  return set;
}

/** 返回 hash -> 最新结果（内部使用）。 */
export function getBookSourceHealthMap(now = Date.now()) {
  const map = new Map();
  for (const row of latestRows()) {
    map.set(row.source_hash, {
      status: row.status,
      reasonCode: row.reason_code || '',
      checkedAt: row.checked_at,
      expired: rowIsExpired(row, now),
    });
  }
  return map;
}

/**
 * 聚合预览：按当前合并后的书源条目统计健康过滤结果。
 * 入参可以是 URL 字符串，也可以是解析后的书源条目；停用条目与公开正文一致，永不排除。
 */
export function summarizeBookSourceHealthForUrls(entries, now = Date.now()) {
  const map = getBookSourceHealthMap(now);
  let excluded = 0;
  let unknown = 0;
  let unchecked = 0;
  let expired = 0;
  const seen = new Set();
  for (const value of Array.isArray(entries) ? entries : []) {
    const isItem = value !== null && typeof value === 'object';
    const url = isItem ? value.bookSourceUrl ?? value.url : value;
    const disabled = isItem && value.enabled === false;
    const hash = hashOf(url);
    if (seen.has(hash)) continue;
    seen.add(hash);
    const health = map.get(hash);
    if (!health) {
      unchecked += 1;
      continue;
    }
    if (health.expired) expired += 1;
    if (!disabled && health.status === 'suspect' && !health.expired) excluded += 1;
    if (health.status === 'unknown' || health.expired) unknown += 1;
  }
  return { merged: seen.size, excluded, retained: seen.size - excluded, unknown, unchecked, expired };
}

/**
 * 按聚合配置还原公开链接使用的合并后书源条目（与 buildBookSourceAggregateContent 同序同去重）。
 * 只用于预览统计；解析失败时返回空数组。
 */
function mergedBookSourceItems(mode, resourceIds) {
  let resources;
  if (mode === 'selected') {
    resources = [];
    const seen = new Set();
    for (const raw of Array.isArray(resourceIds) ? resourceIds : []) {
      const id = Number(raw);
      if (!Number.isInteger(id) || id <= 0 || seen.has(id)) continue;
      seen.add(id);
      const resource = findResourceById(id);
      if (resource && resource.kind === LEGADO_BOOK_SOURCE_KIND) resources.push(resource);
    }
  } else {
    resources = listResourcesByKind(LEGADO_BOOK_SOURCE_KIND);
  }
  try {
    return JSON.parse(mergeBookSources(resources, { label: '书源订阅' }).content);
  } catch {
    return [];
  }
}

/* ------------------------------------------------------------------ */
/* 保留策略                                                            */
/* ------------------------------------------------------------------ */

export function purgeBookSourceCheckData(now = Date.now()) {
  const cutoff90 = isoFrom(now - 90 * 24 * 3600 * 1000);
  const cutoff180 = isoFrom(now - 180 * 24 * 3600 * 1000);
  let deleted = 0;

  const oldRows = db
    .prepare('SELECT id FROM book_source_checks WHERE checked_at < ? LIMIT 500')
    .all(cutoff180);
  if (oldRows.length) {
    deleteIds('book_source_checks', oldRows.map((row) => row.id));
    deleted += oldRows.length;
  }

  if (deleted < 500) {
    const extra = db
      .prepare(
        `SELECT id FROM (
           SELECT id, checked_at,
             ROW_NUMBER() OVER (PARTITION BY source_hash ORDER BY id DESC) AS rn
           FROM book_source_checks
         )
         WHERE rn > 10 OR (rn > 1 AND checked_at < ?)
         LIMIT ?`
      )
      .all(cutoff90, 500 - deleted);
    if (extra.length) {
      deleteIds('book_source_checks', extra.map((row) => row.id));
      deleted += extra.length;
    }
  }

  let deletedRuns = 0;
  const oldRuns = db
    .prepare('SELECT run_id FROM book_source_check_runs WHERE started_at < ? LIMIT 500')
    .all(cutoff180);
  if (oldRuns.length) {
    const stmt = db.prepare('DELETE FROM book_source_check_runs WHERE run_id = ?');
    for (const row of oldRuns) stmt.run(row.run_id);
    deletedRuns += oldRuns.length;
  }
  if (deletedRuns < 500) {
    const extraRuns = db
      .prepare(
        `SELECT run_id FROM (
           SELECT run_id, ROW_NUMBER() OVER (ORDER BY started_at DESC, run_id DESC) AS rn
           FROM book_source_check_runs
         )
         WHERE rn > 50
         LIMIT ?`
      )
      .all(500 - deletedRuns);
    if (extraRuns.length) {
      const stmt = db.prepare('DELETE FROM book_source_check_runs WHERE run_id = ?');
      for (const row of extraRuns) stmt.run(row.run_id);
      deletedRuns += extraRuns.length;
    }
  }
  return { checks: deleted, runs: deletedRuns };
}

function deleteIds(table, ids) {
  if (!ids.length) return;
  const stmt = db.prepare(`DELETE FROM ${table} WHERE id = ?`);
  for (const id of ids) stmt.run(id);
}

/** 进程重启：把未完成批次标记为中断，不自动续跑。 */
export function markInterruptedBookSourceRuns(now = Date.now()) {
  const info = db
    .prepare(
      `UPDATE book_source_check_runs
       SET interrupted = 1,
           finished_at = ?,
           not_started = MAX(0, total - checked),
           duration_ms = CASE
             WHEN started_at IS NULL THEN 0
             ELSE ? - CAST(strftime('%s', started_at) AS INTEGER) * 1000
           END
       WHERE finished_at IS NULL`
    )
    .run(isoFrom(now), now);
  return Number(info.changes) || 0;
}

/* ------------------------------------------------------------------ */
/* 运行状态                                                            */
/* ------------------------------------------------------------------ */

const activeRuns = new Map();
let activeRunId = '';

function getActiveRunState() {
  return activeRunId ? activeRuns.get(activeRunId) || null : null;
}

function publicRun(row, state = null) {
  if (!row && !state) return null;
  const checked = Number(row?.checked ?? state?.checked ?? 0) || 0;
  const total = Number(row?.total ?? state?.total ?? 0) || 0;
  return {
    runId: row?.run_id || state?.runId || '',
    trigger: row?.trigger || state?.trigger || 'manual',
    scopeMode: row?.scope_mode || state?.scopeMode || 'all',
    scopeNames: parseJsonArray(row?.scope_names ?? state?.scopeNames),
    startedAt: row?.started_at || state?.startedAt || '',
    finishedAt: row?.finished_at || state?.finishedAt || '',
    finished: Boolean(row?.finished_at || state?.finished),
    total,
    checked,
    done: checked,
    passed: Number(row?.passed ?? state?.passed ?? 0) || 0,
    suspect: Number(row?.suspect ?? state?.suspect ?? 0) || 0,
    unknown: Number(row?.unknown ?? state?.unknown ?? 0) || 0,
    notStarted: Number(row?.not_started ?? Math.max(0, total - checked)) || 0,
    remaining: Math.max(0, total - checked),
    cancelled: Boolean(row?.cancelled ?? state?.cancelled),
    timedOut: Boolean(row?.timed_out ?? state?.timedOut),
    interrupted: Boolean(row?.interrupted),
    requestCount: Number(row?.request_count ?? state?.requestCount ?? 0) || 0,
    durationMs: Number(row?.duration_ms ?? 0) || 0,
  };
}

function parseJsonArray(value) {
  if (Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(String(value ?? '[]'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function runLimitState(now = Date.now(), trigger = 'manual') {
  const row = db
    .prepare(
      `SELECT started_at FROM book_source_check_runs
       WHERE trigger = ? ORDER BY started_at DESC LIMIT 1`
    )
    .get(trigger);
  if (!row) return { limited: false, retryAfterSeconds: 0, nextAllowedAt: '' };
  const started = Date.parse(row.started_at);
  if (!Number.isFinite(started)) return { limited: false, retryAfterSeconds: 0, nextAllowedAt: '' };
  const next = started + timing.manualCooldownMs;
  if (now >= next) return { limited: false, retryAfterSeconds: 0, nextAllowedAt: '' };
  return {
    limited: true,
    retryAfterSeconds: Math.ceil((next - now) / 1000),
    nextAllowedAt: isoFrom(next),
  };
}

function singleLimitState(hash, now = Date.now()) {
  const row = db
    .prepare(
      `SELECT checked_at FROM book_source_checks
       WHERE source_hash = ? AND trigger = 'single'
       ORDER BY id DESC LIMIT 1`
    )
    .get(String(hash));
  if (!row) return { limited: false, retryAfterSeconds: 0, nextAllowedAt: '' };
  const checked = Date.parse(row.checked_at);
  if (!Number.isFinite(checked)) return { limited: false, retryAfterSeconds: 0, nextAllowedAt: '' };
  const next = checked + timing.singleCooldownMs;
  if (now >= next) return { limited: false, retryAfterSeconds: 0, nextAllowedAt: '' };
  return {
    limited: true,
    retryAfterSeconds: Math.ceil((next - now) / 1000),
    nextAllowedAt: isoFrom(next),
  };
}

/* ------------------------------------------------------------------ */
/* 探测执行                                                            */
/* ------------------------------------------------------------------ */

function createProbeState({ requestLimit = 4, requestCount = 0 } = {}) {
  return {
    requestCount,
    requestLimit,
    hostNext: new Map(),
    capReached: false,
  };
}

function sourceItemResult(entry, probe, elapsedMs, trigger, runId = '') {
  return {
    runId,
    hash: entry.hash,
    name: entry.name,
    group: entry.group,
    status: probe.status,
    reasonCode: probe.reasonCode,
    stage: probe.stage,
    probeLevel: probe.probeLevel,
    host: entry.host || probe.host || safeHost(entry.url),
    l2Host: probe.l2Host,
    httpStatusL1: probe.httpStatusL1,
    httpStatusL2: probe.httpStatusL2,
    attemptsL1: probe.attemptsL1,
    attemptsL2: probe.attemptsL2,
    redirects: probe.redirects,
    elapsedMs,
    bodyBytes: probe.bodyBytes,
    truncated: probe.truncated,
    trigger,
  };
}

/**
 * 探测一条书源（L1 + 可选 L2）。不做限频/批次管理，供单条复检与批次共用。
 */
export async function probeBookSourceEntry(entry, options = {}) {
  const started = Date.now();
  const trigger = options.trigger || 'single';
  const runId = options.runId || '';
  const signal = options.signal || null;
  const deadlineAt = options.deadlineAt || started + timing.sourceBudgetMs;
  const isCancelled = () => Boolean(options.isCancelled?.());
  const isRunTimedOut = () => Boolean(options.isRunTimedOut?.());
  let sourceTimedOut = false;
  const probeState = options.probeState || createProbeState();

  const target = analyzeBookSourceTarget(entry.item);
  if (!target.l1.ok) {
    const combined = combineBookSourceProbes({
      l1: { kind: 'unknown', reasonCode: target.reasonCode, host: safeHost(entry.url), attempts: 0 },
      l2Applicable: false,
      l2Unbuildable: false,
    });
    return {
      ...sourceItemResult(entry, combined, Date.now() - started, trigger, runId),
      host: safeHost(entry.url),
    };
  }

  const userAgent = parseBookSourceUserAgent(entry.item);
  const isSourceTimedOut = () => sourceTimedOut;
  const l1 = await probeBookSourceUrl(target.l1.url, {
    userAgent,
    deadlineAt,
    signal,
    state: probeState,
    isCancelled,
    isRunTimedOut,
    isSourceTimedOut,
  });
  if (l1?.reasonCode === 'cancelled' || l1?.reasonCode === 'incomplete') {
    const combined = combineBookSourceProbes({ l1, l2Applicable: false });
    return sourceItemResult(entry, combined, Date.now() - started, trigger, runId);
  }

  const l2Configured = target.l2.applicable || target.l2.unbuildable;
  const shouldRunL2 =
    l2Configured &&
    (l1.kind === 'pass' ||
      (l1.kind === 'suspect' && ['http_404', 'http_410', 'http_5xx'].includes(l1.reasonCode)));

  let l2 = null;
  if (shouldRunL2 && !target.l2.unbuildable) {
    l2 = await probeBookSourceUrl(target.l2.url, {
      userAgent,
      deadlineAt,
      signal,
      state: probeState,
      isCancelled,
      isRunTimedOut,
      isSourceTimedOut,
    });
  }

  const combined = combineBookSourceProbes({
    l1,
    l2,
    l2Applicable: target.l2.applicable,
    l2Unbuildable: target.l2.unbuildable,
  });
  return sourceItemResult(entry, combined, Date.now() - started, trigger, runId);
}

function finalizeSourceTimeout(entry, stage, elapsedMs, trigger, runId, cancelled) {
  return {
    runId,
    hash: entry.hash,
    name: entry.name,
    group: entry.group,
    status: 'unknown',
    reasonCode: cancelled ? 'cancelled' : 'incomplete',
    stage: stage || 'l1',
    probeLevel: 'site',
    host: safeHost(entry.url),
    l2Host: '',
    httpStatusL1: 0,
    httpStatusL2: 0,
    attemptsL1: 0,
    attemptsL2: 0,
    redirects: 0,
    elapsedMs,
    bodyBytes: 0,
    truncated: false,
    trigger,
  };
}

/* ------------------------------------------------------------------ */
/* 批次执行                                                            */
/* ------------------------------------------------------------------ */

function setRunCounts(state) {
  db.prepare(
    `UPDATE book_source_check_runs
     SET checked = ?, passed = ?, suspect = ?, unknown = ?, not_started = ?,
         request_count = ?
     WHERE run_id = ?`
  ).run(
    state.checked,
    state.passed,
    state.suspect,
    state.unknown,
    Math.max(0, state.total - state.checked),
    state.requestCount,
    state.runId
  );
}

function insertRunRow(state, run) {
  db.prepare(
    `INSERT INTO book_source_check_runs
      (run_id, trigger, scope_mode, scope_resource_ids, scope_names, started_at,
       total, checked, passed, suspect, unknown, not_started, cancelled, timed_out,
       interrupted, request_count, duration_ms, skipped_resources, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, ?, 0, 0, 0, 0, 0, ?, ?)`
  ).run(
    state.runId,
    state.trigger,
    run.scopeMode,
    JSON.stringify(run.resourceIds || []),
    JSON.stringify(run.scopeNames || []),
    state.startedAt,
    state.total,
    state.total,
    JSON.stringify(run.skippedResources || []),
    state.startedAt
  );
}

async function executeRun(state) {
  const queue = state.queue.slice();
  const workers = Math.min(4, Math.max(1, queue.length));
  const startedAtMs = Date.parse(state.startedAt);
  // 批次预算与单条探测预算可能同时到期；用绝对时间判定是否属于批次超时，
  // 避免单条超时先触发后 finalize 把 deadlineTimer 清掉，导致批次未标记超时。
  const runDeadlineAt = startedAtMs + timing.runBudgetMs;
  state.runDeadlineAt = runDeadlineAt;

  const finalize = () => {
    clearTimeout(state.deadlineTimer);
    for (const timer of state.sourceTimers.values()) clearTimeout(timer);
    state.sourceTimers.clear();
    if (state.finished) return;
    state.finished = true;
    state.finishedAt = nowIso();
    state.notStarted = Math.max(0, state.total - state.checked);
    const duration = Date.now() - startedAtMs;
    db.prepare(
      `UPDATE book_source_check_runs
       SET finished_at = ?, checked = ?, passed = ?, suspect = ?, unknown = ?,
           not_started = ?, cancelled = ?, timed_out = ?, interrupted = 0,
           request_count = ?, duration_ms = ?
       WHERE run_id = ?`
    ).run(
      state.finishedAt,
      state.checked,
      state.passed,
      state.suspect,
      state.unknown,
      state.notStarted,
      state.cancelled ? 1 : 0,
      state.timedOut ? 1 : 0,
      state.requestCount,
      duration,
      state.runId
    );
    purgeBookSourceCheckData();
    if (activeRunId === state.runId) activeRunId = '';
    activeRuns.delete(state.runId);
  };

  state.deadlineTimer = setTimeout(() => {
    if (state.finished) return;
    state.timedOut = true;
    state.controller.abort();
  }, Math.max(0, runDeadlineAt - Date.now()));
  state.deadlineTimer.unref?.();

  const worker = async () => {
    while (queue.length) {
      if (state.finished) return;
      if (state.cancelled || state.timedOut || state.capReached) {
        state.notStarted += queue.length;
        queue.length = 0;
        return;
      }
      const entry = queue.shift();
      if (!entry) return;

      const sourceCtrl = new AbortController();
      let sourceTimedOut = false;
      let stage = 'l1';
      const onGlobalAbort = () => sourceCtrl.abort();
      state.controller.signal.addEventListener('abort', onGlobalAbort, { once: true });
      const sourceStart = Date.now();
      const sourceTimer = setTimeout(() => {
        sourceTimedOut = true;
        sourceCtrl.abort();
      }, Math.max(1, timing.sourceBudgetMs));
      sourceTimer.unref?.();
      state.sourceTimers.set(entry.hash, sourceTimer);

      try {
        const result = await probeBookSourceEntry(entry, {
          trigger: state.trigger === 'auto' ? 'auto' : 'batch',
          runState: state,
          runId: state.runId,
          signal: sourceCtrl.signal,
          deadlineAt: Math.min(
            sourceStart + timing.sourceBudgetMs,
            startedAtMs + timing.runBudgetMs
          ),
          probeState: state,
          isCancelled: () => state.cancelled,
          isRunTimedOut: () => state.timedOut,
          isSourceTimedOut: () => sourceTimedOut,
        });
        if (state.cancelled || sourceTimedOut || state.timedOut) {
          result.status = 'unknown';
          result.reasonCode = state.cancelled ? 'cancelled' : 'incomplete';
        }
        insertCheckRow(result);
        state.checked += 1;
        if (result.status === 'pass') state.passed += 1;
        else if (result.status === 'suspect') state.suspect += 1;
        else state.unknown += 1;
        if (result.status === 'suspect') {
          for (const collection of entry.collections) {
            if (!state.suspectCollections.includes(collection.name)) {
              state.suspectCollections.push(collection.name);
            }
          }
        }
        setRunCounts(state);
      } catch (err) {
        const result = finalizeSourceTimeout(
          entry,
          stage,
          Date.now() - sourceStart,
          state.trigger === 'auto' ? 'auto' : 'batch',
          state.runId,
          state.cancelled
        );
        result.reasonCode = state.cancelled ? 'cancelled' : 'incomplete';
        insertCheckRow(result);
        state.checked += 1;
        state.unknown += 1;
        setRunCounts(state);
        if (state.exceptionCount === 0) {
          moduleLogger(LOG_MODULE, state.logger).warn('书源体检单条探测异常', {
            runId: state.runId,
            error: errText(err, { stripControl: true }),
          });
        }
        state.exceptionCount += 1;
      } finally {
        clearTimeout(sourceTimer);
        state.sourceTimers.delete(entry.hash);
        state.controller.signal.removeEventListener('abort', onGlobalAbort);
      }
    }
  };

  await Promise.all(Array.from({ length: workers }, () => worker()));
  finalize();
  if (!state.cancelled && !state.timedOut && !state.capReached && !state.notStarted) {
    notifyCompletedRun(state);
  }
}

function shouldNotifyBookSourceRun({ passed = 0, suspect = 0 } = {}) {
  const resolved = Number(passed) + Number(suspect);
  if (resolved < 5) return false;
  return Number(suspect) / resolved >= 0.3;
}

export function buildBookSourceNotification({ checked, passed, suspect, collectionNames = [] }) {
  const resolved = Number(passed) + Number(suspect);
  const percent = resolved ? Math.round((Number(suspect) / resolved) * 100) : 0;
  const names = collectionNames
    .filter(Boolean)
    .slice(0, 3)
    .map((name) => clampText(String(name).replace(/[\u0000-\u001f\u007f]+/g, ' '), 60)); // eslint-disable-line no-control-regex -- 有意匹配 C0 控制字符与 DEL，连续控制字符合并为单空格
  return {
    title: '书源大面积失效',
    message: [
      `本次体检 ${Number(checked) || 0} 条，通过 ${Number(passed) || 0} 条，疑似失效 ${Number(suspect) || 0} 条（${percent}%）。`,
      names.length ? `受影响合集：${names.join('、')}。` : '',
      '请到「书源体检」看板查看。通过只代表网络可达，不代表内容可用。',
    ]
      .filter(Boolean)
      .join(''),
    eventType: 'book_source_check_failed',
    eventKey: 'book_source_check',
    objectName: '书源体检',
  };
}

// 批次/派发日志只记 runId/计数/去 URL 的错误信息，防路径 token 入日志；错误摘要额外把控制字符换空格
const LOG_MODULE = 'book-source-check';
const checkLogger = moduleLogger(LOG_MODULE);
function notifyCompletedRun(state, { dispatch = dispatchEvent, logger = state.logger || checkLogger } = {}) {
  try {
    if (!shouldNotifyBookSourceRun(state)) return;
    dispatch(buildBookSourceNotification({ ...state, collectionNames: state.suspectCollections }));
  } catch (err) {
    moduleLogger(LOG_MODULE, logger).warn('书源体检通知派发失败', {
      runId: state.runId,
      checked: Number(state.checked) || 0,
      suspect: Number(state.suspect) || 0,
      error: errText(err, { stripControl: true }),
    });
  }
}

/* ------------------------------------------------------------------ */
/* 范围、启动、取消                                                    */
/* ------------------------------------------------------------------ */

function normalizeScopeInput(scope = {}) {
  const mode = scope.mode === 'selected' ? 'selected' : 'all';
  const resourceIds = Array.isArray(scope.resourceIds)
    ? [
        ...new Set(
          scope.resourceIds.map(Number).filter((id) => Number.isInteger(id) && id > 0)
        ),
      ]
    : [];
  return { mode, resourceIds };
}

function universeForScope(scope) {
  if (scope.mode === 'selected') {
    // 显式空选择不能回退成“全部启用合集”，否则会绕过前端空范围禁用并误建批次。
    if (!scope.resourceIds.length) {
      return {
        universe: {
          sources: [],
          resources: [],
          collections: [],
          parseErrorCount: 0,
          disabledResourceCount: 0,
        },
        resources: [],
      };
    }
    return { universe: buildBookSourceUniverse({ resourceIds: scope.resourceIds }), resources: null };
  }
  return { universe: buildBookSourceUniverse({ resourceIds: null }), resources: null };
}

function checkableEntries(universe) {
  return universe.sources.filter((entry) => !entry.disabled);
}

function sortForCheck(entries, latestMap) {
  return [...entries].sort((a, b) => {
    const aAt = Date.parse(latestMap.get(a.hash)?.checked_at || '') || 0;
    const bAt = Date.parse(latestMap.get(b.hash)?.checked_at || '') || 0;
    if (aAt !== bAt) return aAt - bAt;
    const nameCompare = String(a.name).localeCompare(String(b.name), 'zh-Hans-CN');
    if (nameCompare !== 0) return nameCompare;
    return a.hash.localeCompare(b.hash);
  });
}

function latestMap() {
  const map = new Map();
  for (const row of latestRows()) map.set(row.source_hash, row);
  return map;
}

export function estimateBookSourceCheckScope(inputScope = {}, { now = Date.now() } = {}) {
  const scope = normalizeScopeInput(inputScope);
  const { universe } = universeForScope(scope);
  const entries = checkableEntries(universe);
  const active = getActiveRunState();
  return {
    mode: scope.mode,
    resourceIds: scope.resourceIds,
    collections: universe.collections,
    total: entries.length,
    remaining: Math.max(0, entries.length - BOOK_SOURCE_CHECK_MAX_SOURCES),
    limitedTo: BOOK_SOURCE_CHECK_MAX_SOURCES,
    disabledSources: universe.sources.filter((entry) => entry.disabled).length,
    parseErrorCount: universe.parseErrorCount,
    rateLimit: runLimitState(now),
    activeRun: active && !active.finished ? publicRun(null, active) : null,
  };
}

/** 手动/自动发起一批体检；立即返回，后台执行。 */
export async function startBookSourceCheckRun({ scope = {}, trigger = 'manual', now = Date.now(), logger = checkLogger } = {}) {
  const active = getActiveRunState();
  if (active && !active.finished) {
    throw new HttpError(409, '已有体检批次在运行，请稍后再试');
  }

  // 先校验范围是否为空：0 条可体检书源必须返回 400，且不创建批次、不消耗手动限频。
  const normalized = normalizeScopeInput(scope);
  const { universe } = universeForScope(normalized);
  const entries = checkableEntries(universe);
  if (!entries.length) {
    throw new HttpError(400, '所选合集没有可体检的书源');
  }

  if (trigger !== 'auto') {
    const limit = runLimitState(now, 'manual');
    if (limit.limited) {
      const { retryAfterSeconds, nextAllowedAt } = limit;
      throw new HttpError(429, '手动体检每 5 分钟只能发起一次', { retryAfterSeconds, nextAllowedAt });
    }
  }

  const latest = latestMap();
  const sorted = sortForCheck(entries, latest);
  const selected = sorted.slice(0, BOOK_SOURCE_CHECK_MAX_SOURCES);
  const remaining = Math.max(0, sorted.length - selected.length);

  const state = {
    runId: `${Date.now().toString(36)}-${randomToken(4)}`,
    logger,
    trigger,
    scopeMode: normalized.mode,
    scopeNames: universe.collections.map((collection) => collection.name).slice(0, 50),
    startedAt: nowIso(),
    finishedAt: '',
    finished: false,
    total: selected.length,
    checked: 0,
    passed: 0,
    suspect: 0,
    unknown: 0,
    notStarted: 0,
    cancelled: false,
    timedOut: false,
    capReached: false,
    requestCount: 0,
    requestLimit: BOOK_SOURCE_CHECK_MAX_REQUESTS,
    suspectCollections: [],
    exceptionCount: 0,
    hostNext: new Map(),
    sourceTimers: new Map(),
    controller: new AbortController(),
    queue: selected,
  };

  insertRunRow(state, {
    scopeMode: normalized.mode,
    resourceIds: normalized.resourceIds,
    scopeNames: state.scopeNames,
    skippedResources: universe.collections
      .filter((collection) => collection.parseError)
      .map((collection) => ({ name: collection.name, reason: 'resource_parse_error' })),
  });
  activeRuns.set(state.runId, state);
  activeRunId = state.runId;
  executeRun(state).catch((err) => {
    moduleLogger(LOG_MODULE, logger).error('书源体检批次执行失败', {
      runId: state.runId,
      checked: state.checked,
      error: errText(err, { stripControl: true }),
    });
    state.timedOut = true;
    state.finished = true;
    activeRuns.delete(state.runId);
    if (activeRunId === state.runId) activeRunId = '';
    try {
      db.prepare(
        `UPDATE book_source_check_runs
         SET finished_at = ?, interrupted = 1, not_started = MAX(0, total - checked),
             duration_ms = ?
         WHERE run_id = ?`
      ).run(
        nowIso(),
        Math.max(0, Date.now() - Date.parse(state.startedAt)),
        state.runId
      );
    } catch {
      /* ignore */
    }
  });

  return {
    runId: state.runId,
    total: selected.length,
    remaining,
    limit: BOOK_SOURCE_CHECK_MAX_SOURCES,
    startedAt: state.startedAt,
  };
}

export function getBookSourceCheckRun(runId) {
  const id = String(runId || '');
  const state = activeRuns.get(id);
  const row = db.prepare('SELECT * FROM book_source_check_runs WHERE run_id = ?').get(id);
  if (!row) throw new HttpError(404, '体检批次不存在或已过期');
  return publicRun(row, state || null);
}

export function cancelBookSourceCheckRun(runId) {
  const id = String(runId || '');
  const state = activeRuns.get(id);
  if (!state || state.finished) {
    const row = db.prepare('SELECT * FROM book_source_check_runs WHERE run_id = ?').get(id);
    if (!row) throw new HttpError(404, '体检批次不存在或已过期');
    if (row.finished_at) throw new HttpError(409, '体检批次已结束');
    throw new HttpError(409, '体检批次已中断，请重新发起');
  }
  if (state.cancelled) return { runId: id, cancelled: true };
  state.cancelled = true;
  db.prepare('UPDATE book_source_check_runs SET cancelled = 1 WHERE run_id = ?').run(id);
  state.controller.abort();
  return { runId: id, cancelled: true };
}

/* ------------------------------------------------------------------ */
/* 单条复检                                                            */
/* ------------------------------------------------------------------ */

export async function runSingleBookSourceCheck(hash, { now = Date.now() } = {}) {
  const active = getActiveRunState();
  if (active && !active.finished) {
    throw new HttpError(409, '体检批次进行中，请稍后再试');
  }
  const universe = buildBookSourceUniverse({ resourceIds: null, includeDisabledResources: true });
  const entry = universe.sources.find((candidate) => candidate.hash === String(hash));
  if (!entry) throw new HttpError(404, '书源不存在或已从合集移除');
  if (entry.disabled) throw new HttpError(400, '该书源已停用，不参与体检');

  const limit = singleLimitState(entry.hash, now);
  if (limit.limited) {
    throw new HttpError(429, '同一书源 5 分钟内只能复检一次', {
      retryAfterSeconds: limit.retryAfterSeconds,
      nextAllowedAt: limit.nextAllowedAt,
    });
  }

  const started = Date.now();
  const controller = new AbortController();
  let sourceTimedOut = false;
  const timer = setTimeout(() => {
    sourceTimedOut = true;
    controller.abort();
  }, timing.sourceBudgetMs);
  timer.unref?.();
  let result;
  try {
    result = await probeBookSourceEntry(entry, {
      trigger: 'single',
      signal: controller.signal,
      deadlineAt: started + timing.sourceBudgetMs,
      probeState: createProbeState({ requestLimit: 4 }),
      isCancelled: () => false,
      isRunTimedOut: () => false,
      isSourceTimedOut: () => sourceTimedOut,
    });
  } finally {
    clearTimeout(timer);
  }
  if (sourceTimedOut) {
    result.status = 'unknown';
    result.reasonCode = 'incomplete';
  }
  insertCheckRow(result);
  purgeBookSourceCheckData();
  const row = db
    .prepare('SELECT * FROM book_source_checks WHERE id = last_insert_rowid()')
    .get();
  return { check: rowToCheck(row), statusLabel: statusLabel(result.status) };
}

/* ------------------------------------------------------------------ */
/* 看板、详情、历史                                                    */
/* ------------------------------------------------------------------ */

function itemFromEntry(entry, health, singleLimit) {
  if (entry.disabled) {
    return {
      hash: entry.hash,
      name: entry.name,
      group: entry.group,
      host: safeHost(entry.url),
      collections: entry.collections,
      disabled: true,
      status: 'disabled',
      statusLabel: '不参与',
      reasonCode: '',
      reasonLabel: '',
      stage: '',
      probeLevel: 'site',
      httpStatusL1: 0,
      httpStatusL2: 0,
      attemptsL1: 0,
      attemptsL2: 0,
      redirects: 0,
      elapsedMs: 0,
      bodyBytes: 0,
      truncated: false,
      checkedAt: '',
      trigger: '',
      expired: false,
      probeable: false,
      singleLimited: false,
      singleCheckNextAllowedAt: '',
    };
  }
  const target = analyzeBookSourceTarget(entry.item);
  if (!health) {
    return {
      hash: entry.hash,
      name: entry.name,
      group: entry.group,
      host: safeHost(entry.url),
      collections: entry.collections,
      disabled: false,
      status: 'unchecked',
      statusLabel: '未体检',
      reasonCode: '',
      reasonLabel: '',
      stage: '',
      probeLevel: target.probeLevel,
      httpStatusL1: 0,
      httpStatusL2: 0,
      attemptsL1: 0,
      attemptsL2: 0,
      redirects: 0,
      elapsedMs: 0,
      bodyBytes: 0,
      truncated: false,
      checkedAt: '',
      trigger: '',
      expired: false,
      probeable: target.probeable,
      singleLimited: singleLimit.limited,
      singleCheckNextAllowedAt: singleLimit.limited ? singleLimit.nextAllowedAt : '',
    };
  }
  const check = rowToCheck(health.row);
  return {
    ...check,
    hash: entry.hash,
    name: entry.name,
    group: entry.group,
    host: health.row.host || safeHost(entry.url),
    collections: entry.collections,
    disabled: false,
    statusLabel: statusLabel(check.status),
    reasonLabel: reasonLabel(check.reasonCode),
    expired: health.expired,
    probeable: target.probeable,
    singleLimited: singleLimit.limited,
    singleCheckNextAllowedAt: singleLimit.limited ? singleLimit.nextAllowedAt : '',
  };
}

function buildScopeView({ collectionId = 0, now = Date.now() } = {}) {
  const resources = listResourcesByKind(LEGADO_BOOK_SOURCE_KIND);
  const allCollections = [];
  for (const resource of resources) {
    allCollections.push({
      id: resource.id,
      name: resource.name,
      enabled: Boolean(resource.enabled),
    });
  }
  const selectedIds = collectionId ? [Number(collectionId)] : [];
  const universe = buildBookSourceUniverse({
    resourceIds: selectedIds.length ? selectedIds : null,
    includeDisabledResources: selectedIds.length > 0,
  });
  const latest = latestMap();
  const singles = new Map();
  for (const row of latestSingleRows()) singles.set(row.source_hash, rowIsExpired(row) ? null : row);
  const items = universe.sources.map((entry) => {
    const row = latest.get(entry.hash);
    const health = row ? { row, expired: rowIsExpired(row, now) } : null;
    const single = singles.get(entry.hash);
    const singleLimit = single ? singleLimitState(entry.hash, now) : { limited: false, nextAllowedAt: '' };
    return itemFromEntry(entry, health, singleLimit);
  });
  return { universe, items, allCollections };
}

function computeSummary(items, universe) {
  const activeItems = items.filter((item) => !item.disabled);
  const counts = { pass: 0, suspect: 0, unknown: 0, unchecked: 0 };
  let expired = 0;
  let lastCheckedAt = '';
  for (const item of activeItems) {
    if (item.status === 'unchecked') counts.unchecked += 1;
    else counts[item.status] = (counts[item.status] || 0) + 1;
    if (item.checkedAt) {
      if (!lastCheckedAt || Date.parse(item.checkedAt) > Date.parse(lastCheckedAt)) {
        lastCheckedAt = item.checkedAt;
      }
    }
    if (item.expired) expired += 1;
  }
  const collections = universe.collections;
  return {
    collections: collections.length,
    enabledCollections: collections.filter((collection) => collection.enabled).length,
    sourceTotal: activeItems.length,
    probeableTotal: activeItems.filter((item) => item.probeable).length,
    disabledSources: items.length - activeItems.length,
    passed: counts.pass,
    suspect: counts.suspect,
    unknown: counts.unknown,
    unchecked: counts.unchecked,
    expired,
    lastCheckedAt,
    parseErrorCount: universe.parseErrorCount,
    parseErrors: collections
      .filter((collection) => collection.parseError)
      .map((collection) => ({ id: collection.id, name: collection.name, reason: 'resource_parse_error' })),
  };
}

function filterItems(items, { status = 'all', q = '' } = {}) {
  const keyword = String(q || '').trim().toLowerCase();
  const wanted = ['pass', 'suspect', 'unknown', 'unchecked'].includes(status) ? status : 'all';
  return items.filter((item) => {
    if (item.disabled) {
      if (wanted !== 'all') return false;
    } else if (wanted !== 'all' && item.status !== wanted) {
      return false;
    }
    if (keyword) {
      const haystack = [item.name, item.host, ...(item.collections || []).map((collection) => collection.name)]
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(keyword)) return false;
    }
    return true;
  });
}

function sortItems(items) {
  return [...items].sort((a, b) => {
    const aAt = Date.parse(a.checkedAt || '') || 0;
    const bAt = Date.parse(b.checkedAt || '') || 0;
    if (aAt !== bAt) return aAt - bAt;
    return String(a.name).localeCompare(String(b.name), 'zh-Hans-CN');
  });
}

export function getBookSourceCheckOverview({
  status = 'all',
  collectionId = 0,
  q = '',
  page = 1,
  pageSize = 50,
  now = Date.now(),
} = {}) {
  const view = buildScopeView({ collectionId, now });
  const summary = computeSummary(view.items, view.universe);
  const filtered = sortItems(filterItems(view.items, { status, q }));
  const size = Math.min(50, Math.max(1, Number(pageSize) || 50));
  const pageCount = Math.max(1, Math.ceil(filtered.length / size));
  const current = Math.min(pageCount, Math.max(1, Number(page) || 1));
  const start = (current - 1) * size;
  const settings = readBookSourceCheckSettings();
  const active = getActiveRunState();
  const lastRun = db
    .prepare('SELECT * FROM book_source_check_runs ORDER BY started_at DESC LIMIT 1')
    .get();
  const lastFinishedRun = db
    .prepare(
      'SELECT * FROM book_source_check_runs WHERE finished_at IS NOT NULL ORDER BY started_at DESC LIMIT 1'
    )
    .get();
  return {
    summary: {
      ...summary,
      scope: { mode: collectionId ? 'collection' : 'all', collectionId: Number(collectionId) || 0 },
      autoEnabled: settings.bookSourceCheckAutoEnabled,
      autoIntervalHours: settings.bookSourceCheckIntervalHours,
      lastRun: lastRun ? publicRun(lastRun) : null,
      lastFinishedRun: lastFinishedRun ? publicRun(lastFinishedRun) : null,
    },
    items: filtered.slice(start, start + size),
    page: current,
    pageSize: size,
    total: filtered.length,
    pageCount,
    collections: view.allCollections,
    activeRun: active && !active.finished ? publicRun(null, active) : null,
    rateLimit: runLimitState(now),
    limits: {
      maxSources: BOOK_SOURCE_CHECK_MAX_SOURCES,
      maxRequests: BOOK_SOURCE_CHECK_MAX_REQUESTS,
      concurrency: 4,
      hostIntervalMs: timing.hostIntervalMs,
      requestTimeoutMs: timing.requestTimeoutMs,
      sourceBudgetMs: timing.sourceBudgetMs,
      runBudgetMs: timing.runBudgetMs,
    },
  };
}

/* ------------------------------------------------------------------ */
/* 清单导出（D3 CSV）                                                  */
/* ------------------------------------------------------------------ */

/*
 * 导出与弹窗列表同源：行数据是“每书源最新结果”，不是某个 run 的历史快照，
 * 因此不按 run_id 过滤；runId 只用于校验批次存在、文件名与审计。
 * 导出只读数据库，不写结果、不写日志正文，最多 200 行。
 */
const EXPORT_COLUMNS = [
  '合集',
  '书源名称',
  'host',
  '状态',
  '原因码',
  '原因说明',
  '探测级别',
  'L1 HTTP',
  'L2 HTTP',
  '耗时(ms)',
  '最近检查时间',
];
const EXPORT_STATUS_VALUES = new Set(['all', 'pass', 'suspect', 'unknown', 'unchecked']);
const EXPORT_FORMULA_TRIGGERS = new Set(['=', '+', '-', '@', '\t', '\r']);

function normalizeExportStatus(value) {
  const text = String(value ?? '');
  return EXPORT_STATUS_VALUES.has(text) ? text : 'all';
}

function normalizeExportCollectionId(value) {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : 0;
}

/** CSV 单元格：整格双引号、内部引号翻倍、公式注入前置单引号。 */
function csvCell(value) {
  let text = String(value ?? '');
  if (text && EXPORT_FORMULA_TRIGGERS.has(text.charAt(0))) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

/** host 列只输出小写 hostname：防御性去掉协议、userinfo、端口、路径与 query。 */
function exportHost(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  let hostname;
  try {
    const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`;
    hostname = new URL(candidate).hostname;
  } catch {
    hostname = raw
      .replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
      .replace(/^[^/@]*@/, '')
      .split(/[/?#]/)[0]
      .replace(/:\d+$/, '')
      .replace(/^\[|\]$/g, '');
  }
  return String(hostname || '')
    .toLowerCase()
    .replace(/[\s\u0000-\u001f\u007f]/g, ''); // eslint-disable-line no-control-regex -- 有意匹配 C0 控制字符与 DEL（及空白）
}

/** 文件名时间戳固定按 Asia/Shanghai（UTC+8）生成。 */
function exportShanghaiStamp(now) {
  const ms = Number(now);
  const date = new Date(Number.isFinite(ms) ? ms : Date.now());
  const shifted = new Date(date.getTime() + 8 * 3600 * 1000);
  const pad = (value) => String(value).padStart(2, '0');
  return (
    `${shifted.getUTCFullYear()}${pad(shifted.getUTCMonth() + 1)}${pad(shifted.getUTCDate())}` +
    `-${pad(shifted.getUTCHours())}${pad(shifted.getUTCMinutes())}`
  );
}

function safeRunIdForFile(runId) {
  return String(runId ?? '').replace(/[^A-Za-z0-9._-]/g, '') || 'run';
}

function exportFilterHash(filter) {
  return createHash('sha256').update(JSON.stringify(filter)).digest('hex').slice(0, 16);
}

function exportRowCells(item) {
  const collectionNames = (item.collections || [])
    .map((collection) => collection.name)
    .filter(Boolean);
  return [
    collectionNames.length ? collectionNames.join('、') : item.group || '',
    item.name || '',
    exportHost(item.host),
    item.disabled ? '已停用' : item.statusLabel || statusLabel(item.status),
    item.reasonCode || '',
    item.reasonLabel || '',
    item.probeLevel === 'site_search' ? '站点+搜索' : '仅站点',
    // HTTP 0 表示没拿到状态码，输出空串避免与真实状态混淆。
    Number(item.httpStatusL1) ? String(Number(item.httpStatusL1)) : '',
    Number(item.httpStatusL2) ? String(Number(item.httpStatusL2)) : '',
    String(Number(item.elapsedMs) || 0),
    item.checkedAt || '',
  ];
}

/**
 * 复用 overview 的筛选/排序结果。overview 的 pageSize 上限是 50（列表分页契约），
 * 因此这里按页收集到 200 行上限，保证导出行与列表筛选一致且不丢行。
 */
function collectExportItems({ status, collectionId, q, now }) {
  const first = getBookSourceCheckOverview({
    status,
    collectionId,
    q,
    page: 1,
    pageSize: BOOK_SOURCE_CHECK_MAX_SOURCES,
    now,
  });
  const total = Number(first.total) || 0;
  if (total <= 0) return [];
  const limit = Math.min(total, BOOK_SOURCE_CHECK_MAX_SOURCES);
  const items = [];
  const seen = new Set();
  const append = (list) => {
    for (const item of list || []) {
      if (items.length >= limit) return;
      const key = item.hash || `${item.name}|${item.host}`;
      if (seen.has(key)) continue;
      seen.add(key);
      items.push(item);
    }
  };
  append(first.items);
  let page = Number(first.page) || 1;
  const pageCount = Math.max(1, Number(first.pageCount) || 1);
  while (items.length < limit && page < pageCount) {
    page += 1;
    const next = getBookSourceCheckOverview({
      status,
      collectionId,
      q,
      page,
      pageSize: BOOK_SOURCE_CHECK_MAX_SOURCES,
      now,
    });
    if (!next.items?.length) break;
    append(next.items);
  }
  return items;
}

/**
 * D3 导出当前筛选结果为 CSV。
 * 失败：批次不存在 404 run_not_found；无行 409 export_empty。
 */
export function exportBookSourceCheckCsv({
  runId,
  status = 'all',
  collectionId = 0,
  q = '',
  now = Date.now(),
} = {}) {
  const id = String(runId ?? '').trim();
  if (!id) throw new HttpError(404, '体检批次不存在', { code: 'run_not_found' });
  const run = db.prepare('SELECT run_id FROM book_source_check_runs WHERE run_id = ?').get(id);
  if (!run) throw new HttpError(404, '体检批次不存在', { code: 'run_not_found' });

  const normalizedStatus = normalizeExportStatus(status);
  const normalizedCollectionId = normalizeExportCollectionId(collectionId);
  const keyword = String(q ?? '');
  const items = collectExportItems({
    status: normalizedStatus,
    collectionId: normalizedCollectionId,
    q: keyword,
    now,
  });
  if (!items.length) {
    throw new HttpError(409, '当前筛选没有可导出的结果', { code: 'export_empty' });
  }

  const lines = [EXPORT_COLUMNS.map(csvCell).join(',')];
  for (const item of items) lines.push(exportRowCells(item).map(csvCell).join(','));
  const stamp = exportShanghaiStamp(now);
  return {
    runId: id,
    rowCount: items.length,
    filename: `book-source-checks-${safeRunIdForFile(id)}-${stamp}.csv`,
    csv: `\uFEFF${lines.join('\r\n')}\r\n`,
    filterHash: exportFilterHash({
      status: normalizedStatus,
      collectionId: normalizedCollectionId,
      q: keyword,
    }),
  };
}

export function getBookSourceCheckDetail(hash, { now = Date.now() } = {}) {
  const universe = buildBookSourceUniverse({ resourceIds: null, includeDisabledResources: true });
  const entry = universe.sources.find((candidate) => candidate.hash === String(hash));
  if (!entry) throw new HttpError(404, '书源不存在或已从合集移除');
  const rows = db
    .prepare('SELECT * FROM book_source_checks WHERE source_hash = ? ORDER BY id DESC LIMIT 10')
    .all(String(hash));
  const latest = rows[0] || null;
  const single = db
    .prepare(
      `SELECT * FROM book_source_checks WHERE source_hash = ? AND trigger = 'single'
       ORDER BY id DESC LIMIT 1`
    )
    .get(String(hash));
  const singleLimit = single
    ? singleLimitState(entry.hash, now)
    : { limited: false, retryAfterSeconds: 0, nextAllowedAt: '' };
  const history = rows.map((row) => {
    const check = rowToCheck(row);
    return {
      id: check.id,
      status: check.status,
      statusLabel: statusLabel(check.status),
      reasonCode: check.reasonCode,
      reasonLabel: check.reasonLabel,
      probeLevel: check.probeLevel,
      elapsedMs: check.elapsedMs,
      checkedAt: check.checkedAt,
      trigger: check.trigger,
      httpStatusL1: check.httpStatusL1,
      httpStatusL2: check.httpStatusL2,
    };
  });
  const item = itemFromEntry(
    entry,
    latest ? { row: latest, expired: rowIsExpired(latest, now) } : null,
    singleLimit
  );
  return {
    ...item,
    history,
    singleRateLimit: singleLimit,
  };
}

export function listBookSourceCheckRuns(limit = 10) {
  const size = Math.min(50, Math.max(1, Number(limit) || 10));
  return db
    .prepare('SELECT * FROM book_source_check_runs ORDER BY started_at DESC LIMIT ?')
    .all(size)
    .map((row) => {
      const run = publicRun(row);
      return {
        ...run,
        scopeResourceIds: parseJsonArray(row.scope_resource_ids),
        skippedResources: parseJsonArray(row.skipped_resources),
        statusLabel: row.interrupted
          ? '中断'
          : row.timed_out
            ? '超时'
            : row.cancelled
              ? '已取消'
              : row.not_started > 0
                ? '部分完成'
                : '已完成',
      };
    });
}

/* ------------------------------------------------------------------ */
/* 聚合健康过滤                                                        */
/* ------------------------------------------------------------------ */

/** 供聚合预览/保存警告使用；不抛错。 */
export function previewBookSourceHealthAggregate({ mode = 'all', resourceIds = [], healthFilter = 'all' } = {}) {
  try {
    const normalizedFilter = healthFilter === 'reachable' ? 'reachable' : 'all';
    if (mode === 'selected' && (!Array.isArray(resourceIds) || resourceIds.length === 0)) {
      return {
        healthFilter: normalizedFilter,
        stats: { merged: 0, excluded: 0, retained: 0, unknown: 0, unchecked: 0, expired: 0, resources: 0 },
        warnings: ['所选合集没有可体检的书源。'],
      };
    }
    const universe = buildBookSourceUniverse({
      resourceIds: mode === 'selected' ? resourceIds : null,
      includeDisabledResources: false,
    });
    // 与公开正文使用同一份合并结果，保证 excluded/retained 统计一致。
    const items = mergedBookSourceItems(mode, resourceIds);
    const result = summarizeBookSourceHealthForUrls(items);
    const warnings = [];
    const checked = items.length - result.unchecked;
    if (!checked) warnings.push('尚无体检结果，链接会包含全部书源；建议先体检。');
    if (normalizedFilter === 'reachable' && result.retained === 0 && items.length > 0) {
      warnings.push('过滤后 0 条；保存后公开链接返回 502（不会返回空数组）。');
    }
    if (universe.parseErrorCount) {
      warnings.push(`${universe.parseErrorCount} 个合集内容无法解析，已跳过。`);
    }
    return {
      healthFilter: normalizedFilter,
      stats: { ...result, resources: universe.collections.length },
      warnings,
    };
  } catch {
    return {
      healthFilter: healthFilter === 'reachable' ? 'reachable' : 'all',
      stats: { merged: 0, excluded: 0, retained: 0, unknown: 0, unchecked: 0, expired: 0, resources: 0 },
      warnings: ['无法预估聚合内容，仍可保存。'],
    };
  }
}

/** 从聚合配置提取当前范围内合并后的书源地址（供预览）。 */
export function collectBookSourceUrls(mode, resourceIds) {
  const universe = buildBookSourceUniverse({
    resourceIds: mode === 'selected' ? resourceIds : null,
    includeDisabledResources: false,
  });
  return universe.sources.filter((entry) => !entry.disabled).map((entry) => entry.url);
}

/* ------------------------------------------------------------------ */
/* 自动体检                                                            */
/* ------------------------------------------------------------------ */

let autoTimer = null;
let autoInitialTimer = null;
let autoTickRunning = false;

function latestAutoRun() {
  return db
    .prepare(
      "SELECT * FROM book_source_check_runs WHERE trigger = 'auto' ORDER BY started_at DESC LIMIT 1"
    )
    .get();
}

export async function runBookSourceAutoTickForTest({ now = Date.now(), logger } = {}) {
  return runAutoTick(now, logger);
}

async function runAutoTick(now = Date.now(), logger = checkLogger) {
  if (autoTickRunning) return { skipped: 'busy' };
  autoTickRunning = true;
  try {
    const settings = readBookSourceCheckSettings();
    if (!settings.bookSourceCheckAutoEnabled) return { skipped: 'disabled' };
    const active = getActiveRunState();
    if (active && !active.finished) return { skipped: 'active' };
    const last = latestAutoRun();
    if (last) {
      const started = Date.parse(last.started_at) || 0;
      if (now - started < settings.bookSourceCheckIntervalHours * 3600 * 1000) {
        return { skipped: 'interval' };
      }
    }
    const run = await startBookSourceCheckRun({ scope: { mode: 'all' }, trigger: 'auto', now, logger });
    return { started: true, run };
  } catch (err) {
    if (err instanceof HttpError && err.status === 400) return { skipped: 'empty' };
    moduleLogger(LOG_MODULE, logger).warn('书源自动体检跳过', {
      error: errText(err, { stripControl: true }),
    });
    return { skipped: 'error' };
  } finally {
    autoTickRunning = false;
  }
}

export function startBookSourceChecks() {
  markInterruptedBookSourceRuns();
  purgeBookSourceCheckData();
  if (autoInitialTimer || autoTimer) return;
  autoInitialTimer = setTimeout(() => {
    autoInitialTimer = null;
    runAutoTick().catch(() => {});
    autoTimer = setInterval(() => {
      runAutoTick().catch(() => {});
    }, timing.autoTickMs);
    autoTimer.unref?.();
  }, timing.autoInitialDelayMs);
  autoInitialTimer.unref?.();
}

export function stopBookSourceChecks() {
  if (autoInitialTimer) clearTimeout(autoInitialTimer);
  if (autoTimer) clearInterval(autoTimer);
  autoInitialTimer = null;
  autoTimer = null;
  for (const state of activeRuns.values()) {
    state.cancelled = true;
    state.controller.abort();
  }
}

export const __test = {
  analyzeL1,
  analyzeL2,
  analyzeBookSourceTarget,
  detectBookSourceChallenge,
  parseBookSourceUserAgent,
  combineBookSourceProbes,
  shouldNotifyBookSourceRun,
  buildBookSourceNotification,
  hashOf,
  runLimitState,
  singleLimitState,
  finalizeSourceTimeout,
  buildBookSourceUniverse,
  insertCheckRow,
  latestRows,
  setBookSourceCheckTimingForTest,
  resetBookSourceCheckTimingForTest,
  notifyCompletedRun,
  exportHost,
};
