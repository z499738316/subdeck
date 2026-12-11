// 资源间隔归一化（S6-6b-1 自 src/resources.js 搬入）。
export function normalizeInterval(value: unknown, fallback = 86400) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 60) return fallback;
  if (n > 30 * 24 * 3600) return 30 * 24 * 3600;
  return Math.round(n);
}

export const SOURCE_SYNC_DEFAULT_INTERVAL = 6 * 3600;
export const SOURCE_SYNC_MIN_INTERVAL = 5 * 60;
export const SOURCE_SYNC_MAX_INTERVAL = 30 * 24 * 3600;

export function normalizeSourceInterval(value: unknown, fallback = SOURCE_SYNC_DEFAULT_INTERVAL) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.round(Math.min(SOURCE_SYNC_MAX_INTERVAL, Math.max(SOURCE_SYNC_MIN_INTERVAL, n)));
}
