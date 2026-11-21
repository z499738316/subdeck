export const MCP_IP_RATE_PER_MINUTE = 120;
export const MCP_ENDPOINT_RATE_PER_MINUTE = 300;
export const MCP_TOOL_RATE_PER_MINUTE = 60;
export const MCP_NETWORK_TOOL_RATE_PER_MINUTE = 30;

const rateBuckets = new Map();

function consumeBucket(key, limit, windowMs = 60000) {
  const now = Date.now();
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

export function consumeRateLimit({ ip, endpoint, token, toolName, network }) {
  const checks = [
    { key: `ip:${ip || 'unknown'}`, limit: MCP_IP_RATE_PER_MINUTE, scope: 'ip' },
    {
      key: `endpoint:${endpoint.type}:${endpoint.id}`,
      limit: MCP_ENDPOINT_RATE_PER_MINUTE,
      scope: 'endpoint',
    },
    {
      key: `token:${token.id}`,
      limit: Math.min(600, Math.max(1, Number(token.rate_limit) || 60)),
      scope: 'token',
    },
    {
      key: `tool:${endpoint.type}:${endpoint.id}:${toolName}`,
      limit: network ? MCP_NETWORK_TOOL_RATE_PER_MINUTE : MCP_TOOL_RATE_PER_MINUTE,
      scope: 'tool',
    },
  ];
  for (const check of checks) {
    const result = consumeBucket(check.key, check.limit);
    if (!result.ok) {
      return { ok: false, scope: check.scope, retryAfter: result.retryAfter };
    }
  }
  return { ok: true };
}

/** 测试用：清空限流桶。 */
export function resetMcpRateLimits() {
  rateBuckets.clear();
}
