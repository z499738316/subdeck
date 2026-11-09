// 生成后自检：结构/行数/FK/敏感扫描/密文可解性/源值残留/未声明列。
import { HASH_COLUMNS, TABLE_NAMES } from './constants.mjs';
import { addScanHits, emptyScan, scanDatabase, scanManifestText, scanTextValues } from './scan.mjs';
import { countSensitiveEquality } from './sensitive-equality.mjs';
import { clearValueForColumn, expectedColumnSet } from './column-policy.mjs';

export { addScanHits, emptyScan, scanDatabase, scanManifestText };

export function collectRowCounts(db) {
  const counts = {};
  for (const table of TABLE_NAMES) {
    counts[table] = Number(
      db.prepare(`SELECT COUNT(*) AS n FROM "${table.replace(/"/g, '""')}"`).get().n,
    );
  }
  return counts;
}

export function collectSchemaObjects(db) {
  return db
    .prepare(
      "SELECT type, name, sql FROM sqlite_master WHERE type IN ('index','trigger') AND name NOT LIKE 'sqlite_%' ORDER BY type, name",
    )
    .all()
    .map((row) => ({ type: row.type, name: row.name, sql: String(row.sql || '') }));
}

export function countBusinessTables(db) {
  const rows = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all();
  const names = rows.map((row) => row.name);
  return { names, count: names.length, expected: TABLE_NAMES.slice().sort() };
}

function undeclaredColumnInfo(db, table) {
  const expected = expectedColumnSet(table);
  return db
    .prepare(`PRAGMA table_info("${table.replace(/"/g, '""')}")`)
    .all()
    .filter((info) => !expected.has(info.name));
}

function isClearedValue(info, value) {
  const expected = clearValueForColumn(info);
  if (Buffer.isBuffer(expected)) {
    return Buffer.isBuffer(value) && value.length === 0;
  }
  if (expected === null) return value === null || value === undefined;
  return value === expected;
}

function checkUndeclaredCleared(db) {
  let columns = 0;
  let dirty = 0;
  for (const table of TABLE_NAMES) {
    for (const info of undeclaredColumnInfo(db, table)) {
      columns += 1;
      for (const value of columnValuesAny(db, table, info.name)) {
        if (!isClearedValue(info, value)) dirty += 1;
      }
    }
  }
  return { columns, dirty };
}

function* columnValuesAny(db, table, column) {
  const statement = db.prepare(
    `SELECT "${column.replace(/"/g, '""')}" AS value FROM "${table.replace(/"/g, '""')}"`,
  );
  for (const row of statement.iterate()) yield row.value;
}

export function verifyFixture({ sourceDb, outputDb, key, sourceShaBefore, sourceShaAfter }) {
  const errors = [];
  const tables = countBusinessTables(outputDb);
  if (tables.count !== 35 || tables.names.join(',') !== tables.expected.join(',')) {
    errors.push('业务表数量或表名与预期不一致');
  }
  const sourceCounts = collectRowCounts(sourceDb);
  const outputCounts = collectRowCounts(outputDb);
  for (const table of TABLE_NAMES) {
    if (sourceCounts[table] !== outputCounts[table]) errors.push(`行数不一致：${table}`);
  }
  const integrity = outputDb.prepare('PRAGMA integrity_check').get();
  const integrityValue = String(Object.values(integrity || {})[0] ?? '');
  if (integrityValue !== 'ok') errors.push('输出库 integrity_check 非 ok');
  const foreignKeys = outputDb.prepare('PRAGMA foreign_key_check').all().length;
  if (foreignKeys !== 0) errors.push('输出库 foreign_key_check 非 0');
  const sourceObjects = JSON.stringify(collectSchemaObjects(sourceDb));
  const outputObjects = JSON.stringify(collectSchemaObjects(outputDb));
  if (sourceObjects !== outputObjects) errors.push('索引/触发器 SQL 与源不一致');
  if (sourceShaBefore && sourceShaAfter && sourceShaBefore !== sourceShaAfter) {
    errors.push('源库 SHA256 发生变化');
  }
  const scan = addScanHits(scanDatabase(outputDb, key));
  if (scan.hits !== 0) errors.push('敏感扫描命中非 0');
  const undeclared = checkUndeclaredCleared(outputDb);
  if (undeclared.dirty !== 0) errors.push('未声明列存在未清空值');
  const equality = countSensitiveEquality(sourceDb, outputDb);
  if (equality.hits !== 0) errors.push('源敏感值残留命中非 0');
  return {
    ok: errors.length === 0,
    errors,
    row_counts: outputCounts,
    source_row_counts: sourceCounts,
    table_count: tables.count,
    integrity_check: integrityValue,
    foreign_key_check: foreignKeys,
    scan,
    undeclared_columns: undeclared.columns,
    undeclared_dirty_values: undeclared.dirty,
    sensitive_equality_hits: equality.hits,
    sensitive_equality_columns: equality.columns,
  };
}

// 兼容旧调用：仅返回命中计数。
export function countSensitiveEqualityHits(sourceDb, outputDb) {
  return countSensitiveEquality(sourceDb, outputDb).hits;
}

// 供 fixture-snapshot 在写 manifest 前复核文本片段。
export function scanText(text) {
  const scan = emptyScan();
  scanTextValues(text, scan, { skipLongHex: true, structured: false });
  return addScanHits(scan);
}

export { HASH_COLUMNS };
