import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { initDb } from '../src/platform/db.js';
import {
  MIGRATION_COUNT,
  FULL_CHAIN_TABLE_COUNT,
  tableColumnCount,
} from './helpers/structure-baseline.ts';

/*
 * B2-AC-01：baseline 空库应用、PRAGMA 与 docs/schema-3.0.md 逐项一致、
 * 命名/约束/索引/FK/布尔 CHECK，以及 auth_sessions 无运行时读写。
 */
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCHEMA_DOC = path.join(REPO_ROOT, 'docs', 'schema-3.0.md');
const NEW_TABLES = [
  'app_meta',
  'auth_sessions',
  'host_alert_state',
  'service_cert_notice_state',
  'aggregate_expiry_notice_state',
  'mcp_aggregate_expiry_notice_state',
  'pat_tokens',
  'subscription_node_stats',
  'subscription_node_stats_state',
  'ai_request_samples',
];
const LEGACY_COLUMNS = [
  ['resources', 'ai_key'],
  ['resources', 'access_token'],
  ['aggregates', 'cached_content'],
  ['aggregates', 'cached_at'],
];

type Db = ReturnType<typeof initDb>['db'];
type ColumnInfoRow = {
  name: string;
  type: string;
  notnull: number;
  dflt_value: string | null;
  pk: number;
};
type ForeignKeyRow = { table: string; from: string; on_delete: string };

function makeTempDir(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-b2-baseline-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function listTables(db: Db): string[] {
  return db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all()
    .map((row) => row.name) as string[];
}

function tableInfo(db: Db, table: string): ColumnInfoRow[] {
  return db.prepare(`PRAGMA table_info("${table}")`).all() as ColumnInfoRow[];
}

function indexNames(db: Db, table: string): string[] {
  return db
    .prepare(`PRAGMA index_list("${table}")`)
    .all()
    .filter((row) => !String(row.name).startsWith('sqlite_autoindex_'))
    .map((row) => row.name)
    .sort() as string[];
}

function foreignKeys(db: Db, table: string): ForeignKeyRow[] {
  return db.prepare(`PRAGMA foreign_key_list("${table}")`).all() as ForeignKeyRow[];
}

function columnIndexed(db: Db, table: string, column: string): boolean {
  for (const index of indexNames(db, table)) {
    const first = db.prepare(`PRAGMA index_info("${index}")`).all()[0];
    if (first?.name === column) return true;
  }
  const info = tableInfo(db, table);
  return info.some((row) => row.name === column && row.pk > 0);
}

const BOOLEAN_COLUMNS = {
  resources: ['enabled', 'source_auto_update', 'ai_pricing_configured'],
  aggregates: ['enabled', 'hidden'],
  ai_upstream_keys: ['enabled'],
  subscription_states: ['enabled'],
  notification_channels: ['enabled'],
  hosts: ['auto_update', 'alert_enabled', 'offline_notified', 'offline_suppressed'],
  service_monitors: ['notify_enabled', 'enabled'],
  mcp_servers: ['enabled', 'direct_enabled', 'builtin', 'locked'],
  mcp_profiles: ['readonly'],
  mcp_profile_tools: ['enabled'],
  mcp_tool_prefs: ['enabled'],
  mcp_tokens: ['enabled'],
  mcp_aggregations: ['enabled'],
  mcp_aggregation_servers: ['enabled'],
  mcp_aggregation_tools: ['enabled'],
  subscription_checks: ['userinfo_present', 'no_flow'],
  book_source_checks: ['truncated'],
  tvbox_check_runs: ['sample_channels'],
  access_logs: ['is_stream'],
};

function assertBooleanChecks(db: Db, failures: string[]) {
  for (const [table, columns] of Object.entries(BOOLEAN_COLUMNS)) {
    const schemaRow = db
      .prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name = ?")
      .get(table);
    if (schemaRow === undefined) throw new Error(`sqlite_master 缺少表 ${table}`);
    const sql = schemaRow.sql as string;
    for (const column of columns) {
      const pattern = new RegExp(
        `\\b${column}\\b\\s+INTEGER\\s+NOT NULL(?:\\s+DEFAULT\\s+\\S+)?[^,]*CHECK\\s*\\(\\s*${column}\\s+IN\\s*\\(\\s*0\\s*,\\s*1\\s*\\)\\s*\\)`,
        'i',
      );
      if (!pattern.test(sql)) failures.push(`${table}.${column} 缺少 0/1 CHECK`);
    }
  }
}

function assertForeignKeys(db: Db, tables: string[], failures: string[]) {
  for (const table of tables) {
    for (const fk of foreignKeys(db, table)) {
      if (!tables.includes(fk.table)) failures.push(`${table} FK 目标不存在：${fk.table}`);
      if (!fk.on_delete || fk.on_delete === 'NO ACTION') {
        failures.push(`${table}.${fk.from} 缺少显式 ON DELETE`);
      }
      if (!columnIndexed(db, table, fk.from)) {
        failures.push(`${table}.${fk.from} 外键列无索引`);
      }
    }
  }
}

function readDocSections(text: string) {
  const sections: Record<string, string> = {};
  const parts = text.split(/^### /m).slice(1);
  for (const part of parts) {
    const newline = part.indexOf('\n');
    const table = part.slice(0, newline).trim();
    sections[table] = part;
  }
  return sections;
}

function parseDocColumns(section: string) {
  const rows = [];
  for (const line of section.split('\n')) {
    if (!line.startsWith('| ')) continue;
    const cells = line
      .split('|')
      .slice(1, -1)
      .map((cell) => cell.trim());
    if (cells.length < 4) continue;
    if (cells[0] === '列' || /^-+$/.test(cells[0])) continue;
    rows.push(cells.slice(0, 4));
  }
  return rows;
}

function assertDocMatchesPragma(db: Db, text: string, failures: string[]) {
  const sections = readDocSections(text);
  for (const table of listTables(db).filter((name) => name !== 'schema_migrations')) {
    const section = sections[table];
    if (!section) {
      failures.push(`文档缺少表 ${table}`);
      continue;
    }
    const expected = tableInfo(db, table);
    const actual = parseDocColumns(section);
    if (actual.length !== expected.length) {
      failures.push(`${table} 文档列数 ${actual.length} != ${expected.length}`);
      continue;
    }
    expected.forEach((column, index) => {
      const row = actual[index];
      if (row[0] !== column.name) failures.push(`${table} 列名 ${row[0]} != ${column.name}`);
      if (row[1].toUpperCase() !== String(column.type).toUpperCase()) {
        failures.push(`${table}.${column.name} 类型 ${row[1]} != ${column.type}`);
      }
      if (row[2] !== (column.notnull ? '是' : '否')) {
        failures.push(`${table}.${column.name} 非空标记不一致`);
      }
      const expectedDefault = column.dflt_value === null ? '—' : String(column.dflt_value);
      if (row[3] !== expectedDefault) {
        failures.push(`${table}.${column.name} 默认值 ${row[3]} != ${expectedDefault}`);
      }
    });
    const docIndexes = [...section.matchAll(/`(idx_[a-z0-9_]+|uq_[a-z0-9_]+)`/g)].map(
      (match) => match[1],
    );
    const dbIndexes = indexNames(db, table);
    for (const name of dbIndexes) {
      if (!docIndexes.includes(name)) failures.push(`${table} 文档缺少索引 ${name}`);
    }
    const fkLine = section.split('\n').find((line) => line.startsWith('外键：'));
    const docFks = fkLine ? [...fkLine.matchAll(/`([a-z0-9_]+)` → `([a-z0-9_]+)`/g)] : [];
    const docFkSet = new Set(docFks.map((match) => `${match[1]}->${match[2]}`));
    const dbFkSet = new Set(foreignKeys(db, table).map((fk) => `${fk.from}->${fk.table}`));
    if (docFkSet.size !== dbFkSet.size) failures.push(`${table} 文档外键数量与 schema 不一致`);
    for (const key of dbFkSet)
      if (!docFkSet.has(key)) failures.push(`${table} 文档缺少外键 ${key}`);
  }
}

function walkFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isSymbolicLink()) return [];
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walkFiles(full) : [full];
  });
}

test('baseline：空库一次应用、schema_migrations 记录与完整性', (t) => {
  const dataDir = makeTempDir(t);
  const result = initDb({ dataDir });
  const dbPath = path.join(dataDir, 'subdeck.db');
  try {
    assert.equal(result.applied.length, MIGRATION_COUNT);
    assert.equal(result.applied[0].version, '001');
    assert.equal(result.applied[1].version, '002');
    assert.equal(result.applied[2].version, '003');
    assert.equal(result.applied[3].version, '004');
    assert.equal(result.applied[4].version, '005');
    assert.equal(result.applied[5].version, '006');
    assert.equal(result.applied[6].version, '007');
    assert.equal(fs.statSync(dbPath).mode & 0o777, 0o600);
    assert.equal(fs.existsSync(path.join(dataDir, 'secret.key')), false);
    const record = result.db
      .prepare('SELECT version, name, checksum, applied_at FROM schema_migrations')
      .all();
    assert.equal(record.length, MIGRATION_COUNT);
    assert.equal(record[0].version, '001');
    assert.equal(record[0].name, 'baseline_3_0');
    assert.equal(record[1].version, '002');
    assert.equal(record[1].name, 'monitoring_alerts');
    assert.equal(record[2].name, 'aggregate_access_keys');
    assert.equal(record[3].version, '004');
    assert.equal(record[3].name, 'pat_tokens');
    assert.equal(record[4].name, 'subscription_node_stats');
    assert.equal(record[5].version, '006');
    assert.equal(record[5].name, 'monitoring_assertions_events');
    assert.equal(record[6].version, '007');
    assert.equal(record[6].name, 'ai_request_samples');
    assert.match(record[0].applied_at as string, /^\d{4}-\d{2}-\d{2}T/);
    const integrity = result.db.prepare('PRAGMA integrity_check').get();
    assert.ok(integrity);
    assert.equal(integrity.integrity_check, 'ok');
    assert.equal(result.db.prepare('PRAGMA foreign_key_check').all().length, 0);
  } finally {
    result.db.close();
  }
});

test('baseline：表集合/关键列/legacy 列/family_* 与三张新表', (t) => {
  const dataDir = makeTempDir(t);
  const result = initDb({ dataDir });
  try {
    const tables = listTables(result.db);
    assert.equal(tables.length, FULL_CHAIN_TABLE_COUNT);
    assert.equal(
      tables.filter((name) => name !== 'schema_migrations').length,
      FULL_CHAIN_TABLE_COUNT - 1,
    );
    for (const table of NEW_TABLES) assert.equal(tables.includes(table), true);
    assert.equal(tables.includes('family_services'), false);
    assert.equal(tables.includes('family_service_checks'), false);
    for (const [table, column] of LEGACY_COLUMNS) {
      const names = tableInfo(result.db, table).map((row) => row.name);
      assert.equal(names.includes(column), false, `${table}.${column} 不应进入 baseline`);
    }
    assert.equal(tableInfo(result.db, 'resources').length, tableColumnCount('resources'));
    assert.equal(tableInfo(result.db, 'aggregates').length, tableColumnCount('aggregates'));
    assert.equal(tableInfo(result.db, 'access_logs').length, tableColumnCount('access_logs'));
    assert.equal(tableInfo(result.db, 'audit_logs').length, tableColumnCount('audit_logs'));
    assert.equal(tableInfo(result.db, 'hosts').length, tableColumnCount('hosts'));
    assert.equal(
      tableInfo(result.db, 'service_monitors').length,
      tableColumnCount('service_monitors'),
    );
    const authCount = result.db.prepare('SELECT COUNT(*) AS count FROM auth_sessions').get();
    assert.ok(authCount);
    assert.equal(authCount.count, 0);
    const authColumns = tableInfo(result.db, 'auth_sessions').map((row) => row.name);
    assert.deepEqual(authColumns, [
      'id',
      'token_hash',
      'username',
      'created_at',
      'expires_at',
      'last_seen_at',
    ]);
    assert.equal(
      indexNames(result.db, 'auth_sessions').includes('uq_auth_sessions_token_hash'),
      true,
    );
  } finally {
    result.db.close();
  }
});

test('baseline：命名、布尔 CHECK、外键 ON DELETE 与索引', (t) => {
  const dataDir = makeTempDir(t);
  const result = initDb({ dataDir });
  const failures: string[] = [];
  try {
    const tables = listTables(result.db).filter((name) => name !== 'schema_migrations');
    for (const table of tables) {
      assert.match(table, /^[a-z][a-z0-9_]*$/);
      for (const index of indexNames(result.db, table)) {
        if (!/^(idx|uq)_[a-z0-9_]+$/.test(index)) failures.push(`${table} 索引命名非法：${index}`);
      }
    }
    assertBooleanChecks(result.db, failures);
    assertForeignKeys(result.db, tables, failures);
    assert.equal(failures.length, 0, failures.join('\n'));
  } finally {
    result.db.close();
  }
});

test('schema 文档：与 PRAGMA 逐表/逐列/索引/外键一致', (t) => {
  assert.equal(fs.existsSync(SCHEMA_DOC), true, 'docs/schema-3.0.md 缺失');
  const text = fs.readFileSync(SCHEMA_DOC, 'utf8');
  const dataDir = makeTempDir(t);
  const result = initDb({ dataDir });
  try {
    const failures: string[] = [];
    assertDocMatchesPragma(result.db, text, failures);
    assert.equal(failures.length, 0, failures.slice(0, 20).join('\n'));
    assert.match(text, /status: current/);
    assert.match(text, /canonical_for: \["schema-3.0"\]/);
  } finally {
    result.db.close();
  }
});

test('auth_sessions 只允许会话存储模块与 schema/迁移/文档/测试引用', () => {
  const roots = ['src/http', 'src/modules', 'web/src', 'test'];
  const files = [
    path.join(REPO_ROOT, 'server.ts'),
    ...roots
      .flatMap((root) => walkFiles(path.join(REPO_ROOT, root)))
      .filter((file) => /\.(js|mjs|ts|tsx)$/.test(file)),
  ];
  const allowed = new Set(['src/modules/auth/core/session-store.ts']);
  for (const file of files) {
    const rel = path.relative(REPO_ROOT, file).split(path.sep).join('/');
    if (rel.startsWith('test/') || rel.startsWith('src/platform/') || allowed.has(rel)) continue;
    const text = fs.readFileSync(file, 'utf8');
    assert.equal(text.includes('auth_sessions'), false, `${rel} 引用了 auth_sessions`);
  }
});
