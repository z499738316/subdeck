/*
 * 发消息频率限流（Phase 1 批次 2，T10-04-4）：路由限流骨架只有 ip / subject 两种键，
 * 「每会话 10 次 / 分钟」在应用层实现；每实例 30 次 / 分钟同处实现（路由级 subject 限流作纵深）。
 * 固定窗口、内存计数、注入时钟；被拒请求不创建运行、不写运行审计。
 */
export const SEND_MESSAGE_RATE_LIMITS = Object.freeze({
  perConversation: 10,
  perInstance: 30,
  windowMs: 60_000,
});

interface Bucket {
  windowStart: number;
  count: number;
}

export interface SendRateLimiter {
  /** 返回被拒的原因；通过返回 null。 */
  hit(conversationId: number): 'conversation_rate_limited' | 'instance_rate_limited' | null;
}

export function createSendRateLimiter(
  now: () => number,
  limits: {
    perConversation: number;
    perInstance: number;
    windowMs: number;
  } = SEND_MESSAGE_RATE_LIMITS,
): SendRateLimiter {
  const buckets = new Map<string, Bucket>();
  const bump = (key: string, max: number): boolean => {
    const current = now();
    const bucket = buckets.get(key);
    if (!bucket || current - bucket.windowStart >= limits.windowMs) {
      buckets.set(key, { windowStart: current, count: 1 });
      return true;
    }
    if (bucket.count >= max) return false;
    bucket.count += 1;
    return true;
  };
  return {
    hit(conversationId) {
      if (!bump(`instance`, limits.perInstance)) return 'instance_rate_limited';
      if (!bump(`conversation:${conversationId}`, limits.perConversation))
        return 'conversation_rate_limited';
      return null;
    },
  };
}
