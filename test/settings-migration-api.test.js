import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-settings-migration-test-'));

let child = null;
let base = '';
let cookie = '';
let serverLog = '';

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function waitForServer(timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`临时服务提前退出（${child.exitCode}）：\n${serverLog}`);
    try {
      const response = await fetch(`${base}/api/auth/me`);
      if (response.ok) return;
    } catch {
      /* 服务尚未就绪 */
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`临时服务未就绪：\n${serverLog}`);
}

async function api(pathname, { method = 'GET', body, auth = true } = {}) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (auth && cookie) headers.cookie = cookie;
  const response = await fetch(`${base}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let data;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  return { response, data, text };
}

test.before(async () => {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ['--no-warnings', 'server.js'], {
    cwd: root,
    env: {
      ...process.env,
      DATA_DIR: dataDir,
      PORT: String(port),
      HOST: '127.0.0.1',
      SUBSTORE_EMBEDDED: 'false',
      ADMIN_PASSWORD: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  child.stdout.on('data', (chunk) => {
    serverLog += chunk;
  });
  child.stderr.on('data', (chunk) => {
    serverLog += chunk;
  });
  await waitForServer();
  const setup = await api('/api/auth/setup', {
    method: 'POST',
    auth: false,
    body: { username: 'settingstest', password: 'settings-password-123' },
  });
  assert.equal(setup.response.status, 201, setup.text);
  cookie = setup.response.headers.getSetCookie().map((item) => item.split(';')[0]).join('; ');
});

test.after(async () => {
  if (child) {
    child.kill('SIGTERM');
    await new Promise((resolve) => child.once('exit', resolve));
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('迁移后的四组设置在原 /api/settings 接口可读写，非法值沿用既有忽略规则', async () => {
  const initial = await api('/api/settings');
  assert.equal(initial.response.status, 200, initial.text);
  assert.equal(initial.response.headers.get('cache-control'), 'no-store');
  assertSettingsDefaults(initial.data.settings);
  // 订阅体检的读取端沿用 1.25.0 的 autoEnabled/intervalHours/flowThreshold/expireDays；
  // 写入端仍使用 checkAutoEnabled/checkIntervalHours/checkFlowThreshold/checkExpireDays。

  const updated = await api('/api/settings', {
    method: 'PUT',
    body: {
      checkAutoEnabled: false,
      checkIntervalHours: 12,
      checkFlowThreshold: 92,
      checkExpireDays: 3,
      bookSourceCheckAutoEnabled: true,
      bookSourceCheckIntervalHours: 168,
      logRetentionDays: '45',
    },
  });
  assert.equal(updated.response.status, 200, updated.text);
  assertSettingsUpdated(updated);

  const reread = await api('/api/settings');
  assertSettingsReread(reread);

  // 旧接口的宽松校验不变：越界值不写入，也不会清空已保存值。
  const ignored = await api('/api/settings', {
    method: 'PUT',
    body: {
      checkIntervalHours: 7,
      checkFlowThreshold: 96,
      checkExpireDays: 0,
      bookSourceCheckIntervalHours: 48,
      logRetentionDays: '3',
    },
  });
  assert.equal(ignored.response.status, 200, ignored.text);
  assertSettingsIgnored(ignored);

  const cleared = await api('/api/settings', {
    method: 'PUT',
    body: { logRetentionDays: '' },
  });
  assert.equal(cleared.data.settings.logRetentionDays, '');

  const unauth = await api('/api/settings', { auth: false });
  assert.equal(unauth.response.status, 401);
});

function assertSettingsDefaults(defaults) {
  assert.equal(defaults.autoEnabled, true);
  assert.equal(defaults.intervalHours, 6);
  assert.equal(defaults.flowThreshold, 80);
  assert.equal(defaults.expireDays, 7);
  assert.equal(defaults.bookSourceCheckAutoEnabled, false);
  assert.equal(defaults.bookSourceCheckIntervalHours, 24);
  assert.equal(defaults.logRetentionDays, '');
}

function assertSettingsUpdated(updated) {
  assert.equal(updated.data.settings.autoEnabled, false);
  assert.equal(updated.data.settings.intervalHours, 12);
  assert.equal(updated.data.settings.flowThreshold, 92);
  assert.equal(updated.data.settings.expireDays, 3);
  assert.equal(updated.data.settings.bookSourceCheckAutoEnabled, true);
  assert.equal(updated.data.settings.bookSourceCheckIntervalHours, 168);
  assert.equal(updated.data.settings.logRetentionDays, '45');
}

function assertSettingsReread(reread) {
  assert.equal(reread.data.settings.autoEnabled, false);
  assert.equal(reread.data.settings.intervalHours, 12);
  assert.equal(reread.data.settings.flowThreshold, 92);
  assert.equal(reread.data.settings.logRetentionDays, '45');
}

function assertSettingsIgnored(ignored) {
  assert.equal(ignored.data.settings.intervalHours, 12);
  assert.equal(ignored.data.settings.flowThreshold, 92);
  assert.equal(ignored.data.settings.expireDays, 3);
  assert.equal(ignored.data.settings.bookSourceCheckIntervalHours, 168);
  assert.equal(ignored.data.settings.logRetentionDays, '45');
}
