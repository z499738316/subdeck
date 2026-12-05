/*
 * 进程内限流骨架（B1-AC-09）：
 * - 路由 config.rateLimit = { max, windowMs, key: 'ip'|'subject' } 或严格 false；
 * - key=ip 走 resolveClientIp（不可信 X-Forwarded-For 不改变键）；
 * - key=subject 只对 Authorization/x-api-key/Cookie 值做 sha256，原始 token 永不入键；
 * - 桶有界（≤10000），窗口过期释放；429 只通过 Retry-After 头给整数秒。
 * 登录限流由 auth service 负责，不在这里叠加。
 */
import { createHash } from 'node:crypto';
import { resolveClientIp } from '../../infra/client-ip.js';
import { sendApiError } from './errors.js';

export const MAX_RATE_LIMIT_BUCKETS = 10_000;

function sha256(value) {
  return createHash('sha256').update(String(value)).digest('hex');
}

function subjectIdentity(request) {
  const headers = request.raw?.headers || {};
  const authorization = typeof headers.authorization === 'string' ? headers.authorization : '';
  const apiKey = typeof headers['x-api-key'] === 'string' ? headers['x-api-key'] : '';
  const cookie = typeof headers.cookie === 'string' ? headers.cookie : '';
  const source = authorization || apiKey || cookie;
  if (source) return `subject:${sha256(source)}`;
  return `subject-ip:${sha256(resolveClientIp(request.raw))}`;
}

function bucketIdentity(request, kind) {
  if (kind === 'subject') return subjectIdentity(request);
  return `ip:${sha256(resolveClientIp(request.raw))}`;
}

export function createRateLimiter({ now = () => Date.now() } = {}) {
  const buckets = new Map();

  function prune(current) {
    for (const [key, bucket] of buckets) {
      if (bucket.resetAt <= current) buckets.delete(key);
    }
    while (buckets.size > MAX_RATE_LIMIT_BUCKETS) {
      const oldest = buckets.keys().next().value;
      if (oldest === undefined) break;
      buckets.delete(oldest);
    }
  }

  function hit(key, max, windowMs) {
    const current = Number(now());
    if (buckets.size > MAX_RATE_LIMIT_BUCKETS) prune(current);
    let bucket = buckets.get(key);
    if (!bucket || bucket.resetAt <= current) {
      bucket = { count: 0, resetAt: current + windowMs };
      buckets.set(key, bucket);
    }
    if (bucket.count >= max) {
      return { ok: false, retryAfter: Math.max(1, Math.ceil((bucket.resetAt - current) / 1000)) };
    }
    bucket.count += 1;
    return { ok: true, retryAfter: 0 };
  }

  return { hit, size: () => buckets.size };
}

function readConfig(config) {
  if (!config || config === false || typeof config !== 'object') return null;
  const max = Number(config.max);
  const windowMs = Number(config.windowMs);
  if (!Number.isInteger(max) || max <= 0) return null;
  if (!Number.isFinite(windowMs) || windowMs <= 0) return null;
  return { max, windowMs, kind: config.key === 'subject' ? 'subject' : 'ip' };
}

function normalizedRouteKey(routeUrl) {
  // 根与 /deck 是同一插件的两个挂载点：按归一化路径共享桶，避免额度翻倍。
  return routeUrl.startsWith('/deck/') ? routeUrl.slice('/deck'.length) : routeUrl;
}

function requestMethodKey(request) {
  // 读/写路由同 URL 但额度不同：桶键必须含方法，否则 GET 会耗尽写方法的额度。
  return String(request.method || '').toUpperCase();
}

export function registerRateLimit(app, { now } = {}) {
  const limiter = createRateLimiter({ now });
  app.addHook('onRequest', async (request, reply) => {
    const routeUrl = request.routeOptions?.url;
    if (typeof routeUrl !== 'string') return;
    const config = request.routeOptions?.config?.rateLimit;
    if (config === false) return;
    const settings = readConfig(config);
    if (!settings) return;
    const key = `${normalizedRouteKey(routeUrl)}|${requestMethodKey(request)}|${settings.kind}|${bucketIdentity(request, settings.kind)}`;
    const result = limiter.hit(key, settings.max, settings.windowMs);
    if (result.ok) return;
    sendApiError(reply, request, {
      status: 429,
      code: 'rate_limited',
      retryAfter: result.retryAfter,
    });
    return reply;
  });
}
