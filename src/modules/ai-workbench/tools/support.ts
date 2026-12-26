/*
 * 工具层执行器共用小工具（Phase 1 批次 2）：
 * - abort 语义：已中止一律抛 name === 'AbortError' 的 Error（运行时按中止归类）；
 * - 源结果取形：服务端口返回值按 unknown 接收，取形失败按空值处理（投影模板兜底）；
 * - 404 归一：get_* 工具对源服务 404 返回 { found: false }，不按执行失败计。
 */

/** 已中止即抛 AbortError；执行器在每个 await 之后复查一次。 */
export function throwIfAborted(signal: AbortSignal): void {
  if (!signal.aborted) return;
  const error = new Error('工具调用已中止');
  error.name = 'AbortError';
  throw error;
}

export function isAbortError(error: unknown): boolean {
  const view = error as { name?: unknown } | null | undefined;
  return view?.name === 'AbortError';
}

export function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function isNotFound(error: unknown): boolean {
  const view = error as { status?: unknown; statusCode?: unknown } | null | undefined;
  return Number(view?.status) === 404 || Number(view?.statusCode) === 404;
}

export const NOT_FOUND_RESULT: Record<string, unknown> = { found: false };

/** 数值叶子宽松归一（服务返回 null / undefined 时回 0）。 */
export function numberOf(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}
