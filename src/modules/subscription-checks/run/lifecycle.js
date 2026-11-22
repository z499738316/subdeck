import { db } from '../../../db.js';
import {
  cancelPendingNotifications,
  clearNotificationEventState,
  renameNotificationEventState,
} from '../../../notifications.js';

export function purgeSubscriptionCheckData(name) {
  const key = String(name || '').trim();
  if (!key) return;
  db.prepare('DELETE FROM subscription_checks WHERE subscription_name = ?').run(key);
  clearNotificationEventState('subscription_threshold', key);
  cancelPendingNotifications('subscription_threshold', key);
}

export function renameSubscriptionCheckData(oldName, newName) {
  const from = String(oldName || '').trim();
  const to = String(newName || '').trim();
  if (!from || !to || from === to) return;
  db.prepare(
    'UPDATE subscription_checks SET subscription_name = ? WHERE subscription_name = ?',
  ).run(to, from);
  renameNotificationEventState('subscription_threshold', from, to, to);
}
