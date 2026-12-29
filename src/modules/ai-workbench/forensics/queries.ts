/*
 * 取证工具查询（二）：AI 网关失败序列与 MCP 检查状态（纯读本地库、零出站）。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { AI_PROBE_EXCLUDED_CONDITION } from '../../../shared/access-log-stats.js';
import { logRetentionDaysOf } from '../outputs/report-data.js';
import { rangeWindowOf, type ReadingsRange } from '../outputs/windows.js';
import { safeLabel } from '../outputs/safe-text.js';
import { AI_BURST_FAILURE_THRESHOLD } from './diagnose-ai-mcp.js';
import { retentionState } from './queries-access.js';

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

function aggregateNameLookup(db: PlatformDatabase, targetType: string, targetId: number): string {
  if (targetType !== 'aggregate' || targetId <= 0) return '';
  const row = db.prepare('SELECT name FROM aggregates WHERE id = ?').get(targetId) as
    { name: unknown } | undefined;
  return row ? safeLabel(row.name, 80) : '';
}

interface AiFailureScope {
  range: ReadingsRange;
  fromMs: number;
  toMs: number;
  fromIso: string;
  toIso: string;
  whereFilter: string;
  params: Array<string | number>;
  note: string;
  unavailable: boolean;
}

function failureScope(
  db: PlatformDatabase,
  args: Record<string, unknown>,
  now: number,
): AiFailureScope {
  const range = rangeOf(args.range);
  const { fromMs, toMs } = rangeWindowOf(range, now);
  const days = logRetentionDaysOf(db);
  const state = retentionState(fromMs, toMs, accessCutoff(db, now), days);
  const filters: string[] = [];
  const params: Array<string | number> = [];
  if (typeof args.aggregateId === 'number') {
    filters.push("AND target_type = 'aggregate' AND target_id = ?");
    params.push(args.aggregateId);
  }
  if (typeof args.model === 'string' && args.model !== '') {
    filters.push('AND model = ?');
    params.push(args.model);
  }
  return {
    range,
    fromMs,
    toMs,
    fromIso: new Date(state.effectiveFromMs).toISOString(),
    toIso: new Date(toMs).toISOString(),
    whereFilter: filters.join(' '),
    params,
    note: state.note,
    unavailable: state.unavailable,
  };
}

function failureCategory(row: Record<string, unknown>): string {
  const type = String(row.error_type ?? '');
  const code = Number(row.error_code) || 0;
  if (type) return safeLabel(code > 0 ? `${type}:${code}` : type, 60);
  return safeLabel(`http_${Number(row.status) || 0}`, 60);
}

function mapFailureRow(
  db: PlatformDatabase,
  row: Record<string, unknown>,
): Record<string, unknown> {
  const targetType = String(row.target_type ?? '');
  const targetId = Number(row.target_id) || 0;
  return {
    at: msOf(row.created_at),
    aggregateId: targetId,
    aggregateName: aggregateNameLookup(db, targetType, targetId) || safeLabel(row.target_name, 80),
    model: safeLabel(row.model, 80),
    candidateIndex: Number(row.candidate_index) || 0,
    attempts: Number(row.attempts) || 0,
    clientStatus: Number(row.status) || 0,
    upstreamStatus: Number(row.error_code) || 0,
    errorCategory: failureCategory(row),
  };
}

function mapCircuitRow(
  db: PlatformDatabase,
  row: Record<string, unknown>,
): Record<string, unknown> {
  const targetType = String(row.target_type ?? '');
  const targetId = Number(row.target_id) || 0;
  const consecutive = Number(row.max_consecutive) || 0;
  return {
    aggregateId: targetId,
    aggregateName: aggregateNameLookup(db, targetType, targetId) || safeLabel(row.target_name, 80),
    model: safeLabel(row.model, 80),
    consecutiveFailures: consecutive,
    lastFailureAt: (Number(row.last_ts) || 0) * 1000,
    status: consecutive >= AI_BURST_FAILURE_THRESHOLD ? 'cooling' : 'normal',
  };
}

function queryFailureRows(
  db: PlatformDatabase,
  scope: AiFailureScope,
): Array<Record<string, unknown>> {
  const rows = db
    .prepare(
      `SELECT id, created_at, status, target_type, target_id, target_name, model,
              CASE WHEN json_valid(detail) THEN COALESCE(json_extract(detail, '$.error.type'), '') ELSE '' END AS error_type,
              CASE WHEN json_valid(detail) THEN CAST(COALESCE(json_extract(detail, '$.error.code'), 0) AS INTEGER) ELSE 0 END AS error_code,
              CASE WHEN json_valid(detail) THEN CAST(COALESCE(json_extract(detail, '$.candidate_index'), json_extract(detail, '$.abort_candidate_index'), 0) AS INTEGER) ELSE 0 END AS candidate_index,
              CASE WHEN json_valid(detail) THEN CAST(COALESCE(json_extract(detail, '$.upstream_attempts'), json_extract(detail, '$.abort_upstream_attempts'), 0) AS INTEGER) ELSE 0 END AS attempts
         FROM access_logs
        WHERE kind = 'ai' AND status >= 400 AND created_at >= ? AND created_at < ?
          AND ${AI_PROBE_EXCLUDED_CONDITION} ${scope.whereFilter}
        ORDER BY created_at DESC, id DESC LIMIT 51`,
    )
    .all(scope.fromIso, scope.toIso, ...scope.params) as Array<Record<string, unknown>>;
  return rows.slice(0, 50).reverse();
}

function queryCircuits(
  db: PlatformDatabase,
  scope: AiFailureScope,
): Array<Record<string, unknown>> {
  return db
    .prepare(
      `WITH f AS (
         SELECT CAST(strftime('%s', created_at) AS INTEGER) AS ts, target_type, target_id, target_name, model
           FROM access_logs
          WHERE kind = 'ai' AND status >= 400 AND created_at >= ? AND created_at < ?
            AND ${AI_PROBE_EXCLUDED_CONDITION} ${scope.whereFilter}
       )
       SELECT target_type, target_id, target_name, model, COUNT(*) AS total,
              MAX(ts) AS last_ts, MAX(cnt) AS max_consecutive
         FROM (
           SELECT target_type, target_id, target_name, model, ts,
                  COUNT(*) OVER (
                    PARTITION BY target_type, target_id, model
                    ORDER BY ts RANGE BETWEEN 1800 PRECEDING AND CURRENT ROW
                  ) AS cnt
             FROM f
         )
        GROUP BY target_type, target_id, target_name, model
       HAVING max_consecutive >= ?
        ORDER BY max_consecutive DESC, total DESC LIMIT 20`,
    )
    .all(scope.fromIso, scope.toIso, ...scope.params, AI_BURST_FAILURE_THRESHOLD) as Array<
    Record<string, unknown>
  >;
}

export function getAiFailureTimeline(
  db: PlatformDatabase,
  args: Record<string, unknown>,
  now: number,
): Record<string, unknown> {
  const scope = failureScope(db, args, now);
  if (scope.unavailable) {
    return {
      range: scope.range,
      window: { from: scope.fromMs, to: scope.toMs },
      failures: [],
      total: 0,
      circuits: [],
      truncated: false,
      retentionNote: scope.note,
    };
  }
  const totalRow = db
    .prepare(
      `SELECT COUNT(*) AS n FROM access_logs
        WHERE kind = 'ai' AND status >= 400 AND created_at >= ? AND created_at < ?
          AND ${AI_PROBE_EXCLUDED_CONDITION} ${scope.whereFilter}`,
    )
    .get(scope.fromIso, scope.toIso, ...scope.params) as { n: unknown };
  const total = Number(totalRow.n) || 0;
  const failures = queryFailureRows(db, scope).map((row) => mapFailureRow(db, row));
  const circuits = queryCircuits(db, scope).map((row) => mapCircuitRow(db, row));
  return {
    range: scope.range,
    window: { from: scope.fromMs, to: scope.toMs },
    failures,
    total,
    circuits,
    truncated: total > 50,
    retentionNote: scope.note,
  };
}

function mapMcpServer(row: Record<string, unknown>): Record<string, unknown> {
  return {
    serverId: Number(row.id) || 0,
    name: safeLabel(row.name, 80),
    kind: String(row.kind),
    enabled: Number(row.enabled) === 1,
    status: safeLabel(row.last_check_status || 'unknown', 20),
    checkedAt: safeLabel(row.last_check_at || '', 40),
    errorCode: safeLabel(row.last_error_code || '', 60),
  };
}

export function getMcpCheckStatus(
  db: PlatformDatabase,
  args: Record<string, unknown>,
): Record<string, unknown> {
  const serverId = typeof args.serverId === 'number' ? args.serverId : null;
  const aggregationId = typeof args.aggregationId === 'number' ? args.aggregationId : null;
  const rows = db
    .prepare(
      `SELECT 'server' AS kind, id, name, enabled, last_check_status, last_check_at,
              last_error_code, 0 AS aggregation_id
         FROM mcp_servers
       UNION ALL
       SELECT 'aggregation_member' AS kind, id, name, enabled, last_check_status, last_check_at,
              last_error_code, aggregation_id
         FROM mcp_aggregation_servers`,
    )
    .all() as Array<Record<string, unknown>>;
  const filtered = rows.filter((row) => {
    if (serverId !== null && (row.kind !== 'server' || Number(row.id) !== serverId)) return false;
    if (aggregationId !== null) {
      return row.kind === 'aggregation_member' && Number(row.aggregation_id) === aggregationId;
    }
    return true;
  });
  return {
    servers: filtered.slice(0, 100).map(mapMcpServer),
    historyAvailable: false,
    history: [],
    historyNote: '仅保留最近一次检查状态，没有巡检历史表；时间窗内检查历史不可用',
    truncated: filtered.length > 100,
  };
}
