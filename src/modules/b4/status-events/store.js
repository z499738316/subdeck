/*
 * 3.0-B4 状态页事件存取层（注入 db）。
 *
 * 事件与时间线分表；范围只存类型、监控 id 数组与分组名（分组名本身会公开）。
 * 更新按 id 升序返回（时间线），删除事件显式删除时间线（不依赖 FK 开关）。
 */

function parseIds(value) {
  try {
    const parsed = JSON.parse(value || '[]');
    return Array.isArray(parsed) ? parsed.map(Number).filter((id) => Number.isInteger(id)) : [];
  } catch {
    return [];
  }
}

function rowToEvent(row) {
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

export function listEventRows(db) {
  return db
    .prepare(
      `SELECT * FROM status_page_events
        ORDER BY CASE WHEN status = 'resolved' THEN 1 ELSE 0 END, updated_at DESC, id DESC`,
    )
    .all()
    .map(rowToEvent);
}

export function findEventRow(db, id) {
  const row = db.prepare('SELECT * FROM status_page_events WHERE id = ?').get(Number(id));
  return row ? rowToEvent(row) : null;
}

export function listEventUpdates(db, eventId) {
  return db
    .prepare(
      `SELECT status, note, created_at FROM status_page_event_updates
        WHERE event_id = ? ORDER BY id ASC`,
    )
    .all(Number(eventId))
    .map((row) => ({ status: row.status, note: row.note || '', createdAt: row.created_at }));
}

export function countEventUpdates(db, eventId) {
  return Number(
    db
      .prepare('SELECT COUNT(*) AS count FROM status_page_event_updates WHERE event_id = ?')
      .get(Number(eventId)).count,
  );
}

export function insertEvent(db, event, update) {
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
export function insertEventUpdate(db, eventId, update, resolvedAt, { maxUpdates = null } = {}) {
  db.exec('BEGIN IMMEDIATE');
  try {
    if (maxUpdates !== null) {
      const count = Number(
        db
          .prepare('SELECT COUNT(*) AS count FROM status_page_event_updates WHERE event_id = ?')
          .get(Number(eventId)).count,
      );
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

export function updateEventFields(db, id, fields) {
  const entries = Object.entries(fields).filter(([, value]) => value !== undefined);
  if (!entries.length) return;
  const assignments = entries.map(([key]) => `${key} = ?`).join(', ');
  db.prepare(`UPDATE status_page_events SET ${assignments} WHERE id = ?`).run(
    ...entries.map(([, value]) => value),
    Number(id),
  );
}

export function deleteEventRow(db, id) {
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
