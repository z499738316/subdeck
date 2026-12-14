/* 整包配置间隔归一化（与资源 normalizeInterval 同公式，避免 import 旧门面）。 */
export function normalizeInterval(value: unknown, fallback = 86400): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 60) return fallback;
  if (n > 30 * 24 * 3600) return 30 * 24 * 3600;
  return Math.round(n);
}
