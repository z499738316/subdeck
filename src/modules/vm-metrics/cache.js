/*
 * 查询结果短缓存：键=类型+ID+range+实际 step，TTL 10s，最多 64 条。
 * 只缓存成功结果；错误与禁用状态不进缓存；命中返回深拷贝，避免调用方修改共享。
 */
export function createMetricsCache({
  ttlMs = 10_000,
  maxEntries = 64,
  now = () => Date.now(),
} = {}) {
  const entries = new Map();

  function get(key) {
    const entry = entries.get(key);
    if (!entry) return null;
    if (now() - entry.at >= ttlMs) {
      entries.delete(key);
      return null;
    }
    // 命中后刷新 LRU 顺序。
    entries.delete(key);
    entries.set(key, entry);
    return structuredClone(entry.value);
  }

  function set(key, value) {
    if (entries.has(key)) entries.delete(key);
    entries.set(key, { at: now(), value: structuredClone(value) });
    while (entries.size > maxEntries) {
      const oldest = entries.keys().next().value;
      entries.delete(oldest);
    }
  }

  function clear() {
    entries.clear();
  }

  function size() {
    return entries.size;
  }

  return { get, set, clear, size };
}
