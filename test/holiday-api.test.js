import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-holiday-api-test-'));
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
    if (child.exitCode !== null) throw new Error(`临时服务提前退出：\n${serverLog}`);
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
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  return { response, text, data };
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
      SUB_DECK_HOLIDAY_SCHEDULER: '0',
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
    body: { username: 'holidaytest', password: 'holiday-test-password-123' },
  });
  assert.equal(setup.response.status, 201, setup.text);
  cookie = setup.response.headers.getSetCookie().map((item) => item.split(';')[0]).join('; ');
  assert.ok(cookie);
});

test.after(async () => {
  if (child && child.exitCode === null) {
    child.kill('SIGTERM');
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 3000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
    if (child.exitCode === null) child.kill('SIGKILL');
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('节假日接口需要登录；GET 保留旧字段并新增 remote 块', async () => {
  for (const [pathname, init] of [
    ['/api/settings/ai-holidays', {}],
    ['/api/settings/ai-holidays', { method: 'PUT', body: { json: '' } }],
    ['/api/settings/ai-holidays/refresh', { method: 'POST', body: {} }],
    ['/api/settings/ai-holidays/source', { method: 'PUT', body: { enabled: false } }],
    ['/api/settings/ai-holidays/cache', { method: 'DELETE' }],
  ]) {
    const result = await api(pathname, { ...init, auth: false });
    assert.equal(result.response.status, 401, pathname);
  }

  const result = await api('/api/settings/ai-holidays');
  assert.equal(result.response.status, 200, result.text);
  assert.equal(result.response.headers.get('cache-control'), 'no-store');
  assert.ok(result.data.builtin);
  assert.ok(Array.isArray(result.data.warnings));
  assert.equal(typeof result.data.json, 'string');
  const remote = result.data.remote;
  assert.equal(remote.enabled, true);
  assert.equal(remote.refreshHours, 24);
  assert.deepEqual(remote.primary.hosts, ['cdn.jsdelivr.net', 'raw.githubusercontent.com']);
  assert.deepEqual(remote.backup.hosts, ['timor.tech']);
  assert.ok(Array.isArray(remote.years));
  assert.ok(remote.years.some((row) => row.year === 2026 && row.source === 'builtin'));
  assert.ok(remote.windowYears.length >= 3);
});

test('来源开关校验与审计；关闭后手动刷新返回 409 且不发起外部请求', async () => {
  const badEnabled = await api('/api/settings/ai-holidays/source', {
    method: 'PUT',
    body: { enabled: 'true' },
  });
  assert.equal(badEnabled.response.status, 400, badEnabled.text);
  assert.equal(badEnabled.data.error.code, 'invalid_holiday_source');
  assert.equal(badEnabled.data.error.field, 'enabled');

  const badHours = await api('/api/settings/ai-holidays/source', {
    method: 'PUT',
    body: { refreshHours: 5 },
  });
  assert.equal(badHours.response.status, 400, badHours.text);
  assert.equal(badHours.data.error.field, 'refreshHours');

  const disabled = await api('/api/settings/ai-holidays/source', {
    method: 'PUT',
    body: { enabled: false, refreshHours: 12 },
  });
  assert.equal(disabled.response.status, 200, disabled.text);
  assert.equal(disabled.data.remote.enabled, false);
  assert.equal(disabled.data.remote.refreshHours, 12);

  const blocked = await api('/api/settings/ai-holidays/refresh', {
    method: 'POST',
    body: {},
  });
  assert.equal(blocked.response.status, 409, blocked.text);
  assert.equal(blocked.data.error.code, 'remote_disabled');

  const logs = await api('/api/logs/audit?q=holiday&pageSize=100');
  assert.equal(logs.response.status, 200, logs.text);
  const sourceAudit = logs.data.items.find((item) => item.action === 'holiday.source');
  assert.ok(sourceAudit);
  assert.equal(sourceAudit.targetName, '节假日数据源');
  assert.equal(sourceAudit.detail.enabled, false);
  assert.equal(sourceAudit.detail.refreshHours, 12);
  const serialized = JSON.stringify(sourceAudit.detail);
  assert.equal(serialized.includes('http'), false, '审计不得记录 host/URL');
  assert.equal(serialized.includes('cookie'), false);
});

test('手动覆盖保留、清除远程缓存只清远程且审计只记年份数', async () => {
  const override = {
    version: 'api-test',
    source: 'manual',
    years: { 2026: { holidays: ['2026-06-01'], workdays: [] } },
  };
  const saved = await api('/api/settings/ai-holidays', {
    method: 'PUT',
    body: { json: JSON.stringify(override) },
  });
  assert.equal(saved.response.status, 200, saved.text);
  assert.equal(saved.data.overrides.years[0], 2026);

  const cleared = await api('/api/settings/ai-holidays/cache', { method: 'DELETE' });
  assert.equal(cleared.response.status, 200, cleared.text);
  assert.equal(cleared.data.clearedYears, 0);
  assert.ok(cleared.data.remote);

  const reread = await api('/api/settings/ai-holidays');
  assert.equal(reread.response.status, 200, reread.text);
  assert.equal(reread.data.overrides.years[0], 2026, '清除远程缓存不得删除手动覆盖');
  const yearRow = reread.data.remote.years.find((row) => row.year === 2026);
  assert.equal(yearRow.source, 'manual');

  const logs = await api('/api/logs/audit?q=holiday.cache_clear&pageSize=20');
  const cacheAudit = logs.data.items.find((item) => item.action === 'holiday.cache_clear');
  assert.ok(cacheAudit);
  assert.equal(cacheAudit.targetName, '节假日远程缓存');
  assert.equal(cacheAudit.detail.clearedYears, 0);
});

test('非法手动覆盖返回 400 且不改旧值', async () => {
  const before = await api('/api/settings/ai-holidays');
  const beforeYears = JSON.stringify(before.data.overrides);

  for (const body of [
    { json: '{"version":"x","years":"broken"}' },
    { json: '{"version":"x","years":{"2026":{"holidays":["2026-02-30"]}}}' },
    { json: 123 },
  ]) {
    const result = await api('/api/settings/ai-holidays', { method: 'PUT', body });
    assert.equal(result.response.status, 400, result.text);
  }

  const after = await api('/api/settings/ai-holidays');
  assert.equal(JSON.stringify(after.data.overrides), beforeYears);
});
