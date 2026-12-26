import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { Database } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { PlatformError } from '../src/platform/errors.js';
import { readMigrations } from '../src/platform/migrations/runner.js';
import { FORBIDDEN_SQL_KEYWORDS, sqlWords } from '../src/platform/migrations/sql-guard.js';
import {
  MIGRATION_COUNT,
  FULL_CHAIN_TABLE_COUNT,
  tableColumnCount,
} from './helpers/structure-baseline.ts';

/*
 * B0 的 schema_migrations 覆盖点保留，语义迁移到 B2 runner/baseline/CLI：
 * 空库首次应用、重复幂等、中途失败回滚、已应用文件篡改，以及目录拒绝规则。
 */
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI_PATH = path.join(REPO_ROOT, 'dist', 'scripts', 'db-migrate.js');
const SQL_DIR = path.join(REPO_ROOT, 'dist', 'src', 'platform', 'migrations', 'sql');
const BASELINE_MIGRATION = path.join(SQL_DIR, '001_baseline_3_0.sql');

function makeTempDir(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-b0-migrations-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function runCli(args: string[]) {
  return spawnSync(process.execPath, [CLI_PATH, ...args], { encoding: 'utf8', cwd: REPO_ROOT });
}

function assertExit(result: ReturnType<typeof runCli>, expected: number) {
  assert.equal(result.status, expected, `${result.stdout}${result.stderr}`);
}

function sha256File(filePath: string) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function withDb(dbPath: string, fn: (db: Database) => unknown) {
  const db = new Database(dbPath);
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

// 批次 10j：单行查询必有结果；缺失即失败（与直接解引用等价的显式守卫）。
function requireRow(db: Database, sql: string) {
  const row = db.prepare(sql).get();
  assert.ok(row, `查询无结果：${sql}`);
  return row;
}

function tableNames(db: Database) {
  return db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all()
    .map((row) => row.name);
}

function readAppliedRows(dbPath: string) {
  return withDb(dbPath, (db) =>
    db
      .prepare('SELECT version, name, checksum, applied_at FROM schema_migrations ORDER BY version')
      .all(),
  );
}

function writeProbeMigrations(dir: string) {
  fs.writeFileSync(
    path.join(dir, '001_create_probe.sql'),
    'CREATE TABLE b0_probe (id INTEGER PRIMARY KEY, note TEXT NOT NULL);\n' +
      "INSERT INTO b0_probe (note) VALUES ('b0');\n",
  );
}

test('首次应用：建 schema_migrations、应用 baseline 并记录文件校验和', (t) => {
  const dataDir = makeTempDir(t);
  const result = runCli(['apply', '--data-dir', dataDir]);
  assertExit(result, 0);
  assert.equal(result.stdout.includes(dataDir), false);
  const dbPath = path.join(dataDir, 'subdeck.db');
  assert.equal(fs.existsSync(dbPath), true);
  assert.equal(fs.existsSync(path.join(dataDir, 'secret.key')), false);
  const stat = fs.statSync(dbPath);
  assert.equal(stat.mode & 0o777, 0o600);
  withDb(dbPath, (db) => {
    const columns = db.prepare('PRAGMA table_info(schema_migrations)').all();
    assert.deepEqual(columns.map((column) => column.name).sort(), [
      'applied_at',
      'checksum',
      'name',
      'version',
    ]);
    const versionColumn = columns.find((column) => column.name === 'version');
    assert.ok(versionColumn, '缺少 version 列');
    assert.equal(versionColumn.pk, 1);
    assert.throws(() =>
      db
        .prepare(
          'INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)',
        )
        .run('001', 'duplicate', 'x', 'y'),
    );
    const tables = tableNames(db);
    assert.equal(tables.length, FULL_CHAIN_TABLE_COUNT);
    assert.equal(
      tables.filter((name) => name !== 'schema_migrations').length,
      FULL_CHAIN_TABLE_COUNT - 1,
    );
    assert.equal(tables.includes('app_meta'), true);
    assert.equal(tables.includes('auth_sessions'), true);
    assert.equal(tables.includes('family_services'), false);
    assert.equal(
      db.prepare('PRAGMA table_info(resources)').all().length,
      tableColumnCount('resources'),
    );
    const appliedRows = db.prepare('SELECT version, name, checksum FROM schema_migrations').all();
    assert.equal(appliedRows.length, MIGRATION_COUNT);
    assert.equal(appliedRows[0].version, '001');
    assert.equal(appliedRows[0].name, 'baseline_3_0');
    assert.equal(appliedRows[0].checksum, sha256File(BASELINE_MIGRATION));
  });
});

test('重复执行：幂等，记录数与 applied_at 不变且 baseline 表不丢', (t) => {
  const dataDir = makeTempDir(t);
  assertExit(runCli(['apply', '--data-dir', dataDir]), 0);
  const dbPath = path.join(dataDir, 'subdeck.db');
  const before = readAppliedRows(dbPath);
  const second = runCli(['apply', '--data-dir', dataDir]);
  assertExit(second, 0);
  assert.match(second.stdout, new RegExp(`applied=0 skipped=${MIGRATION_COUNT}`));
  assert.deepEqual(readAppliedRows(dbPath), before);
  withDb(dbPath, (db) => {
    assert.equal(
      requireRow(db, 'SELECT COUNT(*) AS count FROM schema_migrations').count,
      MIGRATION_COUNT,
    );
    assert.equal(tableNames(db).length, FULL_CHAIN_TABLE_COUNT);
  });
});

test('中途失败：事务回滚，002 的表与记录都不残留', (t) => {
  const dataDir = makeTempDir(t);
  const migrationsDir = makeTempDir(t);
  writeProbeMigrations(migrationsDir);
  fs.writeFileSync(
    path.join(migrationsDir, '002_bad_step.sql'),
    [
      'CREATE TABLE b0_partial (id INTEGER PRIMARY KEY);',
      'INSERT INTO b0_partial (id) VALUES (1);',
      'INSERT INTO b0_missing_table (id) VALUES (1);',
      '',
    ].join('\n'),
  );
  const result = runCli(['apply', '--data-dir', dataDir, '--migrations', migrationsDir]);
  assertExit(result, 1);
  const output = `${result.stdout}${result.stderr}`;
  assert.equal(output.includes(dataDir), false);
  assert.equal(output.includes(migrationsDir), false);
  assert.match(output, /002_bad_step/);
  const dbPath = path.join(dataDir, 'subdeck.db');
  withDb(dbPath, (db) => {
    assert.equal(tableNames(db).includes('b0_partial'), false);
    assert.equal(requireRow(db, 'SELECT COUNT(*) AS count FROM b0_probe').count, 1);
    const rows = db.prepare('SELECT version FROM schema_migrations ORDER BY version').all();
    assert.deepEqual(
      rows.map((row) => row.version),
      ['001'],
    );
  });
});

test('校验和不匹配：拒绝执行且库状态不变', (t) => {
  const dataDir = makeTempDir(t);
  const migrationsDir = makeTempDir(t);
  writeProbeMigrations(migrationsDir);
  assertExit(runCli(['apply', '--data-dir', dataDir, '--migrations', migrationsDir]), 0);
  const dbPath = path.join(dataDir, 'subdeck.db');
  const beforeRows = readAppliedRows(dbPath);
  fs.appendFileSync(path.join(migrationsDir, '001_create_probe.sql'), '\n-- checksum drift\n');
  const result = runCli(['apply', '--data-dir', dataDir, '--migrations', migrationsDir]);
  assertExit(result, 1);
  const output = `${result.stdout}${result.stderr}`;
  assert.equal(output.includes(dataDir), false);
  assert.equal(output.includes(migrationsDir), false);
  assert.match(output, /001_create_probe/);
  assert.match(output, /校验和不匹配/);
  assert.deepEqual(readAppliedRows(dbPath), beforeRows);
});

test('隔离：不创建 secret.key，拒绝仓库 data、相对路径与 /data', (t) => {
  const dataDir = makeTempDir(t);
  assertExit(runCli(['apply', '--data-dir', dataDir]), 0);
  assert.equal(fs.existsSync(path.join(dataDir, 'secret.key')), false);
  const repoData = path.join(REPO_ROOT, 'data');
  const repoDb = path.join(repoData, 'subdeck.db');
  const repoDbBefore = fs.existsSync(repoDb);
  assertExit(runCli(['apply', '--data-dir', repoData]), 2);
  assertExit(runCli(['apply', '--data-dir', 'relative-tmp']), 2);
  assertExit(runCli(['apply', '--data-dir', '/data']), 2);
  assertExit(runCli(['apply']), 2);
  assert.equal(fs.existsSync(repoDb), repoDbBefore);
  const status = spawnSync('git', ['status', '--porcelain', 'data'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  });
  assert.equal(status.status, 0);
  assert.equal(status.stdout.trim(), '');
});

test('runner：拒绝非法文件名、重复 version、未知普通文件与 .js 迁移', (t) => {
  const migrationsDir = makeTempDir(t);
  fs.writeFileSync(path.join(migrationsDir, 'bad-name.sql'), 'SELECT 1;\n');
  assert.throws(
    () => readMigrations(migrationsDir),
    (error) => error instanceof PlatformError && !error.message.includes(migrationsDir),
  );
  fs.rmSync(path.join(migrationsDir, 'bad-name.sql'));

  fs.writeFileSync(path.join(migrationsDir, '001_first.sql'), 'SELECT 1;\n');
  fs.writeFileSync(path.join(migrationsDir, '001_second.sql'), 'SELECT 1;\n');
  assert.throws(
    () => readMigrations(migrationsDir),
    (error) => error instanceof PlatformError && /001_first/.test(error.message),
  );
  fs.rmSync(path.join(migrationsDir, '001_first.sql'));
  fs.rmSync(path.join(migrationsDir, '001_second.sql'));

  fs.writeFileSync(path.join(migrationsDir, '002_tool.js'), 'export const probe = 1;\n');
  assert.throws(
    () => readMigrations(migrationsDir),
    (error) =>
      error instanceof PlatformError &&
      error.code === 'MIGRATION_JS_UNSUPPORTED' &&
      /002_tool/.test(error.message) &&
      !error.message.includes(migrationsDir),
  );
  fs.rmSync(path.join(migrationsDir, '002_tool.js'));

  fs.writeFileSync(path.join(migrationsDir, 'README.md'), 'not a migration\n');
  assert.throws(
    () => readMigrations(migrationsDir),
    (error) => error instanceof PlatformError && error.code === 'MIGRATION_FILE_NAME',
  );
});

function assertDefaultMigrationSet(migrations: ReturnType<typeof readMigrations>) {
  assert.equal(migrations.length, MIGRATION_COUNT);
  for (const migration of migrations) {
    assert.deepEqual(Object.keys(migration).sort(), ['checksum', 'file', 'name', 'sql', 'version']);
    assert.equal(migration.checksum, sha256File(path.join(SQL_DIR, migration.file)));
    const words = new Set(sqlWords(migration.sql));
    for (const keyword of FORBIDDEN_SQL_KEYWORDS) assert.equal(words.has(keyword), false);
  }
  assert.equal(migrations[0].version, '001');
  assert.equal(migrations[0].name, 'baseline_3_0');
  assert.equal(migrations[0].file, '001_baseline_3_0.sql');
  assert.equal(migrations[0].checksum, sha256File(BASELINE_MIGRATION));
  assert.match(migrations[0].sql, /CREATE TABLE app_meta/);
}

function assertMigrationSqlContents(migrations: ReturnType<typeof readMigrations>) {
  assert.equal(migrations[1].version, '002');
  assert.equal(migrations[1].name, 'monitoring_alerts');
  assert.equal(migrations[1].file, '002_monitoring_alerts.sql');
  assert.match(migrations[1].sql, /ALTER TABLE hosts ADD COLUMN alert_enabled/);
  assert.equal(migrations[2].version, '003');
  assert.equal(migrations[2].name, 'aggregate_access_keys');
  assert.equal(migrations[2].file, '003_aggregate_access_keys.sql');
  assert.match(migrations[2].sql, /CREATE TABLE aggregate_access_keys/);
  assert.match(migrations[2].sql, /ADD COLUMN access_keys_migrated/);
  assert.equal(migrations[3].version, '004');
  assert.equal(migrations[3].name, 'pat_tokens');
  assert.equal(migrations[3].file, '004_pat_tokens.sql');
  assert.match(migrations[3].sql, /CREATE TABLE pat_tokens/);
  assert.match(migrations[3].sql, /uq_pat_tokens_name_active/);
  assert.equal(migrations[4].version, '005');
  assert.equal(migrations[4].name, 'subscription_node_stats');
  assert.equal(migrations[4].file, '005_subscription_node_stats.sql');
  assert.match(migrations[4].sql, /CREATE TABLE subscription_node_stats/);
  assert.match(migrations[4].sql, /CREATE TABLE subscription_node_stats_state/);
  assert.equal(migrations[5].version, '006');
  assert.equal(migrations[5].name, 'monitoring_assertions_events');
  assert.equal(migrations[5].file, '006_monitoring_assertions_events.sql');
  assert.match(migrations[5].sql, /ALTER TABLE service_monitors ADD COLUMN assertions_json/);
  assert.match(migrations[5].sql, /CREATE TABLE IF NOT EXISTS monitor_maintenance_windows/);
  assert.match(migrations[5].sql, /CREATE TABLE IF NOT EXISTS status_page_events/);
  assert.match(migrations[5].sql, /CREATE TABLE IF NOT EXISTS resource_change_notify_state/);
  assert.equal(migrations[6].version, '007');
  assert.equal(migrations[6].name, 'ai_request_samples');
  assert.equal(migrations[6].file, '007_ai_request_samples.sql');
  assert.match(migrations[6].sql, /CREATE TABLE IF NOT EXISTS ai_request_samples/);
  assert.match(migrations[6].sql, /CREATE INDEX IF NOT EXISTS idx_ai_request_samples_request/);
  assert.equal(migrations[7].version, '008');
  assert.equal(migrations[7].name, 'remove_unused_columns');
  assert.equal(migrations[7].file, '008_remove_unused_columns.sql');
  assert.match(migrations[7].sql, /DROP TABLE IF EXISTS tvbox_cache/);
  assert.match(migrations[7].sql, /DROP COLUMN allow_private/);
  assert.match(migrations[7].sql, /DROP COLUMN sampled_at/);
  assert.match(migrations[7].sql, /DROP COLUMN last_attempts/);
  assert.match(migrations[7].sql, /DROP COLUMN last_redirects/);
  assert.match(migrations[7].sql, /DROP COLUMN created_ms/);
  assert.match(migrations[7].sql, /DROP COLUMN ai_key_strategy/);
  assert.match(migrations[7].sql, /DROP COLUMN ai_allow_private/);
  assert.equal(migrations[8].version, '009');
  assert.equal(migrations[8].name, 'key_budgets_mcp_versions');
  assert.equal(migrations[8].file, '009_key_budgets_mcp_versions.sql');
  assert.match(migrations[8].sql, /ALTER TABLE aggregate_access_keys ADD COLUMN budget_json/);
  assert.match(migrations[8].sql, /ALTER TABLE mcp_aggregations ADD COLUMN revision/);
  assert.match(migrations[8].sql, /CREATE TABLE mcp_aggregation_versions/);
  assert.equal(migrations[9].version, '010');
  assert.equal(migrations[9].name, 'plugins');
  assert.equal(migrations[9].file, '010_plugins.sql');
  assert.equal(migrations[11].version, '012');
  assert.equal(migrations[11].name, 'drop_l1_plugins');
  assert.match(migrations[11].sql, /DROP TABLE IF EXISTS plugin_aggregate_bindings/);
  assert.match(migrations[11].sql, /DROP TABLE IF EXISTS plugins/);
}

/** 4.30.0 追加 014（聚合目标按对外名展开）：只改写 config.targets，不改表结构。 */
function assertMigration014Shape(migrations: ReturnType<typeof readMigrations>) {
  const targetMappings = migrations[13];
  assert.equal(targetMappings.version, '014');
  assert.equal(targetMappings.name, 'ai_target_mappings');
  assert.equal(targetMappings.file, '014_ai_target_mappings.sql');
  assert.match(targetMappings.sql, /UPDATE aggregates/);
  assert.match(targetMappings.sql, /json_set\(aggregates\.config, '\$\.targets'/);
  for (const pattern of [
    /\bALTER\s+TABLE\b/i,
    /\bCREATE\s+TABLE\b/i,
    /\bDROP\s+(?:TABLE|INDEX|COLUMN)\b/i,
  ]) {
    assert.equal(pattern.test(targetMappings.sql), false, `014 不得改表结构：${pattern}`);
  }
}

test('runner：默认 SQL 目录为 baseline + 002–015，均不含事务控制/PRAGMA', () => {
  const migrations = readMigrations(SQL_DIR);
  assertDefaultMigrationSet(migrations);
  assertMigrationSqlContents(migrations);
  assertMigration014Shape(migrations);
});
