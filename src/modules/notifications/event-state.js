import { db } from '../../db.js';

/*
 * 通知事件去重状态清理。
 *
 * dispatchEvent 用 event_type + event_key 记录 24 小时事件级去重；
 * MCP 工具变更事件的 key 带 diff 摘要后缀，因此额外提供按前缀清理。
 */

export function clearNotificationEventState(eventType, eventKey) {
  db.prepare('DELETE FROM notification_event_state WHERE event_type = ? AND event_key = ?').run(
    String(eventType),
    String(eventKey),
  );
}

export function clearNotificationEventStatePrefix(eventType, prefix) {
  const value = String(prefix || '');
  if (!value) return;
  const escaped = value.replace(/[\\%_]/g, (char) => `\\${char}`);
  db.prepare(
    "DELETE FROM notification_event_state WHERE event_type = ? AND event_key LIKE ? ESCAPE '\\'",
  ).run(String(eventType), `${escaped}%`);
}
