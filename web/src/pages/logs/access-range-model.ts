import { ACCESS_RANGES, type AccessRange } from './logs-labels';

export const BASE_ACCESS_RANGES: readonly AccessRange[] = ['24h', '7d', '30d', '90d'];
export const DEFAULT_LOG_RETENTION_DAYS = 90;
export const MIN_LOG_RETENTION_DAYS = 7;
export const MAX_LOG_RETENTION_DAYS = 365;

const RANGE_DAYS: Record<AccessRange, number> = {
  '24h': 1,
  '7d': 7,
  '30d': 30,
  '90d': 90,
  '180d': 180,
  '365d': 365,
};

/** 保留期解析：空/非法/越界一律按默认 90 天（与后端设置读取一致）。 */
export function parseRetentionDays(raw: unknown): number {
  const text = String(raw ?? '').trim();
  if (!/^\d+$/.test(text)) return DEFAULT_LOG_RETENTION_DAYS;
  const days = Number(text);
  if (
    !Number.isSafeInteger(days) ||
    days < MIN_LOG_RETENTION_DAYS ||
    days > MAX_LOG_RETENTION_DAYS
  ) {
    return DEFAULT_LOG_RETENTION_DAYS;
  }
  return days;
}

export function rangeDays(range: AccessRange): number {
  return RANGE_DAYS[range];
}

export function isAccessRange(value: unknown): value is AccessRange {
  return typeof value === 'string' && (ACCESS_RANGES as readonly string[]).includes(value);
}

/** 基础 24h/7d/30d/90d 恒在；保留期 ≥180 / ≥365 追加 180 天 / 365 天。 */
export function accessRangeOptions(retentionDaysRaw: unknown): AccessRange[] {
  const retention = parseRetentionDays(retentionDaysRaw);
  const options: AccessRange[] = [...BASE_ACCESS_RANGES];
  if (retention >= 180) options.push('180d');
  if (retention >= 365) options.push('365d');
  return options;
}

export function resolveAccessRange(
  rawValue: string | null | undefined,
  retentionDaysRaw: unknown,
): { range: AccessRange; converged: boolean } {
  const raw = String(rawValue ?? '').trim();
  const retention = parseRetentionDays(retentionDaysRaw);
  if (!raw) return { range: '7d', converged: false };
  if (!isAccessRange(raw)) return { range: '7d', converged: true };
  if (rangeDays(raw) <= retention) return { range: raw, converged: false };
  const options = accessRangeOptions(retention);
  const allowed = options.filter((option) => rangeDays(option) <= retention);
  const fallback = allowed[allowed.length - 1] || '7d';
  return { range: fallback, converged: true };
}
