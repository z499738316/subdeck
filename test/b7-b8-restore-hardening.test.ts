import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { Database } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PlatformError } from '../src/platform/errors.js';
import { acquireDataDirLock } from '../src/platform/data-dir-lock.js';
import { initDb } from '../src/platform/db.js';
import { createBackup } from '../src/platform/backup.js';
import {
  RESTORE_FOREIGN_KEY_CONFLICT_MESSAGE,
  recoverFromRollbackCopies,
  restoreBackup,
} from '../src/platform/restore.js';
import type { RestoreFsOps } from '../src/platform/restore.js';
import { decryptCiphertext, encryptCiphertext, sha256File } from '../src/platform/crypto.js';

/*
 * B7：备份/恢复外键冲突 fail-fast 与拒绝恢复；B8：恢复 DB/key 整体成功或失败回滚。
 * 全部使用临时 DATA_DIR / 备份目录，不触碰仓库 data/ 与生产。
 */
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BACKUP_CLI = path.join(REPO_ROOT, 'dist', 'scripts', 'db-backup.js');
const RESTORE_CLI = path.join(REPO_ROOT, 'dist', 'scripts', 'db-restore.js');
const NOW = '2026-01-02T03:04:05.000Z';
const TARGET_SIDECARS = ['-wal', '-shm', '-journal'];

type LiveFixture = {
  dataDir: string;
  dbPath: string;
  key: Buffer;
  keyPath: string;
  marker: string;
  token: string;
};

type Scenario = {
  old: LiveFixture;
  before: Record<string, string>;
  backupDir: string;
};

type FixtureManifest = {
  database: { file: string; size: number; sha256: string };
  secret_key: { present: boolean; file?: string; sha256?: string };
  integrity: { integrity: string; foreign_keys: string };
  table_count: number;
  row_counts: Record<string, number>;
  [key: string]: unknown;
};

function makeTempDir(t: TestContext, prefix = 'subdeck-b7-b8-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeDataDir(t: TestContext): string {
  return path.join(makeTempDir(t), 'data');
}

function runCli(cli: string, args: string[]) {
  return spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', cwd: REPO_ROOT });
}

function expectPlatformError(fn: () => unknown, code: string): PlatformError {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  assert.ok(caught instanceof PlatformError, '应抛 PlatformError');
  assert.equal(caught.code, code);
  return caught;
}

function seedResource(db: Database, id: number, slug: string): void {
  db.prepare(
    'INSERT INTO resources (id, slug, name, kind, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(id, slug, `Fixture ${slug}`, 'rules', NOW, NOW);
}

function seedHostCipher(db: Database, id: number, key: Buffer, token: string): void {
  db.prepare(
    'INSERT INTO hosts (id, name, name_key, token_cipher, token_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run(
    id,
    `Fixture Host ${id}`,
    `fixture-host-${id}`,
    encryptCiphertext(key, token),
    `fixture-hash-${id}`,
    NOW,
    NOW,
  );
}

function writeKey(dataDir: string, key: Buffer): string {
  const keyPath = path.join(dataDir, 'secret.key');
  fs.writeFileSync(keyPath, key, { mode: 0o600 });
  fs.chmodSync(keyPath, 0o600);
  return keyPath;
}

function createLive(t: TestContext, marker: string): LiveFixture {
  const dataDir = makeDataDir(t);
  const key = crypto.randomBytes(32);
  const token = `fixture-${marker}-token`;
  const { db } = initDb({ dataDir });
  try {
    seedResource(db, 1, `${marker}-res`);
    seedHostCipher(db, 1, key, token);
  } finally {
    db.close();
  }
  const keyPath = writeKey(dataDir, key);
  return { dataDir, dbPath: path.join(dataDir, 'subdeck.db'), key, keyPath, marker, token };
}

function createKeylessLive(t: TestContext, marker: string): LiveFixture {
  const dataDir = makeDataDir(t);
  const { db } = initDb({ dataDir });
  try {
    seedResource(db, 1, `${marker}-res`);
  } finally {
    db.close();
  }
  return {
    dataDir,
    dbPath: path.join(dataDir, 'subdeck.db'),
    key: Buffer.alloc(0),
    keyPath: '',
    marker,
    token: '',
  };
}

function addStaleSidecars(dataDir: string): void {
  for (const suffix of TARGET_SIDECARS) {
    fs.writeFileSync(path.join(dataDir, `subdeck.db${suffix}`), `stale${suffix}`, { mode: 0o600 });
  }
}

function topLevelSnapshot(dir: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const name of fs.readdirSync(dir).sort()) {
    if (name === 'backups') continue;
    const full = path.join(dir, name);
    const stat = fs.lstatSync(full);
    if (!stat.isFile()) {
      result[name] = 'non-file';
      continue;
    }
    const sha = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
    result[name] = `${sha}:${(stat.mode & 0o777).toString(8)}`;
  }
  return result;
}

function addForeignKeyConflictRow(dbPath: string): void {
  const db = new Database(dbPath);
  try {
    db.exec('PRAGMA foreign_keys = OFF');
    db.prepare(
      "INSERT INTO aggregate_access_keys (aggregate_id, name, key_cipher, key_digest, created_at, updated_at) VALUES (999, 'fixture-fk-conflict', '', 'fixture-digest', ?, ?)",
    ).run(NOW, NOW);
  } finally {
    db.close();
  }
}

function readManifest(bundleDir: string): FixtureManifest {
  return JSON.parse(
    fs.readFileSync(path.join(bundleDir, 'manifest.json'), 'utf8'),
  ) as FixtureManifest;
}

function writeManifest(bundleDir: string, manifest: FixtureManifest): void {
  const manifestPath = path.join(bundleDir, 'manifest.json');
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
  fs.chmodSync(manifestPath, 0o600);
  const lines = [`${manifest.database.sha256}  ${manifest.database.file}`];
  if (manifest.secret_key.present && manifest.secret_key.file && manifest.secret_key.sha256) {
    lines.push(`${manifest.secret_key.sha256}  ${manifest.secret_key.file}`);
  }
  lines.push(`${sha256File(manifestPath)}  manifest.json`);
  fs.writeFileSync(path.join(bundleDir, 'SHA256SUMS'), `${lines.join('\n')}\n`, { mode: 0o600 });
}

function recomputeBundleSnapshotFields(bundleDir: string, foreignKeys: string): void {
  const dbPath = path.join(bundleDir, 'subdeck.db');
  const manifest = readManifest(bundleDir);
  const db = new Database(`${pathToFileURL(dbPath).href}?immutable=1`, { readOnly: true });
  try {
    const tables = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all()
      .map((row) => String(row.name));
    const counts: Record<string, number> = {};
    for (const table of tables) {
      const row = db.prepare(`SELECT COUNT(*) AS count FROM "${table}"`).get() as { count: number };
      counts[table] = Number(row.count);
    }
    manifest.row_counts = counts;
    manifest.table_count = Object.keys(counts).length;
  } finally {
    db.close();
  }
  manifest.database.size = fs.statSync(dbPath).size;
  manifest.database.sha256 = sha256File(dbPath);
  manifest.integrity = { integrity: 'ok', foreign_keys: foreignKeys };
  writeManifest(bundleDir, manifest);
}

function copyBundle(t: TestContext, sourceDir: string, name: string): string {
  const target = path.join(makeTempDir(t), name);
  fs.cpSync(sourceDir, target, { recursive: true });
  return target;
}

function buildConflictBundle(
  t: TestContext,
  sourceDir: string,
  name: string,
  marker: string,
): string {
  const target = copyBundle(t, sourceDir, name);
  addForeignKeyConflictRow(path.join(target, 'subdeck.db'));
  recomputeBundleSnapshotFields(target, marker);
  return target;
}

function setupScenario(t: TestContext): Scenario {
  const old = createLive(t, 'old');
  addStaleSidecars(old.dataDir);
  const before = topLevelSnapshot(old.dataDir);
  const fresh = createLive(t, 'new');
  const backupDir = path.join(makeTempDir(t), 'bundle');
  createBackup({ dataDir: fresh.dataDir, backupDir, appVersion: '4.22.0' });
  return { old, before, backupDir };
}

function assertNoResidue(dataDir: string): void {
  for (const name of fs.readdirSync(dataDir)) {
    assert.equal(name.startsWith('.subdeck.db.restore-'), false, name);
    assert.equal(name.startsWith('.secret.key.restore-'), false, name);
    assert.equal(name.startsWith('.rollback-'), false, name);
  }
}

function assertPreRestoreBackup(dataDir: string, marker: string): void {
  const backupsRoot = path.join(dataDir, 'backups');
  assert.equal(fs.existsSync(backupsRoot), true);
  const names = fs.readdirSync(backupsRoot).filter((name) => name.startsWith('pre-restore-'));
  assert.equal(names.length, 1);
  const preDir = path.join(backupsRoot, names[0]);
  const manifest = readManifest(preDir);
  assert.equal(manifest.integrity.integrity, 'ok');
  const db = new Database(`${pathToFileURL(path.join(preDir, 'subdeck.db')).href}?immutable=1`, {
    readOnly: true,
  });
  try {
    const row = db.prepare('SELECT slug FROM resources WHERE id = 1').get() as
      Record<string, unknown> | undefined;
    assert.equal(String(row?.slug), `${marker}-res`);
  } finally {
    db.close();
  }
}

function assertOldTargetOpens(old: LiveFixture): void {
  const reopened = initDb({ dataDir: old.dataDir });
  try {
    const resource = reopened.db.prepare('SELECT slug FROM resources WHERE id = 1').get() as
      Record<string, unknown> | undefined;
    assert.equal(String(resource?.slug), `${old.marker}-res`);
    const host = reopened.db.prepare('SELECT token_cipher FROM hosts WHERE id = 1').get() as
      Record<string, unknown> | undefined;
    assert.equal(decryptCiphertext(old.key, String(host?.token_cipher)), old.token);
  } finally {
    reopened.db.close();
  }
}

function assertRollbackOutcome(
  scenario: Scenario,
  action: () => unknown,
  expectedCode: string,
): void {
  const error = expectPlatformError(action, expectedCode);
  assert.equal(error.message.includes(scenario.old.dataDir), false);
  assert.equal(error.message.includes(scenario.old.token), false);
  assert.equal(error.message.includes(scenario.old.key.toString('hex')), false);
  assert.deepEqual(topLevelSnapshot(scenario.old.dataDir), scenario.before);
  assertNoResidue(scenario.old.dataDir);
  assertPreRestoreBackup(scenario.old.dataDir, scenario.old.marker);
  assertOldTargetOpens(scenario.old);
}

function tamperManifestRowCount(backupDir: string, table: string): void {
  const manifest = readManifest(backupDir);
  manifest.row_counts[table] = Number(manifest.row_counts[table]) + 1;
  writeManifest(backupDir, manifest);
}

test('B7 备份遇外键冲突 fail-fast：service/CLI 拒绝、无产物无临时目录', (t) => {
  const live = createLive(t, 'fk-backup');
  addForeignKeyConflictRow(live.dbPath);
  const backupRoot = makeTempDir(t);
  const serviceOut = path.join(backupRoot, 'service-out');
  const error = expectPlatformError(
    () => createBackup({ dataDir: live.dataDir, backupDir: serviceOut }),
    'BACKUP_FOREIGN_KEY_CONFLICT',
  );
  assert.match(error.message, /外键/);
  assert.equal(error.message.includes(live.dataDir), false);
  assert.equal(error.message.includes(live.token), false);
  assert.equal(fs.existsSync(serviceOut), false);
  const cliOut = path.join(backupRoot, 'cli-out');
  const result = runCli(BACKUP_CLI, ['--data-dir', live.dataDir, '--out', cliOut]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /外键/);
  assert.equal(result.stderr.includes(live.dataDir), false);
  assert.equal(result.stderr.includes(live.token), false);
  assert.equal(fs.existsSync(cliOut), false);
  assert.equal(
    fs.readdirSync(backupRoot).filter((name) => name.startsWith('.backup-tmp-')).length,
    0,
  );
});

test('B7 恢复拒绝实际外键冲突快照与旧 manifest 冲突标记；目标逐字节不变', (t) => {
  const good = createLive(t, 'good');
  const goodBundle = path.join(makeTempDir(t), 'good-bundle');
  assert.equal(runCli(BACKUP_CLI, ['--data-dir', good.dataDir, '--out', goodBundle]).status, 0);
  const manifest = readManifest(goodBundle);
  assert.equal(manifest.integrity.foreign_keys, 'ok');
  const target = createLive(t, 'target');
  const before = topLevelSnapshot(target.dataDir);
  const actualConflict = buildConflictBundle(t, goodBundle, 'conflict-actual', 'ok');
  assert.throws(
    () => restoreBackup({ backupDir: actualConflict, dataDir: target.dataDir, force: true }),
    (err: unknown) =>
      err instanceof PlatformError &&
      err.code === 'RESTORE_FOREIGN_KEY_CONFLICT' &&
      err.message === RESTORE_FOREIGN_KEY_CONFLICT_MESSAGE,
  );
  assert.deepEqual(topLevelSnapshot(target.dataDir), before);
  const cliConflict = runCli(RESTORE_CLI, [
    '--backup',
    actualConflict,
    '--data-dir',
    target.dataDir,
    '--force',
  ]);
  assert.equal(cliConflict.status, 1);
  assert.match(cliConflict.stderr, /外键/);
  assert.equal(cliConflict.stderr.includes(target.dataDir), false);
  assert.deepEqual(topLevelSnapshot(target.dataDir), before);
  const markedBundle = copyBundle(t, goodBundle, 'conflict-marked');
  const marked = readManifest(markedBundle);
  marked.integrity.foreign_keys = '1 条冲突';
  writeManifest(markedBundle, marked);
  assert.throws(
    () => restoreBackup({ backupDir: markedBundle, dataDir: target.dataDir, force: true }),
    (err: unknown) => err instanceof PlatformError && err.code === 'RESTORE_FOREIGN_KEY_CONFLICT',
  );
  assert.deepEqual(topLevelSnapshot(target.dataDir), before);
  assert.equal(fs.existsSync(path.join(target.dataDir, 'backups')), false);
});

test('B8 正常 --force 恢复：DB/key 整体来自备份、pre-restore 保留、无残留', (t) => {
  const scenario = setupScenario(t);
  const summary = restoreBackup({
    backupDir: scenario.backupDir,
    dataDir: scenario.old.dataDir,
    force: true,
  });
  assert.equal(summary.restored, true);
  assert.equal(summary.integrity, 'ok');
  assert.match(String(summary.pre_restore), /^pre-restore-/);
  assertNoResidue(scenario.old.dataDir);
  const entries = topLevelSnapshot(scenario.old.dataDir);
  assert.deepEqual(Object.keys(entries).sort(), ['secret.key', 'subdeck.db']);
  const manifest = readManifest(scenario.backupDir);
  assert.equal(
    sha256File(path.join(scenario.old.dataDir, 'secret.key')),
    manifest.secret_key.sha256,
  );
  const db = new Database(`${pathToFileURL(scenario.old.dbPath).href}?immutable=1`, {
    readOnly: true,
  });
  try {
    const resource = db.prepare('SELECT slug FROM resources WHERE id = 1').get() as
      Record<string, unknown> | undefined;
    assert.equal(String(resource?.slug), 'new-res');
    const host = db.prepare('SELECT token_cipher FROM hosts WHERE id = 1').get() as
      Record<string, unknown> | undefined;
    const newKey = fs.readFileSync(path.join(scenario.old.dataDir, 'secret.key'));
    assert.equal(decryptCiphertext(newKey, String(host?.token_cipher)), 'fixture-new-token');
  } finally {
    db.close();
  }
  assertPreRestoreBackup(scenario.old.dataDir, 'old');
});

test('B8 注入复制失败：回滚旧 DB/key/sidecar，保留 pre-restore，可 initDb', (t) => {
  const scenario = setupScenario(t);
  const fsOps: Partial<RestoreFsOps> = {
    copyFileSync: (sourcePath, targetPath) => {
      if (targetPath.includes('.subdeck.db.restore-')) throw new Error('injected copy failure');
      fs.copyFileSync(sourcePath, targetPath);
    },
  };
  assertRollbackOutcome(
    scenario,
    () =>
      restoreBackup({
        backupDir: scenario.backupDir,
        dataDir: scenario.old.dataDir,
        force: true,
        fsOps,
      }),
    'RESTORE_WRITE_FAILED',
  );
});

test('B8 注入首个 rename 失败：回滚旧 DB/key/sidecar 无混合态', (t) => {
  const scenario = setupScenario(t);
  const fsOps: Partial<RestoreFsOps> = {
    renameSync: (oldPath, newPath) => {
      if (path.basename(newPath) === 'subdeck.db') throw new Error('injected db rename failure');
      fs.renameSync(oldPath, newPath);
    },
  };
  assertRollbackOutcome(
    scenario,
    () =>
      restoreBackup({
        backupDir: scenario.backupDir,
        dataDir: scenario.old.dataDir,
        force: true,
        fsOps,
      }),
    'RESTORE_WRITE_FAILED',
  );
});

test('B8 注入 key rename 失败：新 DB 已入位仍回滚为旧 DB+旧 key', (t) => {
  const scenario = setupScenario(t);
  const fsOps: Partial<RestoreFsOps> = {
    renameSync: (oldPath, newPath) => {
      if (path.basename(newPath) === 'secret.key') throw new Error('injected key rename failure');
      fs.renameSync(oldPath, newPath);
    },
  };
  assertRollbackOutcome(
    scenario,
    () =>
      restoreBackup({
        backupDir: scenario.backupDir,
        dataDir: scenario.old.dataDir,
        force: true,
        fsOps,
      }),
    'RESTORE_WRITE_FAILED',
  );
});

test('B8 替换后表计数校验失败（manifest 篡改）：回滚且保留 pre-restore', (t) => {
  const scenario = setupScenario(t);
  tamperManifestRowCount(scenario.backupDir, 'resources');
  assertRollbackOutcome(
    scenario,
    () =>
      restoreBackup({ backupDir: scenario.backupDir, dataDir: scenario.old.dataDir, force: true }),
    'RESTORE_COUNT_MISMATCH',
  );
});

test('B8 替换后 key 配对校验失败：回滚旧 DB/key，无混合态', (t) => {
  const scenario = setupScenario(t);
  const fsOps: Partial<RestoreFsOps> = {
    renameSync: (oldPath, newPath) => {
      if (path.basename(newPath) === 'secret.key') {
        fs.writeFileSync(newPath, Buffer.alloc(32, 7), { mode: 0o600 });
        fs.rmSync(oldPath, { force: true });
        return;
      }
      fs.renameSync(oldPath, newPath);
    },
  };
  assertRollbackOutcome(
    scenario,
    () =>
      restoreBackup({
        backupDir: scenario.backupDir,
        dataDir: scenario.old.dataDir,
        force: true,
        fsOps,
      }),
    'SECRET_KEY_MISMATCH',
  );
});

test('B8 替换后完整性校验失败：回滚旧 DB/key/sidecar 且错误为 PlatformError', (t) => {
  const scenario = setupScenario(t);
  const fsOps: Partial<RestoreFsOps> = {
    renameSync: (oldPath, newPath) => {
      fs.renameSync(oldPath, newPath);
      if (path.basename(newPath) === 'subdeck.db') {
        const fd = fs.openSync(newPath, 'r+');
        fs.writeSync(fd, Buffer.alloc(128, 0xff), 0, 128, 0);
        fs.closeSync(fd);
      }
    },
  };
  let caught: unknown;
  try {
    restoreBackup({
      backupDir: scenario.backupDir,
      dataDir: scenario.old.dataDir,
      force: true,
      fsOps,
    });
  } catch (err) {
    caught = err;
  }
  assert.ok(caught instanceof PlatformError, `应抛 PlatformError: ${String(caught)}`);
  assert.equal(caught.message.includes(scenario.old.dataDir), false);
  assert.equal(caught.message.includes(scenario.old.token), false);
  assert.deepEqual(topLevelSnapshot(scenario.old.dataDir), scenario.before);
  assertNoResidue(scenario.old.dataDir);
  assertPreRestoreBackup(scenario.old.dataDir, scenario.old.marker);
  assertOldTargetOpens(scenario.old);
});

test('B8 无 key 备份：成功删除旧 key，失败注入可回滚旧 key', (t) => {
  const keyless = createKeylessLive(t, 'keyless');
  const keylessBundleRoot = makeTempDir(t);
  const keylessBundle = path.join(keylessBundleRoot, 'bundle');
  createBackup({ dataDir: keyless.dataDir, backupDir: keylessBundle });
  assert.equal(readManifest(keylessBundle).secret_key.present, false);
  const successTarget = createLive(t, 'keyless-target');
  addStaleSidecars(successTarget.dataDir);
  const success = restoreBackup({
    backupDir: keylessBundle,
    dataDir: successTarget.dataDir,
    force: true,
  });
  assert.equal(success.restored, true);
  assert.equal(fs.existsSync(path.join(successTarget.dataDir, 'secret.key')), false);
  assertNoResidue(successTarget.dataDir);
  assertPreRestoreBackup(successTarget.dataDir, 'keyless-target');
  const failureTarget = createLive(t, 'keyless-fail');
  addStaleSidecars(failureTarget.dataDir);
  const before = topLevelSnapshot(failureTarget.dataDir);
  const tampered = copyBundle(t, keylessBundle, 'keyless-count-mismatch');
  tamperManifestRowCount(tampered, 'resources');
  assertRollbackOutcome(
    { old: failureTarget, before, backupDir: tampered },
    () => restoreBackup({ backupDir: tampered, dataDir: failureTarget.dataDir, force: true }),
    'RESTORE_COUNT_MISMATCH',
  );
});

test('B8 CLI：row_counts 篡改自然失败退出 1，目标字节不变且无残留', (t) => {
  const scenario = setupScenario(t);
  tamperManifestRowCount(scenario.backupDir, 'resources');
  const result = runCli(RESTORE_CLI, [
    '--backup',
    scenario.backupDir,
    '--data-dir',
    scenario.old.dataDir,
    '--force',
  ]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /计数/);
  assert.equal(result.stderr.includes(scenario.old.dataDir), false);
  assert.equal(result.stdout.includes('restored=true'), false);
  assert.deepEqual(topLevelSnapshot(scenario.old.dataDir), scenario.before);
  assertNoResidue(scenario.old.dataDir);
  assertPreRestoreBackup(scenario.old.dataDir, scenario.old.marker);
  assertOldTargetOpens(scenario.old);
});

test('L2 恢复加固：manifest lstat 拒符号链接/非普通文件、既有目标目录 0700、临时副本 EXCL', (t) => {
  const scenario = setupScenario(t);
  fs.chmodSync(scenario.old.dataDir, 0o755);
  const copyModes: Array<number | undefined> = [];
  const summary = restoreBackup({
    backupDir: scenario.backupDir,
    dataDir: scenario.old.dataDir,
    force: true,
    fsOps: {
      copyFileSync: (sourcePath, targetPath, mode) => {
        copyModes.push(mode);
        fs.copyFileSync(sourcePath, targetPath, mode);
      },
    },
  });
  assert.equal(summary.restored, true);
  assert.equal(fs.statSync(scenario.old.dataDir).mode & 0o777, 0o700);
  assert.equal(
    copyModes.includes(fs.constants.COPYFILE_EXCL),
    true,
    '恢复临时副本必须使用 COPYFILE_EXCL',
  );

  const symlinkBundle = copyBundle(t, scenario.backupDir, 'l2-symlink-manifest');
  const manifestPath = path.join(symlinkBundle, 'manifest.json');
  const externalManifest = path.join(makeTempDir(t), 'external-manifest.json');
  fs.renameSync(manifestPath, externalManifest);
  fs.symlinkSync(externalManifest, manifestPath);
  const target = createLive(t, 'l2-symlink-target');
  const before = topLevelSnapshot(target.dataDir);
  assert.throws(
    () => restoreBackup({ backupDir: symlinkBundle, dataDir: target.dataDir, force: true }),
    (err: unknown) =>
      err instanceof PlatformError &&
      err.code === 'RESTORE_MANIFEST_INVALID' &&
      err.message.includes('符号链接'),
  );
  assert.deepEqual(topLevelSnapshot(target.dataDir), before);

  const dirBundle = copyBundle(t, scenario.backupDir, 'l2-dir-manifest');
  fs.rmSync(path.join(dirBundle, 'manifest.json'));
  fs.mkdirSync(path.join(dirBundle, 'manifest.json'));
  assert.throws(
    () => restoreBackup({ backupDir: dirBundle, dataDir: target.dataDir, force: true }),
    (err: unknown) =>
      err instanceof PlatformError &&
      err.code === 'RESTORE_MANIFEST_INVALID' &&
      err.message.includes('普通文件'),
  );
  assert.deepEqual(topLevelSnapshot(target.dataDir), before);
});

function assertRecoveredOldTarget(old: LiveFixture): void {
  assertOldTargetOpens(old);
  assert.equal(
    fs.readdirSync(old.dataDir).some((name) => name.startsWith('.rollback-')),
    true,
    '人工恢复不删除回滚副本',
  );
  const db = new Database(`${pathToFileURL(old.dbPath).href}?immutable=1`, { readOnly: true });
  try {
    const resource = db.prepare('SELECT slug FROM resources WHERE id = 1').get() as
      Record<string, unknown> | undefined;
    assert.equal(String(resource?.slug), 'old-res');
  } finally {
    db.close();
  }
}

function dirMode(dir: string): number {
  return fs.statSync(dir).mode & 0o777;
}

function restoreFileNames(dir: string): string[] {
  return fs
    .readdirSync(dir)
    .filter(
      (name) => name.startsWith('.subdeck.db.restore-') || name.startsWith('.secret.key.restore-'),
    );
}

test('非 --force 拒绝先于目录权限修改：0755/字节不变、无 backups/临时残留、CLI 退出 2', (t) => {
  const scenario = setupScenario(t);
  fs.chmodSync(scenario.old.dataDir, 0o755);
  const before = topLevelSnapshot(scenario.old.dataDir);
  const result = runCli(RESTORE_CLI, [
    '--backup',
    scenario.backupDir,
    '--data-dir',
    scenario.old.dataDir,
  ]);
  assert.equal(result.status, 2);
  assert.equal(dirMode(scenario.old.dataDir), 0o755, '拒绝不得 chmod 目标目录');
  assert.deepEqual(topLevelSnapshot(scenario.old.dataDir), before, '目标字节不变');
  assert.equal(fs.existsSync(path.join(scenario.old.dataDir, 'backups')), false);
  assert.equal(restoreFileNames(scenario.old.dataDir).length, 0);
  assert.equal(result.stderr.includes(scenario.old.dataDir), false, '错误不输出绝对路径');
  assert.equal(
    expectPlatformError(
      () =>
        restoreBackup({
          backupDir: scenario.backupDir,
          dataDir: scenario.old.dataDir,
          force: false,
        }),
      'RESTORE_TARGET_NOT_EMPTY',
    ).message.includes('--force'),
    true,
  );
  assert.equal(dirMode(scenario.old.dataDir), 0o755);
  assert.equal(fs.existsSync(path.join(scenario.old.dataDir, 'backups')), false);
});

test('目标旧库外键冲突：--force 展开前 fail-closed，权限/字节不变且无残留目录', (t) => {
  const scenario = setupScenario(t);
  addForeignKeyConflictRow(scenario.old.dbPath);
  fs.chmodSync(scenario.old.dataDir, 0o755);
  const before = topLevelSnapshot(scenario.old.dataDir);
  const error = expectPlatformError(
    () =>
      restoreBackup({
        backupDir: scenario.backupDir,
        dataDir: scenario.old.dataDir,
        force: true,
      }),
    'RESTORE_TARGET_FOREIGN_KEY_CONFLICT',
  );
  assert.match(error.message, /外键/);
  assert.equal(dirMode(scenario.old.dataDir), 0o755, '冲突拒绝不得 chmod 目标目录');
  assert.deepEqual(topLevelSnapshot(scenario.old.dataDir), before, '目标逐字节不变');
  assert.equal(fs.existsSync(path.join(scenario.old.dataDir, 'backups')), false);
  assert.equal(restoreFileNames(scenario.old.dataDir).length, 0);
  const cli = runCli(RESTORE_CLI, [
    '--backup',
    scenario.backupDir,
    '--data-dir',
    scenario.old.dataDir,
    '--force',
  ]);
  assert.equal(cli.status, 1);
  assert.match(cli.stderr, /外键/);
  assert.equal(cli.stderr.includes(scenario.old.dataDir), false);
  assert.equal(dirMode(scenario.old.dataDir), 0o755);
  assert.deepEqual(topLevelSnapshot(scenario.old.dataDir), before);
  assert.equal(fs.existsSync(path.join(scenario.old.dataDir, 'backups')), false);
});

test('恢复与运行中服务互斥：持有生命周期锁时 restoreBackup/CLI 拒绝恢复且目标不变', (t) => {
  const scenario = setupScenario(t);
  const lock = acquireDataDirLock(scenario.old.dataDir, { role: 'service' });
  try {
    const before = topLevelSnapshot(scenario.old.dataDir);
    expectPlatformError(
      () =>
        restoreBackup({
          backupDir: scenario.backupDir,
          dataDir: scenario.old.dataDir,
          force: true,
        }),
      'DATA_DIR_BUSY',
    );
    assert.deepEqual(topLevelSnapshot(scenario.old.dataDir), before, '拒绝时目标逐字节不变');
    const cli = runCli(RESTORE_CLI, [
      '--backup',
      scenario.backupDir,
      '--data-dir',
      scenario.old.dataDir,
      '--force',
    ]);
    assert.equal(cli.status, 1);
    assert.match(cli.stderr, /数据目录正被服务或其他进程占用/);
    assert.equal(cli.stderr.includes(scenario.old.dataDir), false);
    assert.deepEqual(topLevelSnapshot(scenario.old.dataDir), before);
  } finally {
    lock.release();
  }
  const result = restoreBackup({
    backupDir: scenario.backupDir,
    dataDir: scenario.old.dataDir,
    force: true,
  });
  assert.equal(result.restored, true);
  assert.equal(fs.existsSync(path.join(scenario.old.dataDir, '.subdeck.lock')), false);
});

test('人工恢复与运行中服务互斥：拒绝前不改目标权限/文件，释锁后可恢复', (t) => {
  const scenario = setupScenario(t);
  const rollbackDir = makeTempDir(t, 'subdeck-rollback-lock-');
  for (const [suffix, source] of [
    ['subdeck.db', scenario.old.dbPath],
    ['secret.key', scenario.old.keyPath],
  ] as const) {
    const target = path.join(rollbackDir, `.rollback-lockstamp-${suffix}`);
    fs.copyFileSync(source, target);
    fs.chmodSync(target, 0o600);
  }
  fs.chmodSync(scenario.old.dataDir, 0o750);
  const lock = acquireDataDirLock(scenario.old.dataDir, { role: 'service' });
  try {
    const before = topLevelSnapshot(scenario.old.dataDir);
    expectPlatformError(
      () =>
        recoverFromRollbackCopies({
          rollbackDir,
          dataDir: scenario.old.dataDir,
          force: true,
          stamp: 'lockstamp',
        }),
      'DATA_DIR_BUSY',
    );
    assert.equal(dirMode(scenario.old.dataDir), 0o750, '拒绝时不得改动目标目录权限');
    assert.deepEqual(topLevelSnapshot(scenario.old.dataDir), before, '拒绝时目标逐字节不变');
    const cli = runCli(RESTORE_CLI, [
      '--recover-rollback',
      rollbackDir,
      '--data-dir',
      scenario.old.dataDir,
      '--force',
      '--rollback-stamp',
      'lockstamp',
    ]);
    assert.equal(cli.status, 1);
    assert.match(cli.stderr, /数据目录正被服务或其他进程占用/);
    assert.equal(dirMode(scenario.old.dataDir), 0o750);
    assert.deepEqual(topLevelSnapshot(scenario.old.dataDir), before);
  } finally {
    lock.release();
  }
  const summary = recoverFromRollbackCopies({
    rollbackDir,
    dataDir: scenario.old.dataDir,
    force: true,
    stamp: 'lockstamp',
  });
  assert.equal(summary.restored, true);
  assert.equal(fs.existsSync(path.join(scenario.old.dataDir, '.subdeck.lock')), false);
});

function makePluginRestoreScenario(t: TestContext): { old: LiveFixture; backupDir: string } {
  const old = createLive(t, 'plugin-fail-old');
  const fresh = createLive(t, 'plugin-fail-new');
  fs.mkdirSync(path.join(fresh.dataDir, 'plugins', 'zz-p', 'versions', '1.0.0'), {
    recursive: true,
  });
  fs.writeFileSync(
    path.join(fresh.dataDir, 'plugins', 'zz-p', 'versions', '1.0.0', 'index.mjs'),
    'export default 1;',
  );
  fs.mkdirSync(path.join(fresh.dataDir, 'plugins-data', 'zz-p'), { recursive: true });
  fs.writeFileSync(path.join(fresh.dataDir, 'plugins-data', 'zz-p', 'data.txt'), 'new');
  const backupDir = path.join(makeTempDir(t), 'bundle');
  createBackup({ dataDir: fresh.dataDir, backupDir, appVersion: '4.42.0' });
  fs.mkdirSync(path.join(old.dataDir, 'plugins', 'zz-old'), { recursive: true });
  fs.writeFileSync(path.join(old.dataDir, 'plugins', 'zz-old', 'x.txt'), 'old');
  fs.mkdirSync(path.join(old.dataDir, 'plugins-data', 'zz-old'), { recursive: true });
  fs.writeFileSync(path.join(old.dataDir, 'plugins-data', 'zz-old', 'y.txt'), 'old');
  return { old, backupDir };
}

function installPluginRenameFailures(dataDir: string): {
  injected(): number;
  restore(): void;
} {
  const mutableFs = fs as unknown as { renameSync: typeof fs.renameSync };
  const originalRename = fs.renameSync;
  let count = 0;
  mutableFs.renameSync = (from, to) => {
    const source = String(from);
    const target = String(to);
    if (
      source === path.join(dataDir, 'plugins-data') &&
      path.basename(target).startsWith('.rollback-')
    ) {
      count += 1;
      throw new Error('injected plugin stage failure');
    }
    if (
      source.includes('.rollback-') &&
      source.endsWith('-plugins') &&
      target === path.join(dataDir, 'plugins')
    ) {
      count += 1;
      throw new Error('injected plugin rollback failure');
    }
    originalRename(from, to);
  };
  return {
    injected: () => count,
    restore: () => {
      mutableFs.renameSync = originalRename;
    },
  };
}

test('插件目录回滚失败：保留 DB/预恢复/插件副本标识并统一报需人工处理', (t) => {
  const { old, backupDir } = makePluginRestoreScenario(t);
  const renameFailures = installPluginRenameFailures(old.dataDir);
  try {
    let caught: unknown;
    try {
      restoreBackup({ backupDir, dataDir: old.dataDir, force: true, appVersion: '4.42.0' });
    } catch (err) {
      caught = err;
    }
    assert.equal(renameFailures.injected(), 2, '应依次触发插件放置失败与插件回滚失败');
    assert.ok(caught instanceof PlatformError, `应抛 PlatformError: ${String(caught)}`);
    assert.equal(caught.code, 'RESTORE_ROLLBACK_FAILED');
    assert.match(caught.message, /恢复未完成，需人工处理；已保留可恢复副本：/);
    assert.match(caught.message, /\.rollback-[^,]+-plugins/);
    assert.match(caught.message, /pre-restore-/);
    assert.equal(caught.message.includes(old.dataDir), false);
    assert.equal(caught.message.includes(old.token), false);
    const names = fs.readdirSync(old.dataDir);
    for (const suffix of ['-plugins', '-subdeck.db', '-secret.key']) {
      assert.ok(
        names.some((name) => name.startsWith('.rollback-') && name.endsWith(suffix)),
        `${suffix} 回滚副本保留`,
      );
    }
    assert.equal(
      names.some(
        (name) =>
          name.startsWith('.subdeck.db.restore-') || name.startsWith('.secret.key.restore-'),
      ),
      false,
      '未入位临时文件已清理',
    );
  } finally {
    renameFailures.restore();
  }
});

test('B8 自动回滚失败：保留 .rollback-* 与 pre-restore 副本，错误明确需人工处理并可恢复', (t) => {
  const scenario = setupScenario(t);
  const fsOps: Partial<RestoreFsOps> = {
    renameSync: (oldPath, newPath) => {
      if (path.basename(newPath) === 'secret.key') throw new Error('injected key rename failure');
      fs.renameSync(oldPath, newPath);
    },
  };
  const rollbackFsOps: Partial<RestoreFsOps> = {
    copyFileSync: () => {
      throw new Error('injected rollback copy failure');
    },
  };
  let caught: unknown;
  try {
    restoreBackup({
      backupDir: scenario.backupDir,
      dataDir: scenario.old.dataDir,
      force: true,
      fsOps,
      rollbackFsOps,
    });
  } catch (err) {
    caught = err;
  }
  assert.ok(caught instanceof PlatformError, `应抛 PlatformError: ${String(caught)}`);
  assert.equal(caught.code, 'RESTORE_ROLLBACK_FAILED');
  assert.match(caught.message, /恢复未完成，需人工处理/);
  assert.match(caught.message, /\.rollback-/);
  assert.match(caught.message, /pre-restore-/);
  assert.equal(caught.message.includes(scenario.old.dataDir), false);
  assert.equal(caught.message.includes(scenario.old.token), false);
  const rollbackNames = fs
    .readdirSync(scenario.old.dataDir)
    .filter((name) => name.startsWith('.rollback-'));
  assert.ok(rollbackNames.length >= 2, '必须保留 rollback 副本');
  for (const name of rollbackNames) {
    assert.equal(dirMode(path.join(scenario.old.dataDir, name)), 0o600, `${name} 权限受限`);
  }
  assertPreRestoreBackup(scenario.old.dataDir, scenario.old.marker);
  assert.equal(restoreFileNames(scenario.old.dataDir).length, 0, '未入位临时文件清理');
});

test('B8 人工恢复脚本：--recover-rollback 需 --force，恢复旧 DB/key 且保留副本', (t) => {
  const scenario = setupScenario(t);
  const fsOps: Partial<RestoreFsOps> = {
    renameSync: (oldPath, newPath) => {
      if (path.basename(newPath) === 'secret.key') throw new Error('injected key rename failure');
      fs.renameSync(oldPath, newPath);
    },
  };
  const rollbackFsOps: Partial<RestoreFsOps> = {
    copyFileSync: () => {
      throw new Error('injected rollback copy failure');
    },
  };
  expectPlatformError(
    () =>
      restoreBackup({
        backupDir: scenario.backupDir,
        dataDir: scenario.old.dataDir,
        force: true,
        fsOps,
        rollbackFsOps,
      }),
    'RESTORE_ROLLBACK_FAILED',
  );
  const missingForce = runCli(RESTORE_CLI, [
    '--recover-rollback',
    scenario.old.dataDir,
    '--data-dir',
    scenario.old.dataDir,
  ]);
  assert.equal(missingForce.status, 2);
  assert.match(missingForce.stderr, /--force/);
  const result = runCli(RESTORE_CLI, [
    '--recover-rollback',
    scenario.old.dataDir,
    '--data-dir',
    scenario.old.dataDir,
    '--force',
  ]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /recovered=true stamp=/);
  assert.match(result.stdout, /integrity=ok/);
  assert.equal(result.stdout.includes(scenario.old.dataDir), false);
  assert.equal(result.stderr.includes(scenario.old.token), false);
  assertRecoveredOldTarget(scenario.old);
});

function copySidecars(sourceDbPath: string, targetDbPath: string): void {
  for (const suffix of TARGET_SIDECARS) {
    const source = `${sourceDbPath}${suffix}`;
    if (!fs.existsSync(source)) continue;
    const target = `${targetDbPath}${suffix}`;
    fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(target, 0o600);
  }
}

function seedWalRollbackBundle(t: TestContext): {
  rollbackDir: string;
  rollbackDbPath: string;
} {
  const rollbackDir = makeTempDir(t, 'subdeck-rollback-wal-');
  const source = createKeylessLive(t, 'wal-src');
  const walDb = new Database(source.dbPath);
  const rollbackDbPath = path.join(rollbackDir, '.rollback-walrepro-subdeck.db');
  try {
    walDb.exec('PRAGMA journal_mode = WAL');
    walDb.exec('PRAGMA wal_autocheckpoint = 0');
    walDb
      .prepare(
        "INSERT OR REPLACE INTO app_meta (key, value, updated_at) VALUES ('wal-marker', 'committed-in-wal', ?)",
      )
      .run(NOW);
    fs.copyFileSync(source.dbPath, rollbackDbPath, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(rollbackDbPath, 0o600);
    copySidecars(source.dbPath, rollbackDbPath);
    const keyCopy = path.join(rollbackDir, '.rollback-walrepro-secret.key');
    assert.equal(fs.existsSync(keyCopy), false);
  } finally {
    walDb.close();
  }
  const mainOnly = new Database(`${pathToFileURL(rollbackDbPath).href}?immutable=1`, {
    readOnly: true,
  });
  try {
    const absent = mainOnly.prepare("SELECT value FROM app_meta WHERE key = 'wal-marker'").get() as
      Record<string, unknown> | undefined;
    assert.equal(absent, undefined, '主库文件不含仅存在于 WAL 的行');
  } finally {
    mainOnly.close();
  }
  return { rollbackDir, rollbackDbPath };
}

function createKeylessTargetWithMarker(t: TestContext): { dataDir: string; dbPath: string } {
  const target = createKeylessLive(t, 'wal-target');
  const db = new Database(target.dbPath);
  try {
    db.prepare(
      "INSERT OR REPLACE INTO app_meta (key, value, updated_at) VALUES ('target-marker', 'old-target', ?)",
    ).run(NOW);
  } finally {
    db.close();
  }
  return { dataDir: target.dataDir, dbPath: target.dbPath };
}

function assertRecoveredWalTarget(
  target: { dataDir: string; dbPath: string },
  rollbackDbPath: string,
  summary: Awaited<ReturnType<typeof recoverFromRollbackCopies>>,
): void {
  assert.equal(summary.restored, true);
  assert.equal(summary.integrity, 'ok');
  assert.equal(summary.key_present, false);
  assert.equal(summary.row_counts.resources, 1);
  assert.match(String(summary.pre_restore), /^pre-restore-recover-/);
  const preDir = path.join(target.dataDir, 'backups', String(summary.pre_restore));
  assert.equal(fs.existsSync(path.join(preDir, 'subdeck.db')), true, '覆盖前保存旧目标原始副本');
  const recovered = new Database(target.dbPath);
  try {
    const marker = recovered
      .prepare("SELECT value FROM app_meta WHERE key = 'wal-marker'")
      .get() as { value?: string } | undefined;
    assert.equal(marker?.value, 'committed-in-wal', '已提交 WAL 行不得丢失');
    const old = recovered
      .prepare("SELECT value FROM app_meta WHERE key = 'target-marker'")
      .get() as { value?: string } | undefined;
    assert.equal(old, undefined, '目标被回滚副本替换');
    const integrity = recovered
      .prepare('PRAGMA integrity_check')
      .all()
      .map((row) => row.integrity_check)
      .join('; ');
    assert.equal(integrity, 'ok');
  } finally {
    recovered.close();
  }
  assert.equal(fs.existsSync(rollbackDbPath), true, '源回滚副本保留');
  assert.equal(fs.existsSync(rollbackDbPath + '-wal'), true, '源 WAL 副本保留');
}

test('B8 人工恢复含已提交 WAL 行：按 stamp 恢复 DB+sidecar，行不丢、计数/完整性校验包含 WAL', (t) => {
  const { rollbackDir, rollbackDbPath } = seedWalRollbackBundle(t);
  const target = createKeylessTargetWithMarker(t);
  const summary = recoverFromRollbackCopies({
    rollbackDir,
    dataDir: target.dataDir,
    force: true,
    stamp: 'walrepro',
  });
  assertRecoveredWalTarget(target, rollbackDbPath, summary);
});

test('B8 人工恢复失败注入：替换失败回滚目标原有文件并保留 pre-restore 安全副本', (t) => {
  const target = createLive(t, 'recover-fail-target');
  const rollbackDir = makeTempDir(t, 'subdeck-rollback-fail-');
  const source = createLive(t, 'recover-fail-src');
  const rollbackDb = path.join(rollbackDir, '.rollback-failstamp-subdeck.db');
  const rollbackKey = path.join(rollbackDir, '.rollback-failstamp-secret.key');
  fs.copyFileSync(source.dbPath, rollbackDb);
  fs.chmodSync(rollbackDb, 0o600);
  fs.copyFileSync(source.keyPath, rollbackKey);
  fs.chmodSync(rollbackKey, 0o600);
  const before = topLevelSnapshot(target.dataDir);
  expectPlatformError(
    () =>
      recoverFromRollbackCopies({
        rollbackDir,
        dataDir: target.dataDir,
        force: true,
        stamp: 'failstamp',
        fsOps: {
          renameSync: (oldPath, newPath) => {
            if (path.basename(newPath) === 'subdeck.db') {
              throw new Error('injected recover rename failure');
            }
            fs.renameSync(oldPath, newPath);
          },
        },
      }),
    'RESTORE_WRITE_FAILED',
  );
  assert.deepEqual(topLevelSnapshot(target.dataDir), before, '失败后目标逐字节还原');
  const leftovers = fs
    .readdirSync(target.dataDir)
    .filter((name) => name.startsWith('.recover-prev-') || name.startsWith('.recover-new-'));
  assert.equal(leftovers.length, 0, '失败回滚后清理临时副本');
  const backups = fs
    .readdirSync(path.join(target.dataDir, 'backups'))
    .filter((name) => name.startsWith('pre-restore-recover-'));
  assert.equal(backups.length, 1, '失败也保留覆盖前安全副本');
  assert.ok(fs.existsSync(rollbackDb), '源回滚副本保留');
});

test('B8 人工恢复回滚失败：保留 .recover-prev-* 副本并明确需人工处理', (t) => {
  const target = createLive(t, 'recover-double-fail-target');
  const rollbackDir = makeTempDir(t, 'subdeck-rollback-double-fail-');
  const source = createLive(t, 'recover-double-fail-src');
  const rollbackDb = path.join(rollbackDir, '.rollback-doublefail-subdeck.db');
  const rollbackKey = path.join(rollbackDir, '.rollback-doublefail-secret.key');
  fs.copyFileSync(source.dbPath, rollbackDb);
  fs.chmodSync(rollbackDb, 0o600);
  fs.copyFileSync(source.keyPath, rollbackKey);
  fs.chmodSync(rollbackKey, 0o600);
  const targetDbPath = path.join(target.dataDir, 'subdeck.db');
  const caught = expectPlatformError(
    () =>
      recoverFromRollbackCopies({
        rollbackDir,
        dataDir: target.dataDir,
        force: true,
        stamp: 'doublefail',
        fsOps: {
          renameSync: (oldPath, newPath) => {
            if (path.basename(newPath) === 'subdeck.db') {
              throw new Error('injected recover rename failure');
            }
            fs.renameSync(oldPath, newPath);
          },
          copyFileSync: (sourcePath, targetPath, mode) => {
            if (targetPath === targetDbPath) {
              throw new Error('injected recover rollback copy failure');
            }
            fs.copyFileSync(sourcePath, targetPath, mode);
          },
        },
      }),
    'RESTORE_ROLLBACK_FAILED',
  );
  assert.match(caught.message, /需人工处理/);
  assert.equal(caught.message.includes(target.dataDir), false);
  assert.equal(caught.message.includes(target.token), false);
  const kept = fs.readdirSync(target.dataDir).filter((name) => name.startsWith('.recover-prev-'));
  assert.ok(kept.length >= 1, '回滚失败必须保留 .recover-prev-* 副本');
  for (const name of kept) {
    assert.equal(dirMode(path.join(target.dataDir, name)), 0o600);
  }
  assert.ok(fs.existsSync(rollbackDb), '源回滚副本保留');
});

test('B8 目标旧库外键预检包含 WAL：WAL 中已提交冲突行在 --force 改动前被拒绝', (t) => {
  const fresh = createLive(t, 'wal-fk-new');
  const backupDir = path.join(makeTempDir(t), 'bundle');
  createBackup({ dataDir: fresh.dataDir, backupDir, appVersion: '4.22.0' });
  const target = createLive(t, 'wal-fk-target');
  const walDb = new Database(target.dbPath);
  try {
    walDb.exec('PRAGMA journal_mode = WAL');
    walDb.exec('PRAGMA wal_autocheckpoint = 0');
    walDb.exec('PRAGMA foreign_keys = OFF');
    walDb
      .prepare(
        "INSERT INTO aggregate_access_keys (aggregate_id, name, key_cipher, key_digest, created_at, updated_at) VALUES (999, 'wal-fk-conflict', '', 'wal-fk-digest', ?, ?)",
      )
      .run(NOW, NOW);
    assert.equal(fs.existsSync(`${target.dbPath}-wal`), true, '冲突行应位于 WAL');
    fs.chmodSync(target.dataDir, 0o755);
    const before = topLevelSnapshot(target.dataDir);
    const error = expectPlatformError(
      () => restoreBackup({ backupDir, dataDir: target.dataDir, force: true }),
      'RESTORE_TARGET_FOREIGN_KEY_CONFLICT',
    );
    assert.match(error.message, /外键/);
    assert.equal(dirMode(target.dataDir), 0o755, '拒绝不得修改目标目录权限');
    assert.deepEqual(topLevelSnapshot(target.dataDir), before, '目标文件逐字节不变');
    assert.equal(fs.existsSync(path.join(target.dataDir, 'backups')), false);
  } finally {
    walDb.close();
  }
});
