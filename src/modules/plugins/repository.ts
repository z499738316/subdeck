/*
 * 插件 SQLite repository：plugins / plugin_aggregate_bindings 读写与 CAS 状态迁移。
 * 所有多语句变更由 service 在 BEGIN IMMEDIATE 事务中调用这里的方法完成。
 */
import { normalizeRuleType } from '../legado/rules/index.js';
import type { PlatformDatabase, SqlRow } from '../../types/db.js';
import type {
  BoundAggregateRow,
  PluginBindingView,
  PluginErrorCategory,
  PluginManifest,
  PluginRow,
  PluginSummary,
} from './types.js';

const SUMMARY_SELECT = `SELECT p.*,
  (SELECT COUNT(*) FROM plugin_aggregate_bindings b WHERE b.plugin_id = p.id) AS bound_count
  FROM plugins p`;

function asPluginRow(row: SqlRow | undefined): PluginRow | null {
  return row ? (row as unknown as PluginRow) : null;
}

function asBoundAggregate(row: SqlRow): BoundAggregateRow {
  return row as unknown as BoundAggregateRow;
}

export function parseLastError(row: PluginRow): PluginSummary['lastError'] {
  if (!row.last_error_category || !row.last_error_at) return null;
  return {
    category: row.last_error_category as PluginErrorCategory,
    at: row.last_error_at,
  };
}

export function summaryOfRow(row: PluginRow): PluginSummary {
  return {
    id: row.id,
    name: row.name,
    version: row.version,
    apiVersion: Number(row.api_version),
    description: row.description,
    hook: row.hook,
    enabled: Number(row.enabled) === 1,
    autoDisabled: Number(row.auto_disabled) === 1,
    boundCount: Number(row.bound_count ?? 0),
    sourceBytes: Number(row.source_bytes),
    lastError: parseLastError(row),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function bindingViewOf(row: BoundAggregateRow): PluginBindingView {
  let ruleType: string;
  try {
    const parsed = JSON.parse(String(row.config ?? '{}')) as { ruleType?: unknown };
    ruleType = normalizeRuleType(parsed.ruleType);
  } catch {
    ruleType = 'proxy';
  }
  return {
    aggregateId: Number(row.id),
    name: String(row.name ?? ''),
    ruleType,
    enabled: Number(row.enabled) === 1,
  };
}

export function transaction<T>(db: PlatformDatabase, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 已回滚或连接关闭时忽略 */
    }
    throw error;
  }
}

export function listPluginRows(db: PlatformDatabase): PluginRow[] {
  return db
    .prepare(`${SUMMARY_SELECT} ORDER BY p.id ASC`)
    .all()
    .map((row) => row as unknown as PluginRow);
}

export function getPluginRow(db: PlatformDatabase, id: string): PluginRow | null {
  return asPluginRow(db.prepare(`${SUMMARY_SELECT} WHERE p.id = ?`).get(id) as SqlRow | undefined);
}

export function countPlugins(db: PlatformDatabase): number {
  const row = db.prepare('SELECT COUNT(*) AS n FROM plugins').get() as SqlRow | undefined;
  return Number(row?.n ?? 0);
}

export function listBindingRows(db: PlatformDatabase, pluginId: string): BoundAggregateRow[] {
  return db
    .prepare(
      `SELECT a.id, a.name, a.kind, a.config, a.enabled
       FROM plugin_aggregate_bindings b
       JOIN aggregates a ON a.id = b.aggregate_id
       WHERE b.plugin_id = ?
       ORDER BY b.aggregate_id ASC`,
    )
    .all(pluginId)
    .map(asBoundAggregate);
}

export function findAggregatesByIds(db: PlatformDatabase, ids: number[]): BoundAggregateRow[] {
  const stmt = db.prepare('SELECT id, name, kind, config, enabled FROM aggregates WHERE id = ?');
  const rows: BoundAggregateRow[] = [];
  for (const id of ids) {
    const row = stmt.get(id) as SqlRow | undefined;
    if (row) rows.push(asBoundAggregate(row));
  }
  return rows;
}

export interface PluginInsertInput {
  manifest: PluginManifest;
  source: string;
  sourceBytes: number;
  now: string;
}

export function insertPluginRow(db: PlatformDatabase, input: PluginInsertInput): void {
  const { manifest } = input;
  db.prepare(
    `INSERT INTO plugins
      (id, name, version, api_version, entry, description, hook, source, source_bytes,
       enabled, auto_disabled, last_error_category, last_error_at, revision, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, NULL, NULL, 1, ?, ?)`,
  ).run(
    manifest.id,
    manifest.name,
    manifest.version,
    manifest.apiVersion,
    manifest.entry,
    manifest.description,
    manifest.hook,
    input.source,
    input.sourceBytes,
    input.now,
    input.now,
  );
}

export function replacePluginRow(
  db: PlatformDatabase,
  id: string,
  input: PluginInsertInput,
): number {
  const { manifest } = input;
  const result = db
    .prepare(
      `UPDATE plugins
       SET name = ?, version = ?, api_version = ?, entry = ?, description = ?, hook = ?,
           source = ?, source_bytes = ?, enabled = 0, auto_disabled = 0,
           last_error_category = NULL, last_error_at = NULL,
           revision = revision + 1, updated_at = ?
       WHERE id = ?`,
    )
    .run(
      manifest.name,
      manifest.version,
      manifest.apiVersion,
      manifest.entry,
      manifest.description,
      manifest.hook,
      input.source,
      input.sourceBytes,
      input.now,
      id,
    );
  return Number(result.changes);
}

export function deletePluginRow(db: PlatformDatabase, id: string): number {
  const result = db.prepare('DELETE FROM plugins WHERE id = ?').run(id);
  return Number(result.changes);
}

export function deleteBindingsForPlugin(db: PlatformDatabase, pluginId: string): void {
  db.prepare('DELETE FROM plugin_aggregate_bindings WHERE plugin_id = ?').run(pluginId);
}

export function insertBindingRow(
  db: PlatformDatabase,
  pluginId: string,
  aggregateId: number,
  now: string,
): void {
  db.prepare(
    `INSERT INTO plugin_aggregate_bindings (aggregate_id, plugin_id, created_at)
     VALUES (?, ?, ?)`,
  ).run(aggregateId, pluginId, now);
}

export function findConflictingBinding(
  db: PlatformDatabase,
  pluginId: string,
  aggregateIds: number[],
): number | null {
  const stmt = db.prepare('SELECT plugin_id FROM plugin_aggregate_bindings WHERE aggregate_id = ?');
  for (const aggregateId of aggregateIds) {
    const row = stmt.get(aggregateId) as { plugin_id?: unknown } | undefined;
    if (row?.plugin_id && String(row.plugin_id) !== pluginId) return aggregateId;
  }
  return null;
}

export function touchPluginRow(db: PlatformDatabase, id: string, now: string): void {
  db.prepare('UPDATE plugins SET revision = revision + 1, updated_at = ? WHERE id = ?').run(
    now,
    id,
  );
}

export function enablePluginRow(db: PlatformDatabase, id: string, now: string): number {
  const result = db
    .prepare(
      `UPDATE plugins
       SET enabled = 1, auto_disabled = 0, last_error_category = NULL, last_error_at = NULL,
           revision = revision + 1, updated_at = ?
       WHERE id = ?`,
    )
    .run(now, id);
  return Number(result.changes);
}

export function disablePluginRow(db: PlatformDatabase, id: string, now: string): number {
  const result = db
    .prepare(
      `UPDATE plugins
       SET enabled = 0, auto_disabled = 0, revision = revision + 1, updated_at = ?
       WHERE id = ?`,
    )
    .run(now, id);
  return Number(result.changes);
}

export function findExecutionPlugin(db: PlatformDatabase, aggregateId: number): PluginRow | null {
  const row = db
    .prepare(
      `SELECT p.*, 1 AS bound_count
       FROM plugin_aggregate_bindings b
       JOIN plugins p ON p.id = b.plugin_id
       WHERE b.aggregate_id = ? AND p.enabled = 1`,
    )
    .get(aggregateId) as SqlRow | undefined;
  return asPluginRow(row);
}

export function findActiveBoundPlugin(db: PlatformDatabase, aggregateId: number): PluginRow | null {
  return findExecutionPlugin(db, aggregateId);
}

export function recordFailureCas(
  db: PlatformDatabase,
  id: string,
  revision: number,
  category: PluginErrorCategory,
  at: string,
): number {
  const result = db
    .prepare(
      `UPDATE plugins
       SET last_error_category = ?, last_error_at = ?
       WHERE id = ? AND revision = ? AND enabled = 1`,
    )
    .run(category, at, id, revision);
  return Number(result.changes);
}

export function clearLastErrorCas(db: PlatformDatabase, id: string, revision: number): number {
  const result = db
    .prepare(
      `UPDATE plugins
       SET last_error_category = NULL, last_error_at = NULL
       WHERE id = ? AND revision = ? AND enabled = 1 AND last_error_category IS NOT NULL`,
    )
    .run(id, revision);
  return Number(result.changes);
}

export function autoDisableCas(
  db: PlatformDatabase,
  id: string,
  revision: number,
  category: PluginErrorCategory,
  at: string,
  now: string,
): number {
  const result = db
    .prepare(
      `UPDATE plugins
       SET enabled = 0, auto_disabled = 1, last_error_category = ?, last_error_at = ?,
           revision = revision + 1, updated_at = ?
       WHERE id = ? AND revision = ? AND enabled = 1 AND auto_disabled = 0`,
    )
    .run(category, at, now, id, revision);
  return Number(result.changes);
}
