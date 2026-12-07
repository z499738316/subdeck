/*
 * B6a 主机告警派发守卫（4.5.0）：单 tick 最多提交 K 个渠道（SEC-15），
 * 只统计真正提交出去的派发；无订阅渠道不消耗名额。
 */
export const HOST_ALERT_MAX_DISPATCH_PER_TICK = 20;

export function dispatchWithCap(ctx, payload) {
  if (ctx.dispatches >= HOST_ALERT_MAX_DISPATCH_PER_TICK) return false;
  const result = ctx.dispatch(payload);
  if (Number(result?.queued) > 0) {
    ctx.dispatches += 1;
    return true;
  }
  return false;
}
