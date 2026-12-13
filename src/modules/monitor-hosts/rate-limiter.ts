/*
 * 一次性链接与下载接口的 per-IP 固定窗口限流（2.8.1）。
 *
 * - 与主机上报限流同一口径：key 由调用方用 resolveClientIp 解析，不采信不可信
 *   X-Forwarded-For；固定窗口 60 秒；
 * - 每个限流器独立 Map，容量上限 10000，满表按插入顺序 O(1) 淘汰最旧条目，
 *   随机 IP 无法把内存撑大；过期条目在下次访问时原地重置；
 * - 超限返回真实等待秒数，供 429 + Retry-After 使用。
 */

export const INSTALL_LINK_RATE_LIMIT = 30;
export const SCRIPT_DOWNLOAD_RATE_LIMIT = 20;
export const OFFLINE_PACKAGE_RATE_LIMIT = 5;
export const RATE_WINDOW_MS = 60_000;
export const RATE_MAX_ENTRIES = 10_000;

interface FixedWindowLimiterOptions {
  limit: number;
  windowMs?: number;
  maxEntries?: number;
}

interface LimiterBucket {
  start: number;
  count: number;
}

interface LimitedDecision {
  allowed: false;
  retryAfterSec: number;
}

interface AllowedDecision {
  allowed: true;
  remaining: number;
}

type ConsumeDecision = LimitedDecision | AllowedDecision;

interface FixedWindowLimiter {
  consume(ip: unknown, nowMs?: number): ConsumeDecision;
  reset(): void;
  entryCount(): number;
}

export function createFixedWindowLimiter({
  limit,
  windowMs = RATE_WINDOW_MS,
  maxEntries = RATE_MAX_ENTRIES,
}: FixedWindowLimiterOptions): FixedWindowLimiter {
  if (!Number.isInteger(limit) || limit <= 0) throw new RangeError('limit 必须是正整数');
  const buckets = new Map<string, LimiterBucket>();

  function evictOldest(): void {
    while (buckets.size >= maxEntries) {
      const oldest = buckets.keys().next().value;
      if (oldest === undefined) break;
      buckets.delete(oldest);
    }
  }

  function consume(ip: unknown, nowMs = Date.now()): ConsumeDecision {
    const key = typeof ip === 'string' && ip ? ip : 'unknown';
    let entry = buckets.get(key);
    if (entry && nowMs - entry.start >= windowMs) {
      buckets.delete(key);
      entry = undefined;
    }
    if (!entry) {
      if (buckets.size >= maxEntries) evictOldest();
      entry = { start: nowMs, count: 0 };
      buckets.set(key, entry);
    }
    if (entry.count >= limit) {
      const retryAfterMs = Math.max(0, entry.start + windowMs - nowMs);
      return { allowed: false, retryAfterSec: Math.max(1, Math.ceil(retryAfterMs / 1000)) };
    }
    entry.count += 1;
    return { allowed: true, remaining: limit - entry.count };
  }

  return {
    consume,
    reset: () => buckets.clear(),
    entryCount: () => buckets.size,
  };
}

export const installLinkLimiter = createFixedWindowLimiter({ limit: INSTALL_LINK_RATE_LIMIT });
export const scriptDownloadLimiter = createFixedWindowLimiter({
  limit: SCRIPT_DOWNLOAD_RATE_LIMIT,
});
export const offlinePackageLimiter = createFixedWindowLimiter({
  limit: OFFLINE_PACKAGE_RATE_LIMIT,
});
