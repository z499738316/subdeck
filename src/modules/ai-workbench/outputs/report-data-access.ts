/*
 * 报表数据面（一）：流量报表与 AI 费用报表（SQL 聚合；不载入原始行）。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { AI_PROBE_EXCLUDED_CONDITION } from '../../../shared/access-log-stats.js';
import { reportTrendBuckets, type ReportWindow } from './windows.js';
import {
  AI_COST_VALUE_EXPR,
  DAY_MS,
  iso,
  num,
  type CoverageInfo,
  type SqlNum,
} from './report-data-shared.js';
import type { OutputReportPeriod } from './report-types.js';
import { gatherAiCostExtras, type AiCostExtras } from './report-budget.js';

// ---------------------------------------------------------------------------
// traffic
// ---------------------------------------------------------------------------

export interface TrafficReportData {
  totals: {
    requests: number;
    bytes: number;
    errors: number;
    errorRate: number;
    aiRequests: number;
  };
  previous: { requests: number; bytes: number; errors: number } | null;
  byKind: Array<{ kind: string; requests: number; bytes: number; errors: number }>;
  targets: Array<{
    kind: string;
    targetType: string;
    targetId: number | null;
    targetName: string;
    requests: number;
    bytes: number;
    errors: number;
  }>;
  trend: Array<{ at: number; requests: number; bytes: number; errors: number }>;
}

function accessTotals(
  db: PlatformDatabase,
  fromIso: string,
  toIso: string,
): { requests: number; bytes: number; errors: number; aiRequests: number } {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS requests,
              COALESCE(SUM(bytes), 0) AS bytes,
              COALESCE(SUM(CASE WHEN status >= 400 THEN 1 ELSE 0 END), 0) AS errors,
              COALESCE(SUM(CASE WHEN kind = 'ai' THEN 1 ELSE 0 END), 0) AS ai_requests
         FROM access_logs
        WHERE created_at >= ? AND created_at < ? AND ${AI_PROBE_EXCLUDED_CONDITION}`,
    )
    .get(fromIso, toIso) as SqlNum;
  return {
    requests: num(row.requests),
    bytes: num(row.bytes),
    errors: num(row.errors),
    aiRequests: num(row.ai_requests),
  };
}

function trafficTrend(
  db: PlatformDatabase,
  period: OutputReportPeriod,
  window: ReportWindow,
  fromMs: number,
): Array<{ at: number; requests: number; bytes: number; errors: number }> {
  const { starts, stepMs } = reportTrendBuckets(period, window);
  const startSec = Math.floor(fromMs / 1000);
  const stepSec = Math.floor(stepMs / 1000);
  const rows = db
    .prepare(
      `SELECT CAST((CAST(strftime('%s', created_at) AS INTEGER) - ?) / ? AS INTEGER) AS bucket,
              COUNT(*) AS requests,
              COALESCE(SUM(bytes), 0) AS bytes,
              COALESCE(SUM(CASE WHEN status >= 400 THEN 1 ELSE 0 END), 0) AS errors
         FROM access_logs
        WHERE created_at >= ? AND created_at < ? AND ${AI_PROBE_EXCLUDED_CONDITION}
        GROUP BY bucket`,
    )
    .all(startSec, stepSec, iso(fromMs), iso(window.endMs)) as unknown as SqlNum[];
  const byBucket = new Map<number, SqlNum>();
  for (const row of rows) byBucket.set(num(row.bucket), row);
  return starts.map((at, index) => {
    const row = byBucket.get(index);
    return {
      at,
      requests: num(row?.requests),
      bytes: num(row?.bytes),
      errors: num(row?.errors),
    };
  });
}

function trafficByKind(
  db: PlatformDatabase,
  fromIso: string,
  toIso: string,
): Array<{ kind: string; requests: number; bytes: number; errors: number }> {
  const rows = db
    .prepare(
      `SELECT kind,
              COUNT(*) AS requests,
              COALESCE(SUM(bytes), 0) AS bytes,
              COALESCE(SUM(CASE WHEN status >= 400 THEN 1 ELSE 0 END), 0) AS errors
         FROM access_logs
        WHERE created_at >= ? AND created_at < ? AND ${AI_PROBE_EXCLUDED_CONDITION}
        GROUP BY kind
        ORDER BY requests DESC, kind ASC
        LIMIT 12`,
    )
    .all(fromIso, toIso) as unknown as SqlNum[];
  return rows.map((row) => ({
    kind: String(row.kind ?? ''),
    requests: num(row.requests),
    bytes: num(row.bytes),
    errors: num(row.errors),
  }));
}

function trafficTargets(
  db: PlatformDatabase,
  fromIso: string,
  toIso: string,
): TrafficReportData['targets'] {
  const rows = db
    .prepare(
      `SELECT kind, target_type, target_id, target_name,
              COUNT(*) AS requests,
              COALESCE(SUM(bytes), 0) AS bytes,
              COALESCE(SUM(CASE WHEN status >= 400 THEN 1 ELSE 0 END), 0) AS errors
         FROM access_logs
        WHERE created_at >= ? AND created_at < ? AND ${AI_PROBE_EXCLUDED_CONDITION}
        GROUP BY kind, target_type, target_id, target_name
        ORDER BY requests DESC, target_name ASC
        LIMIT 10`,
    )
    .all(fromIso, toIso) as unknown as SqlNum[];
  return rows.map((row) => ({
    kind: String(row.kind ?? ''),
    targetType: String(row.target_type ?? ''),
    targetId: row.target_id === null || row.target_id === undefined ? null : num(row.target_id),
    targetName: String(row.target_name ?? ''),
    requests: num(row.requests),
    bytes: num(row.bytes),
    errors: num(row.errors),
  }));
}

function trafficReport(
  db: PlatformDatabase,
  window: ReportWindow,
  coverage: CoverageInfo,
): TrafficReportData {
  const fromIso = iso(coverage.effectiveStartMs);
  const toIso = iso(window.endMs);
  const totals = accessTotals(db, fromIso, toIso);
  const errorRate = totals.requests > 0 ? (totals.errors / totals.requests) * 100 : 0;
  let previous: TrafficReportData['previous'] = null;
  if (
    !coverage.noData &&
    window.previousStartMs >= window.endMs - coverage.retentionDays * DAY_MS
  ) {
    const prev = accessTotals(db, iso(window.previousStartMs), iso(window.previousEndMs));
    if (prev.requests > 0) {
      previous = { requests: prev.requests, bytes: prev.bytes, errors: prev.errors };
    }
  }
  return {
    totals: { ...totals, errorRate },
    previous,
    byKind: coverage.noData ? [] : trafficByKind(db, fromIso, toIso),
    targets: coverage.noData ? [] : trafficTargets(db, fromIso, toIso),
    trend: coverage.noData
      ? []
      : trafficTrend(db, window.period, window, coverage.effectiveStartMs),
  };
}

// ---------------------------------------------------------------------------
// ai_cost
// ---------------------------------------------------------------------------

export interface AiCostReportData {
  requests: number;
  errors: number;
  cost: number;
  previous: { requests: number; cost: number } | null;
  byModel: Array<{ name: string; requests: number; errors: number; cost: number }>;
  byChannel: Array<{ name: string; requests: number; errors: number; cost: number }>;
  byAggregate: Array<{ name: string; requests: number; errors: number; cost: number }>;
  extras: AiCostExtras;
}

function aiCostTotals(
  db: PlatformDatabase,
  fromIso: string,
  toIso: string,
): { requests: number; errors: number; cost: number } {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS requests,
              COALESCE(SUM(CASE WHEN status >= 400 THEN 1 ELSE 0 END), 0) AS errors,
              COALESCE(SUM(${AI_COST_VALUE_EXPR}), 0) AS cost
         FROM access_logs
        WHERE kind = 'ai' AND created_at >= ? AND created_at < ? AND ${AI_PROBE_EXCLUDED_CONDITION}`,
    )
    .get(fromIso, toIso) as SqlNum;
  return { requests: num(row.requests), errors: num(row.errors), cost: num(row.cost) };
}

function aiCostByModel(
  db: PlatformDatabase,
  fromIso: string,
  toIso: string,
): AiCostReportData['byModel'] {
  const rows = db
    .prepare(
      `SELECT COALESCE(NULLIF(model, ''), '未记录模型') AS name,
              COUNT(*) AS requests,
              COALESCE(SUM(CASE WHEN status >= 400 THEN 1 ELSE 0 END), 0) AS errors,
              COALESCE(SUM(${AI_COST_VALUE_EXPR}), 0) AS cost
         FROM access_logs
        WHERE kind = 'ai' AND created_at >= ? AND created_at < ? AND ${AI_PROBE_EXCLUDED_CONDITION}
        GROUP BY name ORDER BY cost DESC, requests DESC LIMIT 12`,
    )
    .all(fromIso, toIso) as unknown as SqlNum[];
  return rows.map((row) => ({
    name: String(row.name ?? ''),
    requests: num(row.requests),
    errors: num(row.errors),
    cost: num(row.cost),
  }));
}

function aiCostByChannel(
  db: PlatformDatabase,
  fromIso: string,
  toIso: string,
): AiCostReportData['byChannel'] {
  const rows = db
    .prepare(
      `SELECT COALESCE(
                CASE WHEN json_valid(detail) THEN
                  (SELECT name FROM resources r WHERE r.id = CAST(json_extract(detail, '$.resource_id') AS INTEGER))
                END,
                CASE WHEN json_valid(detail) THEN NULLIF(json_extract(detail, '$.upstream_resource'), '') END,
                CASE WHEN json_valid(detail) THEN NULLIF(json_extract(detail, '$.modelName'), '') END,
                '未记录渠道') AS name,
              COUNT(*) AS requests,
              COALESCE(SUM(CASE WHEN status >= 400 THEN 1 ELSE 0 END), 0) AS errors,
              COALESCE(SUM(${AI_COST_VALUE_EXPR}), 0) AS cost
         FROM access_logs
        WHERE kind = 'ai' AND created_at >= ? AND created_at < ? AND ${AI_PROBE_EXCLUDED_CONDITION}
        GROUP BY name ORDER BY cost DESC, requests DESC LIMIT 12`,
    )
    .all(fromIso, toIso) as unknown as SqlNum[];
  return rows.map((row) => ({
    name: String(row.name ?? ''),
    requests: num(row.requests),
    errors: num(row.errors),
    cost: num(row.cost),
  }));
}

function aiCostByAggregate(
  db: PlatformDatabase,
  fromIso: string,
  toIso: string,
): AiCostReportData['byAggregate'] {
  const rows = db
    .prepare(
      `SELECT COALESCE(
                (SELECT a.name FROM aggregates a WHERE a.id = access_logs.target_id
                   AND access_logs.target_type = 'aggregate'),
                NULLIF(target_name, ''),
                '未归属') AS name,
              COUNT(*) AS requests,
              COALESCE(SUM(CASE WHEN status >= 400 THEN 1 ELSE 0 END), 0) AS errors,
              COALESCE(SUM(${AI_COST_VALUE_EXPR}), 0) AS cost
         FROM access_logs
        WHERE kind = 'ai' AND created_at >= ? AND created_at < ? AND ${AI_PROBE_EXCLUDED_CONDITION}
        GROUP BY name ORDER BY cost DESC, requests DESC LIMIT 12`,
    )
    .all(fromIso, toIso) as unknown as SqlNum[];
  return rows.map((row) => ({
    name: String(row.name ?? ''),
    requests: num(row.requests),
    errors: num(row.errors),
    cost: num(row.cost),
  }));
}

function aiCostReport(
  db: PlatformDatabase,
  window: ReportWindow,
  coverage: CoverageInfo,
  now: number,
): AiCostReportData {
  const fromIso = iso(coverage.effectiveStartMs);
  const toIso = iso(window.endMs);
  const totals = coverage.noData
    ? { requests: 0, errors: 0, cost: 0 }
    : aiCostTotals(db, fromIso, toIso);
  let previous: AiCostReportData['previous'] = null;
  if (
    !coverage.noData &&
    window.previousStartMs >= window.endMs - coverage.retentionDays * DAY_MS
  ) {
    const prev = aiCostTotals(db, iso(window.previousStartMs), iso(window.previousEndMs));
    if (prev.requests > 0) previous = { requests: prev.requests, cost: prev.cost };
  }
  return {
    ...totals,
    previous,
    byModel: coverage.noData ? [] : aiCostByModel(db, fromIso, toIso),
    byChannel: coverage.noData ? [] : aiCostByChannel(db, fromIso, toIso),
    byAggregate: coverage.noData ? [] : aiCostByAggregate(db, fromIso, toIso),
    extras: gatherAiCostExtras(db, window, coverage, now),
  };
}

export { trafficReport, aiCostReport };
