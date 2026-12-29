/*
 * 事故复盘确定性取证草稿（Phase 3 批次 2，R9 / R10 / AC-06）：
 * - 两个触发入口（事件恢复驱动 + 周期兜底）共用同一生成器；
 * - 五段固定顺序：时间线 / 影响面 / 根因 / 处置 / 改进项；每条时间线对应真实记录并可定位
 *   （来源 + 记录定位 + 时间），窗口外记录不纳入；无记录段写「本期无相关记录」，根因未确定
 *   写「待分析」，改进项写「待补充」，不编造；
 * - 根因段复用诊断核心 summarizeDiagnosisForPostmortem（事件窗口）；
 * - 用户派生文本（事件标题 / 备注 / 对象名称）逐值经 safeLabel / safeBlock（剥控制、限长、
 *   敏感样式整值省略、Markdown 中性化）；不触碰 definition.markdown；零模型。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { AI_PROBE_EXCLUDED_CONDITION } from '../../../shared/access-log-stats.js';
import { eventStatusLabel } from '../../monitor-services/status-events.js';
import { findEventRow, listEventUpdates, type StatusEvent } from '../../b4/status-events/store.js';
import { ERROR_KIND_LABELS } from '../../b3c/subscription/helpers.js';
import { formatLocal } from './windows.js';
import { safeBlock, safeLabel } from './safe-text.js';
import { summarizeDiagnosisForPostmortem } from '../forensics/diagnose.js';
import { isMcpCheckFailedStatus } from '../forensics/shared.js';
import { renderImprovementLines, renderRootCauseLines } from './postmortem-tail.js';
const DAY_MS = 24 * 60 * 60_000;

function msOf(value: unknown): number {
  const parsed = Date.parse(String(value ?? ''));
  return Number.isFinite(parsed) ? parsed : 0;
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

interface TimelineEntry {
  at: number;
  source: string;
  description: string;
  evidence: string;
}

export interface PostmortemBuildResult {
  ok: boolean;
  failureKind?: 'event_missing' | 'event_not_resolved';
  content?: string;
  eventId?: number;
  timelineCount?: number;
  updatesCount?: number;
  diagnosis?: ReturnType<typeof summarizeDiagnosisForPostmortem>;
}

function updateEntries(
  eventId: number,
  updates: Array<{ status: string; note: string; createdAt: string }>,
): TimelineEntry[] {
  return updates.map((update, index) => ({
    at: msOf(update.createdAt),
    source: '事件更新',
    description: `状态：${eventStatusLabel(update.status)}${update.note ? `；${safeBlock(update.note, 80)}` : ''}`,
    evidence: `status_page_event_updates:${eventId}:${index}`,
  }));
}

function scopeMonitorIds(db: PlatformDatabase, event: StatusEvent): number[] {
  if (event.scopeType === 'monitors')
    return event.scopeMonitorIds.map(Number).filter((id) => id > 0);
  if (event.scopeType === 'group' && event.scopeGroup) {
    const rows = db
      .prepare('SELECT id FROM service_monitors WHERE group_name = ? ORDER BY id ASC LIMIT 50')
      .all(event.scopeGroup) as Array<{ id: unknown }>;
    return rows.map((row) => Number(row.id)).filter((id) => id > 0);
  }
  return [];
}

function monitorEntries(
  db: PlatformDatabase,
  event: StatusEvent,
  startMs: number,
  endMs: number,
): TimelineEntry[] {
  const ids = scopeMonitorIds(db, event);
  if (ids.length === 0) return [];
  const placeholders = ids.map(() => '?').join(', ');
  const rows = db
    .prepare(
      `SELECT id, monitor_id, status, prev, checked_at FROM (
         SELECT id, monitor_id, status, checked_at,
                LAG(status) OVER (PARTITION BY monitor_id ORDER BY checked_at, id) AS prev
           FROM service_heartbeats
          WHERE monitor_id IN (${placeholders}) AND checked_at >= ? AND checked_at < ?
       ) WHERE prev IS NOT NULL AND status <> prev
       ORDER BY checked_at ASC, id ASC LIMIT 20`,
    )
    .all(...ids, iso(startMs), iso(endMs)) as Array<{
    id: unknown;
    monitor_id: unknown;
    status: unknown;
    prev: unknown;
    checked_at: unknown;
  }>;
  return rows.map((row) => ({
    at: msOf(row.checked_at),
    source: '监控心跳',
    description: `监控 ${Number(row.monitor_id)} 状态 ${safeLabel(row.prev, 20)} → ${safeLabel(row.status, 20)}`,
    evidence: `service_heartbeats:${Number(row.id)}`,
  }));
}

function auditEntries(db: PlatformDatabase, startMs: number, endMs: number): TimelineEntry[] {
  const rows = db
    .prepare(
      `SELECT id, created_at, action, target_name FROM audit_logs
        WHERE created_at >= ? AND created_at < ? AND action NOT LIKE 'ai.output.%'
        ORDER BY created_at ASC, id ASC LIMIT 30`,
    )
    .all(iso(startMs), iso(endMs)) as Array<{
    id: unknown;
    created_at: unknown;
    action: unknown;
    target_name: unknown;
  }>;
  return rows.map((row) => ({
    at: msOf(row.created_at),
    source: '审计日志',
    description: `审计：${safeLabel(row.action, 60)}${row.target_name ? ` ${safeLabel(row.target_name, 60)}` : ''}`,
    evidence: `audit_logs:${Number(row.id)}`,
  }));
}

function subscriptionFailureEntries(
  db: PlatformDatabase,
  startMs: number,
  endMs: number,
): TimelineEntry[] {
  const rows = db
    .prepare(
      `SELECT id, display_name, subscription_name, error_kind, checked_at FROM subscription_checks
        WHERE status = 'failed' AND checked_at >= ? AND checked_at < ?
        ORDER BY checked_at ASC, id ASC LIMIT 20`,
    )
    .all(iso(startMs), iso(endMs)) as Array<{
    id: unknown;
    display_name: unknown;
    subscription_name: unknown;
    error_kind: unknown;
    checked_at: unknown;
  }>;
  return rows.map((row) => ({
    at: msOf(row.checked_at),
    source: '订阅体检',
    description: `订阅拉取失败：${safeLabel(row.display_name || row.subscription_name, 80)}（${ERROR_KIND_LABELS[String(row.error_kind ?? '')] ?? safeLabel(row.error_kind || '未知原因', 40)}）`,
    evidence: `subscription_checks:${Number(row.id)}`,
  }));
}

function aiFailureEntries(db: PlatformDatabase, startMs: number, endMs: number): TimelineEntry[] {
  const rows = db
    .prepare(
      `SELECT id, created_at, status,
              CASE WHEN json_valid(detail) THEN COALESCE(json_extract(detail, '$.error.type'), '') ELSE '' END AS error_type
         FROM access_logs
        WHERE kind = 'ai' AND status >= 400 AND created_at >= ? AND created_at < ?
          AND ${AI_PROBE_EXCLUDED_CONDITION}
        ORDER BY created_at ASC, id ASC LIMIT 20`,
    )
    .all(iso(startMs), iso(endMs)) as Array<{
    id: unknown;
    created_at: unknown;
    status: unknown;
    error_type: unknown;
  }>;
  return rows.map((row) => ({
    at: msOf(row.created_at),
    source: 'AI 网关',
    description: `AI 请求失败（状态 ${Number(row.status) || 0}${row.error_type ? `，${safeLabel(row.error_type, 40)}` : ''}）`,
    evidence: `access_logs:${Number(row.id)}`,
  }));
}

function mcpFailureEntries(db: PlatformDatabase, startMs: number, endMs: number): TimelineEntry[] {
  const rows = db
    .prepare(
      `SELECT 'mcp_servers' AS tbl, id, name, last_check_status, last_error_code, last_check_at
         FROM mcp_servers
       UNION ALL
       SELECT 'mcp_aggregation_servers' AS tbl, id, name, last_check_status, last_error_code, last_check_at
         FROM mcp_aggregation_servers`,
    )
    .all() as Array<{
    tbl: string;
    id: unknown;
    name: unknown;
    last_check_status: unknown;
    last_error_code: unknown;
    last_check_at: unknown;
  }>;
  return rows
    .filter((row) => {
      const at = msOf(row.last_check_at);
      return isMcpCheckFailedStatus(row.last_check_status) && at >= startMs && at < endMs;
    })
    .slice(0, 10)
    .map((row) => ({
      at: msOf(row.last_check_at),
      source: 'MCP 检查',
      description: `MCP 检查失败：${safeLabel(row.name, 80)}（${safeLabel(row.last_check_status, 20)}，错误码 ${safeLabel(row.last_error_code || '未知', 40)}）`,
      evidence: `${row.tbl}:${Number(row.id)}`,
    }));
}

function collectTimeline(
  db: PlatformDatabase,
  event: StatusEvent,
  updates: Array<{ status: string; note: string; createdAt: string }>,
  startMs: number,
  endMs: number,
): TimelineEntry[] {
  const all = [
    ...updateEntries(event.id, updates),
    ...monitorEntries(db, event, startMs, endMs),
    ...auditEntries(db, startMs, endMs),
    ...subscriptionFailureEntries(db, startMs, endMs),
    ...aiFailureEntries(db, startMs, endMs),
    ...mcpFailureEntries(db, startMs, endMs),
  ];
  const seen = new Set<string>();
  return all
    .filter((item) => {
      if (!Number.isFinite(item.at) || item.at < startMs || item.at >= endMs) return false;
      if (seen.has(item.evidence)) return false;
      seen.add(item.evidence);
      return true;
    })
    .sort((a, b) => a.at - b.at || a.evidence.localeCompare(b.evidence))
    .slice(0, 50);
}

function accessErrorsIn(
  db: PlatformDatabase,
  fromMs: number,
  toMs: number,
): { total: number; errors: number } {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS total,
              COALESCE(SUM(CASE WHEN status >= 400 THEN 1 ELSE 0 END), 0) AS errors
         FROM access_logs
        WHERE created_at >= ? AND created_at < ? AND ${AI_PROBE_EXCLUDED_CONDITION}`,
    )
    .get(iso(fromMs), iso(toMs)) as { total: unknown; errors: unknown };
  return { total: Number(row.total) || 0, errors: Number(row.errors) || 0 };
}

function impactLines(
  db: PlatformDatabase,
  event: StatusEvent,
  timeline: TimelineEntry[],
  startMs: number,
  endMs: number,
): string[] {
  const rangeLabel =
    event.scopeType === 'all'
      ? '全部'
      : event.scopeType === 'monitors'
        ? `指定监控（${event.scopeMonitorIds.length} 个）`
        : `分组「${safeLabel(event.scopeGroup || '', 40)}」`;
  const monitorNames =
    event.scopeType === 'all'
      ? (
          db.prepare('SELECT name FROM service_monitors ORDER BY id ASC LIMIT 20').all() as Array<{
            name: unknown;
          }>
        ).map((row) => safeLabel(row.name, 80))
      : scopeMonitorIds(db, event).map((id) => {
          const row = db.prepare('SELECT name FROM service_monitors WHERE id = ?').get(id) as
            { name: unknown } | undefined;
          return row ? safeLabel(row.name, 80) : `监控 ${id}`;
        });
  const lines = [
    `- 事件范围：${rangeLabel}`,
    `- 受影响监控：${monitorNames.length > 0 ? monitorNames.slice(0, 20).join('、') : '无'}`,
  ];
  const dur = Math.max(1, endMs - startMs);
  const current = accessErrorsIn(db, startMs, endMs);
  const previous = accessErrorsIn(db, startMs - dur, startMs);
  if (current.total === 0) {
    lines.push('- 访问错误：本期无相关记录');
  } else {
    const curRate = (current.errors / current.total) * 100;
    if (previous.total > 0) {
      const prevRate = (previous.errors / previous.total) * 100;
      const diff = Math.round((curRate - prevRate) * 100) / 100;
      lines.push(
        `- 访问错误：窗口内 ${current.errors}/${current.total}（错误率 ${curRate.toFixed(2)}%），窗口前 ${previous.errors}/${previous.total}（错误率 ${prevRate.toFixed(2)}%），变化 ${diff >= 0 ? '+' : ''}${diff} 个百分点`,
      );
    } else {
      lines.push(
        `- 访问错误：窗口内 ${current.errors}/${current.total}（错误率 ${curRate.toFixed(2)}%）；窗口前无数据，不做对比`,
      );
    }
  }
  if (current.total === 0 && timeline.every((item) => item.source === '事件更新')) {
    lines.push('- 影响面外部记录：本期无相关记录');
  }
  return lines;
}

function renderDraftLines(input: {
  event: StatusEvent;
  eventId: number;
  title: string;
  updates: Array<{ status: string; note: string; createdAt: string }>;
  timeline: TimelineEntry[];
  diagnosis: ReturnType<typeof summarizeDiagnosisForPostmortem>;
  impact: string[];
  startMs: number;
  rawEnd: number;
  now: number;
}): string[] {
  const lines = [
    `# 事故复盘取证草稿：${safeLabel(input.title, 64)}`,
    '',
    `- 关联事件：${input.eventId}`,
    `- 事件标题：${safeLabel(input.event.title, 80)}`,
    `- 事件状态：已恢复`,
    `- 事件时间：${formatLocal(input.startMs)} 至 ${formatLocal(input.rawEnd)}`,
    `- 生成时间：${formatLocal(input.now)}`,
    '',
    '## 时间线',
  ];
  if (input.timeline.length === 0) lines.push('- 本期无相关记录');
  else {
    for (const item of input.timeline) {
      lines.push(
        `- ${formatLocal(item.at)}｜${item.source}｜${item.description}｜已确认｜${item.evidence}`,
      );
    }
    if (input.timeline.every((item) => item.source === '事件更新')) {
      lines.push('- 除事件自身更新外，本期无相关记录');
    }
  }
  lines.push(
    '',
    '## 影响面',
    ...input.impact,
    '',
    '## 根因',
    ...renderRootCauseLines(input.diagnosis),
  );
  lines.push('', '## 处置');
  if (input.updates.length === 0) lines.push('- 本期无相关记录');
  else {
    for (const update of input.updates.slice(0, 50)) {
      lines.push(
        `- ${formatLocal(msOf(update.createdAt))}｜${eventStatusLabel(update.status)}｜${update.note ? safeBlock(update.note, 200) : '无说明'}`,
      );
    }
  }
  lines.push('', '## 改进项', ...renderImprovementLines(input.diagnosis));
  return lines;
}

/** 生成复盘取证草稿正文（确定性；不触碰 definition.markdown）。 */
export function buildPostmortemDraft(
  db: PlatformDatabase,
  eventId: number,
  title: string,
  now: number,
): PostmortemBuildResult {
  const event = findEventRow(db, eventId);
  if (!event) return { ok: false, failureKind: 'event_missing' };
  if (event.status !== 'resolved') return { ok: false, failureKind: 'event_not_resolved' };
  const updates = listEventUpdates(db, eventId);
  const startMs = msOf(event.createdAt) || msOf(event.updatedAt) || now;
  const rawEnd = Math.max(msOf(event.resolvedAt || event.updatedAt), startMs + 1);
  const endMs = rawEnd + 1;
  const timeline = collectTimeline(db, event, updates, startMs, endMs);
  const diagnosis = summarizeDiagnosisForPostmortem(db, eventId);
  const impact = impactLines(db, event, timeline, startMs, endMs);
  const lines = renderDraftLines({
    event,
    eventId,
    title,
    updates,
    timeline,
    diagnosis,
    impact,
    startMs,
    rawEnd,
    now,
  });
  return {
    ok: true,
    content: `${lines.join('\n')}\n`,
    eventId,
    timelineCount: timeline.length,
    updatesCount: updates.length,
    diagnosis,
  };
}

export { DAY_MS };
