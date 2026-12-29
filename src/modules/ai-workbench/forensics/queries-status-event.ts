/*
 * 状态页事件详情取证（Phase 3 批次 2，R20 / AC-09）：
 * 事件字段、全部状态更新（备注经 safeBlock）与关联监控在事件窗口内的状态变化；
 * 窗口外记录不纳入。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { findEventRow, listEventUpdates } from '../../b4/status-events/store.js';
import { safeBlock, safeLabel } from '../outputs/safe-text.js';

function msOf(value: unknown): number {
  const parsed = Date.parse(String(value ?? ''));
  return Number.isFinite(parsed) ? parsed : 0;
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

interface MonitorChangeRow {
  id: unknown;
  monitor_id: unknown;
  status: unknown;
  prev: unknown;
  checked_at: unknown;
}

interface MonitorChangeRow {
  id: unknown;
  monitor_id: unknown;
  status: unknown;
  prev: unknown;
  checked_at: unknown;
}

function scopeMonitorIds(
  db: PlatformDatabase,
  event: NonNullable<ReturnType<typeof findEventRow>>,
): { ids: number[]; label: string } {
  if (event.scopeType === 'monitors') {
    return {
      ids: event.scopeMonitorIds.map(Number).filter((id) => id > 0),
      label: `指定监控（${event.scopeMonitorIds.length} 个）`,
    };
  }
  if (event.scopeType === 'group' && event.scopeGroup) {
    const rows = db
      .prepare('SELECT id FROM service_monitors WHERE group_name = ? ORDER BY id ASC LIMIT 100')
      .all(event.scopeGroup) as Array<{ id: unknown }>;
    return {
      ids: rows.map((row) => Number(row.id)).filter((id) => id > 0),
      label: `分组：${safeLabel(event.scopeGroup || '', 40)}`,
    };
  }
  return { ids: [], label: event.scopeType === 'all' ? '全部' : safeLabel(event.scopeType, 20) };
}

function monitorNameMap(db: PlatformDatabase, ids: number[]): Map<number, string> {
  const names = new Map<number, string>();
  if (ids.length === 0) return names;
  const placeholders = ids.map(() => '?').join(', ');
  const rows = db
    .prepare(`SELECT id, name FROM service_monitors WHERE id IN (${placeholders})`)
    .all(...ids) as Array<{ id: unknown; name: unknown }>;
  for (const row of rows) names.set(Number(row.id), safeLabel(row.name, 80));
  return names;
}

function monitorChangesOf(
  db: PlatformDatabase,
  ids: number[],
  startMs: number,
  endMs: number,
): Array<Record<string, unknown>> {
  if (ids.length === 0) return [];
  const names = monitorNameMap(db, ids);
  const placeholders = ids.map(() => '?').join(', ');
  const rows = db
    .prepare(
      `SELECT id, monitor_id, status, prev, checked_at FROM (
         SELECT id, monitor_id, status, checked_at,
                LAG(status) OVER (PARTITION BY monitor_id ORDER BY checked_at, id) AS prev
           FROM service_heartbeats
          WHERE monitor_id IN (${placeholders}) AND checked_at >= ? AND checked_at < ?
       ) WHERE prev IS NOT NULL AND status <> prev
       ORDER BY checked_at ASC, id ASC LIMIT 51`,
    )
    .all(...ids, iso(startMs), iso(endMs)) as unknown as MonitorChangeRow[];
  return rows.slice(0, 50).map((row) => ({
    monitorId: Number(row.monitor_id) || 0,
    monitorName: names.get(Number(row.monitor_id)) ?? '',
    fromStatus: safeLabel(row.prev, 20),
    toStatus: safeLabel(row.status, 20),
    at: safeLabel(row.checked_at, 40),
  }));
}

/** 状态页事件详情（事件字段 + 全部更新 + 关联监控状态变化）。不存在返回 found=false。 */
export function getStatusEvent(
  db: PlatformDatabase,
  args: Record<string, unknown>,
): Record<string, unknown> {
  const eventId = Number(args.eventId);
  const event = Number.isInteger(eventId) && eventId > 0 ? findEventRow(db, eventId) : null;
  if (!event) {
    return {
      found: false,
      event: null,
      updates: [],
      monitorChanges: [],
      truncated: false,
    };
  }
  const updates = listEventUpdates(db, eventId)
    .slice(0, 50)
    .map((update) => ({
      status: safeLabel(update.status, 20),
      note: safeBlock(update.note, 500),
      createdAt: safeLabel(update.createdAt, 40),
    }));
  const startMs = msOf(event.createdAt);
  const endMs = Math.max(msOf(event.resolvedAt || event.updatedAt), startMs + 1);
  const scope = scopeMonitorIds(db, event);
  const monitorChanges = monitorChangesOf(db, scope.ids, startMs, endMs);
  return {
    found: true,
    event: {
      id: event.id,
      title: safeLabel(event.title, 80),
      status: safeLabel(event.status, 20),
      scopeType: safeLabel(event.scopeType, 20),
      scopeLabel: scope.label,
      createdAt: safeLabel(event.createdAt, 40),
      updatedAt: safeLabel(event.updatedAt, 40),
      resolvedAt: safeLabel(event.resolvedAt || '', 40),
    },
    updates,
    monitorChanges,
    truncated: updates.length > 50 || monitorChanges.length > 50,
  };
}
