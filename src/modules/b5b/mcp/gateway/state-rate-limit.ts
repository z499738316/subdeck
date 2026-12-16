/*
 * B5b MCP 网关四维限流桶（每实例）：IP → 端点 → Token → 工具；
 * 桶按分钟窗口计数，超过 10k 时先过期再按插入顺序淘汰最旧。
 * 函数在模块顶层接收 rateBuckets，createRateLimiter 只组装绑定。
 */
import {
  MCP_ENDPOINT_RATE_PER_MINUTE,
  MCP_IP_RATE_PER_MINUTE,
  MCP_NETWORK_TOOL_RATE_PER_MINUTE,
  MCP_SSE_CONNECT_IP_PER_MINUTE,
  MCP_SSE_CONNECT_TOKEN_PER_MINUTE,
  MCP_TOOL_RATE_PER_MINUTE,
} from '../constants.js';

const MAX_RATE_BUCKETS = 10_000;

/** 单桶计数与窗口重置时间。 */
export interface RateBucket {
  count: number;
  resetAt: number;
}

/** 限流桶表（key 为 `ip:*`/`endpoint:*`/`token:*`/`tool:*`）。 */
export type RateBuckets = Map<string, RateBucket>;

/** 限流端点引用。 */
export interface RateLimitEndpointRef {
  type: unknown;
  id: unknown;
}

/** 限流 Token 引用（rate_limit 为库列，使用前经既有夹取）。 */
export interface RateLimitTokenRef {
  id: unknown;
  rate_limit: unknown;
}

/** 一次 tools/call 的四维限流入参。 */
export interface RateLimitInput {
  ip?: unknown;
  endpoint: RateLimitEndpointRef;
  token: RateLimitTokenRef;
  toolName?: unknown;
  network?: unknown;
  now: number;
}

/** 限流结果：超限时为失败维度与向上取整的 Retry-After 秒数。 */
export interface RateLimitResult {
  ok: boolean;
  scope?: string;
  retryAfter?: number;
}

/** 单桶结果。 */
export interface BucketResult {
  ok: boolean;
  retryAfter: number;
}

function pruneBuckets(rateBuckets: RateBuckets, now: number) {
  for (const [key, bucket] of rateBuckets) {
    if (bucket.resetAt <= now) rateBuckets.delete(key);
  }
  while (rateBuckets.size > MAX_RATE_BUCKETS) {
    const oldest = rateBuckets.keys().next().value;
    if (oldest === undefined) break;
    rateBuckets.delete(oldest);
  }
}

function consumeBucket(
  rateBuckets: RateBuckets,
  key: string,
  limit: number,
  now: number,
  windowMs = 60_000,
): BucketResult {
  if (rateBuckets.size > MAX_RATE_BUCKETS) pruneBuckets(rateBuckets, now);
  let bucket = rateBuckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    bucket = { count: 0, resetAt: now + windowMs };
    rateBuckets.set(key, bucket);
  }
  bucket.count += 1;
  if (bucket.count > limit) {
    return { ok: false, retryAfter: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)) };
  }
  return { ok: true, retryAfter: 0 };
}

function consumeRateLimit(
  rateBuckets: RateBuckets,
  { ip, endpoint, token, toolName, network, now }: RateLimitInput,
): RateLimitResult {
  const tokenLimit = Math.min(600, Math.max(1, Number(token.rate_limit) || 60));
  const checks: Array<{ key: string; limit: number; scope: string }> = [
    { key: `ip:${ip || 'unknown'}`, limit: MCP_IP_RATE_PER_MINUTE, scope: 'ip' },
    {
      key: `endpoint:${endpoint.type}:${endpoint.id}`,
      limit: MCP_ENDPOINT_RATE_PER_MINUTE,
      scope: 'endpoint',
    },
    { key: `token:${token.id}`, limit: tokenLimit, scope: 'token' },
    {
      key: `tool:${endpoint.type}:${endpoint.id}:${toolName}`,
      limit: network ? MCP_NETWORK_TOOL_RATE_PER_MINUTE : MCP_TOOL_RATE_PER_MINUTE,
      scope: 'tool',
    },
  ];
  for (const check of checks) {
    const result = consumeBucket(rateBuckets, check.key, check.limit, now);
    if (!result.ok) return { ok: false, scope: check.scope, retryAfter: result.retryAfter };
  }
  return { ok: true };
}

function consumeSseConnectIp(
  rateBuckets: RateBuckets,
  ip: unknown,
  now: number,
  limit = MCP_SSE_CONNECT_IP_PER_MINUTE,
): BucketResult {
  return consumeBucket(rateBuckets, `sse-connect-ip:${String(ip || 'unknown')}`, limit, now);
}

function consumeSseConnectToken(
  rateBuckets: RateBuckets,
  tokenId: unknown,
  now: number,
  limit = MCP_SSE_CONNECT_TOKEN_PER_MINUTE,
): BucketResult {
  return consumeBucket(rateBuckets, `sse-connect-token:${Number(tokenId) || 0}`, limit, now);
}

export function createRateLimiter(rateBuckets: RateBuckets) {
  return {
    consumeRateLimit: (options: RateLimitInput) => consumeRateLimit(rateBuckets, options),
    consumeSseConnectIp: (ip: unknown, now: number, limit?: number) =>
      consumeSseConnectIp(rateBuckets, ip, now, limit),
    consumeSseConnectToken: (tokenId: unknown, now: number, limit?: number) =>
      consumeSseConnectToken(rateBuckets, tokenId, now, limit),
  };
}
