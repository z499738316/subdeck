/* B3b notifications 3.0 repository：参数化 SQL（注入 3.0 baseline db）。 */
import type { PlatformDatabase, SqlRow } from '../../../types/db.js';
import { nowIso, parseEvents } from './channels.js';
import type { ChannelRow, Clock } from './channels.js';

export interface ChannelWrite {
  name: unknown;
  type: unknown;
  enabled: unknown;
  events?: unknown;
  configCipher?: unknown;
}

export interface DeliveryInsert {
  eventType?: unknown;
  objectName?: unknown;
  channelId?: unknown;
  channelName?: unknown;
  result?: unknown;
  reason?: unknown;
  attempts?: unknown;
  durationMs?: unknown;
}

export interface PruneOptions {
  cutoff: unknown;
  keep?: unknown;
}

export interface DeliveryRow extends SqlRow {
  id: number;
  created_at: string;
  event_type: string;
  object_name: string;
  channel_id: number | null;
  channel_name: string;
  result: string;
  reason: string;
  attempts: number;
  duration_ms: number;
}

export interface NotificationRepository {
  listRows(): ChannelRow[];
  getRow(id: unknown): ChannelRow | null;
  countChannels(): number;
  findByName(name: unknown, excludeId?: unknown): ChannelRow | null;
  insertChannel(row: ChannelWrite): number;
  updateChannelRow(id: unknown, row: ChannelWrite): ChannelRow | null;
  setEnabled(id: unknown, enabled: unknown): ChannelRow | null;
  deleteRow(id: unknown): unknown;
  touchLastTestAt(id: unknown): void;
  insertDelivery(row: DeliveryInsert): number;
  pruneDeliveries(options: PruneOptions): void;
  countDeliveries(cutoff: unknown): number;
  listDeliveryRows(cutoff: unknown, limit: number, offset: number): DeliveryRow[];
  deliveryEventCount(events: unknown): number;
}

function getRow(db: PlatformDatabase, id: unknown): ChannelRow | null {
  return (
    (db
      .prepare('SELECT * FROM notification_channels WHERE id = ?')
      .get(Number(id)) as ChannelRow) || null
  );
}

function listRows(db: PlatformDatabase): ChannelRow[] {
  return db.prepare('SELECT * FROM notification_channels ORDER BY id ASC').all() as ChannelRow[];
}

function countChannels(db: PlatformDatabase): number {
  return Number(db.prepare('SELECT COUNT(*) AS n FROM notification_channels').get()?.n);
}

function findByName(db: PlatformDatabase, name: unknown, excludeId: unknown): ChannelRow | null {
  return (
    (db
      .prepare('SELECT * FROM notification_channels WHERE name = ? AND id <> ?')
      .get(String(name), Number(excludeId) || -1) as ChannelRow) || null
  );
}

function insertChannel(db: PlatformDatabase, clock: Clock, row: ChannelWrite): number {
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

function updateChannelRow(
  db: PlatformDatabase,
  clock: Clock,
  id: unknown,
  row: ChannelWrite,
): ChannelRow | null {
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

function setEnabled(
  db: PlatformDatabase,
  clock: Clock,
  id: unknown,
  enabled: unknown,
): ChannelRow | null {
  db.prepare('UPDATE notification_channels SET enabled = ?, updated_at = ? WHERE id = ?').run(
    enabled ? 1 : 0,
    nowIso(clock),
    Number(id),
  );
  return getRow(db, id);
}

function deleteRow(db: PlatformDatabase, id: unknown) {
  return db.prepare('DELETE FROM notification_channels WHERE id = ?').run(Number(id));
}

function touchLastTestAt(db: PlatformDatabase, clock: Clock, id: unknown): void {
  db.prepare('UPDATE notification_channels SET last_test_at = ? WHERE id = ?').run(
    nowIso(clock),
    Number(id),
  );
}

function insertDelivery(db: PlatformDatabase, clock: Clock, row: DeliveryInsert): number {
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

function pruneDeliveries(db: PlatformDatabase, { cutoff, keep = 200 }: PruneOptions): void {
  db.prepare('DELETE FROM notification_deliveries WHERE created_at < ?').run(String(cutoff));
  db.prepare(
    `DELETE FROM notification_deliveries
      WHERE id NOT IN (SELECT id FROM notification_deliveries ORDER BY id DESC LIMIT ?)`,
  ).run(Number(keep));
}

function countDeliveries(db: PlatformDatabase, cutoff: unknown): number {
  return Number(
    db
      .prepare('SELECT COUNT(*) AS n FROM notification_deliveries WHERE created_at >= ?')
      .get(String(cutoff))?.n,
  );
}

function listDeliveryRows(
  db: PlatformDatabase,
  cutoff: unknown,
  limit: number,
  offset: number,
): DeliveryRow[] {
  return db
    .prepare(
      `SELECT * FROM notification_deliveries
        WHERE created_at >= ?
        ORDER BY id DESC LIMIT ? OFFSET ?`,
    )
    .all(String(cutoff), Number(limit), Number(offset)) as DeliveryRow[];
}

export function createNotificationRepository(
  db: PlatformDatabase,
  clock: Clock = Date.now,
): NotificationRepository {
  const bind =
    <A extends unknown[], R>(fn: (db: PlatformDatabase, clock: Clock, ...args: A) => R) =>
    (...args: A): R =>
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

/**
 * 一次性启动整理（幂等）：
 * - 删除所有非 webhook/email 的旧渠道行；
 * - 删除关联/孤儿/旧格式去重状态（仅保留 ch<现存受支持渠道 id>|... 键）；
 * - notification_deliveries 历史发送记录保持只读不动。
 * 整个整理在单事务内完成，失败回滚（不留半清理状态）。
 */
export function cleanupLegacyNotificationData(db: PlatformDatabase): {
  deletedChannels: number;
  deletedStates: number;
} {
  db.exec('BEGIN IMMEDIATE');
  try {
    const deletedChannels = Number(
      db.prepare("DELETE FROM notification_channels WHERE type NOT IN ('webhook','email')").run()
        .changes || 0,
    );
    const validIds = new Set(
      (db.prepare('SELECT id FROM notification_channels').all() as Array<{ id: number }>).map(
        (row) => Number(row.id),
      ),
    );
    const states = db
      .prepare('SELECT rowid AS rid, event_key FROM notification_event_state')
      .all() as Array<{ rid: number; event_key: string | null }>;
    const removeState = db.prepare('DELETE FROM notification_event_state WHERE rowid = ?');
    let deletedStates = 0;
    for (const row of states) {
      const key = String(row.event_key || '');
      const match = /^ch(\d+)\|/.exec(key);
      const keep = Boolean(match && validIds.has(Number(match[1])));
      if (keep) continue;
      deletedStates += Number(removeState.run(Number(row.rid)).changes || 0);
    }
    db.exec('COMMIT');
    return { deletedChannels, deletedStates };
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 已回滚 */
    }
    throw err;
  }
}
