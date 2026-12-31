/*
 * 订阅节点统计迁移与升级（4.9.0，M-01～M-08）：
 * 追加式迁移、4.8.0 状态库升级、幂等、旧迁移集 fail-fast、备份恢复、依赖/版本位点。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Database } from 'node:sqlite';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { initDb } from '../src/platform/db.js';
import { applyMigrations } from '../src/platform/migrations/runner.js';
import { generateSecretKey } from '../src/platform/crypto.js';
import { createBackup } from '../src/platform/backup.js';
import { restoreBackup } from '../src/platform/restore.js';
import {
  assertLockfileDependencies,
  assertRuntimeDependencyGovernance,
} from './helpers/runtime-deps.ts';
import {
  MIGRATION_VERSIONS,
  MIGRATION_COUNT,
  MIGRATION_FILES,
} from './helpers/structure-baseline.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const SQL_DIR = path.join(ROOT, 'dist', 'src', 'platform', 'migrations', 'sql');

function makeTempDir(t: TestContext, label = 'data') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `subdeck-node-stats-${label}-`));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function oldMigrationsDir(t: TestContext, versions: string[]) {
  const dir = makeTempDir(t, 'migrations');
  for (const version of versions) {
    const name = fs
      .readdirSync(SQL_DIR)
      .find((entry) => entry.startsWith(`${version}_`) && entry.endsWith('.sql'));
    assert.ok(name, `缺少迁移 ${version}`);
    fs.copyFileSync(path.join(SQL_DIR, name), path.join(dir, name));
  }
  return dir;
}

// 4.26.0 起 L1 两表（plugins/plugin_aggregate_bindings）随迁移 012 drop，宿主三表保留。
const PLUGIN_TABLES = ['host_plugins', 'host_plugin_versions', 'host_plugin_configs'];
const NEW_006_TABLES = [
  'monitor_maintenance_windows',
  'monitor_maintenance_notify_state',
  'status_page_events',
  'status_page_event_updates',
  'resource_change_notify_state',
];

function tableNames(db: Database) {
  return db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all()
    .map((row) => row.name);
}

function tableColumns(db: Database, table: string) {
  return db
    .prepare(`PRAGMA table_info("${table}")`)
    .all()
    .map((row) => row.name);
}

// 批次 10j：计数/单值查询必有结果；缺失即失败（与直接解引用等价的显式守卫）。
/** 当前迁移链（001–015；014 为 4.30.0 聚合目标按对外名展开，015 为测速结果表）。 */
const FULL_CHAIN = [...MIGRATION_VERSIONS]; // 现行迁移链自动跟随

function requireRow(db: Database, sql: string) {
  const row = db.prepare(sql).get();
  assert.ok(row, `查询无结果：${sql}`);
  return row;
}

test('M-01/M-04 空库应用 005：新表为空、幂等、SQL 无事务控制', (t) => {
  const dataDir = makeTempDir(t);
  const first = initDb({ dataDir });
  assert.deepEqual(
    first.applied.map((item) => item.version),
    FULL_CHAIN,
  );
  assert.deepEqual(tableColumns(first.db, 'subscription_node_stats'), [
    'id',
    'aggregate_id',
    'format',
    'member_sequence',
    'stats_at',
    'node_count',
    'dedupe_count',
    'duplicate_count',
    'protocol_counts',
    'region_counts',
    'partial',
    'unchanged',
    'repeat_count',
  ]);
  assert.deepEqual(tableColumns(first.db, 'subscription_node_stats_state'), [
    'aggregate_id',
    'format',
    'last_attempt_at',
    'last_failure',
    'last_notified_at',
    'member_epoch',
  ]);
  assert.equal(requireRow(first.db, 'SELECT COUNT(*) AS n FROM subscription_node_stats').n, 0);
  assert.equal(
    requireRow(first.db, 'SELECT COUNT(*) AS n FROM subscription_node_stats_state').n,
    0,
  );
  assert.equal(tableNames(first.db).includes('subscription_node_stats'), true);
  first.db.close();

  const again = initDb({ dataDir });
  assert.deepEqual(again.applied, []);
  assert.deepEqual(
    again.skipped.map((item) => item.version),
    FULL_CHAIN,
  );
  again.db.close();
});

/** 015 后完整表集合（M-02/M-03 与 M-07 共用断言）。 */
const UPGRADED_TABLES = (oldTables: ReadonlyArray<string | number | bigint | Uint8Array | null>) =>
  [
    ...oldTables,
    'subscription_node_stats',
    'subscription_node_stats_state',
    ...NEW_006_TABLES,
    'ai_request_samples',
    'mcp_aggregation_versions',
    ...PLUGIN_TABLES,
    'subscription_speedtest_results',
    'ai_workbench_capabilities', // 016
    'ai_workbench_agents', // 017
    'ai_workbench_conversations',
    'ai_workbench_runs',
    'ai_workbench_messages',
    'ai_workbench_run_events',
    'ai_workbench_proposals',
    'ai_workbench_knowledge_chunks',
    'ai_workbench_triggers',
    'ai_trigger_delivery_records',
    'ai_workbench_outputs',
    'ai_workbench_external_mcp_grants',
  ].sort();

test('M-02/M-03 4.8.0 状态库升级：只追加、既有数据不变、不回填/不通知', (t) => {
  const dataDir = makeTempDir(t);
  generateSecretKey(path.join(dataDir, 'secret.key'));
  const before = initDb({
    dataDir,
    migrationsDir: oldMigrationsDir(t, ['001', '002', '003', '004']),
  });
  assert.deepEqual(
    before.applied.map((item) => item.version),
    ['001', '002', '003', '004'],
  );
  const oldTables = tableNames(before.db).filter((name) => name !== 'tvbox_cache');
  before.db
    .prepare('INSERT INTO settings (key, value) VALUES (?, ?)')
    .run('node_stats_probe', 'keep-me');
  before.db
    .prepare(
      "INSERT INTO aggregates (slug, name, kind, collection, config, created_at, updated_at) VALUES ('nqs-upgrade', '升级聚合', 'substore', '', '{\"subscriptions\":[\"nqs-source\"]}', datetime('now'), datetime('now'))",
    )
    .run();
  before.db
    .prepare(
      "INSERT INTO subscription_content_cache (aggregate_id, format_id, signature, content, cached_at) VALUES (1, 'mihomo', 'sig', 'proxies: []', datetime('now'))",
    )
    .run();
  before.db.close();

  const upgraded = initDb({ dataDir });
  assert.deepEqual(
    upgraded.applied.map((item) => item.version),
    MIGRATION_VERSIONS.slice(MIGRATION_VERSIONS.indexOf('005')), // 现行链尾自动跟随
  );
  assert.deepEqual(tableNames(upgraded.db), UPGRADED_TABLES(oldTables));
  assert.equal(
    requireRow(upgraded.db, "SELECT value FROM settings WHERE key = 'node_stats_probe'").value,
    'keep-me',
  );
  assert.equal(
    requireRow(upgraded.db, 'SELECT COUNT(*) AS n FROM subscription_content_cache').n,
    1,
  );
  assert.equal(requireRow(upgraded.db, 'SELECT COUNT(*) AS n FROM subscription_node_stats').n, 0);
  assert.equal(requireRow(upgraded.db, 'SELECT COUNT(*) AS n FROM notification_deliveries').n, 0);
  assert.equal(
    requireRow(upgraded.db, "SELECT COUNT(*) AS n FROM aggregates WHERE slug = 'nqs-upgrade'").n,
    1,
  );
  upgraded.db.close();
});

test('M-05 旧迁移集面对已迁移库：MIGRATION_FILE_MISSING fail-fast', (t) => {
  const dataDir = makeTempDir(t);
  const initial = initDb({ dataDir });
  initial.db.close();
  assert.throws(
    () => initDb({ dataDir, migrationsDir: oldMigrationsDir(t, ['001', '002', '003', '004']) }),
    (error: { code?: string }) => error?.code === 'MIGRATION_FILE_MISSING',
  );
  const check = initDb({ dataDir });
  assert.equal(check.applied.length, 0);
  assert.equal(check.skipped.length, MIGRATION_COUNT);
  assert.equal(
    requireRow(check.db, "SELECT COUNT(*) AS c FROM schema_migrations WHERE version = '005'").c,
    1,
  );
  check.db.close();
});

test('M-06 备份/恢复含新表：恢复后统计保留且可继续启动', (t) => {
  const dataDir = makeTempDir(t);
  generateSecretKey(path.join(dataDir, 'secret.key'));
  const source = initDb({ dataDir });
  source.db
    .prepare(
      "INSERT INTO aggregates (slug, name, kind, collection, config, created_at, updated_at) VALUES ('nqs-backup', '备份聚合', 'substore', '', '{}', datetime('now'), datetime('now'))",
    )
    .run();
  source.db
    .prepare(
      "INSERT INTO subscription_node_stats (aggregate_id, format, member_sequence, stats_at, node_count, dedupe_count, duplicate_count, protocol_counts, region_counts) VALUES (1, 'mihomo', 'seq', '2026-12-08T00:00:00.000Z', 3, 3, 0, '{\"ss\":3}', '{\"香港\":3}')",
    )
    .run();
  source.db.close();

  const backupDir = path.join(makeTempDir(t, 'backup'), 'bundle');
  const backup = createBackup({ dataDir, backupDir, appVersion: '4.9.0' });
  assert.equal(backup.integrity.integrity, 'ok');
  const target = path.join(makeTempDir(t, 'restore'), 'data');
  fs.mkdirSync(target, { recursive: true });
  restoreBackup({ backupDir, dataDir: target, force: true });
  const restored = initDb({ dataDir: target });
  assert.equal(requireRow(restored.db, 'SELECT COUNT(*) AS n FROM subscription_node_stats').n, 1);
  assert.equal(
    requireRow(restored.db, 'SELECT node_count FROM subscription_node_stats').node_count,
    3,
  );
  restored.db.close();
});

test('M-07/M-08 版本与文档/契约位点一致', (t) => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/);
  const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));
  assertRuntimeDependencyGovernance(pkg, 'package.json');
  assertLockfileDependencies(pkg, lock, 'package-lock.json');
  const read = (relative: string) => fs.readFileSync(path.join(ROOT, relative), 'utf8');
  assert.match(read('README.md'), new RegExp(`当前版本：\\*\\*${pkg.version}\\*\\*`));
  assert.match(read('README.en.md'), new RegExp(`Current version: \\*\\*${pkg.version}\\*\\*`));
  assert.match(read('src/shared/agent-version.ts'), new RegExp(`AGENT_VERSION = '${pkg.version}'`));
  assert.equal(JSON.parse(read('contracts/openapi.json')).info.version, pkg.version);
  assert.match(
    read('CHANGELOG.md'),
    new RegExp(`### ${pkg.version.replaceAll('.', '\\.')}（\\d{4}-\\d{2}-\\d{2}）`),
  );
  assert.match(read('docs/usage.md'), /内容质量|节点骤降/);
  assert.match(read('docs/schema-3.0.md'), /subscription_node_stats/);
  assert.match(read('docs/architecture.md'), /subscription_node_stats|节点统计/);
  const migrations = fs
    .readdirSync(SQL_DIR)
    .filter((name) => name.endsWith('.sql'))
    .sort();
  assert.deepEqual(migrations, [...MIGRATION_FILES]);
  const applied = applyMigrations({
    databasePath: path.join(makeTempDir(t, 'cli'), 'subdeck.db'),
    migrationsDir: SQL_DIR,
  });
  assert.equal(applied.applied.length, MIGRATION_COUNT);
});
