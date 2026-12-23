import type { PlatformDatabase, SqlRow, SqlValue } from '../../../types/db.js';

/*
 * 3.0-B4 状态页事件存取层（注入 db）。
 *
 * 事件与时间线分表；范围只存类型、监控 id 数组与分组名（分组名本身会公开）。
 * 更新按 id 升序返回（时间线），删除事件显式删除时间线（不依赖 FK 开关）。
 */

export interface StatusEvent {
  id: number;
  title: string;
  status: string;
  scopeType: string;
  scopeMonitorIds: number[];
  scopeGroup: string;
  createdAt: string;
  updatedAt: string;
  resolvedAt: string | null;
}

export interface EventUpdate {
  status: string;
  note: string;
  createdAt: string;
}

export interface InsertEventInput {
  title: string;
  status: string;
  scopeType: string;
  scopeMonitorIds: number[];
  scopeGroup: string;
  nowIso: string;
}

export interface InsertEventUpdateInput {
  status: string;
  note: string;
  nowIso: string;
}

export type InsertEventUpdateResult = { ok: true } | { ok: false; reason: 'limit' };

interface EventRow extends SqlRow {
  id: number;
  title: string;
  status: string;
  scope_type: string;
  scope_monitor_ids: string;
  scope_group: string;
  created_at: string;
  updated_at: string;
  resolved_at: string | null;
}

interface EventUpdateRow extends SqlRow {
  status: string;
  note: string | null;
  created_at: string;
}

function parseIds(value: string): number[] {
  try {
    const parsed: unknown = JSON.parse(value || '[]');
    return Array.isArray(parsed) ? parsed.map(Number).filter((id) => Number.isInteger(id)) : [];
  } catch {
    return [];
  }
}

function rowToEvent(row: EventRow): StatusEvent {
  return {
    id: Number(row.id),
    title: row.title,
    status: row.status,
    scopeType: row.scope_type,
    scopeMonitorIds: parseIds(row.scope_monitor_ids),
    scopeGroup: row.scope_group || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    resolvedAt: row.resolved_at || null,
  };
}

export function listEventRows(db: PlatformDatabase): StatusEvent[] {
  return (
    db
      .prepare(
        `SELECT * FROM status_page_events
        ORDER BY CASE WHEN status = 'resolved' THEN 1 ELSE 0 END, updated_at DESC, id DESC`,
      )
      .all() as EventRow[]
  ).map(rowToEvent);
}

export function findEventRow(db: PlatformDatabase, id: unknown): StatusEvent | null {
  const row = db.prepare('SELECT * FROM status_page_events WHERE id = ?').get(Number(id)) as
    EventRow | undefined;
  return row ? rowToEvent(row) : null;
}

export function listEventUpdates(db: PlatformDatabase, eventId: unknown): EventUpdate[] {
  return (
    db
      .prepare(
        `SELECT status, note, created_at FROM status_page_event_updates
        WHERE event_id = ? ORDER BY id ASC`,
      )
      .all(Number(eventId)) as EventUpdateRow[]
  ).map((row) => ({
    status: row.status,
    note: row.note || '',
    createdAt: row.created_at,
  }));
}

export function countEventUpdates(db: PlatformDatabase, eventId: unknown): number {
  const row = db
    .prepare('SELECT COUNT(*) AS count FROM status_page_event_updates WHERE event_id = ?')
    .get(Number(eventId)) as { count: number };
  return Number(row.count);
}

export function insertEvent(
  db: PlatformDatabase,
  event: InsertEventInput,
  update: { note?: string },
): number {
  db.exec('BEGIN IMMEDIATE');
  try {
    const info = db
      .prepare(
        `INSERT INTO status_page_events
           (title, status, scope_type, scope_monitor_ids, scope_group, created_at, updated_at,
            resolved_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`,
      )
      .run(
        event.title,
        event.status,
        event.scopeType,
        JSON.stringify(event.scopeMonitorIds || []),
        event.scopeGroup || '',
        event.nowIso,
        event.nowIso,
      );
    const id = Number(info.lastInsertRowid);
    db.prepare(
      `INSERT INTO status_page_event_updates (event_id, status, note, created_at)
       VALUES (?, ?, ?, ?)`,
    ).run(id, event.status, update.note || '', event.nowIso);
    db.exec('COMMIT');
    return id;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* ignore */
    }
    throw err;
  }
}

/**
 * 追加事件更新；maxUpdates 非空时把「计数 + 插入」放在同一 BEGIN IMMEDIATE
 * 事务内，避免并发下突破上限（SEC-23）；resolved 不受上限阻断（06-02）。
 * 返回 { ok: true } 或 { ok: false, reason: 'limit' }。
 */
export function insertEventUpdate(
  db: PlatformDatabase,
  eventId: unknown,
  update: InsertEventUpdateInput,
  resolvedAt: string | null,
  { maxUpdates = null }: { maxUpdates?: number | null } = {},
): InsertEventUpdateResult {
  db.exec('BEGIN IMMEDIATE');
  try {
    if (maxUpdates !== null) {
      const countRow = db
        .prepare('SELECT COUNT(*) AS count FROM status_page_event_updates WHERE event_id = ?')
        .get(Number(eventId)) as { count: number };
      const count = Number(countRow.count);
      if (count >= maxUpdates && update.status !== 'resolved') {
        db.exec('ROLLBACK');
        return { ok: false, reason: 'limit' };
      }
    }
    db.prepare(
      `INSERT INTO status_page_event_updates (event_id, status, note, created_at)
       VALUES (?, ?, ?, ?)`,
    ).run(Number(eventId), update.status, update.note || '', update.nowIso);
    db.prepare(
      `UPDATE status_page_events
          SET status = ?, updated_at = ?,
              resolved_at = CASE WHEN ? = 'resolved' THEN ? ELSE resolved_at END
        WHERE id = ?`,
    ).run(
      update.status,
      update.nowIso,
      update.status,
      resolvedAt || update.nowIso,
      Number(eventId),
    );
    db.exec('COMMIT');
    return { ok: true };
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* ignore */
    }
    throw err;
  }
}

export function updateEventFields(
  db: PlatformDatabase,
  id: unknown,
  fields: Record<string, SqlValue>,
): void {
  const entries = Object.entries(fields).filter(([, value]) => value !== undefined);
  if (!entries.length) return;
  const assignments = entries.map(([key]) => `${key} = ?`).join(', ');
  db.prepare(`UPDATE status_page_events SET ${assignments} WHERE id = ?`).run(
    ...entries.map(([, value]) => value),
    Number(id),
  );
}

/**
 * 状态页事件保留清理（AC-01）：只删「已恢复且恢复时间早于 cutoff」的行；
 * 进行中状态与恢复时间缺失/非法的行一律保留。每行复用 deleteEventRow 的
 * 事务（先删时间线子表、再删主表），不留孤儿更新行；分批有界，返回删除的事件数。
 */
export function pruneResolvedEvents(
  db: PlatformDatabase,
  cutoffIso: string,
  { batchSize = 500, maxBatches = 4 }: { batchSize?: number; maxBatches?: number } = {},
): number {
  const select = db.prepare(
    `SELECT id FROM status_page_events
      WHERE status = 'resolved'
        AND resolved_at IS NOT NULL AND resolved_at <> ''
        AND julianday(resolved_at) IS NOT NULL
        AND resolved_at < ?
      ORDER BY id LIMIT ?`,
  );
  let removed = 0;
  for (let round = 0; round < Math.max(1, maxBatches); round += 1) {
    const rows = select.all(cutoffIso, Math.max(1, batchSize)) as Array<{ id: number | bigint }>;
    if (!rows.length) break;
    for (const row of rows) {
      if (deleteEventRow(db, row.id)) removed += 1;
    }
    if (rows.length < batchSize) break;
  }
  return removed;
}

export function deleteEventRow(db: PlatformDatabase, id: unknown): boolean {
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('DELETE FROM status_page_event_updates WHERE event_id = ?').run(Number(id));
    const info = db.prepare('DELETE FROM status_page_events WHERE id = ?').run(Number(id));
    db.exec('COMMIT');
    return Number(info.changes) > 0;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* ignore */
    }
    throw err;
  }
}
