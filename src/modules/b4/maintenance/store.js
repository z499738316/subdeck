/*
 * 3.0-B4 维护窗口存取层（注入 db）。
 *
 * 只读写 monitor_maintenance_windows；范围只存类型、监控 id 数组与分组名，
 * 不存目标/URL/备注以外的内容。时间统一 UTC ISO 字符串。
 */

const WINDOW_COLUMNS = [
  'title',
  'scope_type',
  'scope_monitor_ids',
  'scope_group',
  'starts_at',
  'ends_at',
  'note',
  'updated_at',
];

function parseIds(value) {
  try {
    const parsed = JSON.parse(value || '[]');
    return Array.isArray(parsed) ? parsed.map(Number).filter((id) => Number.isInteger(id)) : [];
  } catch {
    return [];
  }
}

function rowToWindow(row) {
  const ids = parseIds(row.scope_monitor_ids);
  return {
    id: Number(row.id),
    title: row.title,
    scopeType: row.scope_type,
    scopeMonitorIds: ids,
    scopeGroup: row.scope_group || '',
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    note: row.note || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listWindowRows(db) {
  return db
    .prepare('SELECT * FROM monitor_maintenance_windows ORDER BY starts_at DESC, id DESC')
    .all()
    .map(rowToWindow);
}

export function activeWindowRows(db, nowIso) {
  return db
    .prepare(
      `SELECT * FROM monitor_maintenance_windows
        WHERE starts_at <= ? AND ends_at > ?
        ORDER BY ends_at ASC, id ASC`,
    )
    .all(String(nowIso), String(nowIso))
    .map(rowToWindow);
}

export function findWindowRow(db, id) {
  const row = db.prepare('SELECT * FROM monitor_maintenance_windows WHERE id = ?').get(Number(id));
  return row ? rowToWindow(row) : null;
}

export function insertWindow(db, window) {
  const info = db
    .prepare(
      `INSERT INTO monitor_maintenance_windows
         (title, scope_type, scope_monitor_ids, scope_group, starts_at, ends_at, note,
          created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      window.title,
      window.scopeType,
      JSON.stringify(window.scopeMonitorIds || []),
      window.scopeGroup || '',
      window.startsAt,
      window.endsAt,
      window.note || '',
      window.nowIso,
      window.nowIso,
    );
  return Number(info.lastInsertRowid);
}

export function updateWindow(db, id, fields) {
  const entries = Object.entries(fields).filter(
    ([key, value]) => WINDOW_COLUMNS.includes(key) && value !== undefined,
  );
  if (entries.length === 0) return;
  const assignments = entries.map(([key]) => `${key} = ?`).join(', ');
  db.prepare(`UPDATE monitor_maintenance_windows SET ${assignments} WHERE id = ?`).run(
    ...entries.map(([, value]) => value),
    Number(id),
  );
}

export function deleteWindow(db, id) {
  return (
    Number(
      db.prepare('DELETE FROM monitor_maintenance_windows WHERE id = ?').run(Number(id)).changes,
    ) > 0
  );
}

export function listMonitorIds(db) {
  return db
    .prepare('SELECT id FROM service_monitors')
    .all()
    .map((row) => Number(row.id));
}

export function listGroups(db) {
  const rows = db
    .prepare("SELECT DISTINCT group_name FROM service_monitors WHERE group_name <> ''")
    .all();
  return rows.map((row) => row.group_name);
}
