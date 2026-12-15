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

/** 固定窗口计数桶。 */
interface WindowBucket {
  current: number;
  resetAt: number;
}

/** 计数回调结果（@fastify/rate-limit store 契约）。 */
interface BucketSnapshot {
  current: number;
  ttl: number;
}

/** 原始请求 seam：只读取 headers/socket/connection。 */
interface RawRequestLike {
  headers?: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string; [key: symbol]: unknown };
  connection?: { remoteAddress?: string };
}

/** 路由 config.rateLimit seam。 */
interface RateLimitConfigLike {
  max?: unknown;
  windowMs?: unknown;
  timeWindow?: unknown;
  key?: unknown;
}

/** Fastify 请求 seam。 */
interface RateLimitRequest {
  id?: unknown;
  method?: unknown;
  raw?: RawRequestLike | null;
  routeOptions?: {
    url?: unknown;
    config?: { rateLimit?: RateLimitConfigLike | false } | null;
  } | null;
}

/** Fastify reply seam。 */
interface RateLimitReply {
  statusCode?: number;
  header(name: string, value: string): unknown;
}

/** onRoute 路由 seam：只读取/改写 config.rateLimit。 */
interface RateLimitRoute {
  config?: { rateLimit?: RateLimitConfigLike | false } | null;
}

/** 限流错误 seam：统一错误出口读取 statusCode/retryAfter。 */
interface RateLimitError {
  message: string;
  statusCode?: number;
  retryAfter?: unknown;
}

/** @fastify/rate-limit 注册选项 seam（只声明本文件实际传入的键）。 */
interface RateLimitPluginOptions {
  global: boolean;
  cache: number;
  store: unknown;
  keyGenerator(request: RateLimitRequest): string;
  errorResponseBuilder(
    request: RateLimitRequest,
    context: { statusCode: number; after: unknown },
  ): RateLimitError;
  addHeaders: Record<string, boolean>;
  addHeadersOnExceeding: Record<string, boolean>;
}

/** Fastify 实例 seam：onRoute/onSend hook 与插件注册。 */
interface RateLimitApp {
  addHook(name: 'onRoute', handler: (route: RateLimitRoute) => unknown): unknown;
  addHook(
    name: 'onSend',
    handler: (
      request: RateLimitRequest,
      reply: RateLimitReply,
      payload: unknown,
    ) => Promise<unknown>,
  ): unknown;
  register(plugin: unknown, options: RateLimitPluginOptions): Promise<unknown>;
}

/**
 * 跨路由共享固定窗口计数。
 * @fastify/rate-limit 默认给每个路由创建独立 store；同 URL 的读写方法需要独立额度，
 * 这里用 child() 返回自身的共享 store，由桶键区分方法与身份。
 */
class SharedWindowStore {
  declare clock: () => number;
  declare buckets: Map<string, WindowBucket>;

  constructor(clock = Date.now) {
    this.clock = typeof clock === 'function' ? clock : Date.now;
    this.buckets = new Map();
  }

  child() {
    return this;
  }

  prune(now: number) {
    for (const [key, bucket] of this.buckets) {
      if (bucket.resetAt <= now) this.buckets.delete(key);
    }
    while (this.buckets.size > MAX_RATE_LIMIT_BUCKETS) {
      const oldest = this.buckets.keys().next().value;
      // size > 上限（>0）保证必有键；缺失时退出（不可达）。
      if (oldest === undefined) break;
      this.buckets.delete(oldest);
    }
  }

  incr(
    key: string,
    callback: (error: unknown, result: BucketSnapshot) => void,
    timeWindow: number,
  ) {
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

  read(key: string, callback: (error: unknown, result: BucketSnapshot) => void) {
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
function createSharedWindowStore(clock: () => number) {
  return class extends SharedWindowStore {
    constructor() {
      super(clock);
    }
  };
}

function sha256(value: unknown) {
  // codeql[js/insufficient-password-hash] 限流键哈希，不是密码存储
  return createHash('sha256').update(String(value)).digest('hex');
}

function subjectIdentity(request: RateLimitRequest) {
  const headers = request.raw?.headers || {};
  const authorization = typeof headers.authorization === 'string' ? headers.authorization : '';
  const apiKey = typeof headers['x-api-key'] === 'string' ? headers['x-api-key'] : '';
  const cookie = typeof headers.cookie === 'string' ? headers.cookie : '';
  const source = authorization || apiKey || cookie;
  if (source) return `subject:${sha256(source)}`;
  return `subject-ip:${sha256(resolveClientIp(request.raw))}`;
}

function bucketIdentity(request: RateLimitRequest, kind: string) {
  if (kind === 'subject') return subjectIdentity(request);
  return `ip:${sha256(resolveClientIp(request.raw))}`;
}

function requestMethodKey(request: RateLimitRequest) {
  // 读/写路由同 URL 但额度不同：桶键必须含方法，否则 GET 会耗尽写方法的额度。
  return String(request.method || '').toUpperCase();
}

function readConfig<T extends RateLimitConfigLike | false>(
  config: T | RateLimitConfigLike | false | null,
) {
  if (!config || config === false || typeof config !== 'object') return null;
  const max = Number(config.max);
  const windowMs = Number(config.windowMs);
  if (!Number.isInteger(max) || max <= 0) return null;
  if (!Number.isFinite(windowMs) || windowMs <= 0) return null;
  return { max, windowMs };
}

/** 把现有 config.windowMs 适配为插件要求的 timeWindow（milliseconds）。 */
function adaptRouteConfig<T extends RateLimitConfigLike | false>(route: {
  config?: { rateLimit?: T | RateLimitConfigLike | false } | null;
}) {
  const routeConfig = route.config;
  if (!routeConfig) return;
  const config = routeConfig.rateLimit;
  if (!config || config === false || typeof config !== 'object') return;
  // onRoute 可能对同一路由触发多次；已适配过的配置直接跳过。
  if (config.timeWindow !== undefined) return;
  if (!readConfig(config)) {
    routeConfig.rateLimit = false;
    return;
  }
  routeConfig.rateLimit = {
    max: config.max,
    timeWindow: config.windowMs,
    key: config.key === 'subject' ? 'subject' : 'ip',
  };
}

export async function registerRateLimit(
  app: RateLimitApp,
  { clock = Date.now }: { clock?: () => number } = {},
) {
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
        // config 命中即 routeOptions 非空；缺失时 join 结果不变（不可达）。
        request.routeOptions?.url,
        requestMethodKey(request),
        kind,
        bucketIdentity(request, kind),
      ].join('|');
    },
    errorResponseBuilder(request, context) {
      const error: RateLimitError = new Error('请求过于频繁，请稍后再试');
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
