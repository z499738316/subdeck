import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { Database } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { initDb } from '../src/platform/db.js';
import { encryptCiphertext, generateSecretKey, sha256File } from '../src/platform/crypto.js';
import {
  createFixture,
  removeDir,
  sha256File as sha256FixtureFile,
} from './fixtures/2.10.2/seed.ts';

/*
 * B2-AC-05：VACUUM INTO 备份、manifest 脱敏与权限、WAL 快照、缺 key 拒绝、
 * 篡改检测、非空目标/--force/pre-restore、恢复后一致性与回滚演练。
 */
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BACKUP_CLI = path.join(REPO_ROOT, 'dist', 'scripts', 'db-backup.js');
const RESTORE_CLI = path.join(REPO_ROOT, 'dist', 'scripts', 'db-restore.js');
const MIGRATE_CLI = path.join(REPO_ROOT, 'dist', 'scripts', 'migrate-2.10.2-to-3.0.js');
const NOW = '2026-01-02T03:04:05.000Z';

function makeTempDir(prefix = 'subdeck-b2-backup-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function cleanup(...dirs: string[]) {
  for (const dir of dirs) removeDir(dir);
}

function runCli(cli: string, args: string[]) {
  return spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', cwd: REPO_ROOT });
}

function withDb<T>(dbPath: string, fn: (db: Database) => T): T {
  const db = new Database(dbPath, { readOnly: true });
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

function withImmutableDb<T>(dbPath: string, fn: (db: Database) => T): T {
  const db = new Database(`${pathToFileURL(dbPath).href}?immutable=1`, { readOnly: true });
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

function countRows(db: Database, table: string) {
  const row = db.prepare(`SELECT COUNT(*) AS count FROM "${table}"`).get();
  if (row === undefined) throw new Error(`统计 ${table} 行数失败`);
  return Number(row.count);
}

function createLiveDataDir() {
  const dataDir = makeTempDir();
  const { db } = initDb({ dataDir });
  const key = generateSecretKey(path.join(dataDir, 'secret.key'));
  try {
    db.prepare(
      'INSERT INTO resources (id, slug, name, kind, created_at, updated_at) VALUES (1, ?, ?, ?, ?, ?)',
    ).run('fixture-resource', 'Fixture Resource', 'rules', NOW, NOW);
    db.prepare(
      "INSERT INTO audit_logs (id, created_at, action, detail) VALUES (1, ?, 'fixture.action', '{}')",
    ).run(NOW);
    db.prepare(
      'INSERT INTO hosts (id, name, name_key, token_cipher, token_hash, created_at, updated_at) VALUES (1, ?, ?, ?, ?, ?, ?)',
    ).run(
      'Fixture Host',
      'fixture-host',
      encryptCiphertext(key, 'fixture-host-token'),
      'fixture-token-hash',
      NOW,
      NOW,
    );
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run(
      'ai_api_key',
      encryptCiphertext(key, 'fixture-ai-key-sentinel'),
    );
  } finally {
    db.close();
  }
  return { dataDir, key, dbPath: path.join(dataDir, 'subdeck.db') };
}

function readManifest(backupDir: string) {
  return JSON.parse(fs.readFileSync(path.join(backupDir, 'manifest.json'), 'utf8'));
}

test('正常备份：一致性快照、manifest/权限/计数/无绝对路径', (t) => {
  const { dataDir } = createLiveDataDir();
  const backupRoot = makeTempDir();
  t.after(() => cleanup(dataDir, backupRoot));
  const out = path.join(backupRoot, 'bundle');
  const result = runCli(BACKUP_CLI, ['--data-dir', dataDir, '--out', out]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.statSync(out).mode & 0o777, 0o700);
  for (const name of ['subdeck.db', 'secret.key', 'manifest.json', 'SHA256SUMS']) {
    assert.equal(fs.statSync(path.join(out, name)).mode & 0o777, 0o600, name);
  }
  const manifest = readManifest(out);
  assert.equal(manifest.schema, 'subdeck.backup');
  assert.equal(manifest.database.file, 'subdeck.db');
  assert.equal(manifest.database.sha256, sha256File(path.join(out, 'subdeck.db')));
  assert.equal(manifest.secret_key.present, true);
  assert.equal(manifest.secret_key.sha256, sha256File(path.join(out, 'secret.key')));
  assert.equal(manifest.integrity.integrity, 'ok');
  const counts = withDb(path.join(out, 'subdeck.db'), (db) => ({
    resources: countRows(db, 'resources'),
    audit: countRows(db, 'audit_logs'),
    hosts: countRows(db, 'hosts'),
  }));
  assert.deepEqual(
    {
      resources: manifest.row_counts.resources,
      audit: manifest.row_counts.audit_logs,
      hosts: manifest.row_counts.hosts,
    },
    counts,
  );
  const manifestText = fs.readFileSync(path.join(out, 'manifest.json'), 'utf8');
  assert.equal(manifestText.includes(dataDir), false);
  assert.equal(manifestText.includes(backupRoot), false);
  assert.equal(manifestText.includes('fixture-host-token'), false);
  const sums = fs.readFileSync(path.join(out, 'SHA256SUMS'), 'utf8').trim().split('\n');
  assert.equal(sums.length, 3);
  assert.match(sums[2], /manifest\.json$/);
});

test('WAL 未 checkpoint：备份包含已提交数据且快照一致', (t) => {
  const { dataDir } = createLiveDataDir();
  const backupRoot = makeTempDir();
  t.after(() => cleanup(dataDir, backupRoot));
  const db = new Database(path.join(dataDir, 'subdeck.db'));
  let out;
  try {
    db.exec('PRAGMA journal_mode = WAL');
    db.exec(
      "INSERT INTO audit_logs (id, created_at, action, detail) VALUES (2, '2026-01-03T00:00:00.000Z', 'fixture.wal', '{}')",
    );
    out = path.join(backupRoot, 'wal-bundle');
    const result = runCli(BACKUP_CLI, ['--data-dir', dataDir, '--out', out]);
    assert.equal(result.status, 0, result.stderr);
  } finally {
    db.close();
  }
  const manifest = readManifest(out);
  assert.equal(manifest.row_counts.audit_logs, 2);
  assert.equal(manifest.integrity.integrity, 'ok');
});

test('缺 key 有密文：拒绝备份且不产出半成品；空库无密文可不带 key', (t) => {
  const live = createLiveDataDir();
  fs.rmSync(path.join(live.dataDir, 'secret.key'));
  const backupRoot = makeTempDir();
  const emptyDir = makeTempDir();
  const emptyResult = initDb({ dataDir: emptyDir });
  emptyResult.db.close();
  t.after(() => cleanup(live.dataDir, backupRoot, emptyDir));
  const refusedOut = path.join(backupRoot, 'refused');
  const refused = runCli(BACKUP_CLI, ['--data-dir', live.dataDir, '--out', refusedOut]);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /secret\.key/);
  assert.equal(fs.existsSync(refusedOut), false);
  const keylessOut = path.join(backupRoot, 'keyless');
  const keyless = runCli(BACKUP_CLI, ['--data-dir', emptyDir, '--out', keylessOut]);
  assert.equal(keyless.status, 0, keyless.stderr);
  const manifest = readManifest(keylessOut);
  assert.equal(manifest.secret_key.present, false);
  assert.equal(manifest.secret_key.warning.code, 'SECRET_KEY_MISSING_NO_CIPHERTEXT');
  const restoreTarget = makeTempDir();
  const restore = runCli(RESTORE_CLI, ['--backup', keylessOut, '--data-dir', restoreTarget]);
  assert.equal(restore.status, 0, restore.stderr);
  assert.equal(fs.existsSync(path.join(restoreTarget, 'secret.key')), false);
  cleanup(restoreTarget);
});

test('恢复拒绝篡改的 DB/manifest/key，目标保持不变', (t) => {
  const { dataDir } = createLiveDataDir();
  const backupRoot = makeTempDir();
  const target = makeTempDir();
  const out = path.join(backupRoot, 'bundle');
  assert.equal(runCli(BACKUP_CLI, ['--data-dir', dataDir, '--out', out]).status, 0);
  t.after(() => cleanup(dataDir, backupRoot, target));

  const dbCopy = path.join(backupRoot, 'tampered-db');
  fs.cpSync(out, dbCopy, { recursive: true });
  fs.appendFileSync(path.join(dbCopy, 'subdeck.db'), Buffer.from([0]));
  const dbTampered = runCli(RESTORE_CLI, ['--backup', dbCopy, '--data-dir', target]);
  assert.equal(dbTampered.status, 1);
  assert.match(dbTampered.stderr, /manifest/);

  const manifestCopy = path.join(backupRoot, 'tampered-manifest');
  fs.cpSync(out, manifestCopy, { recursive: true });
  const manifest = readManifest(manifestCopy);
  manifest.database.sha256 = '0'.repeat(64);
  fs.writeFileSync(path.join(manifestCopy, 'manifest.json'), JSON.stringify(manifest));
  const manifestTampered = runCli(RESTORE_CLI, ['--backup', manifestCopy, '--data-dir', target]);
  assert.equal(manifestTampered.status, 1);
  assert.match(manifestTampered.stderr, /SHA256/);

  const keyCopy = path.join(backupRoot, 'tampered-key');
  fs.cpSync(out, keyCopy, { recursive: true });
  fs.writeFileSync(path.join(keyCopy, 'secret.key'), Buffer.alloc(32, 9));
  const keyTampered = runCli(RESTORE_CLI, ['--backup', keyCopy, '--data-dir', target]);
  assert.equal(keyTampered.status, 1);
  assert.match(keyTampered.stderr, /secret\.key/);
  assert.equal(fs.existsSync(path.join(target, 'subdeck.db')), false);
});

test('非空目标：无 --force 退出 2；--force 先 pre-restore 再替换并清 -wal/-shm', (t) => {
  const source = createLiveDataDir();
  const target = makeTempDir();
  const backupRoot = makeTempDir();
  const out = path.join(backupRoot, 'bundle');
  assert.equal(runCli(BACKUP_CLI, ['--data-dir', source.dataDir, '--out', out]).status, 0);
  const targetDb = path.join(target, 'subdeck.db');
  fs.copyFileSync(source.dbPath, targetDb);
  fs.copyFileSync(path.join(source.dataDir, 'secret.key'), path.join(target, 'secret.key'));
  fs.writeFileSync(`${targetDb}-wal`, 'stale');
  fs.writeFileSync(`${targetDb}-shm`, 'stale');
  t.after(() => cleanup(source.dataDir, target, backupRoot));

  const beforeDb = sha256File(targetDb);
  const beforeKey = sha256File(path.join(target, 'secret.key'));
  const blocked = runCli(RESTORE_CLI, ['--backup', out, '--data-dir', target]);
  assert.equal(blocked.status, 2);
  assert.match(blocked.stderr, /--force/);
  assert.equal(sha256File(targetDb), beforeDb);
  assert.equal(sha256File(path.join(target, 'secret.key')), beforeKey);
  assert.equal(fs.existsSync(path.join(target, 'backups')), false);
  const forced = runCli(RESTORE_CLI, ['--backup', out, '--data-dir', target, '--force']);
  assert.equal(forced.status, 0, forced.stderr);
  assert.match(forced.stdout, /pre_restore=pre-restore-/);
  assert.equal(fs.existsSync(`${targetDb}-wal`), false);
  assert.equal(fs.existsSync(`${targetDb}-shm`), false);
  assert.deepEqual(fs.readdirSync(target).sort(), ['backups', 'secret.key', 'subdeck.db']);
  const preRestoreRoot = path.join(target, 'backups');
  const preRestore = fs
    .readdirSync(preRestoreRoot)
    .filter((name) => name.startsWith('pre-restore-'));
  assert.equal(preRestore.length, 1);
  assert.equal(fs.existsSync(path.join(preRestoreRoot, preRestore[0], 'manifest.json')), true);
  const manifest = readManifest(out);
  const restoredCounts = withDb(targetDb, (db) => ({
    resources: countRows(db, 'resources'),
    audit_logs: countRows(db, 'audit_logs'),
    hosts: countRows(db, 'hosts'),
  }));
  assert.equal(restoredCounts.resources, manifest.row_counts.resources);
  assert.equal(restoredCounts.audit_logs, manifest.row_counts.audit_logs);
  assert.equal(
    withDb(targetDb, (db) => {
      const integrity = db.prepare('PRAGMA integrity_check').get();
      if (integrity === undefined) throw new Error('integrity_check 无结果行');
      return integrity.integrity_check;
    }),
    'ok',
  );
  assert.equal(sha256File(path.join(target, 'secret.key')), manifest.secret_key.sha256);
});

test('恢复拒绝 manifest 外键冲突标记：退出 1、目标逐字节不变', (t) => {
  const source = createLiveDataDir();
  const backupRoot = makeTempDir();
  const target = makeTempDir();
  const out = path.join(backupRoot, 'bundle');
  assert.equal(runCli(BACKUP_CLI, ['--data-dir', source.dataDir, '--out', out]).status, 0);
  t.after(() => cleanup(source.dataDir, backupRoot, target));
  const manifest = readManifest(out);
  manifest.integrity.foreign_keys = '1 条冲突';
  fs.writeFileSync(path.join(out, 'manifest.json'), JSON.stringify(manifest));
  fs.copyFileSync(source.dbPath, path.join(target, 'subdeck.db'));
  fs.copyFileSync(path.join(source.dataDir, 'secret.key'), path.join(target, 'secret.key'));
  const before = fs
    .readdirSync(target)
    .sort()
    .map((name) => [name, sha256File(path.join(target, name))]);
  const result = runCli(RESTORE_CLI, ['--backup', out, '--data-dir', target, '--force']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /外键/);
  assert.equal(result.stderr.includes(target), false);
  const after = fs
    .readdirSync(target)
    .sort()
    .map((name) => [name, sha256File(path.join(target, name))]);
  assert.deepEqual(after, before);
});

test('回滚演练：备份 2.10.2 → 迁移成功 → 恢复旧备份', (t) => {
  const fixture = createFixture();
  const backupRoot = makeTempDir();
  const target = makeTempDir();
  const out = path.join(backupRoot, 'legacy');
  const backup = runCli(BACKUP_CLI, ['--data-dir', fixture.dir, '--out', out]);
  assert.equal(backup.status, 0, backup.stderr);
  const manifest = readManifest(out);
  assert.equal(manifest.row_counts.family_services, 1);
  // W1-1：备份源连接统一 WAL+FULL，旧 DELETE 夹具在此切到 WAL；数据须保持一致。
  const fixtureAfterBackup = sha256FixtureFile(fixture.dbPath);
  withImmutableDb(fixture.dbPath, (db) => {
    const integrity = db.prepare('PRAGMA integrity_check').get();
    if (integrity === undefined) throw new Error('integrity_check 无结果行');
    assert.equal(integrity.integrity_check, 'ok');
    assert.equal(countRows(db, 'family_services'), 1);
    assert.equal(countRows(db, 'resources'), manifest.row_counts.resources);
  });
  const migrated = runCli(MIGRATE_CLI, [
    '--source-db',
    fixture.dbPath,
    '--key-file',
    fixture.keyPath,
    '--data-dir',
    target,
  ]);
  assert.equal(migrated.status, 0, migrated.stderr);
  assert.equal(
    withDb(path.join(target, 'subdeck.db'), (db) =>
      Boolean(
        db
          .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='family_services'")
          .get(),
      ),
    ),
    false,
  );
  fs.copyFileSync(fixture.keyPath, path.join(target, 'secret.key'));
  fs.chmodSync(path.join(target, 'secret.key'), 0o600);
  const rollback = runCli(RESTORE_CLI, ['--backup', out, '--data-dir', target, '--force']);
  assert.equal(rollback.status, 0, rollback.stderr);
  assert.equal(sha256FixtureFile(fixture.dbPath), fixtureAfterBackup);
  withDb(path.join(target, 'subdeck.db'), (db) => {
    const integrity = db.prepare('PRAGMA integrity_check').get();
    assert.ok(integrity);
    assert.equal(integrity.integrity_check, 'ok');
    assert.equal(countRows(db, 'family_services'), manifest.row_counts.family_services);
    assert.equal(db.prepare('PRAGMA table_info(resources)').all().length, 51);
  });
  fs.rmSync(fixture.dir, { recursive: true, force: true });
  t.after(() => cleanup(backupRoot, target));
});

test('--out 父目录已存在时保持权限；仅新建备份目录 0700；manifest 无绝对源路径', (t) => {
  const { dataDir } = createLiveDataDir();
  const parent = makeTempDir();
  fs.chmodSync(parent, 0o755);
  t.after(() => cleanup(dataDir, parent));
  const out = path.join(parent, 'bundle');
  const result = runCli(BACKUP_CLI, ['--data-dir', dataDir, '--out', out]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.statSync(parent).mode & 0o777, 0o755, '不得改已存在父目录权限');
  assert.equal(fs.statSync(out).mode & 0o777, 0o700);
  const manifestText = fs.readFileSync(path.join(out, 'manifest.json'), 'utf8');
  assert.equal(manifestText.includes(dataDir), false);
  assert.equal(manifestText.includes(parent), false);
});

test('恢复清理陈旧 -journal：仅剩 journal 可直接恢复，--force 也清理', (t) => {
  const source = createLiveDataDir();
  const backupRoot = makeTempDir();
  const out = path.join(backupRoot, 'bundle');
  assert.equal(runCli(BACKUP_CLI, ['--data-dir', source.dataDir, '--out', out]).status, 0);
  t.after(() => cleanup(source.dataDir, backupRoot));
  const manifest = readManifest(out);

  // 场景 1：目标只有陈旧 journal（无 db/key），可直接恢复且 journal 被清理。
  const targetA = makeTempDir();
  fs.writeFileSync(path.join(targetA, 'subdeck.db-journal'), 'stale-journal');
  const restored = runCli(RESTORE_CLI, ['--backup', out, '--data-dir', targetA]);
  assert.equal(restored.status, 0, restored.stderr);
  assert.equal(fs.existsSync(path.join(targetA, 'subdeck.db-journal')), false);
  const restoredCount = withDb(path.join(targetA, 'subdeck.db'), (db) =>
    countRows(db, 'resources'),
  );
  assert.equal(restoredCount, manifest.row_counts.resources);

  // 场景 2：目标有完整 DB/key + 陈旧 journal：--force 先 pre-restore，再清理 journal。
  const targetB = makeTempDir();
  fs.copyFileSync(source.dbPath, path.join(targetB, 'subdeck.db'));
  fs.copyFileSync(path.join(source.dataDir, 'secret.key'), path.join(targetB, 'secret.key'));
  fs.writeFileSync(path.join(targetB, 'subdeck.db-journal'), 'stale-journal');
  const forced = runCli(RESTORE_CLI, ['--backup', out, '--data-dir', targetB, '--force']);
  assert.equal(forced.status, 0, forced.stderr);
  assert.match(forced.stdout, /pre_restore=pre-restore-/);
  assert.equal(fs.existsSync(path.join(targetB, 'subdeck.db-journal')), false);
  cleanup(targetA, targetB);
});

test('db-restore：dataDir 为符号链接或 /data 时退出 2，不写目标', (t) => {
  const source = createLiveDataDir();
  const backupRoot = makeTempDir();
  const out = path.join(backupRoot, 'bundle');
  assert.equal(runCli(BACKUP_CLI, ['--data-dir', source.dataDir, '--out', out]).status, 0);
  const linkParent = makeTempDir();
  const realTarget = makeTempDir();
  const link = path.join(linkParent, 'target-link');
  fs.symlinkSync(realTarget, link);
  t.after(() => cleanup(source.dataDir, backupRoot, linkParent, realTarget));
  const linked = runCli(RESTORE_CLI, ['--backup', out, '--data-dir', link]);
  assert.equal(linked.status, 2);
  assert.match(linked.stderr, /符号链接/);
  assert.equal(fs.existsSync(path.join(realTarget, 'subdeck.db')), false);
  const forbidden = runCli(RESTORE_CLI, ['--backup', out, '--data-dir', '/data']);
  assert.equal(forbidden.status, 2);
});

test('备份目标已存在：拒绝覆盖且不产生新目录', (t) => {
  const { dataDir } = createLiveDataDir();
  const backupRoot = makeTempDir();
  const out = path.join(backupRoot, 'bundle');
  fs.mkdirSync(out);
  t.after(() => cleanup(dataDir, backupRoot));
  const result = runCli(BACKUP_CLI, ['--data-dir', dataDir, '--out', out]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /已存在/);
  assert.deepEqual(fs.readdirSync(out), []);
});
