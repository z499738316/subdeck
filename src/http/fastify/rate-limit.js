/*
 * 路由级限流（Fastify 官方 @fastify/rate-limit）。
 * - 路由 config.rateLimit = { max, windowMs, key: 'ip'|'subject' } 或严格 false；
 * - key=ip 走 resolveClientIp（不可信 X-Forwarded-For 不改变键）；
 * - key=subject 只对 Authorization/x-api-key/Cookie 值做 sha256，原始 token 永不入键；
 * - 桶键含路由键与 HTTP 方法，读/写方法独立计数；不再做 /deck 归一化；
 * - 429 只通过 Retry-After 头给整数秒，响应体保持统一错误形状。
 */
import { createHash } from 'node:crypto';
import rateLimit from '@fastify/rate-limit';
import { resolveClientIp } from '../../infra/client-ip.js';

export const MAX_RATE_LIMIT_BUCKETS = 10_000;

/**
 * 跨路由共享固定窗口计数。
 * @fastify/rate-limit 默认给每个路由创建独立 store；同 URL 的读写方法需要独立额度，
 * 这里用 child() 返回自身的共享 store，由桶键区分方法与身份。
 */
class SharedWindowStore {
  constructor(clock = Date.now) {
    this.clock = typeof clock === 'function' ? clock : Date.now;
    this.buckets = new Map();
  }

  child() {
    return this;
  }

  prune(now) {
    for (const [key, bucket] of this.buckets) {
      if (bucket.resetAt <= now) this.buckets.delete(key);
    }
    while (this.buckets.size > MAX_RATE_LIMIT_BUCKETS) {
      this.buckets.delete(this.buckets.keys().next().value);
    }
  }

  incr(key, callback, timeWindow) {
    const now = this.clock();
    if (this.buckets.size > MAX_RATE_LIMIT_BUCKETS) this.prune(now);
    let bucket = this.buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      bucket = { current: 0, resetAt: now + timeWindow };
    }
    bucket.current += 1;
    this.buckets.set(key, bucket);
    callback(null, { current: bucket.current, ttl: bucket.resetAt - now });
  }

  read(key, callback) {
    const now = this.clock();
    const bucket = this.buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      callback(null, { current: 0, ttl: 0 });
      return;
    }
    callback(null, { current: bucket.current, ttl: bucket.resetAt - now });
  }
}

/** @fastify/rate-limit 以无参构造 store；用闭包把测试/排障时钟注入到实例。 */
function createSharedWindowStore(clock) {
  return class extends SharedWindowStore {
    constructor() {
      super(clock);
    }
  };
}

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

function requestMethodKey(request) {
  // 读/写路由同 URL 但额度不同：桶键必须含方法，否则 GET 会耗尽写方法的额度。
  return String(request.method || '').toUpperCase();
}

function readConfig(config) {
  if (!config || config === false || typeof config !== 'object') return null;
  const max = Number(config.max);
  const windowMs = Number(config.windowMs);
  if (!Number.isInteger(max) || max <= 0) return null;
  if (!Number.isFinite(windowMs) || windowMs <= 0) return null;
  return { max, windowMs };
}

/** 把现有 config.windowMs 适配为插件要求的 timeWindow（milliseconds）。 */
function adaptRouteConfig(route) {
  const config = route.config?.rateLimit;
  if (!config || config === false || typeof config !== 'object') return;
  // onRoute 可能对同一路由触发多次；已适配过的配置直接跳过。
  if (config.timeWindow !== undefined) return;
  if (!readConfig(config)) {
    route.config.rateLimit = false;
    return;
  }
  route.config.rateLimit = {
    max: config.max,
    timeWindow: config.windowMs,
    key: config.key === 'subject' ? 'subject' : 'ip',
  };
}

export async function registerRateLimit(app, { clock = Date.now } = {}) {
  app.addHook('onRoute', adaptRouteConfig);
  await app.register(rateLimit, {
    global: false,
    cache: MAX_RATE_LIMIT_BUCKETS,
    store: createSharedWindowStore(clock),
    keyGenerator(request) {
      const config = request.routeOptions?.config?.rateLimit;
      if (!config || typeof config !== 'object') return '';
      const kind = config.key === 'subject' ? 'subject' : 'ip';
      return [
        request.routeOptions.url,
        requestMethodKey(request),
        kind,
        bucketIdentity(request, kind),
      ].join('|');
    },
    errorResponseBuilder(request, context) {
      const error = new Error('请求过于频繁，请稍后再试');
      error.statusCode = context.statusCode;
      error.retryAfter = context.after;
      return error;
    },
    addHeaders: {
      'x-ratelimit-limit': false,
      'x-ratelimit-remaining': false,
      'x-ratelimit-reset': false,
      'retry-after': true,
    },
    addHeadersOnExceeding: {
      'x-ratelimit-limit': false,
      'x-ratelimit-remaining': false,
      'x-ratelimit-reset': false,
    },
  });
  app.addHook('onSend', async (request, reply, payload) => {
    if (reply.statusCode === 429) {
      reply.header('Cache-Control', 'no-store');
      reply.header('x-request-id', String(request.id ?? ''));
    }
    return payload;
  });
}
