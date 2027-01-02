/*
 * AC-12：007 迁移幂等/追加式、4.10.0 等价库升级、旧迁移集 fail-fast、备份含采样表。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createBackup } from '../src/platform/backup.js';
import { restoreBackup } from '../src/platform/restore.js';
import { initDb } from '../src/platform/db.js';
import { generateSecretKey } from '../src/platform/crypto.js';
import { applyMigrations, readMigrations } from '../src/platform/migrations/runner.js';
import {
  MIGRATION_COUNT,
  MIGRATION_VERSIONS,
  tableColumnCount,
} from './helpers/structure-baseline.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SQL_DIR = path.join(ROOT, 'dist/src/platform/migrations/sql');

function makeTempDir(t: TestContext, prefix: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.chmodSync(dir, 0o700);
  t.after(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* 尽力清理 */
    }
  });
  return dir;
}

function oldMigrationsDir(t: TestContext) {
  const dir = makeTempDir(t, 'subdeck-old-migrations-');
  for (const version of ['001', '002', '003', '004', '005', '006']) {
    const name = fs
      .readdirSync(SQL_DIR)
      .find((entry) => entry.startsWith(`${version}_`) && entry.endsWith('.sql'));
    assert.ok(name);
    fs.copyFileSync(path.join(SQL_DIR, name), path.join(dir, name));
  }
  return dir;
}

function assertFreshSamplesSchema(db: ReturnType<typeof initDb>['db']) {
  const columns = db.prepare('PRAGMA table_info(ai_request_samples)').all();
  assert.equal(columns.length, tableColumnCount('ai_request_samples'));
  const sqlRow = db
    .prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='ai_request_samples'")
    .get();
  assert.ok(sqlRow);
  const sql = sqlRow.sql as string;
  for (const keyword of [
    '"body"',
    '"detail"',
    'prompt',
    'user_agent',
    'authorization',
    'access_key',
    'upstream_key',
  ]) {
    assert.equal(sql.includes(keyword), false, `迁移不得含 ${keyword}`);
  }
  assert.match(sql, /error_category[\s\S]*CHECK/);
  assert.match(sql, /stop_reason[\s\S]*CHECK/);
  const indexes = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='ai_request_samples' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all()
    .map((row) => row.name);
  assert.deepEqual(indexes, ['idx_ai_request_samples_created', 'idx_ai_request_samples_request']);
  const firstCount = db.prepare('SELECT COUNT(*) AS n FROM ai_request_samples').get();
  assert.ok(firstCount);
  assert.equal(firstCount.n, 0);
}

test('空库应用 007–009：表/索引/CHECK、记录与幂等', (t) => {
  const dataDir = makeTempDir(t, 'subdeck-sampling-migration-');
  const first = initDb({ dataDir });
  try {
    assert.deepEqual(
      first.applied.map((item) => item.version),
      [...MIGRATION_VERSIONS],
    );
    assertFreshSamplesSchema(first.db);
  } finally {
    first.db.close();
  }
  const second = initDb({ dataDir });
  try {
    assert.equal(second.applied.length, 0);
    assert.equal(second.skipped.length, MIGRATION_COUNT);
  } finally {
    second.db.close();
  }
});

test('007 SQL 只加不删：无 DROP/DELETE/ALTER/PRAGMA/事务控制', () => {
  const migration = readMigrations(SQL_DIR).find((item) => item.version === '007');
  assert.ok(migration);
  assert.equal(migration.file, '007_ai_request_samples.sql');
  const text = migration.sql.toUpperCase();
  for (const keyword of ['DROP ', 'DELETE ', 'ALTER TABLE', 'PRAGMA', 'VACUUM', 'ATTACH']) {
    assert.equal(text.includes(keyword), false, keyword);
  }
  assert.equal(text.includes('CREATE TABLE IF NOT EXISTS'), true);
  assert.equal(text.includes('CREATE INDEX IF NOT EXISTS'), true);
});

test('4.10.0 等价库升级：只应用 007–009，既有数据逐行不变、新表为空', (t) => {
  const dataDir = makeTempDir(t, 'subdeck-sampling-upgrade-');
  generateSecretKey(path.join(dataDir, 'secret.key'));
  const before = initDb({ dataDir, migrationsDir: oldMigrationsDir(t) });
  const now = new Date().toISOString();
  before.db
    .prepare(
      "INSERT INTO aggregates (slug, name, collection, kind, config, created_at, updated_at) VALUES ('up-agg', '升级聚合', '', 'ai', '{\"budget\":{\"enabled\":true}}', ?, ?)",
    )
    .run(now, now);
  before.db.prepare("INSERT INTO settings (key, value) VALUES ('keep-me', '1')").run();
  before.db
    .prepare(
      `INSERT INTO access_logs
         (created_at, kind, target_type, target_name, slug, variant, method, path, status,
          bytes, duration_ms, ip, user_agent, detail, model, upstream_model, input_tokens,
          output_tokens, is_stream, first_byte_ms, request_id)
       VALUES (?, 'ai', 'aggregate', '升级聚合', 'up-agg', '/v1/chat/completions', 'POST',
               '/v1/chat/completions', 200, 1, 1, '127.0.0.1', 'UA', '{}', 'm', 'm', 1, 1, 0, 1, 'r')`,
    )
    .run(now);
  const aggregateColumns =
    'id, slug, name, rule_ids, rule_policies, options, enabled, revision, expires_at, created_at, updated_at, kind, config, hidden';
  const aggregates = before.db
    .prepare(`SELECT ${aggregateColumns} FROM aggregates ORDER BY id`)
    .all();
  const settings = before.db.prepare('SELECT * FROM settings ORDER BY key').all();
  const access = before.db.prepare('SELECT * FROM access_logs ORDER BY id').all();
  before.db.close();

  const upgraded = initDb({ dataDir });
  try {
    assert.deepEqual(
      upgraded.applied.map((item) => item.version),
      MIGRATION_VERSIONS.slice(MIGRATION_VERSIONS.indexOf('007')), // 现行链尾自动跟随
    );
    assert.deepEqual(
      upgraded.db.prepare(`SELECT ${aggregateColumns} FROM aggregates ORDER BY id`).all(),
      aggregates,
    );
    assert.deepEqual(upgraded.db.prepare('SELECT * FROM settings ORDER BY key').all(), settings);
    assert.deepEqual(upgraded.db.prepare('SELECT * FROM access_logs ORDER BY id').all(), access);
    const upgradedCount = upgraded.db.prepare('SELECT COUNT(*) AS n FROM ai_request_samples').get();
    assert.ok(upgradedCount);
    assert.equal(upgradedCount.n, 0);
  } finally {
    upgraded.db.close();
  }
});

test('旧迁移集面对 007 库：MIGRATION_FILE_MISSING fail-fast，库不被修改', (t) => {
  const dataDir = makeTempDir(t, 'subdeck-sampling-downgrade-');
  const current = initDb({ dataDir });
  current.db.close();
  assert.throws(
    () => initDb({ dataDir, migrationsDir: oldMigrationsDir(t) }),
    (error: { code?: string } | null) => error?.code === 'MIGRATION_FILE_MISSING',
  );
  const check = initDb({ dataDir });
  try {
    assert.equal(check.skipped.length, MIGRATION_COUNT);
  } finally {
    check.db.close();
  }
});

test('备份/恢复含采样表：恢复后样本保留、服务可继续初始化', (t) => {
  const dataDir = makeTempDir(t, 'subdeck-sampling-backup-');
  generateSecretKey(path.join(dataDir, 'secret.key'));
  const backupRoot = makeTempDir(t, 'subdeck-sampling-backup-out-');
  const source = initDb({ dataDir });
  source.db
    .prepare(
      "INSERT INTO ai_request_samples (created_at, request_id, aggregate_name, endpoint_type, protocol, client_status, error_category) VALUES (?, 'r1', 'A', 'chat', 'openai', 200, 'none')",
    )
    .run(new Date().toISOString());
  source.db.close();
  const backup = createBackup({
    dataDir,
    backupDir: path.join(backupRoot, 'bundle'),
    appVersion: '4.11.0',
  });
  assert.equal(backup.row_counts.ai_request_samples, 1);
  const target = path.join(makeTempDir(t, 'subdeck-sampling-restore-'), 'data');
  fs.mkdirSync(target, { recursive: true });
  restoreBackup({ backupDir: path.join(backupRoot, 'bundle'), dataDir: target, force: true });
  const restored = initDb({ dataDir: target });
  try {
    const restoredCount = restored.db.prepare('SELECT COUNT(*) AS n FROM ai_request_samples').get();
    assert.ok(restoredCount);
    assert.equal(restoredCount.n, 1);
  } finally {
    restored.db.close();
  }
});

test('迁移 runner 幂等：二次 apply 记录不变', (t) => {
  const databasePath = path.join(makeTempDir(t, 'subdeck-sampling-cli-'), 'subdeck.db');
  const first = applyMigrations({ databasePath, migrationsDir: SQL_DIR });
  const second = applyMigrations({ databasePath, migrationsDir: SQL_DIR });
  assert.equal(first.applied.length, MIGRATION_COUNT);
  assert.equal(second.applied.length, 0);
  assert.equal(second.skipped.length, MIGRATION_COUNT);
});
