import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { Database } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PlatformError } from '../src/platform/errors.js';
import {
  DEFAULT_BUSY_TIMEOUT_MS,
  REPO_DATA_DIR,
  configureWriteConnection,
  openPlatformDatabase,
  resolveSqliteJournalMode,
} from '../src/platform/database-file.js';
import { initDb } from '../src/platform/db.js';
import { MIGRATION_COUNT } from './helpers/structure-baseline.ts';
import { createBackup } from '../src/platform/backup.js';
import {
  decryptCiphertext,
  encryptCiphertext,
  generateSecretKey,
  sha256File,
} from '../src/platform/crypto.js';
import type { PlatformDatabase } from '../src/types/db.js';

/*
 * W1-1：SQLite WAL+FULL 默认、密钥 fail-fast 顺序、文件权限、CLI 契约、
 * 崩溃恢复与回滚 DELETE 演练。全部使用临时 DATA_DIR。
 */
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIGRATE_CLI = path.join(REPO_ROOT, 'dist', 'scripts', 'db-migrate.js');
const BACKUP_CLI = path.join(REPO_ROOT, 'dist', 'scripts', 'db-backup.js');
const RESTORE_CLI = path.join(REPO_ROOT, 'dist', 'scripts', 'db-restore.js');
const DB_FILE_URL = pathToFileURL(
  path.join(REPO_ROOT, 'dist', 'src', 'platform', 'database-file.js'),
).href;
const NOW = '2026-01-02T03:04:05.000Z';

function makeTempDir(t: TestContext, prefix = 'subdeck-w1-1-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeDataDir(t: TestContext): string {
  return path.join(makeTempDir(t), 'data');
}

function pragma(db: Database, statement: string): string {
  const row = db.prepare(statement).get() as Record<string, unknown> | undefined;
  if (row === undefined) return '';
  const value = Object.values(row)[0];
  return value === undefined || value === null ? '' : String(value);
}

function runCli(cli: string, args: string[], env: Record<string, string> = {}) {
  return spawnSync(process.execPath, [cli, ...args], {
    encoding: 'utf8',
    cwd: REPO_ROOT,
    env: { ...process.env, ...env },
  });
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

function seedResource(db: PlatformDatabase, id: number, slug: string): void {
  db.prepare(
    'INSERT INTO resources (id, slug, name, kind, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(id, slug, `Fixture ${slug}`, 'rules', NOW, NOW);
}

function seedHostCipher(db: PlatformDatabase, id: number, value: string): void {
  db.prepare(
    'INSERT INTO hosts (id, name, name_key, token_cipher, token_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run(id, `Fixture Host ${id}`, `fixture-host-${id}`, value, `fixture-hash-${id}`, NOW, NOW);
}

function writeKey(dataDir: string, key: Buffer): string {
  const keyPath = path.join(dataDir, 'secret.key');
  fs.writeFileSync(keyPath, key, { mode: 0o600 });
  fs.chmodSync(keyPath, 0o600);
  return keyPath;
}

function assertMode(filePath: string, expected: number): void {
  assert.equal(fs.statSync(filePath).mode & 0o777, expected, filePath);
}

function isWalHeader(dbPath: string): boolean {
  const bytes = fs.readFileSync(dbPath);
  return bytes.length >= 20 && bytes[18] === 2 && bytes[19] === 2;
}

function assertSidecarModes(dataDir: string): void {
  for (const suffix of ['-wal', '-shm', '-journal']) {
    const filePath = path.join(dataDir, `subdeck.db${suffix}`);
    if (!fs.existsSync(filePath)) continue;
    assert.equal(fs.statSync(filePath).mode & 0o077, 0, filePath);
  }
}

function tableCount(dbPath: string, table: string): number {
  const db = new Database(`${pathToFileURL(dbPath).href}?immutable=1`, { readOnly: true });
  try {
    const row = db.prepare(`SELECT COUNT(*) AS count FROM "${table}"`).get() as
      Record<string, unknown> | undefined;
    return Number(row?.count ?? 0);
  } finally {
    db.close();
  }
}

test('initDb 默认 WAL+FULL：PRAGMA、目录/文件/侧车权限', (t) => {
  const dataDir = makeDataDir(t);
  const result = initDb({ dataDir });
  try {
    const db = result.db;
    assert.equal(pragma(db, 'PRAGMA journal_mode').toLowerCase(), 'wal');
    assert.equal(pragma(db, 'PRAGMA synchronous'), '2');
    assert.equal(pragma(db, 'PRAGMA busy_timeout'), String(DEFAULT_BUSY_TIMEOUT_MS));
    assert.equal(pragma(db, 'PRAGMA foreign_keys'), '1');
    seedResource(db, 1, 'fixture-wal');
    assertMode(dataDir, 0o700);
    assertMode(result.dbPath, 0o600);
    assertSidecarModes(dataDir);
    assert.equal(fs.existsSync(`${result.dbPath}-wal`), true);
  } finally {
    result.db.close();
  }
  const keyPath = path.join(dataDir, 'secret.key');
  generateSecretKey(keyPath);
  assertMode(keyPath, 0o600);
});

test('已有数据目录权限过宽时 initDb 收紧为 0700', (t) => {
  const dataDir = makeDataDir(t);
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o755 });
  fs.chmodSync(dataDir, 0o755);
  assertMode(dataDir, 0o755);
  const result = initDb({ dataDir });
  try {
    assertMode(dataDir, 0o700);
    assert.equal(pragma(result.db, 'PRAGMA journal_mode').toLowerCase(), 'wal');
  } finally {
    result.db.close();
  }
});

test('侧车权限过宽时写连接收紧为 0600', (t) => {
  const dataDir = makeDataDir(t);
  const first = initDb({ dataDir });
  const dbPath = first.dbPath;
  try {
    seedResource(first.db, 1, 'fixture-perm');
    for (const suffix of ['-wal', '-shm']) {
      const sidecar = `${dbPath}${suffix}`;
      if (fs.existsSync(sidecar)) fs.chmodSync(sidecar, 0o644);
    }
    const second = openPlatformDatabase(dbPath, { busyTimeoutMs: 5000 });
    try {
      assert.equal(pragma(second.db, 'PRAGMA journal_mode').toLowerCase(), 'wal');
      assert.equal(pragma(second.db, 'PRAGMA synchronous'), '2');
    } finally {
      second.db.close();
    }
    assertSidecarModes(dataDir);
    assertMode(dbPath, 0o600);
  } finally {
    first.db.close();
  }
});

test('readOnly 连接不写库、不创建 sidecar', (t) => {
  const dataDir = makeDataDir(t);
  const created = initDb({ dataDir });
  seedResource(created.db, 1, 'fixture-readonly');
  created.db.close();
  const dbPath = created.dbPath;
  const beforeSha = sha256File(dbPath);
  const beforeFiles = fs.readdirSync(dataDir).sort();
  const opened = openPlatformDatabase(dbPath, { readOnly: true });
  try {
    const row = opened.db.prepare('SELECT COUNT(*) AS count FROM resources').get() as
      Record<string, unknown> | undefined;
    assert.equal(Number(row?.count), 1);
    assert.equal(isWalHeader(dbPath), true);
  } finally {
    opened.db.close();
  }
  assert.equal(sha256File(dbPath), beforeSha);
  assert.deepEqual(fs.readdirSync(dataDir).sort(), beforeFiles);
  assert.equal(fs.existsSync(`${dbPath}-wal`), false);
  assert.equal(fs.existsSync(`${dbPath}-shm`), false);
});

function stubDatabase(answers: {
  journalAssign: string;
  journalRead: string;
  syncRead: number;
}): PlatformDatabase {
  const prepare = (sql: string) => ({
    get: () => {
      if (sql.startsWith('PRAGMA journal_mode =')) return { journal_mode: answers.journalAssign };
      if (sql.startsWith('PRAGMA journal_mode')) return { journal_mode: answers.journalRead };
      if (sql.startsWith('PRAGMA synchronous =')) return { synchronous: 0 };
      if (sql.startsWith('PRAGMA synchronous')) return { synchronous: answers.syncRead };
      return {};
    },
  });
  return { exec: () => {}, prepare } as unknown as PlatformDatabase;
}

test('写连接模式读回不符合预期时 fail-fast 且消息不含路径', () => {
  const noWal = stubDatabase({ journalAssign: 'delete', journalRead: 'delete', syncRead: 2 });
  const walError = expectPlatformError(
    () => configureWriteConnection(noWal, '/tmp/fixture-no-wal.db', 5000),
    'DATABASE_MODE_UNSUPPORTED',
  );
  assert.match(walError.message, /WAL/);
  assert.equal(walError.message.includes('/tmp/'), false);
  const badSync = stubDatabase({ journalAssign: 'wal', journalRead: 'wal', syncRead: 1 });
  const syncError = expectPlatformError(
    () => configureWriteConnection(badSync, '/tmp/fixture-bad-sync.db', 5000),
    'DATABASE_MODE_UNSUPPORTED',
  );
  assert.match(syncError.message, /synchronous=FULL/);
  assert.equal(syncError.message.includes('/tmp/'), false);
  const noDelete = stubDatabase({ journalAssign: 'wal', journalRead: 'wal', syncRead: 2 });
  const deleteError = expectPlatformError(
    () => configureWriteConnection(noDelete, '/tmp/fixture-delete-fail.db', 5000, 'delete'),
    'DATABASE_MODE_UNSUPPORTED',
  );
  assert.match(deleteError.message, /DELETE/);
  assert.equal(deleteError.message.includes('/tmp/'), false);
});

test('SUB_DECK_SQLITE_JOURNAL_MODE 回退 DELETE+FULL：initDb/备份/CLI 不切回 WAL', (t) => {
  const dataDir = makeDataDir(t);
  const previous = process.env.SUB_DECK_SQLITE_JOURNAL_MODE;
  process.env.SUB_DECK_SQLITE_JOURNAL_MODE = 'delete';
  t.after(() => {
    if (previous === undefined) delete process.env.SUB_DECK_SQLITE_JOURNAL_MODE;
    else process.env.SUB_DECK_SQLITE_JOURNAL_MODE = previous;
  });
  const created = initDb({ dataDir });
  try {
    assert.equal(pragma(created.db, 'PRAGMA journal_mode').toLowerCase(), 'delete');
    assert.equal(pragma(created.db, 'PRAGMA synchronous'), '2');
    seedResource(created.db, 1, 'fixture-delete-env');
    const dbPath = created.dbPath;
    const beforeSha = sha256File(dbPath);
    const backupDir = path.join(makeTempDir(t), 'bundle');
    createBackup({ dataDir, backupDir, appVersion: '4.22.0' });
    assert.equal(sha256File(dbPath), beforeSha, '备份源连接不得把 DELETE 库切回 WAL');
    assert.equal(isWalHeader(dbPath), false);
    assert.equal(fs.existsSync(`${dbPath}-wal`), false);
    assert.equal(fs.existsSync(`${dbPath}-shm`), false);
    assert.equal(isWalHeader(path.join(backupDir, 'subdeck.db')), false);
    const restoredDir = path.join(makeTempDir(t), 'restored');
    fs.mkdirSync(restoredDir, { mode: 0o700 });
    const restore = runCli(RESTORE_CLI, ['--backup', backupDir, '--data-dir', restoredDir], {
      SUB_DECK_SQLITE_JOURNAL_MODE: 'delete',
    });
    assert.equal(restore.status, 0, restore.stderr);
    assert.equal(isWalHeader(path.join(restoredDir, 'subdeck.db')), false);
    const freshDir = makeDataDir(t);
    const migrate = runCli(MIGRATE_CLI, ['apply', '--data-dir', freshDir], {
      SUB_DECK_SQLITE_JOURNAL_MODE: 'delete',
    });
    assert.equal(migrate.status, 0, migrate.stderr);
    assert.equal(isWalHeader(path.join(freshDir, 'subdeck.db')), false);
    assert.equal(fs.existsSync(path.join(freshDir, 'subdeck.db-wal')), false);
  } finally {
    created.db.close();
  }
});

test('非法 SUB_DECK_SQLITE_JOURNAL_MODE fail-fast，不静默回落', (t) => {
  const dataDir = makeDataDir(t);
  const previous = process.env.SUB_DECK_SQLITE_JOURNAL_MODE;
  process.env.SUB_DECK_SQLITE_JOURNAL_MODE = 'normal';
  t.after(() => {
    if (previous === undefined) delete process.env.SUB_DECK_SQLITE_JOURNAL_MODE;
    else process.env.SUB_DECK_SQLITE_JOURNAL_MODE = previous;
  });
  expectPlatformError(() => resolveSqliteJournalMode(process.env), 'DATABASE_MODE_UNSUPPORTED');
  expectPlatformError(() => initDb({ dataDir }), 'DATABASE_MODE_UNSUPPORTED');
});

test('L3：db-restore 空目标也校验 SUB_DECK_SQLITE_JOURNAL_MODE 非法值 fail-fast', (t) => {
  const sourceDir = makeDataDir(t);
  const created = initDb({ dataDir: sourceDir });
  created.db.close();
  const backupRoot = makeTempDir(t);
  const backupDir = path.join(backupRoot, 'bundle');
  const backup = runCli(BACKUP_CLI, ['--data-dir', sourceDir, '--out', backupDir]);
  assert.equal(backup.status, 0, backup.stderr);
  const targetDir = path.join(makeTempDir(t), 'empty-target');
  fs.mkdirSync(targetDir, { mode: 0o700 });
  const previous = process.env.SUB_DECK_SQLITE_JOURNAL_MODE;
  process.env.SUB_DECK_SQLITE_JOURNAL_MODE = 'normal';
  t.after(() => {
    if (previous === undefined) delete process.env.SUB_DECK_SQLITE_JOURNAL_MODE;
    else process.env.SUB_DECK_SQLITE_JOURNAL_MODE = previous;
  });
  const restore = runCli(RESTORE_CLI, ['--backup', backupDir, '--data-dir', targetDir]);
  assert.equal(restore.status, 1);
  assert.match(restore.stderr, /SUB_DECK_SQLITE_JOURNAL_MODE/);
  assert.deepEqual(fs.readdirSync(targetDir), []);
});

test('密钥 fail-fast 先于 WAL：DELETE 模式错 key 后库头与 sidecar 不变', (t) => {
  const dataDir = makeDataDir(t);
  const key = crypto.randomBytes(32);
  const created = initDb({ dataDir });
  seedHostCipher(created.db, 1, encryptCiphertext(key, 'fixture-token'));
  created.db.close();
  const dbPath = path.join(dataDir, 'subdeck.db');
  const raw = new Database(dbPath);
  try {
    const mode = raw.prepare('PRAGMA journal_mode = DELETE').get() as
      Record<string, unknown> | undefined;
    assert.equal(String(mode?.journal_mode).toLowerCase(), 'delete');
  } finally {
    raw.close();
  }
  writeKey(dataDir, crypto.randomBytes(32));
  const beforeSha = sha256File(dbPath);
  expectPlatformError(() => initDb({ dataDir }), 'SECRET_KEY_MISMATCH');
  assert.equal(sha256File(dbPath), beforeSha);
  assert.equal(fs.existsSync(`${dbPath}-wal`), false);
  assert.equal(fs.existsSync(`${dbPath}-shm`), false);
  assert.equal(isWalHeader(dbPath), false);
  const check = new Database(`${pathToFileURL(dbPath).href}?immutable=1`, { readOnly: true });
  try {
    assert.equal(pragma(check, 'PRAGMA integrity_check'), 'ok');
  } finally {
    check.close();
  }
  // 库头第 18/19 字节仍为 rollback journal 的 1/1（未改写为 WAL）。
  const bytes = fs.readFileSync(dbPath);
  assert.equal(bytes[18], 1);
  assert.equal(bytes[19], 1);
});

test('CLI：db-migrate apply 新库/幂等，旧非 3.0 库拒绝且不改库', (t) => {
  const dataDir = makeDataDir(t);
  const first = runCli(MIGRATE_CLI, ['apply', '--data-dir', dataDir]);
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, new RegExp(`applied=${MIGRATION_COUNT} skipped=0`));
  assert.equal(first.stdout.includes(dataDir), false);
  const second = runCli(MIGRATE_CLI, ['apply', '--data-dir', dataDir]);
  assert.equal(second.status, 0, second.stderr);
  assert.match(second.stdout, new RegExp(`applied=0 skipped=${MIGRATION_COUNT}`));
  const dbPath = path.join(dataDir, 'subdeck.db');
  assert.equal(isWalHeader(dbPath), true);
  const check = new Database(`${pathToFileURL(dbPath).href}?immutable=1`, { readOnly: true });
  try {
    assert.equal(pragma(check, 'PRAGMA integrity_check'), 'ok');
  } finally {
    check.close();
  }
  const legacyDir = makeDataDir(t);
  fs.mkdirSync(legacyDir, { recursive: true, mode: 0o700 });
  const legacyPath = path.join(legacyDir, 'subdeck.db');
  const legacy = new Database(legacyPath);
  try {
    legacy.exec('PRAGMA journal_mode = DELETE');
    legacy.exec('CREATE TABLE legacy_table (id INTEGER PRIMARY KEY)');
  } finally {
    legacy.close();
  }
  const legacySha = sha256File(legacyPath);
  const refused = runCli(MIGRATE_CLI, ['apply', '--data-dir', legacyDir]);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /schema_migrations/);
  assert.equal(sha256File(legacyPath), legacySha);
  assert.equal(fs.existsSync(`${legacyPath}-wal`), false);
});

test('CLI：db-backup 活跃 WAL 快照四件包且无侧车；db-restore 空目标恢复无侧车', (t) => {
  const dataDir = makeDataDir(t);
  const created = initDb({ dataDir });
  const key = generateSecretKey(path.join(dataDir, 'secret.key'));
  seedResource(created.db, 1, 'fixture-source');
  seedHostCipher(created.db, 1, encryptCiphertext(key, 'fixture-host-token'));
  const live = openPlatformDatabase(created.dbPath, { busyTimeoutMs: 5000 });
  const backupRoot = makeTempDir(t);
  const out = path.join(backupRoot, 'bundle');
  try {
    seedResource(live.db, 2, 'fixture-wal-live');
    const backup = runCli(BACKUP_CLI, ['--data-dir', dataDir, '--out', out]);
    assert.equal(backup.status, 0, backup.stderr);
    assert.equal(`${backup.stdout}${backup.stderr}`.includes(dataDir), false);
  } finally {
    live.db.close();
  }
  assert.deepEqual(fs.readdirSync(out).sort(), [
    'SHA256SUMS',
    'manifest.json',
    'secret.key',
    'subdeck.db',
  ]);
  assertMode(out, 0o700);
  for (const name of ['SHA256SUMS', 'manifest.json', 'secret.key', 'subdeck.db']) {
    assertMode(path.join(out, name), 0o600);
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8'));
  assert.equal(manifest.schema, 'subdeck.backup');
  assert.equal(manifest.version, 1);
  assert.equal(manifest.integrity.integrity, 'ok');
  assert.equal(manifest.integrity.foreign_keys, 'ok');
  assert.equal(manifest.row_counts.resources, 2);
  const restoreRoot = makeTempDir(t);
  const restoredDir = path.join(restoreRoot, 'restored');
  fs.mkdirSync(restoredDir, { mode: 0o700 });
  const restored = runCli(RESTORE_CLI, ['--backup', out, '--data-dir', restoredDir]);
  assert.equal(restored.status, 0, restored.stderr);
  assert.match(restored.stdout, /restored=true integrity=ok/);
  assert.equal(fs.existsSync(path.join(restoredDir, 'subdeck.db-wal')), false);
  assert.equal(fs.existsSync(path.join(restoredDir, 'subdeck.db-shm')), false);
  assert.equal(tableCount(path.join(restoredDir, 'subdeck.db'), 'resources'), 2);
  assert.equal(
    sha256File(path.join(restoredDir, 'secret.key')),
    sha256File(path.join(dataDir, 'secret.key')),
  );
  created.db.close();
});

test('CLI：仓库 data 即使 --allow-data-root 仍拒绝，不创建目录', (t) => {
  const target = path.join(REPO_DATA_DIR, `w1-1-reject-${process.pid}-${Date.now()}`);
  t.after(() => fs.rmSync(target, { recursive: true, force: true }));
  const denied = runCli(MIGRATE_CLI, ['apply', '--data-dir', target, '--allow-data-root']);
  assert.equal(denied.status, 2);
  assert.equal(fs.existsSync(target), false);
  const dataRoot = runCli(MIGRATE_CLI, ['apply', '--data-dir', '/data']);
  assert.equal(dataRoot.status, 2);
});

const CRASH_SCRIPT = `
const { openPlatformDatabase } = await import(process.env.W1_DB_MODULE_URL);
const dbPath = process.argv[1];
const { db } = openPlatformDatabase(dbPath, { busyTimeoutMs: 5000 });
db.exec('PRAGMA foreign_keys = ON');
db.exec("INSERT INTO resources (id, slug, name, kind, created_at, updated_at) VALUES (10, 'crash-committed', 'Crash Committed', 'rules', '${NOW}', '${NOW}')");
if (process.env.W1_HOST_CIPHER) {
  db.prepare('INSERT INTO hosts (id, name, name_key, token_cipher, token_hash, created_at, updated_at) VALUES (12, ?, ?, ?, ?, ?, ?)').run('Crash Host', 'crash-host', process.env.W1_HOST_CIPHER, 'crash-hash', '${NOW}', '${NOW}');
}
db.exec('BEGIN IMMEDIATE');
db.exec("INSERT INTO resources (id, slug, name, kind, created_at, updated_at) VALUES (11, 'crash-pending', 'Crash Pending', 'rules', '${NOW}', '${NOW}')");
process.stdout.write('ready\\n');
setInterval(() => {}, 1000);
`;

function spawnCrashWriter(
  dbPath: string,
  options: { hostCipher?: string } = {},
): { child: ChildProcess; ready: Promise<void> } {
  let output = '';
  const child = spawn(
    process.execPath,
    ['--no-warnings', '--input-type=module', '-e', CRASH_SCRIPT, dbPath],
    {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        W1_DB_MODULE_URL: DB_FILE_URL,
        ...(options.hostCipher ? { W1_HOST_CIPHER: options.hostCipher } : {}),
      },
    },
  );
  child.stdout?.on('data', (chunk) => {
    output += String(chunk);
  });
  child.stderr?.on('data', (chunk) => {
    output += String(chunk);
  });
  const ready = new Promise<void>((resolve, reject) => {
    const onData = () => {
      if (output.includes('ready')) resolve();
    };
    child.stdout?.on('data', onData);
    child.once('exit', (code) => {
      if (!output.includes('ready')) reject(new Error(`子进程提前退出：${code} ${output}`));
    });
  });
  return { child, ready };
}

function waitExit(child: ChildProcess): Promise<void> {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve();
      return;
    }
    child.once('exit', () => resolve());
  });
}

test(
  '崩溃恢复：写入中 SIGKILL 后已提交不丢、未提交不出现、可继续写/备份',
  { timeout: 20000 },
  async (t) => {
    const dataDir = makeDataDir(t);
    const created = initDb({ dataDir });
    created.db.close();
    const dbPath = path.join(dataDir, 'subdeck.db');
    const writer = spawnCrashWriter(dbPath);
    try {
      await writer.ready;
      writer.child.kill('SIGKILL');
      await waitExit(writer.child);
    } finally {
      if (writer.child.exitCode === null && writer.child.signalCode === null) {
        writer.child.kill('SIGKILL');
      }
    }
    const reopened = initDb({ dataDir });
    try {
      const slugs = reopened.db
        .prepare('SELECT slug FROM resources ORDER BY id')
        .all()
        .map((row) => String(row.slug));
      assert.deepEqual(slugs, ['crash-committed']);
      assert.equal(pragma(reopened.db, 'PRAGMA integrity_check'), 'ok');
      assert.equal(reopened.db.prepare('PRAGMA foreign_key_check').all().length, 0);
      seedResource(reopened.db, 12, 'after-crash');
      assert.equal(
        (reopened.db.prepare('SELECT COUNT(*) AS count FROM resources').get() as { count: number })
          .count,
        2,
      );
    } finally {
      reopened.db.close();
    }
    const backupRoot = makeTempDir(t);
    const out = path.join(backupRoot, 'bundle');
    const backup = runCli(BACKUP_CLI, ['--data-dir', dataDir, '--out', out]);
    assert.equal(backup.status, 0, backup.stderr);
    const manifest = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8'));
    assert.equal(manifest.row_counts.resources, 2);
  },
);

function snapshotDataDir(dir: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const name of fs.readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    const stat = fs.lstatSync(full);
    result[name] = stat.isFile()
      ? `${sha256File(full)}:${(stat.mode & 0o777).toString(8)}`
      : 'non-file';
  }
  return result;
}

test('M1：WAL 崩溃残留 + 错误 secret.key 校验不改写源库/sidecar', { timeout: 20000 }, async (t) => {
  const dataDir = makeDataDir(t);
  const keyA = crypto.randomBytes(32);
  const created = initDb({ dataDir });
  seedResource(created.db, 1, 'm1-base');
  created.db.close();
  const dbPath = path.join(dataDir, 'subdeck.db');
  const cipher = encryptCiphertext(keyA, 'fixture-m1-token');
  const writer = spawnCrashWriter(dbPath, { hostCipher: cipher });
  try {
    await writer.ready;
    writer.child.kill('SIGKILL');
    await waitExit(writer.child);
  } finally {
    if (writer.child.exitCode === null && writer.child.signalCode === null) {
      writer.child.kill('SIGKILL');
    }
  }
  assert.equal(fs.existsSync(`${dbPath}-wal`), true, '崩溃后应残留 -wal');
  assert.equal(fs.existsSync(`${dbPath}-shm`), true, '崩溃后应残留 -shm');
  writeKey(dataDir, crypto.randomBytes(32));
  const before = snapshotDataDir(dataDir);
  expectPlatformError(() => initDb({ dataDir }), 'SECRET_KEY_MISMATCH');
  assert.deepEqual(snapshotDataDir(dataDir), before, '校验失败后源库与 sidecar 必须逐字节不变');
  assert.equal(fs.existsSync(`${dbPath}-wal`), true);
  assert.equal(fs.existsSync(`${dbPath}-shm`), true);
});

function rollbackToDelete(dbPath: string): void {
  const raw = new Database(dbPath);
  try {
    const checkpoint = raw.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
    assert.ok(checkpoint);
    const changed = raw.prepare('PRAGMA journal_mode = DELETE').get() as
      Record<string, unknown> | undefined;
    assert.equal(String(changed?.journal_mode).toLowerCase(), 'delete');
  } finally {
    raw.close();
  }
}

function assertDeleteReadable(dataDir: string, key: Buffer): void {
  const dbPath = path.join(dataDir, 'subdeck.db');
  assert.equal(fs.existsSync(`${dbPath}-wal`), false);
  assert.equal(fs.existsSync(`${dbPath}-shm`), false);
  const db = new Database(`${pathToFileURL(dbPath).href}?immutable=1`, { readOnly: true });
  try {
    assert.equal(isWalHeader(dbPath), false);
    assert.equal(pragma(db, 'PRAGMA integrity_check'), 'ok');
    const host = db.prepare('SELECT token_cipher FROM hosts WHERE id = 1').get() as
      Record<string, unknown> | undefined;
    assert.equal(decryptCiphertext(key, String(host?.token_cipher)), 'fixture-rollback-token');
  } finally {
    db.close();
  }
}

test('回滚 DELETE 演练：步骤可执行、无侧车、CLI 仍通过且数据可读', (t) => {
  const dataDir = makeDataDir(t);
  const key = crypto.randomBytes(32);
  const created = initDb({ dataDir });
  seedResource(created.db, 1, 'fixture-rollback');
  seedHostCipher(created.db, 1, encryptCiphertext(key, 'fixture-rollback-token'));
  created.db.close();
  writeKey(dataDir, key);
  const dbPath = path.join(dataDir, 'subdeck.db');
  rollbackToDelete(dbPath);
  assertDeleteReadable(dataDir, key);
  const backupRoot = makeTempDir(t);
  const out = path.join(backupRoot, 'bundle');
  const deleteEnv = { SUB_DECK_SQLITE_JOURNAL_MODE: 'delete' };
  const backup = runCli(BACKUP_CLI, ['--data-dir', dataDir, '--out', out], deleteEnv);
  assert.equal(backup.status, 0, backup.stderr);
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8')).row_counts.resources,
    1,
  );
  assertDeleteReadable(dataDir, key);
  const restoreRoot = makeTempDir(t);
  const restoredDir = path.join(restoreRoot, 'data');
  fs.mkdirSync(restoredDir, { mode: 0o700 });
  const restore = runCli(RESTORE_CLI, ['--backup', out, '--data-dir', restoredDir], deleteEnv);
  assert.equal(restore.status, 0, restore.stderr);
  assert.equal(tableCount(path.join(restoredDir, 'subdeck.db'), 'resources'), 1);
  assertDeleteReadable(restoredDir, key);
  const migrate = runCli(MIGRATE_CLI, ['apply', '--data-dir', dataDir], deleteEnv);
  assert.equal(migrate.status, 0, migrate.stderr);
  assert.match(migrate.stdout, new RegExp(`applied=0 skipped=${MIGRATION_COUNT}`));
  assertDeleteReadable(dataDir, key);
  const check = openPlatformDatabase(dbPath, { readOnly: true });
  try {
    const host = check.db.prepare('SELECT token_cipher FROM hosts WHERE id = 1').get() as
      Record<string, unknown> | undefined;
    assert.equal(decryptCiphertext(key, String(host?.token_cipher)), 'fixture-rollback-token');
  } finally {
    check.db.close();
  }
});

test('备份源连接统一 WAL+FULL：对默认 WAL 库备份不破坏快照计数', (t) => {
  const dataDir = makeDataDir(t);
  const created = initDb({ dataDir });
  seedResource(created.db, 1, 'fixture-src');
  created.db.close();
  const backupDir = path.join(makeTempDir(t), 'bundle');
  const summary = createBackup({ dataDir, backupDir, appVersion: '4.22.0' });
  assert.equal(summary.integrity.integrity, 'ok');
  assert.equal(summary.integrity.foreign_keys, 'ok');
  assert.equal(summary.row_counts.resources, 1);
  assert.deepEqual(fs.readdirSync(backupDir).sort(), ['SHA256SUMS', 'manifest.json', 'subdeck.db']);
});
