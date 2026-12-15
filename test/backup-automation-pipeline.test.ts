/*
 * AC-02 本地备份内容/定时/手动、AC-03 本地滚动保留、AC-10 并发/重启/磁盘/目录/时钟。
 * 全部临时 DATA_DIR；时钟与 fs 故障注入；不访问真实外网。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { closeB3b } from './helpers/b3b-app.ts';
import {
  backupFiles,
  createBackupApp,
  entriesMap,
  readPackageEntries,
} from './helpers/backup-app.ts';
import { defaultFsOps } from '../src/modules/backup/fs-ops.js';
import { decryptCiphertext, encryptCiphertext } from '../src/platform/crypto.js';
import { seedAggregate, seedResource } from './helpers/b3b-seed.ts';
import { createBackupAutoService } from '../src/modules/backup/service.js';
import { categorizeBackupError } from '../src/modules/backup/pipeline.js';

const FINAL_PATTERN = /^subdeck-backup-\d{8}T\d{6}Z-[0-9a-f]{6}\.tar\.gz(?:\.enc)?$/;

type HttpResponse = {
  statusCode: number;
  payload: string;
  headers: Record<string, string>;
};
type RequestOptions = { headers?: Record<string, unknown>; body?: unknown };
type BackupAppBase = Awaited<ReturnType<typeof createBackupApp>>;
type Context = Omit<BackupAppBase, 'request' | 'app'> & {
  request: (method: string, url: string, options?: RequestOptions) => Promise<HttpResponse>;
  app: BackupAppBase['app'] & {
    inject: (options: { method: string; url: string; payload?: unknown }) => Promise<HttpResponse>;
  };
};
type BackupNotice = { message: string; eventType: string };
type MutableClock = (() => number) & { set: (next: number) => void };
type BackupAppOptions = {
  env?: Record<string, string>;
  clock?: () => number;
  fsOps?: unknown;
  webdavDeps?: Record<string, unknown>;
  runLocal?: (input: unknown) => Promise<unknown>;
  notify?: (payload: BackupNotice) => void;
  withSecretKey?: boolean;
};
type CreateBackupApp = (options?: BackupAppOptions) => Promise<Context>;
type DirectServiceOptions = {
  dataDir?: string;
  db?: unknown;
  key?: unknown;
  clock?: unknown;
  env?: unknown;
  fsOps?: unknown;
  repoRoot?: string;
  staticRoot?: string;
  runLocal?: unknown;
  notify?: unknown;
  settings?: unknown;
  crypto?: unknown;
  appVersion?: string;
};
type CreateBackupAutoService = (
  options: DirectServiceOptions,
) => ReturnType<typeof createBackupAutoService>;
type DirectServiceInput = {
  db: BackupAppBase['db'];
  key: Buffer | null;
  dataDir: string;
  clock: (() => number) | number;
  env?: Record<string, string>;
  fsOps?: unknown;
  runLocal?: (input: unknown) => Promise<unknown>;
  notify?: (payload: BackupNotice) => void;
};

type BackupAuto = NonNullable<Context['backupAuto']>;

function backupAutoOf(ctx: Context): BackupAuto {
  const service = ctx.backupAuto;
  assert.ok(service, 'backupAuto 必须存在');
  return service;
}

function localTime(day: number, hour: number, minute: number) {
  return new Date(2026, 11, day, hour, minute, 0, 0).getTime();
}

function mutableClock(start: number) {
  let now = start;
  const clock = (() => now) as MutableClock;
  clock.set = (next: number) => {
    now = next;
  };
  return clock;
}

async function save(ctx: Context, body: unknown) {
  const res = await ctx.request('PUT', '/api/v1/settings/backup/auto', { body });
  assert.equal(res.statusCode, 200, res.payload);
  return JSON.parse(res.payload).data;
}

async function waitIdle(service: { isRunning: () => boolean }) {
  for (let index = 0; index < 200; index += 1) {
    if (!service.isRunning()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('备份未在预期时间内结束');
}

function directService({
  db,
  key,
  dataDir,
  clock,
  env = {},
  fsOps = defaultFsOps,
  runLocal,
  notify,
}: DirectServiceInput) {
  const settings = {
    get(keyName: string, fallback: unknown = null) {
      const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(keyName);
      return row ? row.value : fallback;
    },
    set(keyName: string, value: unknown) {
      db.prepare(
        `INSERT INTO settings (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      ).run(keyName, String(value));
    },
  };
  const crypto = {
    key,
    encryptSecret: (plain: string) => {
      assert.ok(key, '加密需要 secret.key');
      return encryptCiphertext(key, plain);
    },
    decryptSecret: (payload: string) => {
      assert.ok(key, '解密需要 secret.key');
      return decryptCiphertext(key, payload);
    },
    maskSecret: () => '****',
  };
  return (createBackupAutoService as CreateBackupAutoService)({
    dataDir,
    settings,
    crypto,
    appVersion: 'test',
    env,
    clock,
    fsOps,
    repoRoot: path.resolve(import.meta.dirname, '..'),
    staticRoot: path.resolve(import.meta.dirname, '..', 'public'),
    runLocal,
    notify,
  });
}

async function assertPackageContent(ctx: Context, filename: string) {
  const newest = path.join(ctx.backupDir, filename);
  const entries = entriesMap(await readPackageEntries(newest));
  assert.deepEqual(Object.keys(entries).sort(), [
    'SHA256SUMS',
    'manifest.json',
    'secret.key',
    'subdeck.db',
  ]);
  const manifest = JSON.parse(entries['manifest.json'].toString());
  assert.equal(manifest.schema, 'subdeck.backup');
  assert.equal(manifest.integrity.integrity, 'ok');
  assert.equal(manifest.database.file, 'subdeck.db');
  assert.equal(manifest.secret_key.present, true);
  assert.ok(!entries['manifest.json'].toString().includes(ctx.dir), 'manifest 不得含绝对路径');
  assert.equal(entries['subdeck.db'].subarray(0, 16).toString(), 'SQLite format 3\0');
  assert.equal(entries['secret.key'].length, 32);
  const sums = entries['SHA256SUMS'].toString().trim().split('\n');
  assert.equal(sums.length, 3);
  const { createHash } = await import('node:crypto');
  for (const line of sums) {
    const [hash, name] = line.split('  ');
    assert.ok(entries[name]);
    assert.equal(createHash('sha256').update(entries[name]).digest('hex'), hash, name);
  }
  assert.equal(fs.statSync(newest).mode & 0o777, 0o600);
  assert.equal(fs.statSync(ctx.backupDir).mode & 0o777, 0o700);
}

function seedRetentionDecoys(dir: string) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(dir, 'other.txt'), 'keep');
  fs.mkdirSync(path.join(dir, 'backup-20260101T000000Z'));
  fs.mkdirSync(path.join(dir, 'web-export-1'));
  fs.writeFileSync(path.join(dir, 'subdeck-backup-notatime.tar.gz'), 'keep');
  fs.symlinkSync(path.join(dir, 'other.txt'), path.join(dir, 'link.tar.gz'));
}

function assertRetentionDecoys(dir: string) {
  for (const name of [
    'other.txt',
    'backup-20260101T000000Z',
    'web-export-1',
    'subdeck-backup-notatime.tar.gz',
    'link.tar.gz',
  ]) {
    assert.ok(fs.existsSync(path.join(dir, name)), `误删 ${name}`);
  }
  assert.ok(fs.lstatSync(path.join(dir, 'link.tar.gz')).isSymbolicLink());
}

test('AC-02 定时/手动：每计划日一份、同秒不覆盖、四件内容与权限', async (t) => {
  const clock = mutableClock(localTime(1, 2, 59));
  const ctx = await (createBackupApp as CreateBackupApp)({ env: {}, clock });
  t.after(() => closeB3b(ctx));
  await save(ctx, { autoEnabled: true, scheduleTime: '03:00', localRetention: 5 });
  const service = backupAutoOf(ctx);
  assert.equal((await service.tick(clock())).run, false);
  clock.set(localTime(1, 3, 0));
  assert.equal((await service.tick(clock())).run, true);
  assert.equal(backupFiles(ctx.backupDir).length, 1);
  assert.equal((await service.tick(clock())).run, false, '同一计划日不得重复');
  clock.set(localTime(2, 3, 0));
  assert.equal((await service.tick(clock())).run, true);
  assert.equal(backupFiles(ctx.backupDir).length, 2);

  // 手动截图：同一秒连续两次，文件名随机后缀避免覆盖
  await service.runNow({ source: 'manual', nowMs: clock() });
  await service.runNow({ source: 'manual', nowMs: clock() });
  const files = backupFiles(ctx.backupDir);
  assert.equal(files.length, 4);
  for (const name of files) assert.match(name, FINAL_PATTERN);
  assert.equal(new Set(files).size, files.length);

  // 手动路由写审计（只记 started，不含路径）
  const run = await ctx.request('POST', '/api/v1/settings/backup/auto/run', { body: {} });
  assert.equal(run.statusCode, 202, run.payload);
  await waitIdle(service);
  const audit = ctx.db
    .prepare(
      "SELECT detail FROM audit_logs WHERE action = 'backup.run_manual' ORDER BY id DESC LIMIT 1",
    )
    .get();
  assert.ok(audit);
  assert.ok(!JSON.stringify(audit.detail).includes(ctx.dir));

  const newest = backupFiles(ctx.backupDir).at(-1);
  assert.ok(newest, '必须存在最新备份包');
  await assertPackageContent(ctx, newest);
});

test('AC-02 排除目录与数据库一致：包内只有四项，不含 substore/VM/MCP/backups', async (t) => {
  const ctx = await (createBackupApp as CreateBackupApp)({ env: {} });
  t.after(() => closeB3b(ctx));
  for (const dir of ['substore', 'victoriametrics', 'mcp-work', 'mcp-home']) {
    fs.mkdirSync(path.join(ctx.dir, dir), { recursive: true });
    fs.writeFileSync(path.join(ctx.dir, dir, 'sentinel.bin'), Buffer.alloc(1024));
  }
  fs.mkdirSync(path.join(ctx.dir, 'backups'), { recursive: true });
  fs.writeFileSync(path.join(ctx.dir, 'backups', 'sentinel.bin'), Buffer.alloc(64));
  const result = await backupAutoOf(ctx).runNow({ source: 'manual' });
  assert.equal(result.outcome, 'succeeded');
  assert.ok(result.filename, '成功备份必须有文件名');
  const file = path.join(ctx.backupDir, result.filename);
  const entries = entriesMap(await readPackageEntries(file));
  assert.deepEqual(Object.keys(entries).sort(), [
    'SHA256SUMS',
    'manifest.json',
    'secret.key',
    'subdeck.db',
  ]);
  const manifest = JSON.parse(entries['manifest.json'].toString());
  const tables = ctx.db
    .prepare(
      "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
    )
    .get()?.n;
  assert.equal(manifest.table_count, tables);
  assert.equal(
    manifest.row_counts.settings,
    Number(ctx.db.prepare('SELECT COUNT(*) AS n FROM settings').get()?.n),
  );
});

test('AC-02 key 缺失/不匹配：本次失败、无最终包与临时文件、旧包保留', async (t) => {
  const ctx = await (createBackupApp as CreateBackupApp)({ env: {} });
  t.after(() => closeB3b(ctx));
  // 制造一条密文，要求 key 必须存在且匹配
  assert.ok(ctx.key, '夹具必须生成 secret.key');
  ctx.db
    .prepare("INSERT INTO settings (key, value) VALUES ('ai_api_key', ?)")
    .run(encryptCiphertext(ctx.key, 'sentinel-api-key'));
  const good = await backupAutoOf(ctx).runNow({ source: 'manual' });
  assert.equal(good.outcome, 'succeeded');
  const before = backupFiles(ctx.backupDir);
  const keyPath = path.join(ctx.dir, 'secret.key');
  const original = fs.readFileSync(keyPath);
  fs.rmSync(keyPath);
  const missing = await backupAutoOf(ctx).runNow({ source: 'manual' });
  assert.equal(missing.outcome, 'failed');
  assert.equal(missing.category, 'key_missing');
  assert.deepEqual(backupFiles(ctx.backupDir), before);
  fs.writeFileSync(keyPath, Buffer.alloc(32, 9), { mode: 0o600 });
  const mismatch = await backupAutoOf(ctx).runNow({ source: 'manual' });
  assert.equal(mismatch.category, 'key_missing');
  assert.deepEqual(backupFiles(ctx.backupDir), before);
  const leftovers = fs
    .readdirSync(ctx.backupDir)
    .filter((name) => name.startsWith('.subdeck-backup-tmp-'));
  assert.deepEqual(leftovers, []);
  fs.writeFileSync(keyPath, original, { mode: 0o600 });
});

test('AC-02 无密文且无 key：允许生成并带警告，通知说明未包含密钥', async (t) => {
  const ctx = await (createBackupApp as CreateBackupApp)({ env: {}, withSecretKey: false });
  t.after(() => closeB3b(ctx));
  fs.rmSync(path.join(ctx.dir, 'secret.key'), { force: true });
  const notices: BackupNotice[] = [];
  const service = directService({
    db: ctx.db,
    key: null,
    dataDir: ctx.dir,
    clock: Date.now,
    env: {},
    notify: (payload: BackupNotice) => notices.push(payload),
  });
  const result = await service.runNow({ source: 'manual' });
  assert.equal(result.outcome, 'succeeded');
  assert.ok(result.filename, '成功备份必须有文件名');
  assert.equal(result.keyWarning, true);
  assert.equal(notices.length, 1);
  assert.match(notices[0].message, /未包含密钥/);
  const file = path.join(ctx.backupDir, result.filename);
  const entries = entriesMap(await readPackageEntries(file));
  assert.equal(entries['secret.key'], undefined);
  const manifest = JSON.parse(entries['manifest.json'].toString());
  assert.equal(manifest.secret_key.present, false);
  assert.equal(manifest.secret_key.warning.code, 'SECRET_KEY_MISSING_NO_CIPHERTEXT');
});

test('AC-03 滚动保留：只删本功能前缀、先发布后删除、删除失败保留并警告、配置下次生效', async (t) => {
  const clock = mutableClock(localTime(1, 5, 0));
  const failing = { value: false };
  const fsOps = {
    ...defaultFsOps,
    rmSync(target: string, options: { recursive?: boolean; force?: boolean }) {
      const name = path.basename(String(target));
      if (failing.value && FINAL_PATTERN.test(name)) {
        const error: Error & { code?: string } = new Error('inject EACCES');
        error.code = 'EACCES';
        throw error;
      }
      return defaultFsOps.rmSync(target, options);
    },
  };
  const ctx = await (createBackupApp as CreateBackupApp)({ env: {}, clock, fsOps });
  t.after(() => closeB3b(ctx));
  await save(ctx, { localRetention: 3 });
  seedRetentionDecoys(ctx.backupDir);
  const service = backupAutoOf(ctx);
  const created = [];
  for (let index = 0; index < 5; index += 1) {
    clock.set(localTime(1, 5, index));
    const result = await service.runNow({ source: 'manual', nowMs: clock() });
    assert.equal(result.outcome, 'succeeded');
    created.push(result.filename);
  }
  const kept = backupFiles(ctx.backupDir);
  assert.equal(kept.length, 3);
  assert.deepEqual(kept.sort(), created.slice(-3).sort());
  assertRetentionDecoys(ctx.backupDir);

  // 删除失败：新包成功、旧包保留、清理警告
  failing.value = true;
  clock.set(localTime(1, 6, 0));
  const warnRun = await service.runNow({ source: 'manual', nowMs: clock() });
  assert.equal(warnRun.outcome, 'succeeded');
  assert.equal(warnRun.cleanupWarning, true);
  assert.equal(backupFiles(ctx.backupDir).length, 4);
  failing.value = false;
  clock.set(localTime(1, 6, 1));
  const next = await service.runNow({ source: 'manual', nowMs: clock() });
  assert.equal(next.outcome, 'succeeded');
  assert.equal(backupFiles(ctx.backupDir).length, 3, '下次运行重试清理');

  // 保存保留份数不立即删除
  const before = backupFiles(ctx.backupDir);
  await save(ctx, { localRetention: 1 });
  assert.deepEqual(backupFiles(ctx.backupDir), before);
  const last = await service.runNow({ source: 'manual', nowMs: clock() + 1000 });
  assert.equal(last.outcome, 'succeeded');
  assert.equal(backupFiles(ctx.backupDir).length, 1);
});

test('AC-03 新包失败不删除任何旧包；手动导出不影响自动包', async (t) => {
  const ctx = await (createBackupApp as CreateBackupApp)({ env: {} });
  t.after(() => closeB3b(ctx));
  await save(ctx, { localRetention: 1 });
  const first = await backupAutoOf(ctx).runNow({ source: 'manual' });
  const second = await backupAutoOf(ctx).runNow({ source: 'manual' });
  const before = backupFiles(ctx.backupDir);
  assert.equal(before.length, 1);
  const keyPath = path.join(ctx.dir, 'secret.key');
  const original = fs.readFileSync(keyPath);
  fs.rmSync(keyPath);
  assert.ok(ctx.key, '夹具必须生成 secret.key');
  ctx.db
    .prepare("INSERT INTO settings (key, value) VALUES ('ai_api_key', ?)")
    .run(encryptCiphertext(ctx.key, 'sentinel'));
  const failed = await backupAutoOf(ctx).runNow({ source: 'manual' });
  assert.equal(failed.outcome, 'failed');
  assert.deepEqual(backupFiles(ctx.backupDir), before);
  fs.writeFileSync(keyPath, original, { mode: 0o600 });
  ctx.db.prepare("DELETE FROM settings WHERE key = 'ai_api_key'").run();
  assert.notEqual(first.filename, second.filename);

  const exported = await ctx.request('POST', '/api/v1/settings/backup/export', {
    body: { confirm: true },
  });
  assert.equal(exported.statusCode, 200, exported.payload);
  assert.deepEqual(backupFiles(ctx.backupDir), before);
  assert.deepEqual(
    fs.readdirSync(ctx.backupDir).filter((name) => name.startsWith('web-export-')),
    [],
  );
});

test('AC-10 并发：运行中第二次 409、定时跳过、/health 与管理 API 正常、运行中可关闭自动备份', async (t) => {
  // Promise executor 同步执行，调用 await gate 前 release 必已赋值；占位仅满足 TS2454。
  let release: () => void = () => {};
  const gate = new Promise((resolve) => {
    release = resolve as () => void;
  });
  const realRun = (await import('../src/modules/backup/pipeline.js')).runLocalBackup;
  const runLocal = async (input: unknown) => {
    await gate;
    // 边界：注入 seam 只透传 runLocalBackup 的输入，运行期形状由备份管线保证。
    return realRun(input as Parameters<typeof realRun>[0]);
  };
  const ctx = await (createBackupApp as CreateBackupApp)({ env: {}, runLocal });
  t.after(() => closeB3b(ctx));
  const resourceId = seedResource(ctx.db, {
    slug: 'backup-public-rule',
    content: 'DOMAIN-SUFFIX,example.com,PROXY\n',
  });
  seedAggregate(ctx.db, {
    slug: 'backup-public-aggregate',
    kind: 'rules',
    rule_ids: JSON.stringify([resourceId]),
    config: JSON.stringify({ ruleType: 'proxy', behavior: 'classical', format: 'text' }),
  });
  const service = backupAutoOf(ctx);
  const first = await ctx.request('POST', '/api/v1/settings/backup/auto/run', { body: {} });
  assert.equal(first.statusCode, 202, first.payload);
  const second = await ctx.request('POST', '/api/v1/settings/backup/auto/run', { body: {} });
  assert.equal(second.statusCode, 409, second.payload);
  assert.equal((await service.tick(Date.now())).skipped, true);
  const health = await ctx.app.inject({ method: 'GET', url: '/health' });
  assert.equal(health.statusCode, 200);
  const settings = await ctx.request('GET', '/api/v1/settings');
  assert.equal(settings.statusCode, 200);
  const publicAggregate = await ctx.app.inject({
    method: 'GET',
    url: '/rules/proxy/backup-public-aggregate',
  });
  assert.equal(publicAggregate.statusCode, 200);
  assert.match(publicAggregate.payload, /DOMAIN-SUFFIX/);
  const closeAuto = await ctx.request('PUT', '/api/v1/settings/backup/auto', {
    body: { autoEnabled: false },
  });
  assert.equal(closeAuto.statusCode, 200, '运行中仍可保存（关闭自动备份）');
  release();
  await waitIdle(service);
  const status = await ctx.request('GET', '/api/v1/settings/backup/auto/status');
  assert.equal(JSON.parse(status.payload).data.state, 'idle');
  // 关闭自动备份后手动仍可用（等限流窗口不受影响：本次是第 3 次）
  const manual = await ctx.request('POST', '/api/v1/settings/backup/auto/run', { body: {} });
  assert.equal(manual.statusCode, 202, manual.payload);
  await waitIdle(service);
});

test('AC-10 时钟：首次开启不立即补跑、错过后补跑一次、回拨不重复', async (t) => {
  const clock = mutableClock(localTime(1, 4, 0));
  const ctx = await (createBackupApp as CreateBackupApp)({ env: {}, clock });
  t.after(() => closeB3b(ctx));
  await save(ctx, { autoEnabled: true, scheduleTime: '03:00' });
  const service = backupAutoOf(ctx);
  assert.equal((await service.tick(clock())).run, false, '首次开启晚于计划时间不立即跑');
  clock.set(localTime(2, 4, 0));
  assert.equal((await service.tick(clock())).run, true, '次日过期补跑一次');
  assert.equal(backupFiles(ctx.backupDir).length, 1);
  clock.set(localTime(1, 4, 0));
  assert.equal((await service.tick(clock())).run, false, '时钟回拨不重复');
  assert.equal(backupFiles(ctx.backupDir).length, 1);
});

test('AC-10 重启中断：标记 interrupted、清理临时文件、发一次失败通知、不发布半成品', async (t) => {
  const clock = mutableClock(localTime(3, 5, 0));
  const ctx = await (createBackupApp as CreateBackupApp)({ env: {}, clock });
  t.after(() => closeB3b(ctx));
  fs.mkdirSync(ctx.backupDir, { recursive: true, mode: 0o700 });
  const temp = path.join(ctx.backupDir, '.subdeck-backup-tmp-abc.tar.gz');
  fs.writeFileSync(temp, 'partial');
  ctx.db.prepare("INSERT INTO settings (key, value) VALUES ('backup_auto_state', ?)").run(
    JSON.stringify({
      state: 'running_local',
      running: { startedAt: new Date(clock() - 60_000).toISOString(), stage: 'local' },
      lastAttemptAt: new Date(clock() - 60_000).toISOString(),
      lastAttemptDateKey: '2026-12-03',
      recentRuns: [],
    }),
  );
  const notices: BackupNotice[] = [];
  const service = directService({
    db: ctx.db,
    key: ctx.key,
    dataDir: ctx.dir,
    clock,
    env: {},
    notify: (payload: BackupNotice) => notices.push(payload),
  });
  const recovered = service.recover();
  assert.equal(recovered.interrupted, true);
  assert.equal(fs.existsSync(temp), false);
  const status = service.statusView();
  assert.equal(status.state, 'failed');
  assert.equal(status.recentRuns[0].outcome, 'interrupted');
  assert.equal(status.recentRuns[0].category, 'interrupted');
  assert.equal(status.recentRuns[0].localFileExists, false);
  assert.equal(notices.length, 1);
  assert.equal(notices[0].eventType, 'backup_failed');
  assert.match(notices[0].message, /中断/);
  assert.equal(service.recover().interrupted, false, '同一进程只恢复一次');
});

test('AC-10 磁盘满/目录变符号链接：本次失败、无半成品、主服务不崩', async (t) => {
  const ctx = await (createBackupApp as CreateBackupApp)({ env: {} });
  t.after(() => closeB3b(ctx));
  const fullFs = {
    ...defaultFsOps,
    writeSync() {
      const error: Error & { code?: string } = new Error('inject ENOSPC');
      error.code = 'ENOSPC';
      throw error;
    },
  };
  const fullService = directService({
    db: ctx.db,
    key: ctx.key,
    dataDir: ctx.dir,
    clock: Date.now,
    env: {},
    fsOps: fullFs,
  });
  const failed = await fullService.runNow({ source: 'manual' });
  assert.equal(failed.outcome, 'failed');
  assert.equal(failed.category, 'disk_full');
  assert.deepEqual(backupFiles(ctx.backupDir), []);
  assert.deepEqual(
    fs.readdirSync(ctx.backupDir).filter((name) => name.startsWith('.subdeck-backup-')),
    [],
  );
  assert.equal((await ctx.app.inject({ method: 'GET', url: '/health' })).statusCode, 200);

  const custom = path.join(ctx.dir, 'custom-backups');
  await save(ctx, { localDir: custom });
  fs.renameSync(custom, path.join(ctx.dir, 'custom-real'));
  fs.symlinkSync(path.join(ctx.dir, 'custom-real'), custom);
  const linked = await backupAutoOf(ctx).runNow({ source: 'manual' });
  assert.equal(linked.outcome, 'failed');
  assert.equal(linked.category, 'permission');
  assert.deepEqual(backupFiles(ctx.backupDir), []);
});

test('AC-11 备份错误分类：外键冲突映射为 local/integrity，不回落 unknown', () => {
  const conflict = Object.assign(new Error('foreign key conflict'), {
    code: 'BACKUP_FOREIGN_KEY_CONFLICT',
  });
  assert.deepEqual(categorizeBackupError(conflict), { stage: 'local', category: 'integrity' });
  assert.deepEqual(categorizeBackupError({ cause: conflict }), {
    stage: 'local',
    category: 'integrity',
  });
  assert.deepEqual(categorizeBackupError({ code: 'BACKUP_INTEGRITY_FAILED' }), {
    stage: 'local',
    category: 'integrity',
  });
});
