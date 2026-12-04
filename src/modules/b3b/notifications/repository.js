/* B3b notifications 3.0 repository：参数化 SQL（注入 3.0 baseline db）。 */
import { nowIso, parseEvents } from './channels.js';

function getRow(db, id) {
  return db.prepare('SELECT * FROM notification_channels WHERE id = ?').get(Number(id)) || null;
}

function listRows(db) {
  return db.prepare('SELECT * FROM notification_channels ORDER BY id ASC').all();
}

function countChannels(db) {
  return Number(db.prepare('SELECT COUNT(*) AS n FROM notification_channels').get().n);
}

function findByName(db, name, excludeId) {
  return (
    db
      .prepare('SELECT * FROM notification_channels WHERE name = ? AND id <> ?')
      .get(String(name), Number(excludeId) || -1) || null
  );
}

function insertChannel(db, clock, row) {
  const now = nowIso(clock);
  const result = db
    .prepare(
      `INSERT INTO notification_channels
        (name, type, enabled, events, config_encrypted, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      String(row.name),
      String(row.type),
      row.enabled ? 1 : 0,
      JSON.stringify(row.events || []),
      String(row.configCipher || ''),
      now,
      now,
    );
  return Number(result.lastInsertRowid);
}

function updateChannelRow(db, clock, id, row) {
  db.prepare(
    `UPDATE notification_channels
        SET name = ?, type = ?, enabled = ?, events = ?, config_encrypted = ?, updated_at = ?
      WHERE id = ?`,
  ).run(
    String(row.name),
    String(row.type),
    row.enabled ? 1 : 0,
    JSON.stringify(row.events || []),
    String(row.configCipher || ''),
    nowIso(clock),
    Number(id),
  );
  return getRow(db, id);
}

function setEnabled(db, clock, id, enabled) {
  db.prepare('UPDATE notification_channels SET enabled = ?, updated_at = ? WHERE id = ?').run(
    enabled ? 1 : 0,
    nowIso(clock),
    Number(id),
  );
  return getRow(db, id);
}

function deleteRow(db, id) {
  return db.prepare('DELETE FROM notification_channels WHERE id = ?').run(Number(id));
}

function touchLastTestAt(db, clock, id) {
  db.prepare('UPDATE notification_channels SET last_test_at = ? WHERE id = ?').run(
    nowIso(clock),
    Number(id),
  );
}

function insertDelivery(db, clock, row) {
  const info = db
    .prepare(
      `INSERT INTO notification_deliveries
        (created_at, event_type, object_name, channel_id, channel_name,
         result, reason, attempts, duration_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      nowIso(clock),
      String(row.eventType || 'test'),
      String(row.objectName || '').slice(0, 200),
      row.channelId === null || row.channelId === undefined ? null : Number(row.channelId),
      String(row.channelName || '').slice(0, 100),
      String(row.result || 'failed'),
      String(row.reason || '').slice(0, 200),
      Number(row.attempts) || 0,
      Number(row.durationMs) || 0,
    );
  return Number(info.lastInsertRowid);
}

function pruneDeliveries(db, { cutoff, keep = 200 }) {
  db.prepare('DELETE FROM notification_deliveries WHERE created_at < ?').run(String(cutoff));
  db.prepare(
    `DELETE FROM notification_deliveries
      WHERE id NOT IN (SELECT id FROM notification_deliveries ORDER BY id DESC LIMIT ?)`,
  ).run(Number(keep));
}

function countDeliveries(db, cutoff) {
  return Number(
    db
      .prepare('SELECT COUNT(*) AS n FROM notification_deliveries WHERE created_at >= ?')
      .get(String(cutoff)).n,
  );
}

function listDeliveryRows(db, cutoff, limit, offset) {
  return db
    .prepare(
      `SELECT * FROM notification_deliveries
        WHERE created_at >= ?
        ORDER BY id DESC LIMIT ? OFFSET ?`,
    )
    .all(String(cutoff), Number(limit), Number(offset));
}

export function createNotificationRepository(db, clock = Date.now) {
  const bind =
    (fn) =>
    (...args) =>
      fn(db, clock, ...args);
  return {
    listRows: () => listRows(db),
    getRow: (id) => getRow(db, id),
    countChannels: () => countChannels(db),
    findByName: (name, excludeId) => findByName(db, name, excludeId),
    insertChannel: bind(insertChannel),
    updateChannelRow: bind(updateChannelRow),
    setEnabled: bind(setEnabled),
    deleteRow: (id) => deleteRow(db, id),
    touchLastTestAt: (id) => touchLastTestAt(db, clock, id),
    insertDelivery: bind(insertDelivery),
    pruneDeliveries: (options) => pruneDeliveries(db, options),
    countDeliveries: (cutoff) => countDeliveries(db, cutoff),
    listDeliveryRows: (cutoff, limit, offset) => listDeliveryRows(db, cutoff, limit, offset),
    deliveryEventCount: (events) => parseEvents(JSON.stringify(events || [])).length,
  };
}
