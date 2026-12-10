import type { PlatformDatabase, SqlRow, SqlValue } from '../../../types/db.js';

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

export interface MaintenanceWindow {
  id: number;
  title: string;
  scopeType: string;
  scopeMonitorIds: number[];
  scopeGroup: string;
  startsAt: string;
  endsAt: string;
  note: string;
  createdAt: string;
  updatedAt: string;
}

interface WindowRow extends SqlRow {
  id: number;
  title: string;
  scope_type: string;
  scope_monitor_ids: string;
  scope_group: string;
  starts_at: string;
  ends_at: string;
  note: string;
  created_at: string;
  updated_at: string;
}

interface InsertWindowInput {
  title: string;
  scopeType: string;
  scopeMonitorIds: number[];
  scopeGroup: string;
  startsAt: string;
  endsAt: string;
  note: string;
  nowIso: string;
}

function parseIds(value: string): number[] {
  try {
    const parsed: unknown = JSON.parse(value || '[]');
    return Array.isArray(parsed) ? parsed.map(Number).filter((id) => Number.isInteger(id)) : [];
  } catch {
    return [];
  }
}

function rowToWindow(row: WindowRow): MaintenanceWindow {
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

export function listWindowRows(db: PlatformDatabase): MaintenanceWindow[] {
  return (
    db
      .prepare('SELECT * FROM monitor_maintenance_windows ORDER BY starts_at DESC, id DESC')
      .all() as WindowRow[]
  ).map(rowToWindow);
}

export function activeWindowRows(db: PlatformDatabase, nowIso: unknown): MaintenanceWindow[] {
  return (
    db
      .prepare(
        `SELECT * FROM monitor_maintenance_windows
        WHERE starts_at <= ? AND ends_at > ?
        ORDER BY ends_at ASC, id ASC`,
      )
      .all(String(nowIso), String(nowIso)) as WindowRow[]
  ).map(rowToWindow);
}

export function findWindowRow(db: PlatformDatabase, id: unknown): MaintenanceWindow | null {
  const row = db
    .prepare('SELECT * FROM monitor_maintenance_windows WHERE id = ?')
    .get(Number(id)) as WindowRow | undefined;
  return row ? rowToWindow(row) : null;
}

export function insertWindow(db: PlatformDatabase, window: InsertWindowInput): number {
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

export function updateWindow(
  db: PlatformDatabase,
  id: unknown,
  fields: Record<string, SqlValue>,
): void {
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

export function deleteWindow(db: PlatformDatabase, id: unknown): boolean {
  return (
    Number(
      db.prepare('DELETE FROM monitor_maintenance_windows WHERE id = ?').run(Number(id)).changes,
    ) > 0
  );
}

export function listMonitorIds(db: PlatformDatabase): number[] {
  return db
    .prepare('SELECT id FROM service_monitors')
    .all()
    .map((row) => Number(row.id));
}

export function listGroups(db: PlatformDatabase): string[] {
  const rows = db
    .prepare("SELECT DISTINCT group_name FROM service_monitors WHERE group_name <> ''")
    .all() as { group_name: string }[];
  return rows.map((row) => row.group_name);
}
