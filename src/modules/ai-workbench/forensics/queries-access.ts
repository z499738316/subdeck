/*
 * 取证工具查询（一）：访问错误与回退 / 订阅拉取与体检（纯读本地库、零出站）。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { AI_PROBE_EXCLUDED_CONDITION } from '../../../shared/access-log-stats.js';
import { ERROR_KIND_LABELS } from '../../b3c/subscription/helpers.js';
import { subscriptionIdForName } from '../../b3b/subscription-id.js';
import { pathShape, statusClassOf } from '../tools/access-summary.js';
import { logRetentionDaysOf } from '../outputs/report-data.js';
import { rangeWindowOf, type ReadingsRange } from '../outputs/windows.js';
import { safeLabel } from '../outputs/safe-text.js';

const DAY_MS = 24 * 60 * 60_000;
const RANGES: readonly string[] = ['1h', '24h', '7d', '30d'];

function rangeOf(value: unknown, fallback: ReadingsRange = '24h'): ReadingsRange {
  return typeof value === 'string' && RANGES.includes(value) ? (value as ReadingsRange) : fallback;
}

function msOf(value: unknown): number {
  const parsed = Date.parse(String(value ?? ''));
  return Number.isFinite(parsed) ? parsed : 0;
}

function accessCutoff(db: PlatformDatabase, now: number): number {
  return now - logRetentionDaysOf(db) * DAY_MS;
}

export function retentionState(
  fromMs: number,
  toMs: number,
  cutoffMs: number,
  days: number,
): { effectiveFromMs: number; note: string; unavailable: boolean } {
  if (cutoffMs >= toMs) {
    return {
      effectiveFromMs: toMs,
      note: `时段已过保留期（保留 ${days} 天），未返回记录`,
      unavailable: true,
    };
  }
  if (cutoffMs > fromMs) {
    return {
      effectiveFromMs: cutoffMs,
      note: `部分时段已过保留期（保留 ${days} 天），已按保留期截断`,
      unavailable: false,
    };
  }
  return { effectiveFromMs: fromMs, note: '', unavailable: false };
}

interface AccessErrorScope {
  range: ReadingsRange;
  fromMs: number;
  toMs: number;
  fromIso: string;
  toIso: string;
  note: string;
  unavailable: boolean;
}

function accessErrorScope(
  db: PlatformDatabase,
  args: Record<string, unknown>,
  now: number,
): AccessErrorScope {
  const range = rangeOf(args.range);
  const { fromMs, toMs } = rangeWindowOf(range, now);
  const days = logRetentionDaysOf(db);
  const state = retentionState(fromMs, toMs, accessCutoff(db, now), days);
  return {
    range,
    fromMs,
    toMs,
    fromIso: new Date(state.effectiveFromMs).toISOString(),
    toIso: new Date(toMs).toISOString(),
    note: state.note,
    unavailable: state.unavailable,
  };
}

interface RouteEntry {
  route: string;
  method: string;
  statusClass: string;
  count: number;
  errors: number;
  lastErrorAt: number;
}

function collapseRouteRows(rows: Array<Record<string, unknown>>): {
  byRoute: RouteEntry[];
  overflow: boolean;
} {
  const map = new Map<string, RouteEntry>();
  for (const row of rows) {
    const method = String(row.method ?? '').toUpperCase();
    const route = pathShape(String(row.path ?? ''));
    const cls = statusClassOf(Number(row.status) || 0);
    const key = `${method}|${route}|${cls}`;
    const entry = map.get(key) ?? {
      route,
      method,
      statusClass: cls,
      count: 0,
      errors: 0,
      lastErrorAt: 0,
    };
    const count = Number(row.count) || 0;
    entry.count += count;
    if (cls === '4xx' || cls === '5xx') {
      entry.errors += count;
      entry.lastErrorAt = Math.max(entry.lastErrorAt, msOf(row.last_at));
    }
    map.set(key, entry);
  }
  const sorted = [...map.values()].sort((a, b) => b.errors - a.errors || b.count - a.count);
  return { byRoute: sorted.slice(0, 20), overflow: sorted.length > 20 };
}

function queryRouteRows(
  db: PlatformDatabase,
  scope: AccessErrorScope,
): Array<Record<string, unknown>> {
  return db
    .prepare(
      `SELECT method, path, status, COUNT(*) AS count, MAX(created_at) AS last_at
         FROM access_logs
        WHERE created_at >= ? AND created_at < ? AND ${AI_PROBE_EXCLUDED_CONDITION}
        GROUP BY method, path, status ORDER BY count DESC LIMIT 200`,
    )
    .all(scope.fromIso, scope.toIso) as Array<Record<string, unknown>>;
}

function queryTargetRows(
  db: PlatformDatabase,
  scope: AccessErrorScope,
): Array<Record<string, unknown>> {
  return db
    .prepare(
      `SELECT kind, target_type, target_id, target_name, COUNT(*) AS errors, MAX(created_at) AS last_at
         FROM access_logs
        WHERE created_at >= ? AND created_at < ? AND status >= 400
          AND ${AI_PROBE_EXCLUDED_CONDITION}
        GROUP BY kind, target_type, target_id, target_name ORDER BY errors DESC LIMIT 16`,
    )
    .all(scope.fromIso, scope.toIso) as Array<Record<string, unknown>>;
}

function queryFallbackTargets(
  db: PlatformDatabase,
  scope: AccessErrorScope,
): Array<{ targetType: string; targetId: number; targetName: string; hits: number }> {
  const rows = db
    .prepare(
      `SELECT target_type, target_id, target_name, COUNT(*) AS hits
         FROM access_logs
        WHERE created_at >= ? AND created_at < ? AND kind = 'subscription'
          AND target_type = 'aggregate' AND json_valid(detail)
          AND json_extract(detail, '$.cache') = 'stale'
        GROUP BY target_type, target_id, target_name ORDER BY hits DESC LIMIT 10`,
    )
    .all(scope.fromIso, scope.toIso) as Array<Record<string, unknown>>;
  return rows.map((row) => ({
    targetType: String(row.target_type ?? ''),
    targetId: Number(row.target_id) || 0,
    targetName: safeLabel(row.target_name, 80),
    hits: Number(row.hits) || 0,
  }));
}

function emptyAccessErrors(scope: AccessErrorScope): Record<string, unknown> {
  return {
    range: scope.range,
    window: { from: scope.fromMs, to: scope.toMs },
    totalRequests: 0,
    totalErrors: 0,
    byStatusClass: [],
    byRoute: [],
    targets: [],
    fallbackHits: 0,
    fallbackByTarget: [],
    truncated: false,
    retentionNote: scope.note,
  };
}

function mapTargets(rows: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  return rows.slice(0, 15).map((row) => ({
    kind: safeLabel(row.kind, 30),
    targetType: safeLabel(row.target_type, 30),
    targetId: Number(row.target_id) || 0,
    targetName: safeLabel(row.target_name, 80),
    errors: Number(row.errors) || 0,
    lastErrorAt: msOf(row.last_at),
  }));
}

export function getAccessErrors(
  db: PlatformDatabase,
  args: Record<string, unknown>,
  now: number,
): Record<string, unknown> {
  const scope = accessErrorScope(db, args, now);
  if (scope.unavailable) return emptyAccessErrors(scope);
  const totals = db
    .prepare(
      `SELECT COUNT(*) AS requests,
              COALESCE(SUM(CASE WHEN status >= 400 THEN 1 ELSE 0 END), 0) AS errors
         FROM access_logs
        WHERE created_at >= ? AND created_at < ? AND ${AI_PROBE_EXCLUDED_CONDITION}`,
    )
    .get(scope.fromIso, scope.toIso) as { requests: unknown; errors: unknown };
  const classRows = db
    .prepare(
      `SELECT CASE WHEN status >= 200 AND status < 300 THEN '2xx'
                   WHEN status >= 400 AND status < 500 THEN '4xx'
                   WHEN status >= 500 AND status < 600 THEN '5xx'
                   ELSE 'other' END AS status_class, COUNT(*) AS count
         FROM access_logs
        WHERE created_at >= ? AND created_at < ? AND ${AI_PROBE_EXCLUDED_CONDITION}
        GROUP BY status_class ORDER BY count DESC`,
    )
    .all(scope.fromIso, scope.toIso) as Array<{ status_class: unknown; count: unknown }>;
  const routes = collapseRouteRows(queryRouteRows(db, scope));
  const targetRows = queryTargetRows(db, scope);
  const fallbackByTarget = queryFallbackTargets(db, scope);
  return {
    range: scope.range,
    window: { from: scope.fromMs, to: scope.toMs },
    totalRequests: Number(totals.requests) || 0,
    totalErrors: Number(totals.errors) || 0,
    byStatusClass: classRows.map((row) => ({
      statusClass: String(row.status_class ?? 'other'),
      count: Number(row.count) || 0,
    })),
    byRoute: routes.byRoute.map((row) => ({
      ...row,
      route: safeLabel(row.route, 120),
      method: safeLabel(row.method, 10),
    })),
    targets: mapTargets(targetRows),
    fallbackHits: fallbackByTarget.reduce((sum, row) => sum + row.hits, 0),
    fallbackByTarget,
    truncated: targetRows.length > 15 || routes.overflow,
    retentionNote: scope.note,
  };
}

function resolveFilterName(
  db: PlatformDatabase,
  subscriptionId: unknown,
): string | null | undefined {
  if (typeof subscriptionId !== 'string' || subscriptionId === '') return undefined;
  const states = db.prepare('SELECT name FROM subscription_states').all() as Array<{
    name: string;
  }>;
  const checks = db
    .prepare('SELECT DISTINCT subscription_name AS name FROM subscription_checks')
    .all() as Array<{ name: string }>;
  const names = new Set([...states.map((r) => r.name), ...checks.map((r) => r.name)]);
  for (const name of names) {
    if (subscriptionIdForName(name) === subscriptionId) return name;
  }
  return null;
}

function mapSubscriptionCheck(row: Record<string, unknown>): Record<string, unknown> {
  return {
    subscriptionName: safeLabel(row.subscription_name, 80),
    displayName: safeLabel(row.display_name || row.subscription_name, 80),
    trigger: safeLabel(row.trigger, 20),
    status: safeLabel(row.status, 20),
    httpStatus: Number(row.http_status) || 0,
    errorKind: ERROR_KIND_LABELS[String(row.error_kind ?? '')] ?? safeLabel(row.error_kind, 60),
    checkedAt: safeLabel(row.checked_at, 40),
  };
}

export function getSubscriptionChecks(
  db: PlatformDatabase,
  args: Record<string, unknown>,
  now: number,
): Record<string, unknown> {
  const range = rangeOf(args.range);
  const { fromMs, toMs } = rangeWindowOf(range, now);
  const state = retentionState(fromMs, toMs, now - 90 * DAY_MS, 90);
  const empty = {
    range,
    window: { from: fromMs, to: toMs },
    items: [],
    total: 0,
    truncated: false,
    retentionNote: state.unavailable ? state.note : '',
  };
  if (state.unavailable) return empty;
  const nameFilter = resolveFilterName(db, args.subscriptionId);
  if (nameFilter === null) return empty;
  const fromIso = new Date(state.effectiveFromMs).toISOString();
  const toIso = new Date(toMs).toISOString();
  const rows = db
    .prepare(
      `SELECT subscription_name, display_name, trigger, status, http_status, error_kind, checked_at
         FROM subscription_checks
        WHERE checked_at >= ? AND checked_at < ?
          ${nameFilter ? 'AND subscription_name = ?' : ''}
        ORDER BY checked_at DESC, id DESC LIMIT 51`,
    )
    .all(...(nameFilter ? [fromIso, toIso, nameFilter] : [fromIso, toIso])) as Array<
    Record<string, unknown>
  >;
  const items = rows.slice(0, 50).map(mapSubscriptionCheck);
  return {
    range,
    window: { from: fromMs, to: toMs },
    items,
    total: items.length,
    truncated: rows.length > 50,
    retentionNote: state.note,
  };
}
