/*
 * 报表数据面共享基座（Phase 3 批次 2）：保留期口径、覆盖信息与服务本地格式化。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { AI_BILLABLE_REQUEST_CONDITION } from '../../logs/traffic-stats/sql.js';
import { formatLocal, type ReportWindow } from './windows.js';

export const DAY_MS = 24 * 60 * 60_000;
export const RETENTION_DEFAULT_DAYS = 90;
/** 费用定格合法值 SQL（仅 billable 行；json_valid 守卫在 json_extract 之前）。 */
export const AI_COST_VALUE_EXPR = `CASE
  WHEN ${AI_BILLABLE_REQUEST_CONDITION} AND json_valid(detail) THEN
    CASE WHEN json_type(detail, '$.cost') IN ('integer', 'real')
         AND CAST(json_extract(detail, '$.cost') AS REAL) >= 0
         AND CAST(json_extract(detail, '$.cost') AS REAL) <= 1000000000000
      THEN CAST(json_extract(detail, '$.cost') AS REAL)
      ELSE 0 END
  ELSE 0
END`;

export type SqlNum = Record<string, unknown>;

export function num(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function iso(ms: number): string {
  return new Date(ms).toISOString();
}

export function logRetentionDaysOf(db: PlatformDatabase): number {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'log_retention_days'").get() as
    { value: unknown } | undefined;
  const parsed = Number(row?.value);
  if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 3650) return parsed;
  return RETENTION_DEFAULT_DAYS;
}

export interface CoverageInfo {
  retentionDays: number;
  partial: boolean;
  noData: boolean;
  effectiveStartMs: number;
  note: string | null;
}

export function coverageOf(db: PlatformDatabase, window: ReportWindow, now: number): CoverageInfo {
  const days = logRetentionDaysOf(db);
  const cutoffMs = now - days * DAY_MS;
  const effectiveStartMs = Math.max(window.startMs, cutoffMs);
  const noData = effectiveStartMs >= window.endMs;
  const partial = effectiveStartMs > window.startMs;
  let note: string | null = null;
  if (noData) note = `本期无数据（数据保留期为最近 ${days} 天）`;
  else if (partial) {
    note = `数据仅覆盖 ${formatLocal(effectiveStartMs)} 至 ${formatLocal(window.endMs)}`;
  }
  return { retentionDays: days, partial, noData, effectiveStartMs, note };
}
