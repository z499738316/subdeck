/*
 * B6a 维护窗口通知抑制与补发（4.10.0，R-15）。
 *
 * - 维护期内照常探测/写心跳/计可用率，只抑制 service_down / service_recovered /
 *   service_cert_expiring；主机、资源、聚合等其他事件不受影响（本模块只管服务域）。
 * - 维护期内进入离线：只记 pending_down，不写“已通知 down”；
 * - 维护期内恢复：清 pending，并把最后已通知状态静默置为 up（结束后不补发恢复）；
 * - 维护结束仍离线且 pending：补发一次离线并注明“维护窗口已结束，服务仍离线”；
 * - 维护前已发离线、结束仍离线：last_notified_status=down，不重复发；
 * - 状态全部持久化在 monitor_maintenance_notify_state + service_monitors，重启幂等。
 */
import { activeWindowFor } from '../monitor-services/maintenance.js';
import { sendMaintenanceEndedNotification } from './monitor-notify.js';
import type { DispatchSeamInput, MonitorLike, NotifyStateFields } from './monitor-notify.js';
import type { PlatformDatabase, SqlRow } from '../../types/db.js';

interface MaintenanceWindowRow extends SqlRow {
  id: number;
  title: string;
  starts_at: string;
  ends_at: string;
  scope_type: string;
  scope_monitor_ids: string | null;
  scope_group: string | null;
}

interface MaintenanceWindow {
  id: number;
  title: string;
  startsAtMs: number;
  endsAtMs: number;
  scopeType: string;
  scopeMonitorIds: number[];
  scopeGroup: string;
}

interface PendingRow extends SqlRow {
  monitor_id: number;
}

// 字段键 ↔ 列名（顺序即既有 UPDATE 的赋值顺序）。
const NOTIFY_STATE_COLUMNS: ReadonlyArray<readonly [keyof NotifyStateFields, string]> = [
  ['lastNotifiedStatus', 'last_notified_status'],
  ['lastNotifiedAt', 'last_notified_at'],
  ['lastNotifyResult', 'last_notify_result'],
  ['lastNotifyDetail', 'last_notify_detail'],
];

function writeNotifyState(
  db: PlatformDatabase,
  monitorId: unknown,
  fields: NotifyStateFields,
): void {
  const columns = [];
  const values = [];
  for (const [key, column] of NOTIFY_STATE_COLUMNS) {
    if (fields[key] === undefined) continue;
    columns.push(`${column} = ?`);
    values.push(fields[key]);
  }
  if (!columns.length) return;
  db.prepare(`UPDATE service_monitors SET ${columns.join(', ')} WHERE id = ?`).run(
    ...values,
    Number(monitorId),
  );
}

export function writePendingDown(db: PlatformDatabase, monitorId: unknown, nowMs: number): void {
  db.prepare(
    `INSERT INTO monitor_maintenance_notify_state (monitor_id, pending_down, updated_at)
     VALUES (?, 1, ?)
     ON CONFLICT(monitor_id) DO UPDATE SET pending_down = 1, updated_at = excluded.updated_at`,
  ).run(Number(monitorId), new Date(nowMs).toISOString());
}

export function clearPendingDown(db: PlatformDatabase, monitorId: unknown): void {
  db.prepare('DELETE FROM monitor_maintenance_notify_state WHERE monitor_id = ?').run(
    Number(monitorId),
  );
}

export function hasPendingDown(db: PlatformDatabase, monitorId: unknown): boolean {
  return Boolean(
    db
      .prepare(
        'SELECT 1 AS pending FROM monitor_maintenance_notify_state WHERE monitor_id = ? AND pending_down = 1',
      )
      .get(Number(monitorId)),
  );
}

export function loadActiveMaintenanceWindows(
  db: PlatformDatabase,
  nowMs: number,
): MaintenanceWindow[] {
  const nowIso = new Date(nowMs).toISOString();
  return (
    db
      .prepare(
        `SELECT * FROM monitor_maintenance_windows WHERE starts_at <= ? AND ends_at > ?
        ORDER BY ends_at ASC, id ASC`,
      )
      .all(nowIso, nowIso) as MaintenanceWindowRow[]
  ).map((row) => ({
    id: Number(row.id),
    title: row.title,
    startsAtMs: Date.parse(row.starts_at),
    endsAtMs: Date.parse(row.ends_at),
    scopeType: row.scope_type,
    scopeMonitorIds: (() => {
      try {
        const parsed = JSON.parse(row.scope_monitor_ids || '[]');
        return Array.isArray(parsed) ? parsed.map(Number) : [];
      } catch {
        return [];
      }
    })(),
    scopeGroup: row.scope_group || '',
  }));
}

export function listPendingDownIds(db: PlatformDatabase): number[] {
  return (
    db
      .prepare('SELECT monitor_id FROM monitor_maintenance_notify_state WHERE pending_down = 1')
      .all() as PendingRow[]
  ).map((row) => Number(row.monitor_id));
}

/**
 * 维护期内心跳：静默更新通知状态，不发通知；返回 { result, detail }。
 * down：pending_down=1（last_notified_status 保持原值）；up：清 pending 并静默置 up。
 */
export function processMaintenanceChange({
  db,
  monitor,
  nextStatus,
  nowMs,
}: {
  db: PlatformDatabase;
  monitor: MonitorLike;
  nextStatus: string;
  nowMs: number;
}) {
  if (nextStatus === 'up') {
    clearPendingDown(db, monitor.id);
    if (String(monitor.last_notified_status || '') !== 'up') {
      writeNotifyState(db, monitor.id, {
        lastNotifiedStatus: 'up',
        lastNotifiedAt: new Date(nowMs).toISOString(),
        lastNotifyResult: 'none',
        lastNotifyDetail: '维护中恢复，未发送通知',
      });
    } else {
      writeNotifyState(db, monitor.id, {
        lastNotifyResult: 'none',
        lastNotifyDetail: '维护中恢复，未发送通知',
      });
    }
    return { result: 'none', detail: '维护中恢复，未发送通知' };
  }
  if (nextStatus === 'down') {
    // 只要此前未成功通知离线就记待补发（覆盖维护前处于冷却/首次失败的情况）；
    // 已通知离线时不再重复，避免维护结束后重复提醒。
    if (String(monitor.last_notified_status || '') !== 'down') {
      writePendingDown(db, monitor.id, nowMs);
    }
    writeNotifyState(db, monitor.id, {
      lastNotifyResult: 'skipped',
      lastNotifyDetail: '维护中，未发送通知',
    });
    return { result: 'skipped', detail: '维护中，未发送通知' };
  }
  return { result: 'none', detail: '' };
}

/** 维护结束（自然/提前/删除后对账）：仅当 pending 且仍离线时补发一次。 */
export function processMaintenanceEnding({
  db,
  notify,
  monitor,
  nowMs,
}: {
  db: PlatformDatabase;
  notify: DispatchSeamInput;
  monitor: MonitorLike | null | undefined;
  nowMs: number;
}) {
  if (!monitor) return { result: 'none', detail: '' };
  clearPendingDown(db, monitor.id);
  if (String(monitor.status) !== 'down') return { result: 'none', detail: '' };
  return sendMaintenanceEndedNotification({ db, notify, monitor, nowMs });
}

/**
 * 每个调度 tick 的补发对账：读取所有 pending 监控，若已不在任何维护窗口内，
 * 按当前状态补发一次。窗口结束但监控未到期探测时也能在本轮处理。
 */
export function reconcileMaintenanceEndings({
  db,
  notify,
  nowMs,
}: {
  db: PlatformDatabase;
  notify: DispatchSeamInput;
  nowMs: number;
}): number {
  const ids = listPendingDownIds(db);
  if (ids.length === 0) return 0;
  const coverageWindows = loadActiveMaintenanceWindows(db, nowMs);
  let dispatched = 0;
  for (const id of ids) {
    const monitor = db.prepare('SELECT * FROM service_monitors WHERE id = ?').get(id) as
      MonitorLike | undefined;
    if (!monitor) {
      clearPendingDown(db, id);
      continue;
    }
    const covered = activeWindowFor(monitor, coverageWindows, nowMs);
    if (covered) continue;
    try {
      const result = processMaintenanceEnding({ db, notify, monitor, nowMs });
      if (result.result === 'success') dispatched += 1;
    } catch {
      /* 单个监控补发失败不影响其他监控 */
    }
  }
  return dispatched;
}
