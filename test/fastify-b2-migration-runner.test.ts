import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { Database } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { PlatformError } from '../src/platform/errors.js';
import { assertAllowedDataDirPath, REPO_DATA_DIR } from '../src/platform/database-file.js';
import { readMigrations } from '../src/platform/migrations/runner.js';
import { sqlWords } from '../src/platform/migrations/sql-guard.js';

/*
 * B2-AC-02：迁移 runner 四场景、并发、busy_timeout、目录拒绝、SQL 守卫、
 * CLI 退出码与 import 无副作用。
 */
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI_PATH = path.join(REPO_ROOT, 'dist', 'scripts', 'db-migrate.js');

type CliResult = { status: number | null; stdout: string; stderr: string };

function makeTempDir(t: TestContext, prefix = 'subdeck-b2-runner-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function runCli(args: string[]) {
  return spawnSync(process.execPath, [CLI_PATH, ...args], { encoding: 'utf8', cwd: REPO_ROOT });
}

function runCliAsync(args: string[]): Promise<CliResult> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI_PATH, ...args], { cwd: REPO_ROOT });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

function assertExit(result: CliResult, expected: number) {
  assert.equal(result.status, expected, `${result.stdout}${result.stderr}`);
}

function openDb(dbPath: string) {
  return new Database(dbPath);
}

function withDb<T>(dbPath: string, fn: (db: Database) => T): T {
  const db = openDb(dbPath);
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

function appliedVersions(dbPath: string) {
  return withDb(dbPath, (db) =>
    db
      .prepare('SELECT version FROM schema_migrations ORDER BY version')
      .all()
      .map((row) => row.version),
  );
}

function tableExists(dbPath: string, table: string) {
  return withDb(dbPath, (db) =>
    Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?").get(table)),
  );
}

function writeProbe(dir: string, fileName = '001_probe.sql') {
  fs.writeFileSync(
    path.join(dir, fileName),
    'CREATE TABLE probe_one (id INTEGER PRIMARY KEY);\nINSERT INTO probe_one (id) VALUES (1);\n',
  );
}

function sha256File(filePath: string) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

test('四场景：首次应用 / 幂等 / 中途失败回滚 / 篡改 checksum', (t) => {
  const migrationsDir = makeTempDir(t);
  writeProbe(migrationsDir);
  const dataDir = makeTempDir(t);
  const first = runCli(['apply', '--data-dir', dataDir, '--migrations', migrationsDir]);
  assertExit(first, 0);
  assert.match(first.stdout, /applied 001_probe/);
  const dbPath = path.join(dataDir, 'subdeck.db');
  const record = withDb(dbPath, (db) =>
    db.prepare('SELECT version, name, checksum FROM schema_migrations').all(),
  );
  assert.equal(record.length, 1);
  assert.equal(record[0].checksum, sha256File(path.join(migrationsDir, '001_probe.sql')));

  const before = withDb(dbPath, (db) => db.prepare('SELECT * FROM schema_migrations').all());
  const second = runCli(['apply', '--data-dir', dataDir, '--migrations', migrationsDir]);
  assertExit(second, 0);
  assert.match(second.stdout, /applied=0 skipped=1/);
  assert.deepEqual(
    withDb(dbPath, (db) => db.prepare('SELECT * FROM schema_migrations').all()),
    before,
  );

  fs.writeFileSync(
    path.join(migrationsDir, '002_bad.sql'),
    'CREATE TABLE probe_partial (id INTEGER);\nINSERT INTO missing_table (id) VALUES (1);\n',
  );
  const failed = runCli(['apply', '--data-dir', dataDir, '--migrations', migrationsDir]);
  assertExit(failed, 1);
  assert.equal(tableExists(dbPath, 'probe_partial'), false);
  assert.deepEqual(appliedVersions(dbPath), ['001']);
  assert.equal(`${failed.stdout}${failed.stderr}`.includes(dataDir), false);

  fs.rmSync(path.join(migrationsDir, '002_bad.sql'));
  fs.appendFileSync(path.join(migrationsDir, '001_probe.sql'), '\n-- drift\n');
  const tampered = runCli(['apply', '--data-dir', dataDir, '--migrations', migrationsDir]);
  assertExit(tampered, 1);
  assert.match(tampered.stderr, /校验和不匹配/);
  assert.deepEqual(appliedVersions(dbPath), ['001']);
});

test('并发两个 runner：只有一个真正应用，无重复/半套', async (t) => {
  const migrationsDir = makeTempDir(t);
  writeProbe(migrationsDir);
  const dataDir = makeTempDir(t);
  const [left, right] = await Promise.all([
    runCliAsync(['apply', '--data-dir', dataDir, '--migrations', migrationsDir]),
    runCliAsync(['apply', '--data-dir', dataDir, '--migrations', migrationsDir]),
  ]);
  assert.equal(left.status, 0, left.stderr);
  assert.equal(right.status, 0, right.stderr);
  const appliedCount = [left, right].filter((result) =>
    /applied=1 skipped=0/.test(result.stdout),
  ).length;
  assert.equal(appliedCount, 1);
  assert.equal(appliedVersions(path.join(dataDir, 'subdeck.db')).length, 1);
  const probeRow = withDb(path.join(dataDir, 'subdeck.db'), (db) =>
    db.prepare('SELECT COUNT(*) AS count FROM probe_one').get(),
  );
  if (probeRow === undefined) throw new Error('probe_one 统计缺失');
  assert.equal(probeRow.count, 1);
});

test('busy_timeout：持锁时快速失败且错误清晰，不挂死', (t) => {
  const migrationsDir = makeTempDir(t);
  writeProbe(migrationsDir);
  const dataDir = makeTempDir(t);
  assertExit(runCli(['apply', '--data-dir', dataDir, '--migrations', migrationsDir]), 0);
  const dbPath = path.join(dataDir, 'subdeck.db');
  const locker = openDb(dbPath);
  try {
    locker.exec('BEGIN IMMEDIATE');
    const result = runCli([
      'apply',
      '--data-dir',
      dataDir,
      '--migrations',
      migrationsDir,
      '--busy-timeout=50',
    ]);
    assertExit(result, 1);
    assert.match(result.stderr, /写锁超时/);
    assert.equal(`${result.stdout}${result.stderr}`.includes(dataDir), false);
  } finally {
    locker.exec('ROLLBACK');
    locker.close();
  }
});

test('目录拒绝：.js 不执行、非法名/重复版本/符号链接/非普通文件', (t) => {
  const dir = makeTempDir(t);
  const marker = path.join(dir, 'executed.marker');
  fs.writeFileSync(
    path.join(dir, '002_probe.js'),
    `import fs from 'node:fs';\nfs.writeFileSync(${JSON.stringify(marker)}, 'x');\n`,
  );
  assert.throws(
    () => readMigrations(dir),
    (error) => error instanceof PlatformError && error.code === 'MIGRATION_JS_UNSUPPORTED',
  );
  assert.equal(fs.existsSync(marker), false);
  fs.rmSync(path.join(dir, '002_probe.js'));

  fs.writeFileSync(path.join(dir, '001_a.sql'), 'SELECT 1;\n');
  fs.writeFileSync(path.join(dir, '001_b.sql'), 'SELECT 1;\n');
  assert.throws(
    () => readMigrations(dir),
    (error) => error instanceof PlatformError && error.code === 'MIGRATION_DUPLICATE_VERSION',
  );
  fs.rmSync(path.join(dir, '001_a.sql'));
  fs.rmSync(path.join(dir, '001_b.sql'));

  fs.symlinkSync(path.join(dir, 'missing.sql'), path.join(dir, '002_link.sql'));
  assert.throws(
    () => readMigrations(dir),
    (error) => error instanceof PlatformError && error.code === 'MIGRATION_SYMLINK',
  );
  fs.rmSync(path.join(dir, '002_link.sql'));

  fs.mkdirSync(path.join(dir, '003_dir.sql'));
  assert.throws(
    () => readMigrations(dir),
    (error) => error instanceof PlatformError && error.code === 'MIGRATION_NOT_FILE',
  );
  fs.rmdirSync(path.join(dir, '003_dir.sql'));
});

test('SQL 守卫：拒绝事务控制/ATTACH/PRAGMA/VACUUM，注释与字符串不误伤', (t) => {
  const dir = makeTempDir(t);
  fs.writeFileSync(path.join(dir, '001_commit.sql'), 'CREATE TABLE probe (id INTEGER);\nCOMMIT;\n');
  assert.throws(
    () => readMigrations(dir),
    (error) => error instanceof PlatformError && error.code === 'MIGRATION_SQL_FORBIDDEN',
  );
  const dataDir = makeTempDir(t);
  const result = runCli(['apply', '--data-dir', dataDir, '--migrations', dir]);
  assertExit(result, 1);
  assert.equal(tableExists(path.join(dataDir, 'subdeck.db'), 'probe'), false);
  fs.rmSync(path.join(dir, '001_commit.sql'));

  fs.writeFileSync(
    path.join(dir, '001_safe.sql'),
    "-- 这是注释：BEGIN COMMIT PRAGMA\nCREATE TABLE probe (note TEXT DEFAULT 'VACUUM attach');\nINSERT INTO probe (note) VALUES ('BEGIN');\n",
  );
  const migrations = readMigrations(dir);
  assert.equal(migrations.length, 1);
  assert.equal(sqlWords(migrations[0].sql).includes('VACUUM'), false);
  assertExit(runCli(['apply', '--data-dir', dataDir, '--migrations', dir]), 0);
});

test('SQL 守卫：END/END TRANSACTION（COMMIT 别名）拒绝，CASE ... END 保留', (t) => {
  const dir = makeTempDir(t);
  const dataDir = makeTempDir(t);
  const isForbidden = (error: unknown) =>
    error instanceof PlatformError &&
    error.code === 'MIGRATION_SQL_FORBIDDEN' &&
    /END/.test(error.message);

  fs.writeFileSync(
    path.join(dir, '001_end.sql'),
    'CREATE TABLE probe (id INTEGER);\nEND;\nCREATE TABLE half (id INTEGER);\n',
  );
  assert.throws(() => readMigrations(dir), isForbidden);
  // 守卫在应用前失败：不会留下半套 schema/迁移记录。
  const result = runCli(['apply', '--data-dir', dataDir, '--migrations', dir]);
  assertExit(result, 1);
  assert.equal(tableExists(path.join(dataDir, 'subdeck.db'), 'probe'), false);
  assert.equal(tableExists(path.join(dataDir, 'subdeck.db'), 'half'), false);
  fs.rmSync(path.join(dir, '001_end.sql'));

  fs.writeFileSync(path.join(dir, '001_end_tx.sql'), '/* c */\nEND TRANSACTION;\n');
  assert.throws(() => readMigrations(dir), isForbidden);
  fs.rmSync(path.join(dir, '001_end_tx.sql'));

  fs.writeFileSync(
    path.join(dir, '001_case.sql'),
    'CREATE TABLE case_ok (flag INTEGER CHECK (CASE WHEN flag IN (0, 1) THEN 1 ELSE 0 END));\n' +
      "INSERT INTO case_ok (flag) VALUES (1);\nCREATE TABLE quoted_end (note TEXT DEFAULT 'END');\n",
  );
  const safe = readMigrations(dir);
  assert.equal(safe.length, 1);
  assertExit(runCli(['apply', '--data-dir', dataDir, '--migrations', dir]), 0);
  assert.equal(tableExists(path.join(dataDir, 'subdeck.db'), 'case_ok'), true);
});

test('dataDir 策略：符号链接/根//data/仓库 data 拒绝，realpath 复检，既有库收紧 0600', (t) => {
  const root = path.parse(process.cwd()).root;
  for (const candidate of [root, '/data', '/data/sub', path.join(REPO_DATA_DIR, 'nested')]) {
    assert.throws(
      () => assertAllowedDataDirPath(candidate),
      (error) =>
        error instanceof PlatformError &&
        ['DATA_DIR_INVALID', 'DATA_DIR_FORBIDDEN'].includes(error.code),
      candidate,
    );
  }

  const links = makeTempDir(t);
  const target = makeTempDir(t);
  const dataLink = path.join(links, 'data-link');
  fs.symlinkSync(target, dataLink);
  assert.throws(
    () => assertAllowedDataDirPath(dataLink),
    (error) => error instanceof PlatformError && error.code === 'DATA_DIR_SYMLINK',
  );
  // 仓库 data 是 gitignored 的本地产物：新克隆/公开树里不存在时无法构造指向它的符号链接，
  // 此时 realpath 复检无处可解析；字面路径拒绝已由上面的候选覆盖，内部树仍验证符号链接分支。
  if (fs.existsSync(REPO_DATA_DIR)) {
    const repoLink = path.join(links, 'repo-link');
    fs.symlinkSync(REPO_DATA_DIR, repoLink);
    assert.throws(
      () => assertAllowedDataDirPath(path.join(repoLink, 'nested')),
      (error) => error instanceof PlatformError && error.code === 'DATA_DIR_FORBIDDEN',
    );
  }

  // CLI：符号链接 dataDir 退出 2，且不会在真实目标建库。
  const linked = runCli(['apply', '--data-dir', dataLink]);
  assertExit(linked, 2);
  assert.match(linked.stderr, /符号链接/);
  assert.equal(fs.existsSync(path.join(target, 'subdeck.db')), false);

  // 既有 0644 DB 在迁移时收紧为 0600。
  const dataDir = makeTempDir(t);
  const dbPath = path.join(dataDir, 'subdeck.db');
  fs.writeFileSync(dbPath, '', { mode: 0o644 });
  fs.chmodSync(dbPath, 0o644);
  assertExit(runCli(['apply', '--data-dir', dataDir]), 0);
  assert.equal(fs.statSync(dbPath).mode & 0o777, 0o600);
});

test('B6a dataDir 策略：运行时允许显式 /data；系统目录/仓库 data 始终禁止；CLI 默认拒绝 /data', (t) => {
  // 运行时 initDb 默认 allowDataRoot=true（容器标准 DATA_DIR=/data），显式 path 校验通过。
  assert.deepEqual(assertAllowedDataDirPath('/data', { allowDataRoot: true }).literal, '/data');
  assert.deepEqual(
    assertAllowedDataDirPath('/data/subdeck', { allowDataRoot: true }).literal,
    '/data/subdeck',
  );
  // 低层默认仍是禁止 /data（CLI 未显式开启时的口径）。
  for (const candidate of ['/data', '/data/subdeck']) {
    assert.throws(
      () => assertAllowedDataDirPath(candidate),
      (error) => error instanceof PlatformError && error.code === 'DATA_DIR_FORBIDDEN',
      candidate,
    );
  }
  // 系统目录与仓库 data 始终禁止，即使显式 allowDataRoot。
  for (const candidate of [
    '/etc',
    '/etc/subdeck',
    '/usr/local/subdeck',
    '/proc/1',
    REPO_DATA_DIR,
  ]) {
    assert.throws(
      () => assertAllowedDataDirPath(candidate, { allowDataRoot: true }),
      (error) => error instanceof PlatformError && error.code === 'DATA_DIR_FORBIDDEN',
      candidate,
    );
  }
  assert.throws(
    () => assertAllowedDataDirPath(path.parse(REPO_ROOT).root, { allowDataRoot: true }),
    (error) => error instanceof PlatformError && error.code === 'DATA_DIR_INVALID',
  );

  // CLI 默认拒绝 /data（退出 2），且不得改变 /data/subdeck.db 的存在性。
  const existedBefore = fs.existsSync('/data/subdeck.db');
  const cliDenied = runCli(['apply', '--data-dir', '/data']);
  assertExit(cliDenied, 2);
  assert.match(cliDenied.stderr, /\/data/);
  const cliDeniedEquals = runCli(['apply', '--data-dir=/data']);
  assertExit(cliDeniedEquals, 2);
  assert.equal(fs.existsSync('/data/subdeck.db'), existedBefore);

  // 正常临时目录仍可迁移（回归）。
  const dataDir = makeTempDir(t);
  assertExit(runCli(['apply', '--data-dir', dataDir]), 0);
});

test('CLI 退出码与 DB 目标：用法 2、符号链接拒绝、新文件 0600', (t) => {
  const dataDir = makeTempDir(t);
  assertExit(runCli(['apply']), 2);
  assertExit(runCli(['apply', '--data-dir', 'relative']), 2);
  assertExit(
    runCli(['apply', '--data-dir', dataDir, '--migrations', path.join(dataDir, 'nope')]),
    2,
  );
  const linkDir = makeTempDir(t);
  fs.symlinkSync(path.join(linkDir, 'target.db'), path.join(linkDir, 'subdeck.db'));
  const linked = runCli(['apply', '--data-dir', linkDir]);
  assertExit(linked, 1);
  assert.match(linked.stderr, /符号链接/);
  assert.equal(fs.existsSync(path.join(linkDir, 'target.db')), false);
  assertExit(runCli(['apply', '--data-dir', dataDir]), 0);
  assert.equal(fs.statSync(path.join(dataDir, 'subdeck.db')).mode & 0o777, 0o600);
});

test('非 3.0 且无 schema_migrations 的库：拒绝自动迁移且不新增表', (t) => {
  const migrationsDir = makeTempDir(t);
  writeProbe(migrationsDir);
  const dataDir = makeTempDir(t);
  const dbPath = path.join(dataDir, 'subdeck.db');
  const db = openDb(dbPath);
  try {
    db.exec('CREATE TABLE legacy_table (id INTEGER PRIMARY KEY)');
  } finally {
    db.close();
  }
  const before = sha256File(dbPath);
  const result = runCli(['apply', '--data-dir', dataDir, '--migrations', migrationsDir]);
  assertExit(result, 1);
  assert.match(result.stderr, /schema_migrations/);
  assert.equal(sha256File(dbPath), before);
  assert.equal(tableExists(dbPath, 'schema_migrations'), false);
  assert.equal(tableExists(dbPath, 'legacy_table'), true);
});

test('import dist/src/platform/db.js 无副作用：不建库、不迁移、不写文件', (t) => {
  const cwd = makeTempDir(t);
  const script = `await import(${JSON.stringify(new URL('../dist/src/platform/db.js', import.meta.url).href)});`;
  const result = spawnSync(
    process.execPath,
    ['--no-warnings', '--input-type=module', '-e', script],
    {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, DATA_DIR: cwd },
    },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(fs.readdirSync(cwd), []);
});
