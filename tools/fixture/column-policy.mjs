// 列策略：静态检查“schema 列 ↔ 敏感/保留矩阵”双覆盖；
// 运行时识别源库缺列/未声明列，未声明列默认 fail-closed 清空。
import { SENSITIVE_COLUMN_ACTIONS, TABLE_NAMES } from './constants.mjs';
import { PRESERVE_COLUMNS, preservedColumnSet } from './preserve-columns.mjs';
import { EXPECTED_COLUMNS } from './schema-columns.mjs';

export const SETTINGS_VALUE_POLICY =
  'settings.value 按 SENSITIVE_COLUMN_ACTIONS.settings 的 key 策略处理';

export function expectedColumnSet(table) {
  return new Set(EXPECTED_COLUMNS[table] || []);
}

export function sensitiveColumnSet(table) {
  if (table === 'settings') return new Set();
  return new Set(
    Object.entries(SENSITIVE_COLUMN_ACTIONS[table] || {})
      .filter(([, action]) => action && action !== '保留')
      .map(([column]) => column),
  );
}

/** 矩阵/schema/保留清单必须双向覆盖；新增列未声明时这里直接失败。 */
export function assertMatrixCoverage() {
  for (const table of TABLE_NAMES) {
    const expected = EXPECTED_COLUMNS[table];
    if (!Array.isArray(expected) || !expected.length) {
      throw new Error(`schema 未声明表：${table}`);
    }
    const sensitive = sensitiveColumnSet(table);
    const preserve = preservedColumnSet(table);
    const expectedSet = new Set(expected);
    for (const column of expected) {
      let covered;
      if (table === 'settings') {
        covered = column === 'value' || (column === 'key' && preserve.has('key'));
      } else {
        covered = sensitive.has(column) || preserve.has(column);
      }
      if (!covered) throw new Error(`列未在矩阵声明：${table}.${column}`);
    }
    for (const column of sensitive) {
      if (!expectedSet.has(column)) throw new Error(`敏感矩阵列不存在：${table}.${column}`);
      if (preserve.has(column)) throw new Error(`列同时声明敏感与保留：${table}.${column}`);
    }
    for (const column of preserve) {
      if (!expectedSet.has(column)) throw new Error(`保留清单列不存在：${table}.${column}`);
    }
  }
  return true;
}

/** 源库缺列必须拒绝生成（避免旧/异构 schema 静默漏脱敏）。 */
export function assertSourceSchema(db, tableColumns) {
  for (const table of TABLE_NAMES) {
    const actual = new Set(tableColumns(db, table));
    const missing = EXPECTED_COLUMNS[table].filter((column) => !actual.has(column));
    if (missing.length) {
      throw new Error(`源库缺少列：${table}.${missing[0]}；请先升级源库 schema`);
    }
  }
}

/** 源库实际存在、但当前 schema/矩阵未声明的列。 */
export function listUndeclaredColumns(db, table, tableColumns) {
  const expected = expectedColumnSet(table);
  return tableColumns(db, table).filter((name) => !expected.has(name));
}

/** 未声明列的 fail-closed 值：尽量满足 NOT NULL 约束。 */
export function clearValueForColumn(columnInfo = {}) {
  const type = String(columnInfo.type || '').toUpperCase();
  const notNull = Number(columnInfo.notnull) === 1;
  if (/INT|REAL|FLOA|DOUB|NUMERIC|DECIMAL/.test(type)) return 0;
  if (/BLOB/.test(type)) return notNull ? Buffer.alloc(0) : null;
  if (notNull) return '';
  return null;
}

/** 未声明列的值是否已按 clearValueForColumn 清空。 */
export function isClearedColumnValue(columnInfo, value) {
  const expected = clearValueForColumn(columnInfo);
  if (Buffer.isBuffer(expected)) return Buffer.isBuffer(value) && value.length === 0;
  if (expected === null) return value === null || value === undefined;
  return value === expected;
}

export { PRESERVE_COLUMNS };
