/*
 * B5b MCP 网关四维限流桶（每实例）：IP → 端点 → Token → 工具；
 * 桶按分钟窗口计数，超过 10k 时先过期再按插入顺序淘汰最旧。
 * 函数在模块顶层接收 rateBuckets，createRateLimiter 只组装绑定。
 */
import {
  MCP_ENDPOINT_RATE_PER_MINUTE,
  MCP_IP_RATE_PER_MINUTE,
  MCP_NETWORK_TOOL_RATE_PER_MINUTE,
  MCP_TOOL_RATE_PER_MINUTE,
} from '../constants.js';

const MAX_RATE_BUCKETS = 10_000;

function pruneBuckets(rateBuckets, now) {
  for (const [key, bucket] of rateBuckets) {
    if (bucket.resetAt <= now) rateBuckets.delete(key);
  }
  while (rateBuckets.size > MAX_RATE_BUCKETS) {
    const oldest = rateBuckets.keys().next().value;
    if (oldest === undefined) break;
    rateBuckets.delete(oldest);
  }
}

function consumeBucket(rateBuckets, key, limit, now, windowMs = 60_000) {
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

function consumeRateLimit(rateBuckets, { ip, endpoint, token, toolName, network, now }) {
  const tokenLimit = Math.min(600, Math.max(1, Number(token.rate_limit) || 60));
  const checks = [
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

export function createRateLimiter(rateBuckets) {
  return {
    consumeRateLimit: (options) => consumeRateLimit(rateBuckets, options),
  };
}
