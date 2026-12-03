/*
 * 公开上报端点的 per-IP 限流（鉴权前生效）。
 *
 * - 固定窗口：同一来源 IP 每分钟最多 120 次上报请求，未鉴权请求也计入；
 * - 表有 TTL（窗口过期即重置）与容量上限 10000，随机 IP/伪造 token 无法把内存撑大；
 * - 满表时按插入顺序 O(1) 淘汰最旧条目，不做全表扫描；
 * - key 由调用方用 resolveClientIp(req) 解析，不采信未受信 X-Forwarded-For。
 */

export const REPORT_RATE_LIMIT = 120;
export const REPORT_RATE_WINDOW_MS = 60_000;
export const REPORT_RATE_MAX_ENTRIES = 10_000;

const buckets = new Map();

/*
 * Map 按插入顺序淘汰最旧 key：O(1) 摊销，不再在满表时遍历全表两次（C-05）。
 * 窗口过期条目在下次访问时原地重置；容量上限保证内存有界。
 */
function evictOldest() {
  while (buckets.size >= REPORT_RATE_MAX_ENTRIES) {
    const oldest = buckets.keys().next().value;
    if (oldest === undefined) break;
    buckets.delete(oldest);
  }
}

/**
 * 消耗一次配额。返回 { allowed, retryAfterSec }；超限时 retryAfterSec 为真实等待秒数。
 * nowMs 可注入，便于用可控时钟测试 TTL/窗口边界。
 */
export function consumeReportRate(ip, nowMs = Date.now()) {
  const key = typeof ip === 'string' && ip ? ip : 'unknown';
  let entry = buckets.get(key);
  if (entry && nowMs - entry.start >= REPORT_RATE_WINDOW_MS) {
    buckets.delete(key);
    entry = undefined;
  }
  if (!entry) {
    if (buckets.size >= REPORT_RATE_MAX_ENTRIES) evictOldest();
    entry = { start: nowMs, count: 0 };
    buckets.set(key, entry);
  }
  if (entry.count >= REPORT_RATE_LIMIT) {
    const retryAfterMs = Math.max(0, entry.start + REPORT_RATE_WINDOW_MS - nowMs);
    return { allowed: false, retryAfterSec: Math.max(1, Math.ceil(retryAfterMs / 1000)) };
  }
  entry.count += 1;
  return { allowed: true, remaining: REPORT_RATE_LIMIT - entry.count };
}

export function resetReportRateLimits() {
  buckets.clear();
}

export function reportRateEntryCount() {
  return buckets.size;
}
