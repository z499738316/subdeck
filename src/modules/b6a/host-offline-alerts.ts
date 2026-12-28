/*
 * B6a 主机离线/恢复通知（4.5.0）。
 *
 * - 曾有成功上报的主机超过 5 分钟未上报发一次「主机离线」；同一次离线只发一次；
 * - 恢复上报后发一次「主机恢复」；被 10 分钟抖动抑制的离线不发恢复；
 * - 距上次离线通知不足 10 分钟再次离线视为抖动：不发离线、不发对应恢复；
 * - 从未上报（last_seen_ms=0）不告警；删除主机后不再处理；
 * - 状态持久化在 hosts 列（不受 90 天事件状态清理影响）；投递全部失败按 30 分钟
 *   退避重试，不随 30 秒 tick 重发；无订阅渠道时不写尝试、不写失败记录；
 * - 正文只含名称、分组、状态、最后上报、判定窗口与本地时间。
 */
import { formatLocalTime } from './monitor-notify.js';
import { dispatchWithCap } from './host-alert-dispatch.js';
import { alertGroupOf, alertNameOf } from './host-alert-format.js';
import type { DispatchContext, DispatchFn } from './host-alert-dispatch.js';
import type { LogSink, NotifyPayload } from './monitor-notify.js';
import type { PlatformDatabase, SqlRow } from '../../types/db.js';
import { clearTriggerBeat, publishTriggerEvent } from '../ai-workbench/triggers/event-publisher.js';

export const HOST_OFFLINE_WINDOW_MS = 5 * 60 * 1000;
export const HOST_OFFLINE_JITTER_MS = 10 * 60 * 1000;
export const HOST_OFFLINE_RETRY_MS = 30 * 60 * 1000;

/** catch 变量（unknown）的异常对象边界视图：只读取既有 name。 */
function errLike(err: unknown) {
  return err as { name?: unknown } | null | undefined;
}

export interface OfflineHostRow extends SqlRow {
  id: number;
  name: string;
  group_name: string;
  last_seen_ms: number;
  offline_notified: number;
  offline_suppressed: number;
  offline_notice_at_ms: number;
  offline_attempt_at_ms: number;
}

export interface OfflineFlags {
  notified?: number;
  suppressed?: number;
  noticeAt?: number;
  attemptAt?: number;
}

export interface OfflineTickContext extends DispatchContext {
  db: PlatformDatabase;
  dispatch: DispatchFn;
  log?: LogSink | null;
}

// 字段键 ↔ 列名（顺序即既有 UPDATE 的赋值顺序）。
const FLAG_COLUMNS: ReadonlyArray<readonly [keyof OfflineFlags, string]> = [
  ['notified', 'offline_notified'],
  ['suppressed', 'offline_suppressed'],
  ['noticeAt', 'offline_notice_at_ms'],
  ['attemptAt', 'offline_attempt_at_ms'],
];

function updateOfflineFlags(db: PlatformDatabase, hostId: unknown, fields: OfflineFlags): void {
  const assignments = [];
  const values = [];
  for (const [key, column] of FLAG_COLUMNS) {
    if (fields[key] === undefined) continue;
    assignments.push(`${column} = ?`);
    values.push(fields[key]);
  }
  if (!assignments.length) return;
  db.prepare(`UPDATE hosts SET ${assignments.join(', ')} WHERE id = ?`).run(
    ...values,
    Number(hostId),
  );
}

function offlinePayload(host: OfflineHostRow, nowMs: number): NotifyPayload {
  const name = alertNameOf(host.name, `主机 ${host.id}`);
  return {
    eventType: 'host_offline',
    eventKey: `host-offline:${Number(host.id)}`,
    objectName: name,
    title: `主机离线：${name}`,
    message: [
      `主机：${name}`,
      `分组：${alertGroupOf(host.group_name)}`,
      '状态：离线',
      `最后上报：${formatLocalTime(Number(host.last_seen_ms) || nowMs)}`,
      `判定窗口：${HOST_OFFLINE_WINDOW_MS / 60_000} 分钟无上报`,
      `时间：${formatLocalTime(nowMs)}`,
    ].join('\n'),
    minIntervalMinutes: 0,
  };
}

function recoveredPayload(host: OfflineHostRow, nowMs: number): NotifyPayload {
  const name = alertNameOf(host.name, `主机 ${host.id}`);
  return {
    eventType: 'host_recovered',
    eventKey: `host-offline:${Number(host.id)}`,
    objectName: name,
    title: `主机恢复：${name}`,
    message: [
      `主机：${name}`,
      `分组：${alertGroupOf(host.group_name)}`,
      '状态：恢复',
      `最后上报：${formatLocalTime(Number(host.last_seen_ms) || nowMs)}`,
      `时间：${formatLocalTime(nowMs)}`,
    ].join('\n'),
    minIntervalMinutes: 0,
  };
}

function notifyOffline(ctx: OfflineTickContext, host: OfflineHostRow, nowMs: number): void {
  // M-5 终审返工：触发器事件只在一次离线的首次判定发布（attemptAt 未写过 = 首次）；
  // 通知投递失败的重试（30 分钟退避）不再重复发布——否则持续离线每 30 分钟再触发一次。
  if (!Number(host.offline_attempt_at_ms)) {
    publishTriggerEvent({
      eventKey: 'host_offline',
      objectKey: `host:${Number(host.id)}`,
      objectName: alertNameOf(host.name, `主机 ${host.id}`),
      fields: { hostId: Number(host.id), group: alertGroupOf(host.group_name) },
    });
  }
  const payload = offlinePayload(host, nowMs);
  payload.onSettled = (outcome) => {
    try {
      if (outcome?.delivered) {
        // 成功投递后清空重试退避：恢复通知可立即尝试，不需要等 30 分钟。
        updateOfflineFlags(ctx.db, host.id, { notified: 1, noticeAt: nowMs, attemptAt: 0 });
      }
    } catch (err) {
      ctx.log?.warn?.('主机离线通知状态写入失败', {
        id: Number(host.id),
        name: errLike(err)?.name,
      });
    }
  };
  if (!dispatchWithCap(ctx, payload)) return;
  updateOfflineFlags(ctx.db, host.id, { attemptAt: nowMs });
}

function notifyRecovered(ctx: OfflineTickContext, host: OfflineHostRow, nowMs: number): void {
  // AC-09-1（批次 3）：主机恢复路径清除 host_offline 节拍——恢复后短期内再次离线
  // 不被去重窗口误吞（漏报防护；离线首判发布不在此分支）。
  clearTriggerBeat('host_offline', `host:${Number(host.id)}`);
  const payload = recoveredPayload(host, nowMs);
  payload.onSettled = (outcome) => {
    try {
      if (outcome?.delivered) {
        updateOfflineFlags(ctx.db, host.id, { notified: 0, suppressed: 0, attemptAt: 0 });
      }
    } catch (err) {
      ctx.log?.warn?.('主机恢复通知状态写入失败', {
        id: Number(host.id),
        name: errLike(err)?.name,
      });
    }
  };
  if (!dispatchWithCap(ctx, payload)) return;
  updateOfflineFlags(ctx.db, host.id, { attemptAt: nowMs });
}

/** 单台主机的离线/恢复状态机；由 runHostAlertCycle 逐台调用。 */
export function runOfflineTick(ctx: OfflineTickContext, host: OfflineHostRow, nowMs: number): void {
  const lastSeen = Number(host.last_seen_ms) || 0;
  if (!lastSeen) return;
  if (nowMs - lastSeen > HOST_OFFLINE_WINDOW_MS) {
    if (Number(host.offline_notified) === 1 || Number(host.offline_suppressed) === 1) return;
    const noticeAt = Number(host.offline_notice_at_ms) || 0;
    if (noticeAt && nowMs - noticeAt < HOST_OFFLINE_JITTER_MS) {
      updateOfflineFlags(ctx.db, host.id, { suppressed: 1 });
      ctx.log?.info?.('主机离线抖动，跳过通知', { id: Number(host.id) });
      return;
    }
    const attemptAt = Number(host.offline_attempt_at_ms) || 0;
    if (attemptAt && nowMs - attemptAt < HOST_OFFLINE_RETRY_MS) return;
    notifyOffline(ctx, host, nowMs);
    return;
  }
  if (Number(host.offline_suppressed) === 1) {
    updateOfflineFlags(ctx.db, host.id, { suppressed: 0 });
  }
  if (Number(host.offline_notified) !== 1) return;
  const attemptAt = Number(host.offline_attempt_at_ms) || 0;
  if (attemptAt && nowMs - attemptAt < HOST_OFFLINE_RETRY_MS) return;
  notifyRecovered(ctx, host, nowMs);
}
