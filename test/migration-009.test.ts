// AC-16：009 迁移（密钥限额列 / MCP 版本表 / revision）幂等、旧数据不变、备份恢复与回滚演练。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { Database } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { initDb } from '../src/platform/db.js';
import { createBackup } from '../src/platform/backup.js';
import { restoreBackup } from '../src/platform/restore.js';
import { encryptCiphertext, generateSecretKey, sha256File } from '../src/platform/crypto.js';
import { readMigrations } from '../src/platform/migrations/runner.js';
import { FORBIDDEN_SQL_KEYWORDS, sqlWords } from '../src/platform/migrations/sql-guard.js';
import { PlatformError } from '../src/platform/errors.js';
import {
  MIGRATION_COUNT,
  MIGRATION_VERSIONS,
  FULL_CHAIN_TABLE_COUNT,
  tablesAt,
} from './helpers/structure-baseline.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SQL_DIR = path.join(ROOT, 'dist', 'src', 'platform', 'migrations', 'sql');
const DOC_PATH = path.join(ROOT, 'docs', 'schema-3.0.md');
const OLD_VERSIONS = ['001', '002', '003', '004', '005', '006', '007', '008'];
const NOW = '2026-12-17T00:00:00.000Z';

function tempDir(t: TestContext, label: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `subdeck-migration-009-${label}-`));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function oldMigrationsDir(t: TestContext) {
  const dir = tempDir(t, 'migrations');
  for (const version of OLD_VERSIONS) {
    const name = fs
      .readdirSync(SQL_DIR)
      .find((entry) => entry.startsWith(`${version}_`) && entry.endsWith('.sql'));
    assert.ok(name, `缺少迁移 ${version}`);
    fs.copyFileSync(path.join(SQL_DIR, name), path.join(dir, name));
  }
  return dir;
}

function tableNames(db: Database): string[] {
  return db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all()
    .map((row) => String(row.name));
}

function columns(db: Database, table: string): string[] {
  return db
    .prepare(`PRAGMA table_info("${table}")`)
    .all()
    .map((row) => String(row.name));
}

function seedBaselineRows(db: Database, key: Buffer, legacySchema = false) {
  db.prepare(
    legacySchema
      ? `INSERT INTO aggregates
           (id, slug, name, collection, kind, rule_ids, rule_policies, options, config, enabled, hidden, revision, created_at, updated_at)
         VALUES (1, 'm009-agg', '迁移聚合', '', 'ai', '[]', '{}', '{}', '{"mode":"primary_backup"}', 1, 0, 3, ?, ?)`
      : `INSERT INTO aggregates
           (id, slug, name, kind, rule_ids, rule_policies, options, config, enabled, hidden, revision, created_at, updated_at)
         VALUES (1, 'm009-agg', '迁移聚合', 'ai', '[]', '{}', '{}', '{"mode":"primary_backup"}', 1, 0, 3, ?, ?)`,
  ).run(NOW, NOW);
  db.prepare(
    `INSERT INTO aggregate_access_keys
       (id, aggregate_id, name, remark, key_cipher, key_hint, key_digest, enabled, request_count,
        quota_enabled, quota_rpm, quota_tpm, quota_concurrency, created_at, updated_at)
     VALUES (1, 1, '默认密钥', '', ?, '****abcd', 'digest-m009', 1, 7, 1, 60, 200000, 4, ?, ?)`,
  ).run(encryptCiphertext(key, 'token-m009-sentinel'), NOW, NOW);
  db.prepare(
    `INSERT INTO aggregate_versions
       (aggregate_id, version_no, created_at, actor, source, content_bytes, content_hash, summary, config_json)
     VALUES (1, 1, ?, 'admin', 'manual', 2, 'hash-m009', '{}', '{}')`,
  ).run(NOW);
  db.prepare(
    `INSERT INTO mcp_aggregations (id, name, slug, description, enabled, created_at, updated_at)
     VALUES (1, 'MCP 聚合', 'mcp-m009', '旧描述', 1, ?, ?)`,
  ).run(NOW, NOW);
  db.prepare(
    `INSERT INTO mcp_aggregation_servers
       (id, aggregation_id, name, slug, transport, config_cipher, host, enabled, created_at, updated_at)
     VALUES (1, 1, '成员', 'member', 'http', ?, 'example.invalid', 1, ?, ?)`,
  ).run(encryptCiphertext(key, '{"url":"https://example.invalid"}'), NOW, NOW);
  db.prepare(
    'INSERT INTO mcp_aggregation_tools (aggregation_id, server_id, tool_name, enabled) VALUES (1, 1, ?, 1)',
  ).run('tool-a');
  db.prepare(
    `INSERT INTO access_logs
       (created_at, kind, target_type, target_id, target_name, slug, method, path, status, detail, request_id)
     VALUES (?, 'ai', 'aggregate', 1, '迁移聚合', 'm009-agg', 'POST', '/v1/messages', 200, ?, 'req-m009')`,
  ).run(NOW, JSON.stringify({ request_id: 'req-m009', access_key_id: 1 }));
  db.prepare(
    `INSERT INTO ai_usage_counters (scope_type, scope_id, period_type, period_key, requests, tokens_in, tokens_out, updated_at)
     VALUES ('aggregate', 1, 'day', '2026-12-17', 3, 10, 20, ?)`,
  ).run(NOW);
  db.prepare("INSERT INTO settings (key, value) VALUES ('m009_probe', 'keep-me')").run();
}

function projection(db: Database, table: string, columnsList: string[]) {
  const fields = columnsList.map((name) => `"${name}"`).join(', ');
  return db.prepare(`SELECT ${fields} FROM "${table}" ORDER BY rowid`).all();
}

function oldSchemaColumns(db: Database) {
  const skip = new Map([
    ['aggregate_access_keys', new Set(['budget_json', 'is_legacy'])],
    ['mcp_aggregations', new Set(['revision'])],
    ['aggregates', new Set(['collection', 'access_token', 'access_keys_migrated'])],
    ['resources', new Set(['ai_budget', 'ai_capabilities'])],
  ]);
  const out: Record<string, string[]> = {};
  for (const table of tableNames(db)) {
    if (table === 'schema_migrations' || table === 'mcp_aggregation_versions') continue;
    const dropped = skip.get(table) || new Set<string>();
    out[table] = columns(db, table).filter((name) => !dropped.has(name));
  }
  return out;
}

function seed008(t: TestContext) {
  const dataDir = tempDir(t, 'data');
  const key = generateSecretKey(path.join(dataDir, 'secret.key'));
  const before = initDb({ dataDir, migrationsDir: oldMigrationsDir(t) });
  try {
    seedBaselineRows(before.db, key, true);
    assert.equal(tableNames(before.db).length, tablesAt('008'));
    assert.equal(columns(before.db, 'aggregate_access_keys').includes('budget_json'), false);
    assert.equal(columns(before.db, 'mcp_aggregations').includes('revision'), false);
    assert.equal(tableNames(before.db).includes('mcp_aggregation_versions'), false);
    const schema = oldSchemaColumns(before.db);
    const data: Record<string, unknown[]> = {};
    for (const [table, cols] of Object.entries(schema))
      data[table] = projection(before.db, table, cols);
    return { dataDir, key, schema, data };
  } finally {
    before.db.close();
  }
}

function assertLegacyUnchanged(db: Database, seed: ReturnType<typeof seed008>) {
  for (const [table, cols] of Object.entries(seed.schema)) {
    assert.deepEqual(
      projection(db, table, cols),
      seed.data[table],
      `${table} 既有数据必须原样保留`,
    );
  }
}

function assertNewSchemaObjects(db: Database) {
  assert.equal(tableNames(db).length, FULL_CHAIN_TABLE_COUNT);
  assert.equal(tableNames(db).includes('plugins'), false);
  assert.equal(tableNames(db).includes('plugin_aggregate_bindings'), false);
  assert.equal(tableNames(db).includes('mcp_aggregation_versions'), true);
  assert.equal(columns(db, 'aggregate_access_keys').includes('budget_json'), true);
  assert.equal(columns(db, 'mcp_aggregations').includes('revision'), true);
  assert.equal(
    (db.prepare('SELECT COUNT(*) AS n FROM mcp_aggregation_versions').get() as { n: number }).n,
    0,
  );
  assert.equal(db.prepare('PRAGMA integrity_check').get()?.integrity_check, 'ok');
  assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
}

function assertNewSchema(db: Database) {
  assertNewSchemaObjects(db);
  const keyRow = db
    .prepare(
      'SELECT budget_json, quota_rpm, quota_tpm, quota_concurrency, request_count FROM aggregate_access_keys WHERE id = 1',
    )
    .get() as { budget_json: string | null; quota_rpm: number; request_count: number };
  assert.equal(keyRow.budget_json, null);
  assert.equal(keyRow.quota_rpm, 60);
  assert.equal(keyRow.request_count, 7);
  const agg = db
    .prepare('SELECT revision, description FROM mcp_aggregations WHERE id = 1')
    .get() as { revision: number; description: string };
  assert.equal(agg.revision, 1);
  assert.equal(agg.description, '旧描述');
}

test('AC-16 009 只追加：008 基线升级数据不变、新对象默认值正确、重复应用幂等', (t) => {
  const seed = seed008(t);
  const upgraded = initDb({ dataDir: seed.dataDir, migrationsDir: SQL_DIR });
  try {
    assert.deepEqual(
      upgraded.applied.map((item) => item.version),
      MIGRATION_VERSIONS.slice(8),
    );
    assert.deepEqual(
      upgraded.skipped.map((item) => item.version),
      OLD_VERSIONS,
    );
    assertLegacyUnchanged(upgraded.db, seed);
    assertNewSchema(upgraded.db);
  } finally {
    upgraded.db.close();
  }
  const again = initDb({ dataDir: seed.dataDir, migrationsDir: SQL_DIR });
  try {
    assert.deepEqual(again.applied, []);
    assert.deepEqual(
      again.skipped.map((item) => item.version),
      [...MIGRATION_VERSIONS],
    );
    assertNewSchema(again.db);
  } finally {
    again.db.close();
  }
});

test('AC-16 空库应用 001–010 且再次 initDb 幂等', (t) => {
  const dataDir = tempDir(t, 'empty');
  const first = initDb({ dataDir, migrationsDir: SQL_DIR });
  try {
    assert.deepEqual(
      first.applied.map((item) => item.version),
      [...MIGRATION_VERSIONS],
    );
    assertNewSchemaObjects(first.db);
  } finally {
    first.db.close();
  }
  const second = initDb({ dataDir, migrationsDir: SQL_DIR });
  try {
    assert.deepEqual(second.applied, []);
    assert.equal(second.skipped.length, MIGRATION_COUNT);
  } finally {
    second.db.close();
  }
});

test('AC-16 旧迁移集（001–008）面对 009 库 fail-fast 且不改库', (t) => {
  const dataDir = tempDir(t, 'downgrade');
  const initial = initDb({ dataDir, migrationsDir: SQL_DIR });
  initial.db.close();
  const dbPath = path.join(dataDir, 'subdeck.db');
  const beforeSha = sha256File(dbPath);
  assert.throws(
    () => initDb({ dataDir, migrationsDir: oldMigrationsDir(t) }),
    (error: unknown) => error instanceof PlatformError && error.code === 'MIGRATION_FILE_MISSING',
  );
  assert.equal(sha256File(dbPath), beforeSha);
  const check = new Database(dbPath, { readOnly: true });
  try {
    assert.equal(
      (check.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get() as { n: number }).n,
      MIGRATION_COUNT,
    );
  } finally {
    check.close();
  }
});

test('AC-16 备份/恢复往返包含 009 新表/列数据且 manifest 计数一致', (t) => {
  const dataDir = tempDir(t, 'backup-data');
  generateSecretKey(path.join(dataDir, 'secret.key'));
  const source = initDb({ dataDir, migrationsDir: SQL_DIR });
  try {
    seedBaselineRows(source.db, fs.readFileSync(path.join(dataDir, 'secret.key')));
    source.db
      .prepare(
        `INSERT INTO mcp_aggregation_versions
           (aggregation_id, version_no, created_at, actor, source, content_bytes, content_hash, summary, config_json)
         VALUES (1, 2, ?, 'admin', 'manual', 10, 'mcp-hash', '{"changed":[]}', '{"description":"旧描述","members":[],"tools":[]}')`,
      )
      .run(NOW);
    source.db
      .prepare(`UPDATE aggregate_access_keys SET budget_json = ? WHERE id = 1`)
      .run(
        JSON.stringify({ enabled: true, dailyTokens: 100, softPercent: 80, hardAction: 'reject' }),
      );
  } finally {
    source.db.close();
  }
  const backupDir = path.join(tempDir(t, 'backup'), 'bundle');
  createBackup({ dataDir, backupDir, appVersion: '4.22.0' });
  const manifest = JSON.parse(fs.readFileSync(path.join(backupDir, 'manifest.json'), 'utf8'));
  assert.equal(manifest.integrity.integrity, 'ok');
  assert.equal(manifest.table_count, FULL_CHAIN_TABLE_COUNT);
  assert.equal(manifest.row_counts.mcp_aggregation_versions, 1);
  const target = path.join(tempDir(t, 'restore'), 'data');
  fs.mkdirSync(target, { recursive: true });
  const restored = restoreBackup({ backupDir, dataDir: target, force: true });
  assert.equal(restored.integrity, 'ok');
  assert.equal(restored.row_counts.mcp_aggregation_versions, 1);
  const check = initDb({ dataDir: target, migrationsDir: SQL_DIR });
  try {
    assert.deepEqual(check.applied, []);
    assert.equal(check.skipped.length, MIGRATION_COUNT);
    const version = check.db
      .prepare(
        'SELECT version_no, content_hash FROM mcp_aggregation_versions WHERE aggregation_id = 1',
      )
      .get() as { version_no: number; content_hash: string };
    assert.equal(version.version_no, 2);
    assert.equal(version.content_hash, 'mcp-hash');
    const budget = check.db
      .prepare('SELECT budget_json FROM aggregate_access_keys WHERE id = 1')
      .get() as { budget_json: string };
    assert.equal(JSON.parse(budget.budget_json).dailyTokens, 100);
    assert.equal(
      (
        check.db.prepare('SELECT revision FROM mcp_aggregations WHERE id = 1').get() as {
          revision: number;
        }
      ).revision,
      1,
    );
  } finally {
    check.db.close();
  }
});

test('AC-16 回滚演练：009 升级前成对备份可恢复到 007/008 等价旧库形态', (t) => {
  const seed = seed008(t);
  const backupDir = path.join(tempDir(t, 'pre009-backup'), 'bundle');
  createBackup({ dataDir: seed.dataDir, backupDir, appVersion: '4.22.0' });
  const manifest = JSON.parse(fs.readFileSync(path.join(backupDir, 'manifest.json'), 'utf8'));
  assert.equal(manifest.table_count, tablesAt('008'));
  assert.equal(manifest.secret_key.present, true);
  const upgraded = initDb({ dataDir: seed.dataDir, migrationsDir: SQL_DIR });
  assert.deepEqual(
    upgraded.applied.map((item) => item.version),
    MIGRATION_VERSIONS.slice(8),
  );
  upgraded.db.close();
  const rollbackDir = path.join(tempDir(t, 'rollback'), 'data');
  fs.mkdirSync(rollbackDir, { recursive: true });
  restoreBackup({ backupDir, dataDir: rollbackDir, force: true });
  const db = new Database(path.join(rollbackDir, 'subdeck.db'), { readOnly: true });
  try {
    assert.equal(tableNames(db).length, tablesAt('008'));
    assert.equal(tableNames(db).includes('mcp_aggregation_versions'), false);
    assert.equal(columns(db, 'aggregate_access_keys').includes('budget_json'), false);
    assert.equal(columns(db, 'mcp_aggregations').includes('revision'), false);
    assert.equal(db.prepare('PRAGMA integrity_check').get()?.integrity_check, 'ok');
    assert.equal(
      (db.prepare("SELECT value FROM settings WHERE key = 'm009_probe'").get() as { value: string })
        .value,
      'keep-me',
    );
    assert.equal(
      (db.prepare('SELECT COUNT(*) AS n FROM aggregate_versions').get() as { n: number }).n,
      1,
    );
  } finally {
    db.close();
  }
  assert.equal(fs.existsSync(path.join(rollbackDir, 'secret.key')), true);
  assert.equal(fs.statSync(path.join(rollbackDir, 'secret.key')).size, 32);
});

test('AC-16 迁移 SQL 与文档：009/010 登记、非破坏、无事务/PRAGMA、校验和稳定', () => {
  const migrations = readMigrations(SQL_DIR);
  assert.equal(migrations.length, MIGRATION_COUNT);
  const last = migrations[8];
  assert.equal(last.version, '009');
  assert.equal(last.name, 'key_budgets_mcp_versions');
  assert.equal(last.file, '009_key_budgets_mcp_versions.sql');
  assert.equal(last.checksum, sha256File(path.join(SQL_DIR, last.file)));
  const dropL1 = migrations[11];
  assert.equal(dropL1.version, '012');
  assert.equal(dropL1.name, 'drop_l1_plugins');
  assert.equal(dropL1.file, '012_drop_l1_plugins.sql');
  const latest = migrations[12];
  assert.equal(latest.version, '013');
  assert.equal(latest.name, 'plugin_display_name');
  assert.equal(latest.file, '013_plugin_display_name.sql');
  assert.equal(latest.checksum, sha256File(path.join(SQL_DIR, latest.file)));
  const words = new Set(sqlWords(last.sql));
  for (const keyword of FORBIDDEN_SQL_KEYWORDS) assert.equal(words.has(keyword), false, keyword);
  for (const pattern of [
    /\bDROP\s+(?:TABLE|INDEX|COLUMN)\b/i,
    /\bDELETE\s+FROM\b/i,
    /\bUPDATE\s+\w+\s+SET\b/i,
    /\bINSERT\s+INTO\b/i,
    /\bRENAME\b/i,
  ]) {
    assert.equal(pattern.test(last.sql), false, `009 不得包含 ${pattern}`);
  }
  for (const required of [
    'ALTER TABLE aggregate_access_keys ADD COLUMN budget_json TEXT',
    'ALTER TABLE mcp_aggregations ADD COLUMN revision INTEGER NOT NULL DEFAULT 1',
    'CREATE TABLE mcp_aggregation_versions',
  ]) {
    assert.ok(last.sql.includes(required), `009 缺少：${required}`);
  }
  const doc = fs.readFileSync(DOC_PATH, 'utf8');
  for (const term of [
    'key_budgets_mcp_versions',
    '010_plugins.sql',
    '012_drop_l1_plugins.sql',
    '001–024',
    '### mcp_aggregation_versions',
    '### host_plugins',
    'budget_json',
    '| revision | INTEGER | 是 | 1 |',
    'ON DELETE CASCADE',
  ]) {
    assert.ok(doc.includes(term), `schema 文档缺少：${term}`);
  }
  // 4.26.0 起 L1 两表小节随迁移 012 删除。
  assert.equal(doc.includes('### plugins'), false, 'schema 文档不得再列 L1 plugins 小节');
  assert.equal(
    doc.includes('### plugin_aggregate_bindings'),
    false,
    'schema 文档不得再列 L1 绑定表小节',
  );
});

test('AC-16 迁移登记：4.30.0 追加 014（聚合目标按对外名展开），不改表结构', () => {
  const migrations = readMigrations(SQL_DIR);
  const targetMappings = migrations[13];
  assert.equal(targetMappings.version, '014');
  assert.equal(targetMappings.name, 'ai_target_mappings');
  assert.equal(targetMappings.file, '014_ai_target_mappings.sql');
  assert.equal(targetMappings.checksum, sha256File(path.join(SQL_DIR, targetMappings.file)));
  const words = new Set(sqlWords(targetMappings.sql));
  for (const keyword of FORBIDDEN_SQL_KEYWORDS) assert.equal(words.has(keyword), false, keyword);
  for (const pattern of [
    /\bALTER\s+TABLE\b/i,
    /\bCREATE\s+TABLE\b/i,
    /\bDROP\s+(?:TABLE|INDEX|COLUMN)\b/i,
  ]) {
    assert.equal(pattern.test(targetMappings.sql), false, `014 不得改表结构：${pattern}`);
  }
});
