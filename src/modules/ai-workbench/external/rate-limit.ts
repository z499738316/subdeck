/*
 * 外部 MCP 调用限流（Phase 4 批 7 / F9，Q-09 / R-26）：
 * - 固定 60 秒窗口、进程内内存、重启清零（L-7）；桶上限 ≤4096 + 过期清理（杜绝无界增长）；
 * - 同步原子检查并占用两维：先 agent_tool（每角色每工作台工具 20/min），后 agent_window
 *   （每角色合计 60/min）；任一将超限则两维都不计数，返回首个超限维度 scope；
 * - 仅两维均通过才消耗额度；被限流拒绝不耗额；时钟可注入。
 */
import {
  EXTERNAL_AGENT_RATE_PER_MINUTE,
  EXTERNAL_RATE_BUCKETS_MAX,
  EXTERNAL_RATE_WINDOW_MS,
  EXTERNAL_TOOL_RATE_PER_MINUTE,
} from '../../../shared/external-mcp/constants.js';

export type ExternalRateRejection = {
  ok: false;
  scope: 'agent_tool' | 'agent_window';
  limit: number;
  retryAfter: number;
};

export type ExternalRateDecision = { ok: true } | ExternalRateRejection;

interface Bucket {
  windowStart: number;
  count: number;
}

interface RateLimits {
  toolLimit: number;
  agentLimit: number;
  windowMs: number;
  maxBuckets: number;
}

export interface ExternalRateLimiterOptions {
  clock?: () => number;
  toolLimit?: number;
  agentLimit?: number;
  windowMs?: number;
  maxBuckets?: number;
}

export interface ExternalRateLimiter {
  checkAndConsume(agentId: number, workbenchToolName: string): ExternalRateDecision;
  size(): number;
  reset(): void;
}

function retryAfterSeconds(windowStart: number, windowMs: number, now: number): number {
  const remaining = windowStart + windowMs - now;
  return Math.min(60, Math.max(1, Math.ceil(remaining / 1000)));
}

function pruneExpired(buckets: Map<string, Bucket>, now: number, windowMs: number): void {
  for (const [key, bucket] of buckets) {
    if (bucket.windowStart + windowMs <= now) buckets.delete(key);
  }
}

function currentBucket(
  buckets: Map<string, Bucket>,
  key: string,
  now: number,
  limits: RateLimits,
): Bucket {
  const existing = buckets.get(key);
  const windowStart = Math.floor(now / limits.windowMs) * limits.windowMs;
  if (existing && existing.windowStart === windowStart) return existing;
  return { windowStart, count: 0 };
}

function commitBucket(
  buckets: Map<string, Bucket>,
  key: string,
  bucket: Bucket,
  now: number,
  limits: RateLimits,
): void {
  if (!buckets.has(key) && buckets.size >= limits.maxBuckets) {
    pruneExpired(buckets, now, limits.windowMs);
    if (buckets.size >= limits.maxBuckets) {
      const first = buckets.keys().next();
      if (!first.done) buckets.delete(first.value);
    }
  }
  buckets.set(key, { ...bucket, count: bucket.count + 1 });
}

function rejection(
  scope: 'agent_tool' | 'agent_window',
  limit: number,
  bucket: Bucket,
  limits: RateLimits,
  now: number,
): ExternalRateDecision {
  return {
    ok: false,
    scope,
    limit,
    retryAfter: retryAfterSeconds(bucket.windowStart, limits.windowMs, now),
  };
}

function evaluateRate(
  buckets: Map<string, Bucket>,
  agentId: number,
  workbenchToolName: string,
  now: number,
  limits: RateLimits,
): ExternalRateDecision {
  pruneExpired(buckets, now, limits.windowMs);
  const toolKey = `tool:${agentId}:${workbenchToolName}`;
  const agentKey = `agent:${agentId}`;
  const toolBucket = currentBucket(buckets, toolKey, now, limits);
  const agentBucket = currentBucket(buckets, agentKey, now, limits);
  if (toolBucket.count + 1 > limits.toolLimit) {
    return rejection('agent_tool', limits.toolLimit, toolBucket, limits, now);
  }
  if (agentBucket.count + 1 > limits.agentLimit) {
    return rejection('agent_window', limits.agentLimit, agentBucket, limits, now);
  }
  // 同步占用两维（检查与占用之间无 await，保证原子性；满桶逐维淘汰旧桶）。
  commitBucket(buckets, toolKey, toolBucket, now, limits);
  commitBucket(buckets, agentKey, agentBucket, now, limits);
  return { ok: true };
}

export function createExternalRateLimiter(
  options: ExternalRateLimiterOptions = {},
): ExternalRateLimiter {
  const clock = options.clock ?? Date.now;
  const limits: RateLimits = {
    toolLimit: options.toolLimit ?? EXTERNAL_TOOL_RATE_PER_MINUTE,
    agentLimit: options.agentLimit ?? EXTERNAL_AGENT_RATE_PER_MINUTE,
    windowMs: options.windowMs ?? EXTERNAL_RATE_WINDOW_MS,
    maxBuckets: options.maxBuckets ?? EXTERNAL_RATE_BUCKETS_MAX,
  };
  const buckets = new Map<string, Bucket>();
  return {
    checkAndConsume: (agentId, workbenchToolName) =>
      evaluateRate(buckets, agentId, workbenchToolName, Number(clock()), limits),
    size: () => buckets.size,
    reset: () => buckets.clear(),
  };
}
