/*
 * 2.10.2 → 3.0 ETL（B2-AC-03 / R11）。
 *
 * 只复制 mapping 中显式列出的资产/配置列；未知源列/源表失败并报告表/列（不回显值）。
 * 资产 JSON 解析失败阻断；hosts.last_sample_json 无效时置空并计数；派生 JSON 只扫描计数。
 * settings 跳过旧迁移 marker，其余键复制并报告未知键名。
 */
import { PlatformError } from '../errors.js';
import { COPY_ORDER, COPY_TABLES, SETTINGS_TABLE } from './mapping.js';
import { DERIVED_JSON_COLUMNS, LEGACY_SETTING_MARKERS, RESET_TABLES, SKIP_TABLES } from './plan.js';

function quoteIdent(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

function tableColumns(db, table) {
  return db
    .prepare(`PRAGMA table_info(${quoteIdent(table)})`)
    .all()
    .map((row) => row.name);
}

function tableExists(db, table) {
  return Boolean(
    db.prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = ?").get(table),
  );
}

function jsonError({ table, column, id }) {
  const idText = id === null || id === undefined ? '无 ID' : `ID ${id}`;
  return new PlatformError(
    'MIGRATOR_ASSET_JSON_INVALID',
    `资产 JSON 解析失败（表 ${table}，列 ${column}，${idText}）；迁移已中止`,
    { table, column },
  );
}

function validateJsonValue(value, spec, context) {
  if (value === null) {
    if (spec.allowNull) return value;
    throw jsonError(context);
  }
  if (value === '') {
    if (spec.allowEmpty) return value;
    throw jsonError(context);
  }
  let parsed;
  try {
    parsed = JSON.parse(value);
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

function validateSourceColumns(sourceDb, table, spec) {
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

function validateTargetColumns(targetDb, table, columns) {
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

function normalizeHostsSample(row, counters, table) {
  const value = row.last_sample_json;
  if (value === null || value === '' || value === undefined) return value;
  try {
    const parsed = JSON.parse(value);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
    return value;
  } catch {
    counters.derivedReset += 1;
    counters.byTable[`${table}.last_sample_json`] =
      (counters.byTable[`${table}.last_sample_json`] ?? 0) + 1;
    return '';
  }
}

function transformRow(row, spec, table, counters) {
  const id = row.id === undefined ? null : row.id;
  const changes = {};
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

function insertRows({ sourceDb, targetDb, table, spec, counters }) {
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
 * 返回 { counts, resetCounts, auditCount, settings, derivedJson }。
 */
export function copyAssets({ sourceDb, targetDb }) {
  const counters = { derivedReset: 0, byTable: {} };
  const counts = {};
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

function copySettings(sourceDb, targetDb) {
  const spec = SETTINGS_TABLE;
  validateSourceColumns(sourceDb, 'settings', spec);
  validateTargetColumns(targetDb, 'settings', spec.columns);
  const markers = new Set(LEGACY_SETTING_MARKERS);
  const rows = sourceDb.prepare('SELECT key, value FROM settings ORDER BY rowid').all();
  const insert = targetDb.prepare('INSERT INTO settings (key, value) VALUES (?, ?)');
  const unknownKeys = [];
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

function countRows(db, table) {
  if (!tableExists(db, table)) return 0;
  return Number(db.prepare(`SELECT COUNT(*) AS count FROM ${quoteIdent(table)}`).get().count);
}

export function resetCounts(sourceDb) {
  const counts = {};
  for (const table of RESET_TABLES) {
    counts[table] = countRows(sourceDb, table);
  }
  return counts;
}

export function skipCounts(sourceDb) {
  const counts = {};
  for (const table of SKIP_TABLES) {
    counts[table] = countRows(sourceDb, table);
  }
  return counts;
}

function invalidJsonRows(db, table, specs) {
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
        const parsed = JSON.parse(value);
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

/** 派生 JSON 抽样：只计数，并随派生表一起重置。 */
export function scanDerivedJson(sourceDb) {
  const byTable = {};
  let invalid = 0;
  for (const [table, specs] of Object.entries(DERIVED_JSON_COLUMNS)) {
    if (!tableExists(sourceDb, table)) continue;
    const count = invalidJsonRows(sourceDb, table, specs);
    if (count > 0) byTable[table] = count;
    invalid += count;
  }
  return { invalid, byTable };
}

export function writeAppMeta(targetDb, entries) {
  const now = new Date().toISOString();
  const write = targetDb.prepare(
    `INSERT INTO app_meta (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  );
  for (const [key, value] of Object.entries(entries)) write.run(key, String(value), now);
}
