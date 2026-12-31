/*
 * 调用质量纯函数与访问日志有界读取（Phase 4 批 4，D-6 / AC-16 共用）：
 * - 只读 access_logs 的显式列与白名单 detail 路径（不取 slug / path 值 / ip / ua /
 *   request_id / upstream_model / detail 原文 / 密钥字段）；
 * - 错误类别为封闭枚举（shared/ai/attribution 同集合），纯函数由 status + 错误字段映射；
 * - 延迟分位有界读取（≤50,000 行），超限置空并标记，避免事件循环长阻塞；
 * - analyze_ai_usage 与 ai_cost 报共用本模块同一窗口定义与同一计算函数。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { AI_PROBE_EXCLUDED_CONDITION } from '../../../shared/access-log-stats.js';
import { ATTRIBUTION_ERROR_CATEGORIES } from '../../../shared/ai/attribution.js';
import { round2 } from './copy.js';
import { readBudgetLogRetentionDays } from './settings.js';

export const QUALITY_LATENCY_ROW_LIMIT = 50_000;
const DAY_MS = 24 * 60 * 60_000;
const CATEGORY_SET: ReadonlySet<string> = new Set(
  ATTRIBUTION_ERROR_CATEGORIES as readonly string[],
);

export interface CallQuality {
  qualitySource: 'logs' | 'none';
  successRate: number | null;
  errorRate: number | null;
  latencyAvgMs: number | null;
  latencyP95Ms: number | null;
  retryShare: number | null;
  estimatedShare: number | null;
  errorCategories: Array<{ category: string; count: number }>;
  requests: number;
  errors: number;
  latencyTruncated: boolean;
  retentionPartial: boolean;
  logWindowStartMs: number;
  logWindowEndMs: number;
}

export interface QualityRowGroup {
  status: number;
  streamError: unknown;
  errorType: unknown;
  errorCode: unknown;
  errorStatus: unknown;
  count: number;
}

function detailExpr(path: string): string {
  return `CASE WHEN json_valid(detail) THEN json_extract(detail, '${path}') ELSE NULL END`;
}

function nonNegInt(value: unknown): number {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.round(number) : 0;
}

function hasErrorType(errorType: unknown): boolean {
  return typeof errorType === 'string' && errorType.length > 0;
}

function upstreamCategory(upstream: number, gateway: number): string {
  if (gateway === 504 || upstream === 408 || upstream === 504) return 'upstream_timeout';
  if (upstream === 429) return 'upstream_rate_limited';
  if (upstream === 401 || upstream === 403) return 'upstream_auth';
  if (upstream >= 500) return 'upstream_unavailable';
  if (upstream >= 400) return 'upstream_rejected';
  if (upstream === 0) return 'upstream_network';
  return 'upstream_rejected';
}

function gatewayStatusCategory(status: number): string | null {
  if (status === 499) return 'client_abort';
  if (status === 429) return 'gateway_quota';
  if (status === 503) return 'gateway_unavailable';
  if ([400, 404, 405, 413, 415, 422].includes(status)) return 'gateway_invalid';
  if (status >= 500) return 'gateway_internal';
  return null;
}

function detailCategory(
  errorType: unknown,
  errorCode: unknown,
  errorStatus: unknown,
): string | null {
  if (typeof errorType === 'string' && CATEGORY_SET.has(errorType)) return errorType;
  if (!hasErrorType(errorType)) return null;
  const type = String(errorType);
  const code = nonNegInt(errorCode);
  const statusCode = nonNegInt(errorStatus);
  if (type === 'upstream_error') {
    if (code === 0 && statusCode === 503) return 'gateway_unavailable';
    return upstreamCategory(code, statusCode);
  }
  if (type === 'http_error' || type === 'internal_error') return gatewayStatusCategory(statusCode);
  return null;
}

/** 封闭类别映射：status + 白名单 detail 字段（stream_error / error.type/code/status_code）。 */
export function errorCategoryOf(group: {
  status: number;
  streamError?: unknown;
  errorType?: unknown;
  errorCode?: unknown;
  errorStatus?: unknown;
}): string {
  const status = Number(group.status) || 0;
  if (status === 499) return 'client_abort';
  const streamError = group.streamError;
  if (streamError === true || streamError === 1 || streamError === '1') return 'stream_mid_error';
  const mapped = detailCategory(group.errorType, group.errorCode, group.errorStatus);
  if (mapped && CATEGORY_SET.has(mapped)) return mapped;
  if (status === 429) return 'gateway_quota';
  if (status >= 400 && status < 500) return 'gateway_invalid';
  if (status >= 500) return 'gateway_internal';
  return 'none';
}

interface QualityTotalsRow {
  requests: number;
  errors: number;
  duration_sum: number;
  duration_count: number;
  retry_requests: number;
  estimated_requests: number;
}

function effectiveLogBounds(
  db: PlatformDatabase,
  fromMs: number,
  toMs: number,
  now: number,
): { startMs: number; endMs: number; retentionDays: number; partial: boolean } {
  const retentionDays = readBudgetLogRetentionDays(db);
  const cutoff = now - retentionDays * DAY_MS;
  const startMs = Math.max(fromMs, cutoff);
  return {
    startMs,
    endMs: toMs,
    retentionDays,
    partial: startMs > fromMs,
  };
}

function readQualityTotals(db: PlatformDatabase, fromIso: string, toIso: string): QualityTotalsRow {
  const retryExpr = `CASE WHEN json_valid(detail) THEN CASE WHEN
      COALESCE(CAST(json_extract(detail, '$.upstream_attempts') AS INTEGER), 0) > 1
      OR COALESCE(CAST(json_extract(detail, '$.candidate_index') AS INTEGER), 0) > 1
      OR COALESCE(CAST(json_extract(detail, '$.abort_upstream_attempts') AS INTEGER), 0) > 1
    THEN 1 ELSE 0 END ELSE 0 END`;
  const estimatedExpr = `CASE WHEN json_valid(detail) THEN CASE WHEN
      json_extract(detail, '$.usage_estimated') IN (1, 'true')
    THEN 1 ELSE 0 END ELSE 0 END`;
  const row = db
    .prepare(
      `SELECT COUNT(*) AS requests,
              COALESCE(SUM(CASE WHEN status >= 400 THEN 1 ELSE 0 END), 0) AS errors,
              COALESCE(SUM(CASE WHEN duration_ms IS NOT NULL AND duration_ms >= 0 THEN duration_ms ELSE 0 END), 0) AS duration_sum,
              COALESCE(SUM(CASE WHEN duration_ms IS NOT NULL AND duration_ms >= 0 THEN 1 ELSE 0 END), 0) AS duration_count,
              COALESCE(SUM(${retryExpr}), 0) AS retry_requests,
              COALESCE(SUM(${estimatedExpr}), 0) AS estimated_requests
         FROM access_logs
        WHERE kind = 'ai' AND created_at >= ? AND created_at < ? AND ${AI_PROBE_EXCLUDED_CONDITION}`,
    )
    .get(fromIso, toIso) as unknown as QualityTotalsRow;
  return {
    requests: Number(row.requests) || 0,
    errors: Number(row.errors) || 0,
    duration_sum: Number(row.duration_sum) || 0,
    duration_count: Number(row.duration_count) || 0,
    retry_requests: Number(row.retry_requests) || 0,
    estimated_requests: Number(row.estimated_requests) || 0,
  };
}

function readErrorGroups(db: PlatformDatabase, fromIso: string, toIso: string): QualityRowGroup[] {
  const rows = db
    .prepare(
      `SELECT status,
              ${detailExpr('$.stream_error')} AS stream_error,
              ${detailExpr('$.error.type')} AS error_type,
              ${detailExpr('$.error.code')} AS error_code,
              ${detailExpr('$.error.status_code')} AS error_status,
              COUNT(*) AS count
         FROM access_logs
        WHERE kind = 'ai' AND created_at >= ? AND created_at < ? AND ${AI_PROBE_EXCLUDED_CONDITION}
        GROUP BY status, stream_error, error_type, error_code, error_status`,
    )
    .all(fromIso, toIso) as Array<Record<string, unknown>>;
  return rows.map((row) => ({
    status: Number(row.status) || 0,
    streamError: row.stream_error,
    errorType: row.error_type,
    errorCode: row.error_code,
    errorStatus: row.error_status,
    count: Number(row.count) || 0,
  }));
}

function categoryCounts(groups: QualityRowGroup[]): Array<{ category: string; count: number }> {
  const counts = new Map<string, number>();
  for (const group of groups) {
    if (group.status < 400 && errorCategoryOf(group) === 'none') continue;
    const category = errorCategoryOf(group);
    counts.set(category, (counts.get(category) ?? 0) + group.count);
  }
  return [...counts.entries()]
    .map(([category, count]) => ({ category, count }))
    .sort(
      (a, b) =>
        b.count - a.count || (a.category < b.category ? -1 : a.category > b.category ? 1 : 0),
    )
    .slice(0, 5);
}

function readLatencyP95(
  db: PlatformDatabase,
  fromIso: string,
  toIso: string,
): { p95: number | null; truncated: boolean } {
  const rows = db
    .prepare(
      `SELECT duration_ms
         FROM access_logs
        WHERE kind = 'ai' AND created_at >= ? AND created_at < ?
          AND ${AI_PROBE_EXCLUDED_CONDITION}
          AND duration_ms IS NOT NULL AND duration_ms >= 0
        ORDER BY created_at ASC, id ASC
        LIMIT ?`,
    )
    .all(fromIso, toIso, QUALITY_LATENCY_ROW_LIMIT + 1) as Array<{ duration_ms: unknown }>;
  if (rows.length > QUALITY_LATENCY_ROW_LIMIT) return { p95: null, truncated: true };
  if (rows.length === 0) return { p95: null, truncated: false };
  const sorted = rows
    .map((row) => Number(row.duration_ms))
    .filter((value) => Number.isFinite(value))
    .sort((a, b) => a - b);
  if (sorted.length === 0) return { p95: null, truncated: false };
  const index = Math.max(0, Math.ceil(0.95 * sorted.length) - 1);
  return { p95: Math.round(sorted[index] ?? 0), truncated: false };
}

function emptyQuality(
  logWindowStartMs: number,
  logWindowEndMs: number,
  retentionPartial: boolean,
): CallQuality {
  return {
    qualitySource: 'none',
    successRate: null,
    errorRate: null,
    latencyAvgMs: null,
    latencyP95Ms: null,
    retryShare: null,
    estimatedShare: null,
    errorCategories: [],
    requests: 0,
    errors: 0,
    latencyTruncated: false,
    retentionPartial,
    logWindowStartMs,
    logWindowEndMs,
  };
}

/** 窗口内调用质量（访问日志口径）；保留期外用 none 且数值置空。 */
export function readCallQuality(
  db: PlatformDatabase,
  fromMs: number,
  toMs: number,
  now: number,
): CallQuality {
  const bounds = effectiveLogBounds(db, fromMs, toMs, now);
  if (bounds.startMs >= bounds.endMs) {
    return emptyQuality(bounds.startMs, bounds.endMs, bounds.partial);
  }
  const fromIso = new Date(bounds.startMs).toISOString();
  const toIso = new Date(bounds.endMs).toISOString();
  const totals = readQualityTotals(db, fromIso, toIso);
  if (totals.requests === 0) {
    return emptyQuality(bounds.startMs, bounds.endMs, bounds.partial);
  }
  const groups = readErrorGroups(db, fromIso, toIso);
  const p95 = readLatencyP95(db, fromIso, toIso);
  const avg =
    totals.duration_count > 0 ? Math.round(totals.duration_sum / totals.duration_count) : null;
  const pct = (part: number): number => round2((part / totals.requests) * 100);
  return {
    qualitySource: 'logs',
    successRate: pct(totals.requests - totals.errors),
    errorRate: pct(totals.errors),
    latencyAvgMs: avg,
    latencyP95Ms: p95.p95,
    retryShare: pct(totals.retry_requests),
    estimatedShare: pct(totals.estimated_requests),
    errorCategories: categoryCounts(groups),
    requests: totals.requests,
    errors: totals.errors,
    latencyTruncated: p95.truncated,
    retentionPartial: bounds.partial,
    logWindowStartMs: bounds.startMs,
    logWindowEndMs: bounds.endMs,
  };
}
