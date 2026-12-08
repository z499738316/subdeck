/*
 * AI 请求采样保留清理（4.11.0）：单轮纯函数，供每小时任务与测试直接调用。
 * 只删除 ai_request_samples；失败只记录 warn 并返回 0，不影响其他保留任务与请求路径。
 */
export function runSamplingRetention({
  store,
  now = Date.now(),
  retentionHours = 24,
  maxTotal = 20_000,
  log = null,
} = {}) {
  if (!store || typeof store.deleteExpired !== 'function') return 0;
  try {
    return Number(
      store.deleteExpired({
        now,
        retentionHours,
        maxTotal,
      }),
    );
  } catch (err) {
    try {
      log?.warn?.('AI 采样保留清理失败', { name: err?.name, code: err?.code });
    } catch {
      /* 日志失败不影响清理任务调度 */
    }
    return 0;
  }
}
