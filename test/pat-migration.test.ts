/*
 * PAT 迁移（AC-01/11）：004 只新增 pat_tokens/索引；旧表/旧数据不变；
 * 重复执行幂等；旧迁移集面对已迁移库 fail-fast（MIGRATION_FILE_MISSING）。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { initDb } from '../src/platform/db.js';
import type { PlatformDatabase } from '../src/types/db.js';
import { MIGRATION_COUNT, MIGRATION_VERSIONS } from './helpers/structure-baseline.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const SQL_DIR = path.join(REPO_ROOT, 'dist', 'src', 'platform', 'migrations', 'sql');

const NEW_006_TABLES = [
  'monitor_maintenance_windows',
  'monitor_maintenance_notify_state',
  'status_page_events',
  'status_page_event_updates',
  'resource_change_notify_state',
];

function makeTempDir(t: TestContext, label: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `subdeck-pat-${label}-`));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function oldMigrationsDir(t: TestContext) {
  const dir = makeTempDir(t, 'old-migrations');
  for (const name of [
    '001_baseline_3_0.sql',
    '002_monitoring_alerts.sql',
    '003_aggregate_access_keys.sql',
  ]) {
    fs.copyFileSync(path.join(SQL_DIR, name), path.join(dir, name));
  }
  return dir;
}

function tableColumns(db: PlatformDatabase, table: string) {
  return db
    .prepare(`PRAGMA table_info("${table}")`)
    .all()
    .map((row) => row.name);
}

function tableNames(db: PlatformDatabase) {
  return db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all()
    .map((row) => String(row.name));
}

function seedOldSchema(t: TestContext) {
  const dataDir = makeTempDir(t, 'data');
  const before = initDb({ dataDir, migrationsDir: oldMigrationsDir(t) });
  assert.deepEqual(
    before.applied.map((item) => item.version),
    ['001', '002', '003'],
  );
  const oldTables = tableNames(before.db).filter(
    (name: string) =>
      ![
        'pat_tokens',
        'subscription_node_stats',
        'subscription_node_stats_state',
        'tvbox_cache',
      ].includes(name),
  );
  const resourcesColumns = tableColumns(before.db, 'resources').filter(
    (name) =>
      !['ai_allow_private', 'ai_key_strategy', 'ai_budget', 'ai_capabilities'].includes(
        String(name),
      ),
  );
  const aggregatesColumns = tableColumns(before.db, 'aggregates').filter(
    (name) => !['collection', 'access_token', 'access_keys_migrated'].includes(String(name)),
  );
  before.db
    .prepare('INSERT INTO settings (key, value) VALUES (?, ?)')
    .run('pat_migration_probe', 'keep-me');
  before.db.close();
  return { dataDir, oldTables, resourcesColumns, aggregatesColumns };
}

function assertPatTokensSchema(db: PlatformDatabase) {
  assert.deepEqual(tableColumns(db, 'pat_tokens'), [
    'id',
    'name',
    'permission',
    'token_hash',
    'created_at',
    'expires_at',
    'last_used_at',
    'revoked_at',
  ]);
  const indexes = db
    .prepare('PRAGMA index_list("pat_tokens")')
    .all()
    .map((row) => String(row.name))
    .filter((name: string) => !name.startsWith('sqlite_autoindex_'))
    .sort();
  assert.deepEqual(indexes, [
    'idx_pat_tokens_revoked_at',
    'uq_pat_tokens_name_active',
    'uq_pat_tokens_token_hash',
  ]);
  for (const forbidden of ['token', 'token_prefix', 'token_hint', 'last4', 'key_cipher']) {
    assert.equal(tableColumns(db, 'pat_tokens').includes(forbidden), false);
  }
}

test('004 只新增表/索引：旧表/旧数据不变，重复执行幂等', (t) => {
  const { dataDir, oldTables, resourcesColumns, aggregatesColumns } = seedOldSchema(t);
  const upgraded = initDb({ dataDir });
  assert.deepEqual(
    upgraded.applied.map((item) => item.version),
    MIGRATION_VERSIONS.slice(3),
  );
  assert.deepEqual(
    tableNames(upgraded.db).filter(
      (name: string) =>
        ![
          'pat_tokens',
          'subscription_node_stats',
          'subscription_node_stats_state',
          ...NEW_006_TABLES,
          'ai_request_samples',
          'mcp_aggregation_versions',
          'host_plugins',
          'host_plugin_versions',
          'host_plugin_configs',
          'subscription_speedtest_results', // 015
          'ai_workbench_capabilities', // 016
          'ai_workbench_agents', // 017
          'ai_workbench_conversations',
          'ai_workbench_runs',
          'ai_workbench_messages',
          'ai_workbench_run_events',
          'ai_workbench_proposals', // 018
          'ai_workbench_knowledge_chunks',
          'ai_workbench_triggers', // 019
          'ai_trigger_delivery_records', // 020
          'ai_workbench_outputs', // 022
          'ai_workbench_external_mcp_grants', // 023
        ].includes(name),
    ),
    oldTables,
  );
  assert.deepEqual(tableColumns(upgraded.db, 'resources'), resourcesColumns);
  assert.deepEqual(tableColumns(upgraded.db, 'aggregates'), aggregatesColumns);
  const probeSql = "SELECT value FROM settings WHERE key = 'pat_migration_probe'";
  const probe = upgraded.db.prepare(probeSql).get();
  assert.ok(probe, '缺少 pat_migration_probe 设置行');
  assert.equal(probe.value, 'keep-me');
  assertPatTokensSchema(upgraded.db);
  upgraded.db.close();

  const again = initDb({ dataDir });
  assert.deepEqual(again.applied, []);
  assert.deepEqual(
    again.skipped.map((item) => item.version),
    [...MIGRATION_VERSIONS],
  );
  again.db.close();
});

test('旧迁移集面对已迁移库：MIGRATION_FILE_MISSING fail-fast，不改库', (t) => {
  const dataDir = makeTempDir(t, 'data');
  const initial = initDb({ dataDir });
  initial.db.close();
  assert.throws(
    () => initDb({ dataDir, migrationsDir: oldMigrationsDir(t) }),
    (error) => (error as { code?: string })?.code === 'MIGRATION_FILE_MISSING',
  );
  const check = initDb({ dataDir });
  assert.equal(check.applied.length, 0);
  assert.equal(check.skipped.length, MIGRATION_COUNT);
  const countRow = check.db
    .prepare("SELECT COUNT(*) AS c FROM schema_migrations WHERE version = '004'")
    .get();
  assert.ok(countRow, '缺少 schema_migrations 计数行');
  assert.equal(countRow.c, 1);
  assert.equal(tableNames(check.db).includes('pat_tokens'), true);
  check.db.close();
});

test('名称唯一性口径：未吊销不区分大小写唯一（含过期），已吊销可复用', (t) => {
  const dataDir = makeTempDir(t, 'data');
  const { db } = initDb({ dataDir });
  const insert = (name: string, revokedAt: string | null = null) =>
    db
      .prepare(
        `INSERT INTO pat_tokens (name, permission, token_hash, created_at, expires_at, revoked_at)
         VALUES (?, 'readonly', ?, '2026-01-01T00:00:00.000Z', NULL, ?)`,
      )
      .run(name, `${name}-${Math.random()}`.padEnd(64, '0').slice(0, 64), revokedAt);
  insert('CI');
  assert.throws(() => insert('ci'));
  db.prepare(
    "UPDATE pat_tokens SET revoked_at = '2026-01-02T00:00:00.000Z' WHERE name = 'CI'",
  ).run();
  insert('ci');
  const rows = db.prepare('SELECT name, revoked_at FROM pat_tokens ORDER BY id').all();
  assert.deepEqual(
    rows.map((row) => row.name),
    ['CI', 'ci'],
  );
  db.close();
});

test('004 迁移文件被 SQL 守卫接受（无事务/PRAGMA）且文档登记新表', () => {
  const sql = fs.readFileSync(path.join(SQL_DIR, '004_pat_tokens.sql'), 'utf8');
  assert.equal(/^\s*(BEGIN|COMMIT|END|ROLLBACK|PRAGMA|ATTACH|DETACH|VACUUM)/im.test(sql), false);
  const doc = fs.readFileSync(path.join(REPO_ROOT, 'docs', 'schema-3.0.md'), 'utf8');
  assert.match(doc, /### pat_tokens/);
  assert.match(doc, /uq_pat_tokens_token_hash/);
  assert.match(doc, /uq_pat_tokens_name_active/);
});
