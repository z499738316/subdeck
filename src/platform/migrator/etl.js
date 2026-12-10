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

/** @typedef {string} JsonColumnKind 期望的 JSON 形状：'array'、'object' 或 'any'（其余按任意合法 JSON） */
/** @typedef {{ column: string, kind: JsonColumnKind, allowNull?: boolean, allowEmpty?: boolean }} JsonColumnSpec */
/**
 * @typedef {object} CopyTableSpec
 * @property {'copy'} mode
 * @property {readonly string[]} columns 显式复制的列
 * @property {readonly string[]} dropped 明确丢弃的旧列
 * @property {readonly JsonColumnSpec[]} json 需要校验/重置的 JSON 列
 * @property {readonly string[]} derivedColumns 派生列（如 hosts.last_sample_json）
 */
/** @typedef {{ mode: 'settings', columns: readonly string[] }} SettingsTableSpec */
/** @typedef {{ derivedReset: number, byTable: Record<string, number> }} EtlCounters */
/** @typedef {{ copied: number, skipped: number, unknownKeys: string[] }} SettingsSummary */
/** @typedef {{ invalid: number, byTable: Record<string, number> }} DerivedJsonSummary */

/**
 * @param {string} name 标识符（表名/列名）
 * @returns {string} 双引号转义后的 SQL 标识符
 */
function quoteIdent(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

/**
 * @param {NodeSqliteDatabase} db 数据库连接
 * @param {string} table 表名
 * @returns {string[]} 列名（PRAGMA table_info 的 name 为 TEXT）
 */
function tableColumns(db, table) {
  // table_info 的 name 列是 TEXT；SQLOutputValue[] 在此收窄为 string[]。
  return /** @type {string[]} */ (
    db
      .prepare(`PRAGMA table_info(${quoteIdent(table)})`)
      .all()
      .map((row) => row.name)
  );
}

/**
 * @param {NodeSqliteDatabase} db 数据库连接
 * @param {string} table 表名
 * @returns {boolean} 表是否存在
 */
function tableExists(db, table) {
  return Boolean(
    db.prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = ?").get(table),
  );
}

/**
 * @param {{ table: string, column: string, id: NodeSqliteOutputValue }} context 失败上下文
 * @returns {PlatformError} 资产 JSON 解析失败错误
 */
function jsonError({ table, column, id }) {
  const idText = id === null || id === undefined ? '无 ID' : `ID ${id}`;
  return new PlatformError(
    'MIGRATOR_ASSET_JSON_INVALID',
    `资产 JSON 解析失败（表 ${table}，列 ${column}，${idText}）；迁移已中止`,
    { table, column },
  );
}

/**
 * @param {NodeSqliteOutputValue} value 源列值（JSON 列为 TEXT）
 * @param {JsonColumnSpec} spec 期望的 JSON 形状
 * @param {{ table: string, column: string, id: NodeSqliteOutputValue }} context 失败上下文
 * @returns {NodeSqliteOutputValue} 原值（校验通过）
 */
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
    // 已通过 null/空串检查；JSON 列是 TEXT，SQLOutputValue 在此收窄为 string。
    parsed = JSON.parse(/** @type {string} */ (value));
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

/**
 * @param {NodeSqliteDatabase} sourceDb 源库连接
 * @param {string} table 表名
 * @param {{ columns: readonly string[], dropped?: readonly string[] }} spec 复制规格（copy/settings 共用列清单）
 * @returns {string[]} 源列名
 */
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

/**
 * @param {NodeSqliteDatabase} targetDb 目标库连接
 * @param {string} table 表名
 * @param {readonly string[]} columns 期望存在的列
 * @returns {void}
 */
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

/**
 * @param {Record<string, NodeSqliteOutputValue>} row 源行
 * @param {EtlCounters} counters 派生 JSON 计数
 * @param {string} table 表名
 * @returns {NodeSqliteOutputValue} 原值或空串（无效 JSON 置空）
 */
function normalizeHostsSample(row, counters, table) {
  const value = row.last_sample_json;
  if (value === null || value === '' || value === undefined) return value;
  try {
    // 已跳过 null/空串/undefined；last_sample_json 是 TEXT 列，收窄为 string。
    const parsed = JSON.parse(/** @type {string} */ (value));
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
    return value;
  } catch {
    counters.derivedReset += 1;
    counters.byTable[`${table}.last_sample_json`] =
      (counters.byTable[`${table}.last_sample_json`] ?? 0) + 1;
    return '';
  }
}

/**
 * @param {Record<string, NodeSqliteOutputValue>} row 源行
 * @param {Readonly<CopyTableSpec>} spec 复制规格
 * @param {string} table 表名
 * @param {EtlCounters} counters 派生 JSON 计数
 * @returns {Record<string, NodeSqliteOutputValue>} 需要替换的列值
 */
function transformRow(row, spec, table, counters) {
  /** @type {NodeSqliteOutputValue} */
  const id = row.id === undefined ? null : row.id;
  /** @type {Record<string, NodeSqliteOutputValue>} */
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

/**
 * @param {{ sourceDb: NodeSqliteDatabase, targetDb: NodeSqliteDatabase, table: string, spec: Readonly<CopyTableSpec>, counters: EtlCounters }} params 复制参数
 * @returns {number} 复制的行数
 */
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
 * @param {{ sourceDb: NodeSqliteDatabase, targetDb: NodeSqliteDatabase }} params 源库与目标库连接
 * @returns {{ counts: Record<string, number>, resetCounts: Record<string, number>, derivedJson: DerivedJsonSummary, settings: SettingsSummary }} 复制摘要
 */
export function copyAssets({ sourceDb, targetDb }) {
  /** @type {EtlCounters} */
  const counters = { derivedReset: 0, byTable: {} };
  /** @type {Record<string, number>} */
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

/**
 * @param {NodeSqliteDatabase} sourceDb 源库连接
 * @param {NodeSqliteDatabase} targetDb 目标库连接
 * @returns {SettingsSummary} settings 复制摘要
 */
function copySettings(sourceDb, targetDb) {
  const spec = SETTINGS_TABLE;
  validateSourceColumns(sourceDb, 'settings', spec);
  validateTargetColumns(targetDb, 'settings', spec.columns);
  const markers = new Set(LEGACY_SETTING_MARKERS);
  // settings.key/value 是 TEXT 列；SQLOutputValue[] 在此收窄为字符串行。
  const rows = /** @type {Array<{ key: string, value: string }>} */ (
    sourceDb.prepare('SELECT key, value FROM settings ORDER BY rowid').all()
  );
  const insert = targetDb.prepare('INSERT INTO settings (key, value) VALUES (?, ?)');
  /** @type {string[]} */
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

/**
 * @param {NodeSqliteDatabase} db 数据库连接
 * @param {string} table 表名
 * @returns {number} 行数（表不存在时为 0）
 */
function countRows(db, table) {
  if (!tableExists(db, table)) return 0;
  return Number(db.prepare(`SELECT COUNT(*) AS count FROM ${quoteIdent(table)}`).get().count);
}

/**
 * @param {NodeSqliteDatabase} sourceDb 源库连接
 * @returns {Record<string, number>} 重置表源行数
 */
export function resetCounts(sourceDb) {
  /** @type {Record<string, number>} */
  const counts = {};
  for (const table of RESET_TABLES) {
    counts[table] = countRows(sourceDb, table);
  }
  return counts;
}

/**
 * @param {NodeSqliteDatabase} sourceDb 源库连接
 * @returns {Record<string, number>} 跳过表源行数
 */
export function skipCounts(sourceDb) {
  /** @type {Record<string, number>} */
  const counts = {};
  for (const table of SKIP_TABLES) {
    counts[table] = countRows(sourceDb, table);
  }
  return counts;
}

/**
 * @param {NodeSqliteDatabase} db 数据库连接
 * @param {string} table 表名
 * @param {readonly JsonColumnSpec[]} specs 待抽样的 JSON 列
 * @returns {number} 无效 JSON 行数
 */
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
        // 已跳过 null/空串；JSON 列是 TEXT，SQLOutputValue 在此收窄为 string。
        const parsed = JSON.parse(/** @type {string} */ (value));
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
 * @param {NodeSqliteDatabase} sourceDb 源库连接
 * @returns {DerivedJsonSummary} 无效 JSON 总数与按表计数
 */
export function scanDerivedJson(sourceDb) {
  /** @type {Record<string, number>} */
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

/**
 * @param {NodeSqliteDatabase} targetDb 目标库连接
 * @param {Record<string, unknown>} entries app_meta 键值
 * @returns {void}
 */
export function writeAppMeta(targetDb, entries) {
  const now = new Date().toISOString();
  const write = targetDb.prepare(
    `INSERT INTO app_meta (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  );
  for (const [key, value] of Object.entries(entries)) write.run(key, String(value), now);
}
