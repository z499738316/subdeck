/*
 * B6a 维护窗口通知抑制与补发（4.10.0，R-15；B 批 2/3 M7）。
 *
 * - 维护期内照常探测/写心跳/计可用率，只抑制 service_down / service_recovered /
 *   service_cert_expiring；主机、资源、聚合等其他事件不受影响（本模块只管服务域）。
 * - 维护期内进入离线：只记 pending_down，不写“已通知 down”；
 * - 维护期内恢复：清 pending，并把最后已通知状态静默置为 up（结束后不补发恢复）；
 * - 维护结束仍离线且 pending：补发一次离线并注明“维护窗口已结束，服务仍离线”；
 * - pending 仅在至少一个匹配渠道实际送达且无失败渠道后清除；全部失败/无渠道保留
 *   pending 并按 ≥60 秒冷却重试；部分成功只重试失败渠道（skipChannelIds 记录已送达）；
 * - 已尝试过补发的 pending 进入新维护周期再次 down 时重置 delivered/attemptAt，
 *   同一窗口内重复 down 保持原状态不重置冷却；
 * - 同一 pending 投递完成前并发/下一 tick 不重复派发（进程内 in-flight 锁 + 持久化状态）；
 * - 状态全部持久化在 monitor_maintenance_notify_state + service_monitors，重启幂等。
 */
import { activeWindowFor } from '../monitor-services/maintenance.js';
import { createDispatchSeam, serviceNotificationPayload } from './monitor-notify.js';
import type { NotifyOutcome, NotifyPayload } from './monitor-notify.js';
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

interface PendingStateRow extends SqlRow {
  updated_at: string;
}

interface PendingNotifyState {
  attemptAt: string;
  delivered: number[];
}

export const MAINTENANCE_RETRY_COOLDOWN_MS = 60_000;
const NO_CHANNEL_DETAIL = '没有启用且订阅服务通知的渠道';
const FAIL_DETAIL = '通知渠道投递失败，将重试';

// 字段键 ↔ 列名（顺序即既有 UPDATE 的赋值顺序）。
const NOTIFY_STATE_COLUMNS: ReadonlyArray<readonly [keyof NotifyStateFields, string]> = [
  ['lastNotifiedStatus', 'last_notified_status'],
  ['lastNotifiedAt', 'last_notified_at'],
  ['lastNotifyResult', 'last_notify_result'],
  ['lastNotifyDetail', 'last_notify_detail'],
];

const INFLIGHT = new WeakMap<PlatformDatabase, Set<number>>();

function inflightOf(db: PlatformDatabase): Set<number> {
  let set = INFLIGHT.get(db);
  if (!set) {
    set = new Set<number>();
    INFLIGHT.set(db, set);
  }
  return set;
}

function isInflight(db: PlatformDatabase, monitorId: unknown): boolean {
  return inflightOf(db).has(Number(monitorId));
}

function markInflight(db: PlatformDatabase, monitorId: unknown): void {
  inflightOf(db).add(Number(monitorId));
}

function releaseInflight(db: PlatformDatabase, monitorId: unknown): void {
  inflightOf(db).delete(Number(monitorId));
}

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

function initialPendingJson(): string {
  return JSON.stringify({ attemptAt: '', delivered: [] });
}

function parsePendingState(raw: unknown): PendingNotifyState {
  const text = String(raw ?? '');
  if (text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text) as { attemptAt?: unknown; delivered?: unknown };
      return {
        attemptAt: typeof parsed.attemptAt === 'string' ? parsed.attemptAt : '',
        delivered: Array.isArray(parsed.delivered)
          ? parsed.delivered.map(Number).filter((id) => Number.isInteger(id))
          : [],
      };
    } catch {
      return { attemptAt: '', delivered: [] };
    }
  }
  return { attemptAt: text, delivered: [] };
}

function readPendingState(db: PlatformDatabase, monitorId: unknown): PendingNotifyState | null {
  const row = db
    .prepare(
      'SELECT updated_at FROM monitor_maintenance_notify_state WHERE monitor_id = ? AND pending_down = 1',
    )
    .get(Number(monitorId)) as PendingStateRow | undefined;
  return row ? parsePendingState(row.updated_at) : null;
}

function writePendingState(
  db: PlatformDatabase,
  monitorId: unknown,
  state: PendingNotifyState,
): void {
  db.prepare(
    `INSERT INTO monitor_maintenance_notify_state (monitor_id, pending_down, updated_at)
     VALUES (?, 1, ?)
     ON CONFLICT(monitor_id) DO UPDATE SET
       pending_down = 1, updated_at = excluded.updated_at`,
  ).run(Number(monitorId), JSON.stringify(state));
}

export function writePendingDown(db: PlatformDatabase, monitorId: unknown, nowMs: number): void {
  void nowMs;
  const id = Number(monitorId);
  const existing = db
    .prepare(
      'SELECT updated_at FROM monitor_maintenance_notify_state WHERE monitor_id = ? AND pending_down = 1',
    )
    .get(id) as PendingStateRow | undefined;
  if (!existing) {
    db.prepare(
      `INSERT INTO monitor_maintenance_notify_state (monitor_id, pending_down, updated_at)
       VALUES (?, 1, ?)
       ON CONFLICT(monitor_id) DO UPDATE SET
         pending_down = 1, updated_at = excluded.updated_at`,
    ).run(id, initialPendingJson());
    return;
  }
  const state = parsePendingState(existing.updated_at);
  if (!state.attemptAt && state.delivered.length === 0) {
    // 同一维护窗口内重复 down：保持原待补发状态（不重复记录、不重置冷却）。
    return;
  }
  // 上一维护周期已尝试过结束补发（失败/部分成功）：新维护周期重新开始，
  // 重置已送达渠道与尝试时间，避免新周期漏发或受旧冷却影响。
  db.prepare(
    `UPDATE monitor_maintenance_notify_state
       SET pending_down = 1, updated_at = ?
     WHERE monitor_id = ?`,
  ).run(initialPendingJson(), id);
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

function pendingAttemptState(
  db: PlatformDatabase,
  monitorId: unknown,
  nowMs: number,
): {
  attemptAt: string;
  delivered: number[];
} {
  const pending = readPendingState(db, monitorId) || { attemptAt: '', delivered: [] };
  writePendingState(db, monitorId, {
    attemptAt: new Date(nowMs).toISOString(),
    delivered: pending.delivered,
  });
  return pending;
}

function finishEndingSuccess(db: PlatformDatabase, monitor: MonitorLike, nowMs: number): void {
  clearPendingDown(db, monitor.id);
  writeNotifyState(db, monitor.id, {
    lastNotifiedStatus: 'down',
    lastNotifiedAt: new Date(nowMs).toISOString(),
    lastNotifyResult: 'success',
    lastNotifyDetail: '已投递通知渠道',
  });
}

function finishEndingFailure(
  db: PlatformDatabase,
  monitor: MonitorLike,
  nowMs: number,
  delivered: number[],
): void {
  writePendingState(db, monitor.id, {
    attemptAt: new Date(nowMs).toISOString(),
    delivered: [...new Set(delivered.map(Number))].filter((id) => Number.isInteger(id)),
  });
  writeNotifyState(db, monitor.id, {
    lastNotifyResult: 'failed',
    lastNotifyDetail: FAIL_DETAIL,
  });
}

function endingOutcomeResult(
  db: PlatformDatabase,
  monitor: MonitorLike,
  nowMs: number,
  priorDelivered: number[],
  outcome: NotifyOutcome | null | undefined,
): { result: string; detail: string } {
  const fresh = Array.isArray(outcome?.deliveredChannelIds)
    ? outcome.deliveredChannelIds.map(Number).filter((id) => Number.isInteger(id))
    : [];
  const delivered = [...new Set([...priorDelivered, ...fresh])];
  const failedCount = Number(outcome?.failedCount) || 0;
  const anyDelivered = Boolean(outcome?.delivered) || delivered.length > 0;
  if (anyDelivered && failedCount === 0) {
    finishEndingSuccess(db, monitor, nowMs);
    return { result: 'success', detail: '已投递通知渠道' };
  }
  finishEndingFailure(db, monitor, nowMs, delivered);
  return { result: 'failed', detail: FAIL_DETAIL };
}

interface EndingHandled {
  result: string;
  detail: string;
}

function skipEnding(db: PlatformDatabase, monitor: MonitorLike, detail: string): EndingHandled {
  writeNotifyState(db, monitor.id, { lastNotifyResult: 'skipped', lastNotifyDetail: detail });
  return { result: 'skipped', detail };
}

function finishEndingDispatch({
  db,
  monitor,
  nowMs,
  priorDelivered,
  result,
  handled,
}: {
  db: PlatformDatabase;
  monitor: MonitorLike;
  nowMs: number;
  priorDelivered: number[];
  result: { queued?: unknown; matched?: unknown; closing?: unknown } | null | undefined;
  handled: EndingHandled | null;
}): EndingHandled {
  if (handled) return handled;
  const queued = Number(result?.queued) || 0;
  const matched = Number(result?.matched) || 0;
  if (queued > 0) return { result: 'success', detail: '已提交通知渠道' };
  if (matched > 0) return { result: 'failed', detail: FAIL_DETAIL };
  releaseInflight(db, monitor.id);
  if (result?.closing) {
    finishEndingFailure(db, monitor, nowMs, priorDelivered);
    return { result: 'failed', detail: FAIL_DETAIL };
  }
  if (priorDelivered.length > 0) {
    finishEndingSuccess(db, monitor, nowMs);
    return { result: 'success', detail: '已投递通知渠道' };
  }
  return skipEnding(db, monitor, NO_CHANNEL_DETAIL);
}

function dispatchEnding({
  db,
  notify,
  monitor,
  nowMs,
}: {
  db: PlatformDatabase;
  notify: DispatchSeamInput;
  monitor: MonitorLike;
  nowMs: number;
}): EndingHandled {
  const prior = pendingAttemptState(db, monitor.id, nowMs);
  if (!monitor.enabled || !monitor.notify_enabled) {
    return skipEnding(db, monitor, '监控项通知已关闭');
  }
  const dispatch = createDispatchSeam(notify);
  if (!dispatch) return skipEnding(db, monitor, NO_CHANNEL_DETAIL);
  markInflight(db, monitor.id);
  const state: { handled: EndingHandled | null } = { handled: null };
  const payload: NotifyPayload = serviceNotificationPayload({
    monitor,
    targetStatus: 'down',
    result: { errorType: monitor.last_error_type || '', responseMs: monitor.last_response_ms },
    nowMs,
    maintenanceEnded: true,
    skipChannelIds: prior.delivered,
  });
  payload.onSettled = (outcome: NotifyOutcome) => {
    releaseInflight(db, monitor.id);
    try {
      state.handled = endingOutcomeResult(db, monitor, nowMs, prior.delivered, outcome);
    } catch {
      state.handled = { result: 'failed', detail: FAIL_DETAIL };
    }
  };
  let result;
  try {
    result = dispatch(payload);
  } catch {
    if (!state.handled) {
      releaseInflight(db, monitor.id);
      finishEndingFailure(db, monitor, nowMs, prior.delivered);
    }
    return state.handled || { result: 'failed', detail: FAIL_DETAIL };
  }
  return finishEndingDispatch({
    db,
    monitor,
    nowMs,
    priorDelivered: prior.delivered,
    result,
    handled: state.handled,
  });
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
}): { result: string; detail: string } {
  if (!monitor || !hasPendingDown(db, monitor.id)) return { result: 'none', detail: '' };
  if (isInflight(db, monitor.id)) return { result: 'none', detail: '维护结束通知投递中' };
  if (String(monitor.status) !== 'down') {
    clearPendingDown(db, monitor.id);
    if (String(monitor.status) === 'up') {
      writeNotifyState(db, monitor.id, {
        lastNotifiedStatus: 'up',
        lastNotifiedAt: new Date(nowMs).toISOString(),
        lastNotifyResult: 'none',
        lastNotifyDetail: '维护结束前已恢复，未发送通知',
      });
    }
    return { result: 'none', detail: '' };
  }
  if (String(monitor.last_notified_status || '') === 'down') {
    clearPendingDown(db, monitor.id);
    return { result: 'none', detail: '' };
  }
  const pending = readPendingState(db, monitor.id);
  const lastAttempt = Date.parse(pending?.attemptAt || '');
  if (Number.isFinite(lastAttempt) && nowMs - lastAttempt < MAINTENANCE_RETRY_COOLDOWN_MS) {
    return { result: 'none', detail: '等待重试冷却' };
  }
  return dispatchEnding({ db, notify, monitor, nowMs });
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
