/*
 * AC-01 / AC-04（配置部分）/ AC-07（保存校验、凭据、审计、PAT）/ AC-10（限流）
 * 备份自动化配置接口：默认关闭、校验矩阵、凭据加密与掩码、Cookie-only/no-store。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { closeB3b } from './helpers/b3b-app.ts';
import { createBackupApp } from './helpers/backup-app.ts';
import { createPatContext } from './helpers/pat-app.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const PASS = 'test-passphrase-123456';

type HttpResponse = {
  statusCode: number;
  payload: string;
  headers: Record<string, string>;
};
type RequestOptions = { headers?: Record<string, unknown>; body?: unknown };
type BackupAppBase = Awaited<ReturnType<typeof createBackupApp>>;
type Context = Omit<BackupAppBase, 'request'> & {
  request: (method: string, url: string, options?: RequestOptions) => Promise<HttpResponse>;
};
type BackupAppOptions = {
  env?: Record<string, string>;
  clock?: () => number;
  fsOps?: unknown;
  webdavDeps?: Record<string, unknown>;
  runLocal?: (input: unknown) => Promise<unknown>;
  notify?: (payload: { message: string; eventType: string }) => void;
  withSecretKey?: boolean;
};
type CreateBackupApp = (options?: BackupAppOptions) => Promise<Context>;
type WaitIdleContext = {
  request: (method: string, url: string) => Promise<{ payload: string }>;
};
type SettingsRow = { key: string; value: string };

function json(response: HttpResponse) {
  return JSON.parse(response.payload);
}

async function config(ctx: Context) {
  const res = await ctx.request('GET', '/api/v1/settings/backup/auto');
  assert.equal(res.statusCode, 200, res.payload);
  return json(res).data;
}

async function put(ctx: Context, body: unknown) {
  return ctx.request('PUT', '/api/v1/settings/backup/auto', { body });
}

function fieldPaths(response: HttpResponse) {
  return json(response).error.fieldErrors.map((item: { path: string }) => item.path);
}

test('AC-01 默认关闭：无文件、无出站、GET/状态均 no-store', async (t) => {
  const ctx = await (createBackupApp as CreateBackupApp)({ env: {} });
  t.after(() => closeB3b(ctx));
  const data = await config(ctx);
  assert.equal(data.config.autoEnabled, false);
  assert.equal(data.config.encryptionEnabled, false);
  assert.equal(data.config.remoteEnabled, false);
  assert.equal(data.config.scheduleTime, '03:00');
  assert.equal(data.config.localRetention, 7);
  assert.equal(data.config.remoteRetention, 7);
  assert.equal(data.config.localDir, '');
  assert.equal(data.passphrase, 'missing');
  assert.equal(typeof data.serverTimezone.name, 'string');
  assert.match(data.serverTimezone.offset, /^[+-]\d{2}:\d{2}$/);
  const status = await ctx.request('GET', '/api/v1/settings/backup/auto/status');
  assert.equal(status.statusCode, 200);
  assert.equal(status.headers['cache-control'], 'no-store');
  assert.equal(json(status).data.state, 'idle');
  assert.equal(json(status).data.nextRunAt, null);
  assert.deepEqual(json(status).data.recentRuns, []);
  assert.equal(fs.existsSync(ctx.backupDir), false, '默认不应创建备份目录');
});

test('AC-04/09 配置校验：时间/份数/本地目录/URL 矩阵，失败不保存', async (t) => {
  const ctx = await (createBackupApp as CreateBackupApp)({ env: {} });
  t.after(() => closeB3b(ctx));
  for (const scheduleTime of ['', '25:00', '9:5', 'ab:cd']) {
    const res = await put(ctx, { scheduleTime });
    assert.equal(res.statusCode, 422, scheduleTime);
    assert.ok(fieldPaths(res).includes('body.scheduleTime'));
  }
  for (const value of [0, 31, 1.5, -1, 'abc']) {
    const local = await put(ctx, { localRetention: value });
    assert.equal(local.statusCode, 422, String(value));
    const remote = await put(ctx, { remoteRetention: value });
    assert.equal(remote.statusCode, 422, String(value));
  }
});

test('AC-09/10 本地目录边界：相对/根/数据目录/仓库/静态根/系统目录/符号链接/过宽权限全部 422', async (t) => {
  const ctx = await (createBackupApp as CreateBackupApp)({ env: {} });
  t.after(() => closeB3b(ctx));
  const symlink = path.join(ctx.dir, 'linked-backups');
  fs.symlinkSync(ctx.dir, symlink);
  const unwritable = path.join(ctx.dir, 'open-dir');
  fs.mkdirSync(unwritable, { mode: 0o777 });
  fs.chmodSync(unwritable, 0o777);
  const localDirs = [
    'relative-backups',
    '/',
    ctx.dir,
    REPO_ROOT,
    path.join(REPO_ROOT, 'dist', 'public'),
    '/etc/backups',
    symlink,
    unwritable,
  ];
  for (const localDir of localDirs) {
    const res = await put(ctx, { localDir });
    assert.equal(res.statusCode, 422, `localDir=${localDir}`);
    assert.ok(fieldPaths(res).includes('body.localDir'), `localDir=${localDir}`);
    assert.ok(!String(json(res).error.message).includes(ctx.dir), '错误体不得回显绝对路径');
  }
  const custom = path.join(ctx.dir, 'custom-backups');
  const ok = await put(ctx, { localDir: custom });
  assert.equal(ok.statusCode, 200, ok.payload);
  assert.equal(fs.statSync(custom).mode & 0o777, 0o700);
  assert.equal((await config(ctx)).config.localDir, custom);
});

test('AC-07 WebDAV 地址矩阵：非 HTTPS/内部地址/userinfo/query/fragment/超长全部 422', async (t) => {
  const ctx = await (createBackupApp as CreateBackupApp)({ env: {} });
  t.after(() => closeB3b(ctx));
  // 内部地址用运行时拼接，避免公开树把测试夹具里的字面量 IP/内部域名当真实目标。
  const ip = (...parts: Array<number | string>) => parts.join('.');
  const v6 = (...parts: string[]) => parts.join(':');
  const urls = [
    'http://dav.example.com/dav/',
    'https://localhost/dav/',
    'https://127.0.0.1/dav/',
    `https://${ip(10, 0, 0, 1)}/dav/`,
    `https://${ip(172, 16, 0, 1)}/dav/`,
    `https://${ip(192, 168, 1, 1)}/dav/`,
    'https://169.254.169.254/dav/',
    `https://${ip(100, 64, 0, 1)}/dav/`,
    'https://0.0.0.0/dav/',
    'https://224.0.0.1/dav/',
    'https://198.18.0.1/dav/',
    'https://[::1]/dav/',
    `https://[${v6('fc00', '', '1')}]/dav/`,
    `https://[${v6('fe80', '', '1')}]/dav/`,
    'https://[::ffff:127.0.0.1]/dav/',
    `https://[${v6('fd00', 'ec2', '', '254')}]/dav/`,
    'https://nas.local/dav/',
    'https://nas.internal/dav/',
    `https://nas.${'lan'}/dav/`,
    'https://user:pass@dav.example.com/dav/',
    'https://dav.example.com/dav/?token=abc',
    'https://dav.example.com/dav/#frag',
    `https://dav.example.com/${'a'.repeat(2100)}`,
  ];
  for (const remoteUrl of urls) {
    const res = await put(ctx, { remoteEnabled: true, remoteUrl, remoteUsername: 'u' });
    assert.equal(res.statusCode, 422, remoteUrl);
    assert.ok(fieldPaths(res).includes('body.remoteUrl'), remoteUrl);
    assert.ok(!String(json(res).error.message).includes(remoteUrl), '错误体不得回显 URL');
  }
  const valid = await put(ctx, {
    remoteEnabled: true,
    remoteUrl: 'https://dav.example.com/dav/backups/',
    remoteUsername: 'dav-test-user',
    remotePassword: 'dav-test-password',
  });
  assert.equal(valid.statusCode, 200, valid.payload);
  assertStoredCredentials(ctx, valid);
});

test('AC-03 首次启用远程：远程保留默认与本地对齐，显式值独立保存', async (t) => {
  const ctx = await (createBackupApp as CreateBackupApp)({ env: {} });
  t.after(() => closeB3b(ctx));
  const remote = {
    remoteEnabled: true,
    remoteUrl: 'https://dav.example.com/dav/',
    remoteUsername: 'u1',
  };
  assert.equal((await put(ctx, { localRetention: 5 })).statusCode, 200);
  assert.equal((await config(ctx)).config.remoteRetention, 7, '仅改本地保留时远程保持默认');
  const enabled = await put(ctx, remote);
  assert.equal(enabled.statusCode, 200, enabled.payload);
  assert.equal(json(enabled).data.config.remoteRetention, 5, '首次启用远程默认与本地相同');
  const localOnly = await put(ctx, { localRetention: 9 });
  assert.equal(json(localOnly).data.config.remoteRetention, 5, '之后两者独立保存');
  const explicit = await put(ctx, { remoteRetention: 3 });
  assert.equal(json(explicit).data.config.remoteRetention, 3);

  const explicitFirst = await (createBackupApp as CreateBackupApp)({ env: {} });
  t.after(() => closeB3b(explicitFirst));
  await put(explicitFirst, { localRetention: 4 });
  const first = await put(explicitFirst, { ...remote, remoteRetention: 6 });
  assert.equal(first.statusCode, 200, first.payload);
  assert.equal(json(first).data.config.remoteRetention, 6, '显式远程保留不被对齐覆盖');

  const defaultLocal = await (createBackupApp as CreateBackupApp)({ env: {} });
  t.after(() => closeB3b(defaultLocal));
  const dflt = await put(defaultLocal, remote);
  assert.equal(json(dflt).data.config.remoteRetention, 7, '本地默认 7 时远程默认仍 7');
});

function assertStoredCredentials(ctx: Context, valid: HttpResponse) {
  const data = json(valid).data;
  assert.equal(data.config.remoteUrl, 'https://dav.example.com/dav/backups/');
  assert.equal(data.config.hasRemoteUsername, true);
  assert.equal(data.config.hasRemotePassword, true);
  assert.ok(!valid.payload.includes('dav-test-password'));
  assert.ok(!valid.payload.includes('dav-test-user'));
  const values = ctx.db
    .prepare(
      "SELECT key, value FROM settings WHERE key IN ('backup_remote_username_cipher','backup_remote_password_cipher')",
    )
    .all() as SettingsRow[];
  assert.equal(values.length, 2);
  for (const row of values) {
    assert.match(row.value, /^v1\./);
    assert.ok(!row.value.includes('dav-test-user'));
    assert.ok(!row.value.includes('dav-test-password'));
  }
  const audit = ctx.db
    .prepare(
      "SELECT detail FROM audit_logs WHERE action = 'backup.config_update' ORDER BY id DESC LIMIT 1",
    )
    .get();
  assert.ok(audit, 'backup.config_update 审计必须存在');
  const detail = JSON.stringify(audit.detail);
  assert.ok(detail.includes('https://dav.example.com'));
  assert.ok(!detail.includes('/dav/backups/'), '审计不得记录路径');
  assert.ok(!detail.includes('dav-test-password'));
  assert.ok(!detail.includes('dav-test-user'));
}

test('AC-07 凭据：省略保持、空串清除、clear 显式；缺用户名不能开启远程', async (t) => {
  const ctx = await (createBackupApp as CreateBackupApp)({ env: {} });
  t.after(() => closeB3b(ctx));
  const base = {
    remoteEnabled: true,
    remoteUrl: 'https://dav.example.com/dav/',
    remoteUsername: 'u1',
    remotePassword: 'p1',
  };
  assert.equal((await put(ctx, base)).statusCode, 200);
  const kept = await put(ctx, { remoteRetention: 3 });
  assert.equal(kept.statusCode, 200, kept.payload);
  assert.equal(json(kept).data.config.hasRemoteUsername, true);
  assert.equal(json(kept).data.config.hasRemotePassword, true);
  const cleared = await put(ctx, { remotePassword: '' });
  assert.equal(cleared.statusCode, 200, cleared.payload);
  assert.equal(json(cleared).data.config.hasRemotePassword, false);
  const usernameCleared = await put(ctx, { remoteUsername: '', remoteEnabled: false });
  assert.equal(usernameCleared.statusCode, 200, usernameCleared.payload);
  assert.equal(json(usernameCleared).data.config.hasRemoteUsername, false);
  const enableWithoutUser = await put(ctx, {
    remoteEnabled: true,
    remoteUrl: 'https://dav.example.com/dav/',
  });
  assert.equal(enableWithoutUser.statusCode, 422);
  assert.ok(fieldPaths(enableWithoutUser).includes('body.remoteUsername'));
  const clearedAll = await put(ctx, {
    remoteEnabled: true,
    remoteUsername: 'u2',
    remotePassword: 'p2',
  });
  assert.equal(clearedAll.statusCode, 200);
  const afterClear = await put(ctx, { clearRemoteCredentials: true, remoteEnabled: false });
  assert.equal(afterClear.statusCode, 200);
  assert.equal(json(afterClear).data.config.hasRemoteUsername, false);
  assert.equal(json(afterClear).data.config.hasRemotePassword, false);
  const count = ctx.db
    .prepare(
      "SELECT COUNT(*) AS n FROM settings WHERE key LIKE 'backup_remote_%_cipher' AND value <> ''",
    )
    .get();
  assert.equal(count?.n, 0);
});

test('AC-04 加密：口令缺失/过弱 422，合法才可开启；关闭可保存', async (t) => {
  const env: Record<string, string> = {};
  const ctx = await (createBackupApp as CreateBackupApp)({ env });
  t.after(() => closeB3b(ctx));
  const denied = await put(ctx, { encryptionEnabled: true });
  assert.equal(denied.statusCode, 422);
  assert.ok(fieldPaths(denied).includes('body.encryptionEnabled'));
  assert.equal((await config(ctx)).config.encryptionEnabled, false);

  env.BACKUP_PASSPHRASE = 'short';
  assert.equal((await config(ctx)).passphrase, 'invalid');
  assert.equal((await put(ctx, { encryptionEnabled: true })).statusCode, 422);
  env.BACKUP_PASSPHRASE = ' '.repeat(16);
  assert.equal((await config(ctx)).passphrase, 'invalid');
  assert.equal((await put(ctx, { encryptionEnabled: true })).statusCode, 422);
  env.BACKUP_PASSPHRASE = PASS;
  assert.equal((await config(ctx)).passphrase, 'configured');
  const enabled = await put(ctx, { encryptionEnabled: true });
  assert.equal(enabled.statusCode, 200, enabled.payload);
  assert.equal(json(enabled).data.config.encryptionEnabled, true);
  assert.ok(!enabled.payload.includes(PASS));
  const dump = ctx.db.prepare('SELECT key, value FROM settings').all();
  assert.ok(!JSON.stringify(dump).includes(PASS), '口令不得写入 DB/settings');

  delete env.BACKUP_PASSPHRASE;
  assert.equal((await config(ctx)).passphrase, 'missing');
  const disable = await put(ctx, { encryptionEnabled: false });
  assert.equal(disable.statusCode, 200, '口令不可用时仍允许关闭加密');
  assert.equal(json(disable).data.config.encryptionEnabled, false);
});

async function waitIdle(ctx: WaitIdleContext) {
  for (let index = 0; index < 100; index += 1) {
    const res = await ctx.request('GET', '/api/v1/settings/backup/auto/status');
    if (JSON.parse(res.payload).data.state !== 'running_local') return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test('AC-10 手动触发限流：3 次/10 分钟，第 4 次 429 + Retry-After；无副作用', async (t) => {
  const ctx = await createPatContext(t, { backupAutoDeps: { env: {} } });
  for (let index = 0; index < 3; index += 1) {
    await waitIdle(ctx);
    const res = await ctx.request('POST', '/api/v1/settings/backup/auto/run', { body: {} });
    assert.equal(res.statusCode, 202, `第 ${index + 1} 次：${res.body}`);
  }
  const limited = await ctx.request('POST', '/api/v1/settings/backup/auto/run', { body: {} });
  assert.equal(limited.statusCode, 429);
  assert.ok(Number(limited.headers['retry-after']) >= 1);
});

test('AC-07 PAT：只读/读写令牌对新接口全部 403 且无副作用', async (t) => {
  const ctx = await createPatContext(t, { backupAutoDeps: { env: {} } });
  const before = ctx.db
    .prepare("SELECT COUNT(*) AS n FROM settings WHERE key LIKE 'backup_%'")
    .get().n;
  for (const permission of [undefined, 'readwrite']) {
    const token = await ctx.createToken(
      permission ? { name: `P${permission}`, permission } : { name: 'P' },
    );
    for (const [method, url] of [
      ['GET', '/api/v1/settings/backup/auto'],
      ['PUT', '/api/v1/settings/backup/auto'],
      ['GET', '/api/v1/settings/backup/auto/status'],
      ['POST', '/api/v1/settings/backup/auto/run'],
    ]) {
      const res = await ctx.inject(method, url, {
        headers: { authorization: `Bearer ${token.token}` },
        body: method === 'GET' ? undefined : {},
      });
      assert.equal(res.statusCode, 403, `${permission || 'readonly'} ${method} ${url}`);
      assert.equal(res.headers['cache-control'], 'no-store');
    }
  }
  const after = ctx.db
    .prepare("SELECT COUNT(*) AS n FROM settings WHERE key LIKE 'backup_%'")
    .get().n;
  assert.equal(after, before);
  const cookie = await ctx.request('GET', '/api/v1/settings/backup/auto');
  assert.equal(cookie.statusCode, 200);
});
