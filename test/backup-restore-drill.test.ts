/*
 * Phase 5 批 3 演练回归（D-12 回滚口径代理 + 恢复后完整性链路）。
 * 只读/临时目录运行 dist/scripts/*.js，t.after 清理；不碰仓库 data/。
 * D-12 等价代理：服务启动入口 src/entry/fastify-entry.ts 与 db-migrate CLI 共用
 * src/platform/db.ts 的 initDb → 同一迁移 runner 校验，旧镜像遇到更高的未知迁移版本被拒。
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test, { type TestContext } from 'node:test';
import { Database } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { decryptCiphertext, encryptCiphertext, generateSecretKey } from '../src/platform/crypto.js';
import { initDb } from '../src/platform/db.js';
import {
  FULL_CHAIN_TABLE_COUNT,
  MIGRATION_COUNT,
  MIGRATION_FILES,
  MIGRATION_LATEST,
} from './helpers/structure-baseline.ts';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIGRATE_CLI = path.join(REPO_ROOT, 'dist', 'scripts', 'db-migrate.js');
const BACKUP_CLI = path.join(REPO_ROOT, 'dist', 'scripts', 'db-backup.js');
const RESTORE_CLI = path.join(REPO_ROOT, 'dist', 'scripts', 'db-restore.js');
const SQL_DIR = path.join(REPO_ROOT, 'src', 'platform', 'migrations', 'sql');
const NOW = '2027-01-01T00:00:00.000Z';

function makeTempDir(t: TestContext, prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.chmodSync(dir, 0o700);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function runCli(cli: string, args: string[]) {
  return spawnSync(process.execPath, ['--no-warnings', cli, ...args], {
    encoding: 'utf8',
    cwd: REPO_ROOT,
  });
}

function shaFile(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function migrationRows(dbPath: string) {
  const db = new Database(`file://${dbPath}?immutable=1`, { readOnly: true });
  try {
    return db
      .prepare('SELECT version, name, checksum, applied_at FROM schema_migrations ORDER BY version')
      .all();
  } finally {
    db.close();
  }
}

function tableCount(dbPath: string): number {
  const db = new Database(`file://${dbPath}?immutable=1`, { readOnly: true });
  try {
    return Number(
      db
        .prepare(
          "SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
        )
        .get()?.n,
    );
  } finally {
    db.close();
  }
}

function latestMigrationBase(): string {
  return String(MIGRATION_FILES.at(-1)).replace(/\.sql$/, '');
}

function oldMigrationDir(t: TestContext): string {
  const dir = makeTempDir(t, 'subdeck-drill-mig-');
  for (const name of MIGRATION_FILES.slice(0, -1)) {
    fs.copyFileSync(path.join(SQL_DIR, name), path.join(dir, name));
  }
  return dir;
}

test('D-12 回滚代理：只含旧迁移的目录遇到已应用更高迁移被拒，库不变', (t) => {
  const dataDir = makeTempDir(t, 'subdeck-drill-rollback-');
  const first = runCli(MIGRATE_CLI, ['apply', '--data-dir', dataDir]);
  assert.equal(first.status, 0, first.stderr || first.stdout);
  const dbPath = path.join(dataDir, 'subdeck.db');
  const shaBefore = shaFile(dbPath);
  const rowsBefore = JSON.stringify(migrationRows(dbPath));
  const migDir = oldMigrationDir(t);
  assert.equal(fs.readdirSync(migDir).length, MIGRATION_COUNT - 1);
  const old = runCli(MIGRATE_CLI, ['apply', '--data-dir', dataDir, '--migrations', migDir]);
  assert.equal(old.status, 1);
  assert.ok(
    old.stderr.includes(`迁移失败：已应用迁移 ${latestMigrationBase()} 缺少迁移文件`),
    old.stderr,
  );
  assert.equal(old.stderr.includes('MIGRATION_FILE_MISSING'), false);
  assert.equal(old.stdout.includes('applied='), false);
  for (const text of [old.stdout, old.stderr]) {
    assert.equal(text.includes(dataDir), false);
    assert.equal(text.includes(REPO_ROOT), false);
    assert.equal(text.includes(migDir), false);
  }
  assert.equal(shaFile(dbPath), shaBefore);
  assert.equal(JSON.stringify(migrationRows(dbPath)), rowsBefore);
  assert.equal(tableCount(dbPath), FULL_CHAIN_TABLE_COUNT);
  assert.deepEqual(fs.readdirSync(dataDir).sort(), ['subdeck.db']);
});

function seedDrillData(dataDir: string, prefix: string): void {
  generateSecretKey(path.join(dataDir, 'secret.key'));
  const { db } = initDb({ dataDir });
  try {
    db.prepare(
      'INSERT INTO resources (id, slug, name, kind, created_at, updated_at) VALUES (1, ?, ?, ?, ?, ?)',
    ).run(`${prefix}resource`, 'Drill Resource', 'rules', NOW, NOW);
    const key = fs.readFileSync(path.join(dataDir, 'secret.key'));
    db.prepare(
      'INSERT INTO hosts (id, name, name_key, token_cipher, token_hash, created_at, updated_at) VALUES (1, ?, ?, ?, ?, ?, ?)',
    ).run(
      'Drill Host',
      `${prefix}host`,
      encryptCiphertext(key, `${prefix}token`),
      `${prefix}hash`,
      NOW,
      NOW,
    );
  } finally {
    db.close();
  }
}

function assertRestored(restoredDir: string, prefix: string): void {
  assert.deepEqual(fs.readdirSync(restoredDir).sort(), ['secret.key', 'subdeck.db']);
  const dbPath = path.join(restoredDir, 'subdeck.db');
  const db = new Database(`file://${dbPath}?immutable=1`, { readOnly: true });
  try {
    assert.equal(db.prepare('PRAGMA integrity_check').get()?.integrity_check, 'ok');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    assert.equal(
      Number(
        db
          .prepare(
            "SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
          )
          .get()?.n,
      ),
      FULL_CHAIN_TABLE_COUNT,
    );
    const rows = db.prepare('SELECT slug FROM resources WHERE slug LIKE ?').all(`${prefix}%`);
    assert.deepEqual(
      rows.map((row) => row.slug),
      [`${prefix}resource`],
    );
    const host = db
      .prepare('SELECT token_cipher FROM hosts WHERE name_key = ?')
      .get(`${prefix}host`);
    const key = fs.readFileSync(path.join(restoredDir, 'secret.key'));
    assert.equal(decryptCiphertext(key, String(host?.token_cipher)), `${prefix}token`);
  } finally {
    db.close();
  }
  const mig = migrationRows(dbPath);
  assert.equal(mig.length, MIGRATION_COUNT);
  assert.equal(mig.at(-1)?.version, MIGRATION_LATEST);
}

test('恢复链路：备份 → 恢复后 integrity/fk/表数/数据/key 配对/无残留', (t) => {
  const dataDir = makeTempDir(t, 'subdeck-drill-src-');
  assert.equal(runCli(MIGRATE_CLI, ['apply', '--data-dir', dataDir]).status, 0);
  const prefix = `drill-${crypto.randomBytes(4).toString('hex')}-`;
  seedDrillData(dataDir, prefix);
  const parent = makeTempDir(t, 'subdeck-drill-bundle-');
  const bundle = path.join(parent, 'bundle');
  const backup = runCli(BACKUP_CLI, ['--data-dir', dataDir, '--out', bundle]);
  assert.equal(backup.status, 0, backup.stderr || backup.stdout);
  assert.ok(backup.stdout.includes(`tables=${FULL_CHAIN_TABLE_COUNT} db_bytes=`));
  const restored = makeTempDir(t, 'subdeck-drill-restored-');
  const restore = runCli(RESTORE_CLI, ['--backup', bundle, '--data-dir', restored]);
  assert.equal(restore.status, 0, restore.stderr || restore.stdout);
  for (const line of [
    'restored=true integrity=ok',
    'pre_restore=-',
    `tables=${FULL_CHAIN_TABLE_COUNT}`,
  ]) {
    assert.ok(restore.stdout.includes(line), `恢复输出缺少 ${line}`);
  }
  assert.equal(
    shaFile(path.join(restored, 'secret.key')),
    shaFile(path.join(bundle, 'secret.key')),
  );
  assertRestored(restored, prefix);
  assert.equal(tableCount(path.join(restored, 'subdeck.db')), FULL_CHAIN_TABLE_COUNT);
  assert.equal(tableCount(path.join(dataDir, 'subdeck.db')), FULL_CHAIN_TABLE_COUNT);
});
