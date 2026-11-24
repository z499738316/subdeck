// 通知发送记录与事件级限频（S6-6b-1 自 src/notifications.js 搬入）。
import { db } from '../../../db.js';
import { clearNotificationEventState } from '../event-state.js';
import { clampText, nowIso } from './channel-utils.js';
import { DELIVERY_RETENTION_DAYS, EVENT_LABELS } from './constants.js';
import { cancelQueuedDeliveries } from './shared-deps.js';

export function recordDelivery({
  eventType,
  objectName,
  channelId = null,
  channelName = '',
  result,
  reason = '',
  attempts = 0,
  durationMs = 0,
}) {
  const info = db
    .prepare(
      `INSERT INTO notification_deliveries
        (created_at, event_type, object_name, channel_id, channel_name,
         result, reason, attempts, duration_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      nowIso(),
      String(eventType || ''),
      clampText(objectName, 200),
      channelId === null || channelId === undefined ? null : Number(channelId),
      clampText(channelName, 100),
      String(result || 'failed'),
      clampText(reason, 200),
      Number(attempts) || 0,
      Number(durationMs) || 0,
    );
  pruneDeliveries();
  return Number(info.lastInsertRowid);
}

function pruneDeliveries() {
  const cutoff = new Date(Date.now() - DELIVERY_RETENTION_DAYS * 86400_000).toISOString();
  db.prepare('DELETE FROM notification_deliveries WHERE created_at < ?').run(cutoff);
  // 保留最近 200 条，页面只展示 100 条/30 天。
  db.prepare(
    `DELETE FROM notification_deliveries
      WHERE id NOT IN (SELECT id FROM notification_deliveries ORDER BY id DESC LIMIT 200)`,
  ).run();
}

export function listDeliveries({ limit = 100 } = {}) {
  const max = Math.min(Math.max(Number(limit) || 100, 1), 100);
  const cutoff = new Date(Date.now() - DELIVERY_RETENTION_DAYS * 86400_000).toISOString();
  const rows = db
    .prepare(
      `SELECT * FROM notification_deliveries
        WHERE created_at >= ?
        ORDER BY id DESC LIMIT ?`,
    )
    .all(cutoff, max);
  const { count } = db
    .prepare('SELECT COUNT(*) AS count FROM notification_deliveries WHERE created_at >= ?')
    .get(cutoff);
  return {
    items: rows.map((row) => ({
      id: Number(row.id),
      createdAt: row.created_at,
      eventType: row.event_type,
      eventLabel: EVENT_LABELS[row.event_type] || row.event_type,
      objectName: row.object_name,
      channelId: row.channel_id === null ? null : Number(row.channel_id),
      channelName: row.channel_name,
      result: row.result,
      reason: row.reason,
      attempts: Number(row.attempts),
      durationMs: Number(row.duration_ms),
    })),
    total: Number(count),
    days: DELIVERY_RETENTION_DAYS,
  };
}

export function readEventState(eventType, eventKey) {
  return (
    db
      .prepare('SELECT * FROM notification_event_state WHERE event_type = ? AND event_key = ?')
      .get(eventType, eventKey) || null
  );
}

/** 删除订阅时清理尚未发送的提醒任务（已入队但还没轮到的）。 */
export function cancelPendingNotifications(eventType, objectName) {
  cancelQueuedDeliveries(eventType, objectName);
}

export function renameNotificationEventState(eventType, oldKey, newKey, objectName) {
  if (!oldKey || !newKey || oldKey === newKey) return;
  const row = readEventState(eventType, oldKey);
  if (!row) return;
  clearNotificationEventState(eventType, newKey);
  db.prepare(
    'UPDATE notification_event_state SET event_key = ?, object_name = ? WHERE event_type = ? AND event_key = ?',
  ).run(newKey, clampText(objectName, 200), String(eventType), String(oldKey));
}
