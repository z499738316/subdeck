/*
 * 2.10.2 → 3.0 ETL（B2-AC-03 / R11）。
 *
 * 只复制 mapping 中显式列出的资产/配置列；未知源列/源表失败并报告表/列（不回显值）。
 * 资产 JSON 解析失败阻断；hosts.last_sample_json 无效时置空并计数；派生 JSON 只扫描计数。
 * settings 跳过旧迁移 marker，其余键复制并报告未知键名。
 */
import type { PlatformDatabase, SqlRow, SqlValue } from '../../types/db.js';
import { PlatformError } from '../errors.js';
import { COPY_ORDER, COPY_TABLES, SETTINGS_TABLE } from './mapping.js';
import type { CopyTableSpec, SettingsTableSpec } from './mapping.js';
import { DERIVED_JSON_COLUMNS, LEGACY_SETTING_MARKERS, RESET_TABLES, SKIP_TABLES } from './plan.js';
import type { JsonColumnSpec } from './plan.js';

export type EtlCounters = { derivedReset: number; byTable: Record<string, number> };

export type SettingsSummary = { copied: number; skipped: number; unknownKeys: string[] };

export type DerivedJsonSummary = { invalid: number; byTable: Record<string, number> };

export type CopyResult = {
  counts: Record<string, number>;
  resetCounts: Record<string, number>;
  derivedJson: DerivedJsonSummary;
  settings: SettingsSummary;
};

function quoteIdent(name: unknown): string {
  return `"${String(name).replace(/"/g, '""')}"`;
}

function tableColumns(db: PlatformDatabase, table: string): string[] {
  // table_info 的 name 列是 TEXT；SQLOutputValue[] 在此收窄为 string[]。
  return db
    .prepare(`PRAGMA table_info(${quoteIdent(table)})`)
    .all()
    .map((row) => row.name) as string[];
}

function tableExists(db: PlatformDatabase, table: string): boolean {
  return Boolean(
    db.prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = ?").get(table),
  );
}

function jsonError({
  table,
  column,
  id,
}: {
  table: string;
  column: string;
  id: SqlValue;
}): PlatformError {
  const idText = id === null || id === undefined ? '无 ID' : `ID ${id}`;
  return new PlatformError(
    'MIGRATOR_ASSET_JSON_INVALID',
    `资产 JSON 解析失败（表 ${table}，列 ${column}，${idText}）；迁移已中止`,
    { table, column },
  );
}

function validateJsonValue(
  value: SqlValue,
  spec: JsonColumnSpec,
  context: { table: string; column: string; id: SqlValue },
): SqlValue {
  if (value === null) {
    if (spec.allowNull) return value;
    throw jsonError(context);
  }
  if (value === '') {
    if (spec.allowEmpty) return value;
    throw jsonError(context);
  }
  let parsed: unknown;
  try {
    // 已通过 null/空串检查；JSON 列是 TEXT，SQLOutputValue 在此收窄为 string（边界断言）。
    parsed = JSON.parse(value as string);
  } catch {
    throw jsonError(context);
  }
  if (spec.kind === 'array' && !Array.isArray(parsed)) throw jsonError(context);
  if (
    spec.kind === 'object' &&
    (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed))
  ) {
    throw jsonError(context);
  }
  return value;
}

function validateSourceColumns(
  sourceDb: PlatformDatabase,
  table: string,
  spec: { columns: readonly string[]; dropped?: readonly string[] },
): string[] {
  const sourceColumns = tableColumns(sourceDb, table);
  const allowed = new Set([...spec.columns, ...(spec.dropped ?? [])]);
  for (const column of sourceColumns) {
    if (!allowed.has(column)) {
      throw new PlatformError(
        'MIGRATOR_UNKNOWN_SOURCE_COLUMN',
        `源表 ${table} 存在未知列 ${column}；迁移已中止`,
        { table, column },
      );
    }
  }
  for (const column of spec.columns) {
    if (!sourceColumns.includes(column)) {
      throw new PlatformError(
        'MIGRATOR_MISSING_SOURCE_COLUMN',
        `源表 ${table} 缺少期望列 ${column}；迁移已中止`,
        { table, column },
      );
    }
  }
  return sourceColumns;
}

function validateTargetColumns(
  targetDb: PlatformDatabase,
  table: string,
  columns: readonly string[],
): void {
  if (!tableExists(targetDb, table)) {
    throw new PlatformError('MIGRATOR_TARGET_SCHEMA_MISSING', `目标库缺少表 ${table}`, { table });
  }
  const targetColumns = new Set(tableColumns(targetDb, table));
  for (const column of columns) {
    if (!targetColumns.has(column)) {
      throw new PlatformError('MIGRATOR_TARGET_SCHEMA_MISSING', `目标表 ${table} 缺列 ${column}`, {
        table,
        column,
      });
    }
  }
}

function normalizeHostsSample(row: SqlRow, counters: EtlCounters, table: string): SqlValue {
  const value = row.last_sample_json;
  if (value === null || value === '' || value === undefined) return value;
  try {
    // 已跳过 null/空串/undefined；last_sample_json 是 TEXT 列，收窄为 string（边界断言）。
    const parsed = JSON.parse(value as string);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
    return value;
  } catch {
    counters.derivedReset += 1;
    counters.byTable[`${table}.last_sample_json`] =
      (counters.byTable[`${table}.last_sample_json`] ?? 0) + 1;
    return '';
  }
}

function transformRow(
  row: SqlRow,
  spec: Readonly<CopyTableSpec>,
  table: string,
  counters: EtlCounters,
): Record<string, SqlValue> {
  const id: SqlValue = row.id === undefined ? null : row.id;
  const changes: Record<string, SqlValue> = {};
  for (const jsonSpec of spec.json) {
    if (table === 'hosts' && jsonSpec.column === 'last_sample_json') {
      changes[jsonSpec.column] = normalizeHostsSample(row, counters, table);
      continue;
    }
    changes[jsonSpec.column] = validateJsonValue(row[jsonSpec.column], jsonSpec, {
      table,
      column: jsonSpec.column,
      id,
    });
  }
  return changes;
}

function insertRows({
  sourceDb,
  targetDb,
  table,
  spec,
  counters,
}: {
  sourceDb: PlatformDatabase;
  targetDb: PlatformDatabase;
  table: string;
  spec: Readonly<CopyTableSpec>;
  counters: EtlCounters;
}): number {
  validateSourceColumns(sourceDb, table, spec);
  validateTargetColumns(targetDb, table, spec.columns);
  const selectSql = `SELECT ${spec.columns.map(quoteIdent).join(', ')} FROM ${quoteIdent(table)} ORDER BY rowid`;
  const rows = sourceDb.prepare(selectSql).all();
  const insertSql = `INSERT INTO ${quoteIdent(table)} (${spec.columns.map(quoteIdent).join(', ')}) VALUES (${spec.columns.map(() => '?').join(', ')})`;
  const insert = targetDb.prepare(insertSql);
  for (const row of rows) {
    const changes = transformRow(row, spec, table, counters);
    const values = spec.columns.map((column) =>
      Object.hasOwn(changes, column) ? changes[column] : row[column],
    );
    insert.run(...values);
  }
  return rows.length;
}

/**
 * 单事务复制所有资产/配置表；调用方负责 BEGIN/COMMIT/ROLLBACK 与 defer_foreign_keys。
 */
export function copyAssets({
  sourceDb,
  targetDb,
}: {
  sourceDb: PlatformDatabase;
  targetDb: PlatformDatabase;
}): CopyResult {
  const counters: EtlCounters = { derivedReset: 0, byTable: {} };
  const counts: Record<string, number> = {};
  for (const table of COPY_ORDER) {
    counts[table] = insertRows({ sourceDb, targetDb, table, spec: COPY_TABLES[table], counters });
  }
  const settings = copySettings(sourceDb, targetDb);
  counts.settings = settings.copied;
  return {
    counts,
    resetCounts: resetCounts(sourceDb),
    derivedJson: { invalid: counters.derivedReset, byTable: counters.byTable },
    settings,
  };
}

function copySettings(sourceDb: PlatformDatabase, targetDb: PlatformDatabase): SettingsSummary {
  const spec: SettingsTableSpec = SETTINGS_TABLE;
  validateSourceColumns(sourceDb, 'settings', spec);
  validateTargetColumns(targetDb, 'settings', spec.columns);
  const markers = new Set(LEGACY_SETTING_MARKERS);
  // settings.key/value 是 TEXT 列；SQLOutputValue[] 在此收窄为字符串行（边界断言）。
  const rows = sourceDb.prepare('SELECT key, value FROM settings ORDER BY rowid').all() as Array<{
    key: string;
    value: string;
  }>;
  const insert = targetDb.prepare('INSERT INTO settings (key, value) VALUES (?, ?)');
  const unknownKeys: string[] = [];
  let copied = 0;
  let skipped = 0;
  for (const row of rows) {
    if (markers.has(row.key)) {
      skipped += 1;
      continue;
    }
    insert.run(row.key, row.value);
    copied += 1;
    unknownKeys.push(row.key);
  }
  return { copied, skipped, unknownKeys };
}

function countRows(db: PlatformDatabase, table: string): number {
  if (!tableExists(db, table)) return 0;
  const row = db.prepare(`SELECT COUNT(*) AS count FROM ${quoteIdent(table)}`).get() as {
    count: number;
  };
  return Number(row.count);
}

export function resetCounts(sourceDb: PlatformDatabase): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const table of RESET_TABLES) {
    counts[table] = countRows(sourceDb, table);
  }
  return counts;
}

export function skipCounts(sourceDb: PlatformDatabase): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const table of SKIP_TABLES) {
    counts[table] = countRows(sourceDb, table);
  }
  return counts;
}

function invalidJsonRows(
  db: PlatformDatabase,
  table: string,
  specs: readonly JsonColumnSpec[],
): number {
  const columns = tableColumns(db, table);
  const usable = specs.filter((spec) => columns.includes(spec.column));
  if (!usable.length) return 0;
  const rows = db
    .prepare(
      `SELECT ${usable.map((spec) => quoteIdent(spec.column)).join(', ')} FROM ${quoteIdent(table)}`,
    )
    .all();
  let invalid = 0;
  for (const row of rows) {
    for (const spec of usable) {
      const value = row[spec.column];
      if (value === null || value === '') continue;
      try {
        // 已跳过 null/空串；JSON 列是 TEXT，SQLOutputValue 在此收窄为 string（边界断言）。
        const parsed = JSON.parse(value as string);
        if (spec.kind === 'array' && !Array.isArray(parsed)) throw new Error();
        if (
          spec.kind === 'object' &&
          (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed))
        ) {
          throw new Error();
        }
      } catch {
        invalid += 1;
        break;
      }
    }
  }
  return invalid;
}

/**
 * 派生 JSON 抽样：只计数，并随派生表一起重置。
 */
export function scanDerivedJson(sourceDb: PlatformDatabase): DerivedJsonSummary {
  const byTable: Record<string, number> = {};
  let invalid = 0;
  for (const [table, specs] of Object.entries(DERIVED_JSON_COLUMNS)) {
    if (!tableExists(sourceDb, table)) continue;
    const count = invalidJsonRows(sourceDb, table, specs);
    if (count > 0) byTable[table] = count;
    invalid += count;
  }
  return { invalid, byTable };
}

export function writeAppMeta(targetDb: PlatformDatabase, entries: Record<string, unknown>): void {
  const now = new Date().toISOString();
  const write = targetDb.prepare(
    `INSERT INTO app_meta (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  );
  for (const [key, value] of Object.entries(entries)) write.run(key, String(value), now);
}
