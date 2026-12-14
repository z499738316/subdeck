/*
 * 查询结果短缓存：键=类型+ID+range+实际 step，TTL 10s，最多 64 条。
 * 只缓存成功结果；错误与禁用状态不进缓存；命中返回深拷贝，避免调用方修改共享。
 */

/** 缓存值形状：与 b4 查询响应 Payload 兼容（series 元素为派生序列）。 */
export type MetricsCacheSeries = { metric?: unknown; points: number[][] };

/** 缓存命中返回的形状（运行期是 set 时传入值的深拷贝）。 */
export type MetricsCacheValue = {
  enabled: boolean;
  range: string;
  step: number;
  latencyOffsetSeconds: number;
  series: MetricsCacheSeries[];
};

export type MetricsCacheOptions = {
  ttlMs?: number;
  maxEntries?: number;
  now?: () => number;
};

export function createMetricsCache({
  ttlMs = 10_000,
  maxEntries = 64,
  now = () => Date.now(),
}: MetricsCacheOptions = {}) {
  const entries = new Map<string, { at: number; value: unknown }>();

  function get(key: string): MetricsCacheValue | null {
    const entry = entries.get(key);
    if (!entry) return null;
    if (now() - entry.at >= ttlMs) {
      entries.delete(key);
      return null;
    }
    // 命中后刷新 LRU 顺序。
    entries.delete(key);
    entries.set(key, entry);
    // 边界：值来自本缓存的 set（成功查询 payload），base 同样直接返回深拷贝。
    return structuredClone(entry.value) as MetricsCacheValue;
  }

  function set(key: string, value: unknown): void {
    if (entries.has(key)) entries.delete(key);
    entries.set(key, { at: now(), value: structuredClone(value) });
    while (entries.size > maxEntries) {
      const oldest = entries.keys().next().value;
      // 超限时必然存在最旧键；undefined 分支不可达（等价守卫）。
      if (oldest !== undefined) entries.delete(oldest);
    }
  }

  function clear(): void {
    entries.clear();
  }

  function size(): number {
    return entries.size;
  }

  return { get, set, clear, size };
}
