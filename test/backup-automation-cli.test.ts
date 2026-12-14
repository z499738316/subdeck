/*
 * AC-05 离线解密/校验 CLI 与恢复演练：正确/错误/缺口令、篡改、非空目录、argv 拒绝、
 * SHA256SUMS/DB 完整性/key 配对、db-restore 到临时目录并启动检查。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import test from 'node:test';
import type { TestContext } from 'node:test';
import type {
  createTempRegistry as createTempRegistryType,
  installSignalCleanup as installSignalCleanupType,
} from '../scripts/backup-decrypt.ts';
import { closeB3b } from './helpers/b3b-app.ts';
import { createBackupApp } from './helpers/backup-app.ts';
import { initDb } from '../src/platform/db.js';

// 批次 10j：测试必须走 dist CLI（allowJs:false 下 dist 无声明文件），改为运行时 require；
// require(ESM) 与静态 import 共享同一 ESM 实例，且 CLI 有 isMainModule 守卫不执行 main。
const requireDist = createRequire(import.meta.url);
type BackupDecryptDist = {
  createTempRegistry: typeof createTempRegistryType;
  installSignalCleanup: typeof installSignalCleanupType;
};
const backupDecryptDist: BackupDecryptDist = requireDist('../dist/scripts/backup-decrypt.js');
if (
  typeof backupDecryptDist.createTempRegistry !== 'function' ||
  typeof backupDecryptDist.installSignalCleanup !== 'function'
) {
  throw new Error('dist/scripts/backup-decrypt.js 导出不完整：请先运行 npm run build:backend');
}
const { createTempRegistry, installSignalCleanup } = backupDecryptDist;

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const CLI = path.join(REPO_ROOT, 'dist', 'scripts', 'backup-decrypt.js');
const RESTORE = path.join(REPO_ROOT, 'dist', 'scripts', 'db-restore.js');
const PASS = 'test-passphrase-123456';
const PARTIAL_NAME = '.subdeck-restore-archive-deadbeef.tar.gz.partial';

type BackupAppOptions = {
  withSecretKey?: boolean;
  env?: Record<string, string | undefined>;
};

type TempRegistry = ReturnType<typeof createTempRegistry>;

type InstallSignalCleanup = (
  registry: TempRegistry,
  options: { target?: EventEmitter; exit?: (code: number) => void },
) => () => void;

type BackupRequestOptions = {
  body?: unknown;
  headers?: Record<string, string>;
};

type BackupContext = Omit<Awaited<ReturnType<typeof createBackupApp>>, 'request'> & {
  request: (
    method: string,
    url: string,
    options?: BackupRequestOptions,
  ) => Promise<{ statusCode: number; payload: string }>;
};

type BackupAuto = NonNullable<BackupContext['backupAuto']>;

function backupAutoOf(ctx: BackupContext): BackupAuto {
  const service = ctx.backupAuto;
  assert.ok(service, 'backupAuto 必须存在');
  return service;
}

function leftovers(dir: string) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((name) => name.startsWith('.subdeck-restore-'));
}

function runCli(args: string[], extraEnv: Record<string, string | undefined> = {}) {
  const env = { ...process.env, ...extraEnv };
  if (!('BACKUP_PASSPHRASE' in extraEnv)) delete env.BACKUP_PASSPHRASE;
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 30_000,
    env,
  });
}

async function makeEncryptedPackage(t: TestContext) {
  const env = { BACKUP_PASSPHRASE: PASS };
  const ctx = (await createBackupApp({ env } as BackupAppOptions)) as BackupContext;
  t.after(() => closeB3b(ctx));
  const saved = await ctx.request('PUT', '/api/v1/settings/backup/auto', {
    body: { encryptionEnabled: true },
  });
  assert.equal(saved.statusCode, 200, saved.payload);
  const result = await backupAutoOf(ctx).runNow({ source: 'manual' });
  assert.equal(result.outcome, 'succeeded');
  assert.ok(result.filename, '成功备份必须有文件名');
  return { ctx, pack: path.join(ctx.backupDir, result.filename) };
}

function assertNoPlain(dir: string) {
  if (!fs.existsSync(dir)) return;
  const entries = fs.readdirSync(dir);
  assert.deepEqual(entries, [], '失败时不得留下任何明文/半成品');
}

test('AC-05 正确口令：输出四件 0600、SHA256SUMS/完整性校验通过、db-restore 可用', async (t) => {
  const { ctx, pack } = await makeEncryptedPackage(t);
  const out = path.join(ctx.dir, 'restore-out');
  const cli = runCli([pack, out], { BACKUP_PASSPHRASE: PASS });
  assert.equal(cli.status, 0, cli.stderr);
  assert.ok(!cli.stdout.includes(PASS));
  const names = fs.readdirSync(out).sort();
  assert.deepEqual(names, ['SHA256SUMS', 'manifest.json', 'secret.key', 'subdeck.db']);
  for (const name of names) assert.equal(fs.statSync(path.join(out, name)).mode & 0o777, 0o600);
  assert.equal(fs.statSync(out).mode & 0o777, 0o700);

  const target = path.join(ctx.dir, 'restore-data');
  fs.mkdirSync(target, { mode: 0o700 });
  const restore = spawnSync(process.execPath, [RESTORE, '--backup', out, '--data-dir', target], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 30_000,
  });
  assert.equal(restore.status, 0, `${restore.stdout}\n${restore.stderr}`);
  const { db } = initDb({ dataDir: target });
  try {
    const integrity = db.prepare('PRAGMA integrity_check').get()?.integrity_check;
    assert.equal(integrity, 'ok');
    assert.ok((db.prepare('SELECT COUNT(*) AS n FROM settings').get() as { n: number }).n >= 1);
  } finally {
    db.close();
  }
});

test('AC-05 错误/缺失口令与篡改：非 0 退出、不留下明文', async (t) => {
  const { ctx, pack } = await makeEncryptedPackage(t);
  const wrongOut = path.join(ctx.dir, 'restore-wrong');
  const wrong = runCli([pack, wrongOut], { BACKUP_PASSPHRASE: 'wrong-passphrase-123' });
  assert.notEqual(wrong.status, 0);
  assert.match(wrong.stderr, /口令错误或备份包已损坏/);
  assertNoPlain(wrongOut);

  const missingOut = path.join(ctx.dir, 'restore-missing');
  const missing = runCli([pack, missingOut], {});
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /未配置加密口令/);
  assertNoPlain(missingOut);

  const tampered = path.join(ctx.dir, 'tampered.tar.gz.enc');
  const raw = fs.readFileSync(pack);
  raw[Math.floor(raw.length / 2)] ^= 0xff;
  fs.writeFileSync(tampered, raw, { mode: 0o600 });
  const tamperedOut = path.join(ctx.dir, 'restore-tampered');
  const tamperedRun = runCli([tampered, tamperedOut], { BACKUP_PASSPHRASE: PASS });
  assert.notEqual(tamperedRun.status, 0);
  assertNoPlain(tamperedOut);
});

test('AC-05 argv 口令被拒绝且不回显；已存在输出目录拒绝覆盖', async (t) => {
  const { ctx, pack } = await makeEncryptedPackage(t);
  const argv = runCli(['--passphrase=leaked-value-123', pack, path.join(ctx.dir, 'x')]);
  assert.notEqual(argv.status, 0);
  assert.match(argv.stderr, /不接受命令行口令参数/);
  assert.ok(!argv.stderr.includes('leaked-value-123'));
  assert.equal(fs.existsSync(path.join(ctx.dir, 'x')), false);

  const existing = path.join(ctx.dir, 'existing');
  fs.mkdirSync(existing);
  fs.writeFileSync(path.join(existing, 'keep.txt'), 'keep');
  const refused = runCli([pack, existing], { BACKUP_PASSPHRASE: PASS });
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /输出目录已存在/);
  assert.deepEqual(fs.readdirSync(existing), ['keep.txt']);

  const staleDir = path.join(ctx.dir, 'existing-stale-dir');
  fs.mkdirSync(staleDir);
  fs.mkdirSync(path.join(staleDir, '.subdeck-restore-not-a-file'));
  const refusedDir = runCli([pack, staleDir], { BACKUP_PASSPHRASE: PASS });
  assert.notEqual(refusedDir.status, 0);
  assert.match(refusedDir.stderr, /输出目录已存在/);
  assert.deepEqual(fs.readdirSync(staleDir), ['.subdeck-restore-not-a-file']);
});

test('P1 成功解密：发布后无 .partial/临时明文残留', async (t) => {
  const { ctx, pack } = await makeEncryptedPackage(t);
  const out = path.join(ctx.dir, 'restore-clean');
  const cli = runCli([pack, out], { BACKUP_PASSPHRASE: PASS });
  assert.equal(cli.status, 0, cli.stderr);
  assert.deepEqual(fs.readdirSync(out).sort(), [
    'SHA256SUMS',
    'manifest.json',
    'secret.key',
    'subdeck.db',
  ]);
  assert.deepEqual(leftovers(out), []);
});

test('P1 认证失败：零最终文件，临时明文全部清理', async (t) => {
  const { ctx, pack } = await makeEncryptedPackage(t);
  const out = path.join(ctx.dir, 'restore-auth-fail');
  fs.mkdirSync(out, { mode: 0o700 });
  fs.writeFileSync(path.join(out, PARTIAL_NAME), 'stale plaintext', { mode: 0o600 });
  const cli = runCli([pack, out], { BACKUP_PASSPHRASE: 'wrong-passphrase-123' });
  assert.notEqual(cli.status, 0);
  assert.match(cli.stderr, /口令错误或备份包已损坏/);
  assert.equal(fs.existsSync(out), false, '失败目录整体删除，零明文');
  assert.deepEqual(leftovers(ctx.dir), [], '父目录也不得残留临时明文');
});

test('P1 启动清理：上次中断留下的 .partial 明文被删除并复用目录', async (t) => {
  const { ctx, pack } = await makeEncryptedPackage(t);
  const out = path.join(ctx.dir, 'restore-stale');
  fs.mkdirSync(out, { mode: 0o700 });
  fs.writeFileSync(path.join(out, PARTIAL_NAME), 'stale plaintext', { mode: 0o600 });
  const cli = runCli([pack, out], { BACKUP_PASSPHRASE: PASS });
  assert.equal(cli.status, 0, cli.stderr);
  assert.equal(fs.existsSync(path.join(out, PARTIAL_NAME)), false);
  assert.deepEqual(fs.readdirSync(out).sort(), [
    'SHA256SUMS',
    'manifest.json',
    'secret.key',
    'subdeck.db',
  ]);
});

test('P1 信号退出：登记的临时明文被删除后再退出', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-restore-signal-'));
  const partial = path.join(dir, PARTIAL_NAME);
  fs.writeFileSync(partial, 'plaintext', { mode: 0o600 });
  const registry = createTempRegistry();
  registry.track(partial);
  const target = new EventEmitter();
  const exits: number[] = [];
  const dispose = (installSignalCleanup as InstallSignalCleanup)(registry, {
    target,
    exit: (code) => exits.push(code),
  });
  target.emit('SIGTERM');
  assert.deepEqual(exits, [143]);
  assert.equal(fs.existsSync(partial), false);
  dispose();
  fs.rmSync(dir, { recursive: true, force: true });
});
