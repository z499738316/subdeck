/*
 * AI 请求采样保留清理（4.11.0）：单轮纯函数，供每小时任务与测试直接调用。
 * 只删除 ai_request_samples；失败只记录 warn 并返回 0，不影响其他保留任务与请求路径。
 */

/** 保留清理所需的仓储 seam：只调用 deleteExpired。 */
interface RetentionStore {
  deleteExpired: (options: { now: number; retentionHours: number; maxTotal: number }) => unknown;
}

/** 保留清理日志 seam：只使用 warn，且允许缺省。 */
interface RetentionLogger {
  warn?: (message?: unknown, context?: unknown) => void;
}

interface RetentionOptions {
  store?: RetentionStore | null;
  now?: number;
  retentionHours?: number;
  maxTotal?: number;
  log?: RetentionLogger | null;
}

/** 异常对象边界：只读取 name/code，不展开 message/stack。 */
function errorMeta(err: unknown): { name?: unknown; code?: unknown } {
  return err && typeof err === 'object' ? (err as { name?: unknown; code?: unknown }) : {};
}

export function runSamplingRetention({
  store,
  now = Date.now(),
  retentionHours = 24,
  maxTotal = 20_000,
  log = null,
}: RetentionOptions = {}) {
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
      const meta = errorMeta(err);
      log?.warn?.('AI 采样保留清理失败', { name: meta.name, code: meta.code });
    } catch {
      /* 日志失败不影响清理任务调度 */
    }
    return 0;
  }
}
