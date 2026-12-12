/*
 * 2.10.2 → 3.0 迁移后校验（B2-AC-03 / R11）。
 *
 * - 复制表计数一致、重置表 0、审计一致、settings 计数一致；
 * - slug/Token 哈希/密文/订阅名/监控目标集合一致（只对外输出 SHA256）；
 * - 目标 integrity_check=ok、foreign_key_check 为空；
 * - 显式 ID 复制后逐表插入探针（事务内 ROLLBACK），自增 ID 必须大于当前最大值。
 */
import crypto from 'node:crypto';
import type { PlatformDatabase, SqlValue } from '../../types/db.js';
import { PlatformError } from '../errors.js';
import { CIPHERTEXT_COLUMNS, SETTINGS_CIPHERTEXT_KEYS, sha256Hex } from '../crypto.js';
import { RESET_TABLES } from './plan.js';

export type TableInfoColumn = {
  name: string;
  type: string;
  pk: SqlValue;
  notnull: SqlValue;
  dflt_value: SqlValue;
};

function quoteIdent(name: unknown): string {
  return `"${String(name).replace(/"/g, '""')}"`;
}

function tableExists(db: PlatformDatabase, table: string): boolean {
  return Boolean(
    db.prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = ?").get(table),
  );
}

export function countRows(db: PlatformDatabase, table: string): number {
  if (!tableExists(db, table)) return 0;
  const row = db.prepare(`SELECT COUNT(*) AS count FROM ${quoteIdent(table)}`).get() as {
    count: number;
  };
  return Number(row.count);
}

function fail(code: string, message: string, extra: Record<string, unknown> = {}): PlatformError {
  return new PlatformError(code, message, extra);
}

export function verifyCounts({
  sourceDb,
  targetDb,
  copyCounts,
  settingsCopied,
}: {
  sourceDb: PlatformDatabase;
  targetDb: PlatformDatabase;
  copyCounts: Record<string, number>;
  settingsCopied: number;
}): void {
  for (const [table, expected] of Object.entries(copyCounts)) {
    const actual = countRows(targetDb, table);
    if (actual !== expected) {
      throw fail('MIGRATOR_COUNT_MISMATCH', `复制表计数不一致（表 ${table}）`, { table });
    }
  }
  for (const table of RESET_TABLES) {
    const actual = countRows(targetDb, table);
    if (actual !== 0) {
      throw fail('MIGRATOR_RESET_NOT_EMPTY', `派生/历史表未重置（表 ${table}）`, { table });
    }
  }
  if (countRows(targetDb, 'audit_logs') !== countRows(sourceDb, 'audit_logs')) {
    throw fail('MIGRATOR_COUNT_MISMATCH', 'audit_logs 计数不一致', { table: 'audit_logs' });
  }
  if (countRows(targetDb, 'settings') !== settingsCopied) {
    throw fail('MIGRATOR_COUNT_MISMATCH', 'settings 计数不一致', { table: 'settings' });
  }
}

function values(db: PlatformDatabase, sql: string, params: readonly SqlValue[] = []): string[] {
  return db
    .prepare(sql)
    .all(...params)
    .map((row) => String(Object.values(row)[0]));
}

function pairValues(db: PlatformDatabase, sql: string): string[] {
  return db
    .prepare(sql)
    .all()
    .map((row) => `${row.first}:${row.second}`);
}

function ciphertextValues(db: PlatformDatabase): string[] {
  const out: string[] = [];
  for (const { table, column } of CIPHERTEXT_COLUMNS) {
    if (!tableExists(db, table)) continue;
    out.push(
      ...values(
        db,
        `SELECT ${quoteIdent(column)} AS value FROM ${quoteIdent(table)} WHERE ${quoteIdent(column)} IS NOT NULL AND ${quoteIdent(column)} <> ''`,
      ),
    );
  }
  if (tableExists(db, 'settings')) {
    for (const key of SETTINGS_CIPHERTEXT_KEYS) {
      out.push(...values(db, "SELECT value FROM settings WHERE key = ? AND value <> ''", [key]));
    }
  }
  return out;
}

export function collectSets(db: PlatformDatabase): Record<string, string[]> {
  return {
    resource_slugs: values(db, 'SELECT slug FROM resources'),
    aggregate_slugs: values(db, 'SELECT slug FROM aggregates'),
    mcp_server_slugs: values(db, 'SELECT slug FROM mcp_servers'),
    mcp_aggregation_slugs: values(db, 'SELECT slug FROM mcp_aggregations'),
    mcp_member_keys: pairValues(
      db,
      'SELECT aggregation_id AS first, slug AS second FROM mcp_aggregation_servers',
    ),
    token_hashes: [
      ...values(db, 'SELECT token_hash FROM hosts'),
      ...values(db, 'SELECT token_hash FROM mcp_tokens'),
    ],
    ciphertexts: ciphertextValues(db),
    subscription_names: [
      ...values(db, 'SELECT name FROM subscription_states'),
      ...values(db, 'SELECT name FROM subscription_access_tokens'),
    ],
    monitor_targets: [
      ...values(db, 'SELECT target_cipher FROM service_monitors'),
      ...values(db, 'SELECT target_summary_cipher FROM service_monitors'),
    ],
  };
}

function normalize(list: readonly string[]): string[] {
  return [...list].sort();
}

export function verifySets({
  sourceDb,
  targetDb,
}: {
  sourceDb: PlatformDatabase;
  targetDb: PlatformDatabase;
}): Record<string, string | number> {
  const source = collectSets(sourceDb);
  const target = collectSets(targetDb);
  const hashes: Record<string, string | number> = {};
  for (const name of Object.keys(source)) {
    const left = normalize(source[name]);
    const right = normalize(target[name]);
    if (JSON.stringify(left) !== JSON.stringify(right)) {
      throw fail('MIGRATOR_SET_MISMATCH', `迁移集合不一致（${name}）`, { detail: { set: name } });
    }
    hashes[`${name}_sha256`] = sha256Hex(JSON.stringify(left));
    hashes[`${name}_count`] = left.length;
  }
  return hashes;
}

function autoincrementTables(db: PlatformDatabase): string[] {
  // sqlite_master.name 是 TEXT 列；SQLOutputValue[] 在此收窄为 string[]。
  return db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND sql LIKE '%AUTOINCREMENT%' ORDER BY name",
    )
    .all()
    .map((row) => row.name) as string[];
}

function booleanColumns(createSql: SqlValue | undefined): Set<string> {
  const names = new Set<string>();
  const pattern = /CHECK\s*\(\s*"?([A-Za-z0-9_]+)"?\s+IN\s*\(\s*0\s*,\s*1\s*\)\s*\)/gi;
  let match = pattern.exec(String(createSql || ''));
  while (match) {
    names.add(match[1]);
    match = pattern.exec(String(createSql || ''));
  }
  return names;
}

function probeValue(column: TableInfoColumn, booleans: Set<string>): SqlValue {
  if (booleans.has(column.name)) return 1;
  const type = String(column.type || '').toUpperCase();
  if (type.includes('INT')) return crypto.randomInt(1_000_000_000, 2_000_000_000);
  if (type.includes('REAL') || type.includes('FLOA') || type.includes('DOUB')) {
    return 1_000_000_000 + crypto.randomInt(1, 1_000_000) / 1000;
  }
  if (type.includes('BLOB')) return crypto.randomBytes(8);
  return `__b2_probe_${crypto.randomBytes(6).toString('hex')}__`;
}

function probeTable(db: PlatformDatabase, table: string): void {
  // PRAGMA table_info 的 name/type 是 TEXT 列；SQLOutputValue[] 在此收窄为行类型（边界断言）。
  const columns = db.prepare(`PRAGMA table_info(${quoteIdent(table)})`).all() as TableInfoColumn[];
  const createSql = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(table)?.sql;
  const booleans = booleanColumns(createSql);
  const required = columns.filter(
    (column) => !column.pk && column.notnull === 1 && column.dflt_value === null,
  );
  const names = required.map((column) => column.name);
  const sql = `INSERT INTO ${quoteIdent(table)} (${names.map(quoteIdent).join(', ')}) VALUES (${names.map(() => '?').join(', ')})`;
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec('PRAGMA defer_foreign_keys = ON');
    const maxRow = db
      .prepare(`SELECT COALESCE(MAX(rowid), 0) AS max FROM ${quoteIdent(table)}`)
      .get() as { max: number };
    const max = Number(maxRow.max);
    const info = db.prepare(sql).run(...required.map((column) => probeValue(column, booleans)));
    const inserted = Number(info.lastInsertRowid);
    if (!(inserted > max)) {
      throw fail('MIGRATOR_AUTOINCREMENT_INVALID', `自增 ID 回绕（表 ${table}）`, { table });
    }
  } finally {
    db.exec('ROLLBACK');
  }
}

export function verifyAutoincrement(db: PlatformDatabase): string[] {
  const tables = autoincrementTables(db);
  for (const table of tables) probeTable(db, table);
  return tables;
}

export function verifyTargetIntegrity(db: PlatformDatabase): {
  integrity: string;
  foreign_keys: string;
} {
  const integrity = db
    .prepare('PRAGMA integrity_check')
    .all()
    .map((row) => row.integrity_check)
    .join('; ');
  if (integrity !== 'ok') {
    throw fail('MIGRATOR_TARGET_INTEGRITY', '目标库 integrity_check 未通过');
  }
  const foreignKeys = db.prepare('PRAGMA foreign_key_check').all();
  if (foreignKeys.length) {
    throw fail(
      'MIGRATOR_FOREIGN_KEY_CHECK',
      `目标库 foreign_key_check 有 ${foreignKeys.length} 条冲突`,
      { detail: { count: foreignKeys.length } },
    );
  }
  return { integrity: 'ok', foreign_keys: 'ok' };
}
