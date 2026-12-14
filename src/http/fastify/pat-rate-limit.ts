/*
 * PAT 专属限流（4.7.0）：进程内固定 60 秒窗口，不写数据库，重启清零。
 *
 * - 认证成功：每令牌 600/60s（跨路由/方法合计）、每 IP 1200/60s；
 * - 认证失败（未知/格式错/过期/吊销/非 Bearer）：每 IP 30/60s，先在 DB 查询前判定；
 *   成功认证不清零失败桶，窗口结束自动恢复；
 * - 键只保存 sha256(IP) 或数字 tokenId，不保存 Authorization 原文；
 * - Cookie 会话不经过本限流器，不受影响。
 */
import { createHash } from 'node:crypto';

export const PAT_TOKEN_LIMIT = 600;
export const PAT_IP_LIMIT = 1200;
export const PAT_FAILURE_LIMIT = 30;
export const PAT_WINDOW_MS = 60_000;
const MAX_BUCKETS = 20_000;

/** 固定窗口计数桶。 */
interface WindowBucket {
  current: number;
  resetAt: number;
}

/** 查询结果：count 为窗口内次数，retryAfterSeconds 为整数秒。 */
interface BucketState {
  count: number;
  retryAfterSeconds: number;
}

function sha256(value: unknown) {
  return createHash('sha256').update(String(value)).digest('hex');
}

function prune(buckets: Map<string, WindowBucket>, now: number) {
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(key);
  }
  while (buckets.size > MAX_BUCKETS) {
    const oldest = buckets.keys().next().value;
    // size > 上限（>0）保证必有键；缺失时退出（不可达）。
    if (oldest === undefined) break;
    buckets.delete(oldest);
  }
}

function retryAfterOf(bucket: WindowBucket, now: number) {
  return Math.min(60, Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)));
}

function hitBucket(
  buckets: Map<string, WindowBucket>,
  key: string,
  now: number,
  max: number,
): { limited: boolean; retryAfterSeconds: number } {
  if (buckets.size > MAX_BUCKETS) prune(buckets, now);
  let bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) bucket = { current: 0, resetAt: now + PAT_WINDOW_MS };
  bucket.current += 1;
  buckets.set(key, bucket);
  return { limited: bucket.current > max, retryAfterSeconds: retryAfterOf(bucket, now) };
}

function bucketState(buckets: Map<string, WindowBucket>, key: string, now: number): BucketState {
  const bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) return { count: 0, retryAfterSeconds: 60 };
  return { count: bucket.current, retryAfterSeconds: retryAfterOf(bucket, now) };
}

export function createPatRateLimiter({ clock = Date.now }: { clock?: () => number } = {}) {
  const now = typeof clock === 'function' ? clock : Date.now;
  const failures = new Map<string, WindowBucket>();
  const tokens = new Map<string, WindowBucket>();
  const ips = new Map<string, WindowBucket>();
  return {
    /** DB 查询前判定：失败桶已满时连有效 PAT 也 429。返回 null 表示未拦截。 */
    isFailureBlocked(ip: unknown): BucketState | null {
      const at = now();
      const state = bucketState(failures, `f:${sha256(ip)}`, at);
      return state.count >= PAT_FAILURE_LIMIT ? state : null;
    },
    recordFailure(ip: unknown) {
      hitBucket(failures, `f:${sha256(ip)}`, now(), PAT_FAILURE_LIMIT);
    },
    /** 认证成功的一次请求：同时计入令牌桶与 IP 桶；任一超限即 429。 */
    checkSuccess(tokenId: unknown, ip: unknown) {
      const at = now();
      const token = hitBucket(tokens, `t:${Number(tokenId)}`, at, PAT_TOKEN_LIMIT);
      if (token.limited) return token;
      return hitBucket(ips, `i:${sha256(ip)}`, at, PAT_IP_LIMIT);
    },
  };
}
