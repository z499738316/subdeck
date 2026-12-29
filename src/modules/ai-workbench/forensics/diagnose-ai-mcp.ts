/*
 * 诊断判定规则（二）：AI 上游连续失败 / MCP 检查失败 + 通用时间线取证
 * （Phase 3 批次 2，R21 / AC-10）。阈值沿事件目录 `ai_gateway_error_burst`：
 * 同聚合 × 模型在任意 30 分钟滑窗内失败次数 ≥ 5（与 b6a AI_FAILURE_THRESHOLD 一致）。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { AI_PROBE_EXCLUDED_CONDITION } from '../../../shared/access-log-stats.js';
import { safeLabel } from '../outputs/safe-text.js';
import { excluded, makeFinding, type Detection, type TimelineItem } from './diagnose-types.js';
import {
  isEdgeTime,
  isoOf,
  isoToMs,
  isMcpCheckFailedStatus,
  safeText,
  type ForensicsWindow,
  type ResolvedObject,
} from './shared.js';

/** 与 b6a/notifications.ts AI_FAILURE_THRESHOLD 同值（30 分钟滑窗连续失败阈值）。 */
export const AI_BURST_FAILURE_THRESHOLD = 5;
const AI_BURST_WINDOW_SECONDS = 1800;

interface FailureRow {
  id: unknown;
  created_at: unknown;
  status: unknown;
  error_type: unknown;
  error_code: unknown;
  candidate_index: unknown;
  attempts: unknown;
}

function aggregateNameOf(db: PlatformDatabase, targetType: unknown, targetId: unknown): string {
  if (String(targetType) === 'aggregate') {
    const id = Number(targetId);
    if (Number.isInteger(id) && id > 0) {
      const row = db.prepare('SELECT name FROM aggregates WHERE id = ?').get(id) as
        { name: unknown } | undefined;
      if (row) return safeLabel(row.name, 80);
      return `聚合 ${id}`;
    }
  }
  return '未归属';
}

function failureCategory(row: FailureRow): string {
  const type = String(row.error_type ?? '');
  const code = Number(row.error_code) || 0;
  if (type) return safeLabel(code > 0 ? `${type}:${code}` : type, 60);
  return safeLabel(`http_${Number(row.status) || 0}`, 60);
}

interface BurstGroup {
  target_type: unknown;
  target_id: unknown;
  model: unknown;
  total: unknown;
  last_ts: unknown;
  max_consecutive: unknown;
}

function queryBurstGroups(
  db: PlatformDatabase,
  window: ForensicsWindow,
  object: ResolvedObject | null,
): BurstGroup[] {
  const filter = object?.id ? "AND target_type = 'aggregate' AND target_id = ?" : '';
  const params: Array<string | number> = [isoOf(window.fromMs), isoOf(window.toMs)];
  if (object?.id) params.push(object.id);
  params.push(AI_BURST_FAILURE_THRESHOLD);
  return db
    .prepare(
      `WITH f AS (
         SELECT CAST(strftime('%s', created_at) AS INTEGER) AS ts, target_type, target_id, model
           FROM access_logs
          WHERE kind = 'ai' AND status >= 400 AND created_at >= ? AND created_at < ?
            AND ${AI_PROBE_EXCLUDED_CONDITION} ${filter}
       )
       SELECT target_type, target_id, model, COUNT(*) AS total, MAX(ts) AS last_ts,
              MAX(cnt) AS max_consecutive
         FROM (
           SELECT target_type, target_id, model, ts,
                  COUNT(*) OVER (
                    PARTITION BY target_type, target_id, model
                    ORDER BY ts RANGE BETWEEN ${AI_BURST_WINDOW_SECONDS} PRECEDING AND CURRENT ROW
                  ) AS cnt
             FROM f
         )
        GROUP BY target_type, target_id, model
       HAVING max_consecutive >= ?
        ORDER BY max_consecutive DESC, total DESC LIMIT 5`,
    )
    .all(...params) as unknown as BurstGroup[];
}

function queryFailureRows(
  db: PlatformDatabase,
  window: ForensicsWindow,
  group: BurstGroup,
): FailureRow[] {
  const bind = (value: unknown): string | number | null =>
    value === null || value === undefined ? null : (value as string | number);
  const rows = db
    .prepare(
      `SELECT id, created_at, status,
              CASE WHEN json_valid(detail) THEN COALESCE(json_extract(detail, '$.error.type'), '') ELSE '' END AS error_type,
              CASE WHEN json_valid(detail) THEN CAST(COALESCE(json_extract(detail, '$.error.code'), 0) AS INTEGER) ELSE 0 END AS error_code,
              CASE WHEN json_valid(detail) THEN CAST(COALESCE(json_extract(detail, '$.candidate_index'), json_extract(detail, '$.abort_candidate_index'), 0) AS INTEGER) ELSE 0 END AS candidate_index,
              CASE WHEN json_valid(detail) THEN CAST(COALESCE(json_extract(detail, '$.upstream_attempts'), json_extract(detail, '$.abort_upstream_attempts'), 0) AS INTEGER) ELSE 0 END AS attempts
         FROM access_logs
        WHERE kind = 'ai' AND status >= 400 AND created_at >= ? AND created_at < ?
          AND ${AI_PROBE_EXCLUDED_CONDITION}
          AND target_type IS ? AND target_id IS ? AND model IS ?
        ORDER BY created_at DESC, id DESC LIMIT 200`,
    )
    .all(
      isoOf(window.fromMs),
      isoOf(window.toMs),
      bind(group.target_type),
      bind(group.target_id),
      bind(group.model),
    ) as unknown as FailureRow[];
  return rows.reverse();
}

function failureTimeline(
  burst: FailureRow[],
  aggregateName: string,
  modelName: string,
): TimelineItem[] {
  return burst.slice(0, 10).map((row) => ({
    at: isoToMs(row.created_at),
    source: 'AI 网关',
    description: `AI 网关失败：聚合 ${aggregateName} 模型 ${modelName}，候选 ${Number(row.candidate_index) || 0}，错误 ${failureCategory(row)}`,
    mark: 'confirmed',
    evidence: `access_logs:${Number(row.id)}`,
  }));
}

/** ④ AI 上游连续失败：同聚合 × 模型 30 分钟滑窗内 ≥5 次失败；候选序号与错误类别一致。 */
export function detectAiUpstreamFailure(
  db: PlatformDatabase,
  window: ForensicsWindow,
  object: ResolvedObject | null,
): Detection {
  const type = 'ai_upstream_failure';
  if (object && object.type !== 'aggregate') {
    return excluded(type, '对象类型不适用于 AI 上游连续失败判定');
  }
  if (object && !object.exists) return excluded(type, '指定聚合不存在');
  const groups = queryBurstGroups(db, window, object);
  if (groups.length === 0) {
    return excluded(type, '窗口内未达到连续失败阈值（同一聚合 × 模型 30 分钟内 5 次）');
  }
  const group = groups[0];
  const burst = bestBurstSlice(queryFailureRows(db, window, group));
  if (burst.length < AI_BURST_FAILURE_THRESHOLD) {
    return excluded(type, '连续失败序列不足，未确认');
  }
  const candidateIndexes = new Set(burst.map((row) => Number(row.candidate_index) || 0));
  const categories = new Set(burst.map((row) => failureCategory(row)));
  const consistent = candidateIndexes.size <= 1 && categories.size <= 1;
  const firstAt = isoToMs(burst[0].created_at);
  const lastAt = isoToMs(burst[burst.length - 1].created_at);
  const edge = isEdgeTime(firstAt, window) || isEdgeTime(lastAt, window);
  const aggregateName = aggregateNameOf(db, group.target_type, group.target_id);
  const modelName = safeLabel(group.model ?? '', 80) || '未记录模型';
  const status = consistent && !edge ? 'confirmed' : 'suspected';
  const evidence = `access_logs:${Number(burst[0].id)}-${Number(burst[burst.length - 1].id)}`;
  const reason = !consistent
    ? '连续失败达到阈值，但候选序号或错误类别不一致，暂列疑似'
    : edge
      ? '连续失败达到阈值，但证据位于窗口边缘，暂列疑似'
      : '同聚合 × 模型在 30 分钟滑窗内连续失败达到阈值，候选序号与错误类别一致';
  return {
    finding: makeFinding(type, status, evidence, reason),
    timeline: failureTimeline(burst, aggregateName, modelName),
  };
}

function bestBurstSlice(rows: FailureRow[]): FailureRow[] {
  let bestStart = 0;
  let bestEnd = 0;
  let left = 0;
  for (let right = 0; right < rows.length; right += 1) {
    const rightTs = Math.floor(isoToMs(rows[right].created_at) / 1000);
    while (left <= right) {
      const leftTs = Math.floor(isoToMs(rows[left].created_at) / 1000);
      if (rightTs - leftTs <= AI_BURST_WINDOW_SECONDS) break;
      left += 1;
    }
    if (right - left + 1 > bestEnd - bestStart) {
      bestStart = left;
      bestEnd = right + 1;
    }
  }
  return rows.slice(bestStart, bestEnd);
}

interface McpCheckRow {
  kind: string;
  id: unknown;
  name: unknown;
  enabled: unknown;
  last_check_status: unknown;
  last_check_at: unknown;
  last_error_code: unknown;
  aggregation_id: unknown;
}

function queryMcpRows(db: PlatformDatabase): McpCheckRow[] {
  return db
    .prepare(
      `SELECT 'server' AS kind, id, name, enabled, last_check_status, last_check_at,
              last_error_code, 0 AS aggregation_id
         FROM mcp_servers
       UNION ALL
       SELECT 'aggregation_member' AS kind, id, name, enabled, last_check_status, last_check_at,
              last_error_code, aggregation_id
         FROM mcp_aggregation_servers`,
    )
    .all() as unknown as McpCheckRow[];
}

function mcpFailedEntries(rows: McpCheckRow[]): TimelineItem[] {
  return rows.slice(0, 10).map((row) => ({
    at: isoToMs(row.last_check_at),
    source: 'MCP 检查',
    description: `MCP 检查失败：${safeLabel(row.name, 80)}（状态 ${safeLabel(row.last_check_status, 20)}，错误码 ${safeLabel(row.last_error_code || '未知', 40)}）`,
    mark: 'confirmed',
    evidence: `${row.kind === 'server' ? 'mcp_servers' : 'mcp_aggregation_servers'}:${Number(row.id)}`,
  }));
}

function mcpEvidenceOf(row: McpCheckRow): string {
  return `${row.kind === 'server' ? 'mcp_servers' : 'mcp_aggregation_servers'}:${Number(row.id)}`;
}

/** ⑤ MCP 检查失败：最近检查状态失败且在窗口内（或状态失败但无窗口内时间 → 疑似）。 */
export function detectMcpCheckFailed(
  db: PlatformDatabase,
  window: ForensicsWindow,
  object: ResolvedObject | null,
): Detection {
  const type = 'mcp_check_failed';
  if (object && object.type !== 'mcp_server') {
    return excluded(type, '对象类型不适用于 MCP 检查失败判定');
  }
  if (object && !object.exists) return excluded(type, '指定 MCP 服务器不存在');
  const scoped = queryMcpRows(db).filter((row) =>
    !object ? true : row.kind === 'server' && Number(row.id) === object.id,
  );
  const failed = scoped.filter((row) => isMcpCheckFailedStatus(row.last_check_status));
  if (failed.length === 0) return excluded(type, '最近检查状态未发现失败');
  const inWindow: McpCheckRow[] = [];
  let edge = false;
  for (const row of failed) {
    const ms = isoToMs(row.last_check_at);
    if (!Number.isFinite(ms) || ms < window.fromMs || ms >= window.toMs) continue;
    inWindow.push(row);
    if (isEdgeTime(ms, window)) edge = true;
  }
  const status = inWindow.length === 0 || edge ? 'suspected' : 'confirmed';
  return {
    finding: makeFinding(
      type,
      status,
      mcpEvidenceOf(failed[0]),
      inWindow.length === 0
        ? '最近检查状态为失败，但缺少窗口内检查时间记录，暂列疑似'
        : edge
          ? '窗口内存在 MCP 检查失败记录，但证据位于窗口边缘，暂列疑似'
          : '窗口内存在 MCP 检查失败记录',
    ),
    timeline: mcpFailedEntries(inWindow),
  };
}

/** 5 类之外的通用时间线证据：服务监控心跳状态变化（不产生判定，根因保持 undetermined）。 */
export function monitorTimeline(db: PlatformDatabase, window: ForensicsWindow): TimelineItem[] {
  const rows = db
    .prepare(
      `SELECT id, monitor_id, status, prev, checked_at FROM (
         SELECT id, monitor_id, status, checked_at,
                LAG(status) OVER (PARTITION BY monitor_id ORDER BY checked_at, id) AS prev
           FROM service_heartbeats
          WHERE checked_at >= ? AND checked_at < ?
       ) WHERE prev IS NOT NULL AND status <> prev
       ORDER BY checked_at ASC, id ASC LIMIT 20`,
    )
    .all(isoOf(window.fromMs), isoOf(window.toMs)) as Array<{
    id: unknown;
    monitor_id: unknown;
    status: unknown;
    prev: unknown;
    checked_at: unknown;
  }>;
  return rows.map((row) => ({
    at: isoToMs(row.checked_at),
    source: '监控心跳',
    description: `监控 ${Number(row.monitor_id)} 状态 ${safeLabel(row.prev, 20)} → ${safeLabel(row.status, 20)}`,
    mark: 'confirmed' as const,
    evidence: `service_heartbeats:${Number(row.id)}`,
  }));
}

const OBJECT_AUDIT_TARGET: Readonly<Record<string, string>> = Object.freeze({
  resource: 'resource',
  aggregate: 'aggregate',
  subscription: 'subscription',
  monitor: 'monitor',
  host: 'host',
  mcp_server: 'mcp',
});

/** 对象相关审计轨迹（只保留动作 / 时间 / 目标名，不含 detail / 操作人 / 地址）。 */
export function objectAuditTimeline(
  db: PlatformDatabase,
  window: ForensicsWindow,
  object: ResolvedObject | null,
): TimelineItem[] {
  if (!object) return [];
  const targetType = OBJECT_AUDIT_TARGET[object.type];
  if (!targetType) return [];
  const rows =
    object.type === 'subscription'
      ? (db
          .prepare(
            `SELECT id, created_at, action, target_name FROM audit_logs
              WHERE target_type = 'subscription' AND created_at >= ? AND created_at < ?
                AND target_name IN (?, ?, ?)
              ORDER BY created_at ASC, id ASC LIMIT 20`,
          )
          .all(
            isoOf(window.fromMs),
            isoOf(window.toMs),
            object.subscriptionName ?? '',
            object.subscriptionDisplayName ?? '',
            object.subscriptionName ?? '',
          ) as Array<{ id: unknown; created_at: unknown; action: unknown; target_name: unknown }>)
      : (db
          .prepare(
            `SELECT id, created_at, action, target_name FROM audit_logs
              WHERE target_type = ? AND target_id = ? AND created_at >= ? AND created_at < ?
              ORDER BY created_at ASC, id ASC LIMIT 20`,
          )
          .all(targetType, object.id, isoOf(window.fromMs), isoOf(window.toMs)) as Array<{
          id: unknown;
          created_at: unknown;
          action: unknown;
          target_name: unknown;
        }>);
  return rows.map((row) => ({
    at: isoToMs(row.created_at),
    source: '审计日志',
    description: `审计：${safeLabel(row.action, 60)} ${safeText(row.target_name, 60)}`,
    mark: 'confirmed' as const,
    evidence: `audit_logs:${Number(row.id)}`,
  }));
}
