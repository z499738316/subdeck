import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { Database } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-family-clear-test-'));
const dbPath = path.join(dataDir, 'subdeck.db');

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
    if (child.exitCode !== null) {
      throw new Error(`临时服务提前退出（${child.exitCode}）：\n${serverLog}`);
    }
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
  let json;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { response, text, json };
}

function openDb() {
  const database = new Database(dbPath);
  database.exec('PRAGMA busy_timeout = 5000');
  return database;
}

async function clearAuditItems() {
  const result = await api('/api/logs/audit?q=family.status_page.clear&pageSize=100');
  assert.equal(result.response.status, 200, result.text);
  return result.json.items.filter((item) => item.action === 'family.status_page.clear');
}

async function updateAuditCount() {
  const result = await api('/api/logs/audit?q=family.status_page.update&pageSize=100');
  assert.equal(result.response.status, 200, result.text);
  return result.json.items.filter((item) => item.action === 'family.status_page.update').length;
}

async function createService(overrides = {}) {
  const result = await api('/api/family/services', {
    method: 'POST',
    body: {
      name: '家庭服务 A',
      group: '家里',
      url: 'http://127.0.0.1:9/ok',
      allowPrivate: true,
      intervalSeconds: 300,
      enabled: true,
      ...overrides,
    },
  });
  assert.equal(result.response.status, 201, result.text);
  return result.json.service;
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
      SUB_DECK_HOLIDAY_SCHEDULER: '0',
      ADMIN_PASSWORD: '',
      AI_THINKING_MODE: 'off',
      TRUST_PROXY: '127.0.0.1',
      PROXY_SECRET: '',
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
    body: { username: 'familyclear', password: 'family-clear-password-123' },
  });
  assert.equal(setup.response.status, 201, setup.text);
  cookie = setup.response.headers
    .getSetCookie()
    .map((item) => item.split(';')[0])
    .join('; ');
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

async function createOtherPublicAggregate(resourceId) {
  // 其他公开链接用规则聚合承载：资源直链已停用，聚合是唯一发布出口。
  const aggregateCreated = await api('/api/aggregates', {
    method: 'POST',
    body: {
      name: '清除测试规则聚合',
      slug: 'clear-check-agg',
      kind: 'rules',
      config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
      ruleIds: [resourceId],
    },
  });
  assert.equal(aggregateCreated.response.status, 201, aggregateCreated.text);
  const otherPublicPath = aggregateCreated.json.aggregate.publicPath;
  const otherFirst = await fetch(`${base}${otherPublicPath}`);
  assert.equal(otherFirst.status, 200);
  const otherBody = await otherFirst.text();
  const otherEtag = otherFirst.headers.get('etag');
  assert.ok(otherEtag);
  return { otherPublicPath, otherBody, otherEtag };
}

async function prepareStatusPageClearScenario() {
  const serviceA = await createService({ name: '家庭服务 A', group: '家里' });
  const serviceB = await createService({ name: '家庭服务 B', group: '办公室' });
  const servicesBefore = await api('/api/family/services');
  assert.equal(servicesBefore.response.status, 200, servicesBefore.text);
  const serviceIdsBefore = servicesBefore.json.items.map((item) => item.id).sort();
  const historyBefore = await api(`/api/family/services/${serviceA.id}/checks`);
  const historyBeforeCount = historyBefore.json.items.length;

  const resourceCreated = await api('/api/resources', {
    method: 'POST',
    body: {
      name: '清除测试规则',
      slug: 'clear-check-rule',
      kind: 'rules',
      ruleType: 'proxy',
      behavior: 'classical',
      format: 'text',
      interval: 86400,
      content: 'DOMAIN-SUFFIX,clear.example,PROXY\n',
      enabled: true,
    },
  });
  assert.equal(resourceCreated.response.status, 201, resourceCreated.text);
  assert.equal(Object.hasOwn(resourceCreated.json.resource, 'publicPath'), false);
  const other = await createOtherPublicAggregate(resourceCreated.json.resource.id);

  const enabled = await api('/api/family/status-page', {
    method: 'PUT',
    body: { enabled: true, slug: 'home-status' },
  });
  assert.equal(enabled.response.status, 200, enabled.text);
  const oldToken = enabled.json.token;
  const oldMask = enabled.json.statusPage.maskedToken;
  assert.ok(oldToken);
  assert.ok(oldMask);
  assert.equal(enabled.json.statusPage.slug, 'home-status');

  const updatesBefore = await updateAuditCount();
  return {
    serviceA,
    serviceB,
    serviceIdsBefore,
    historyBeforeCount,
    ...other,
    oldToken,
    oldMask,
    updatesBefore,
  };
}

async function assertStatusPageCleared({ oldToken, oldMask, updatesBefore }) {
  const cleared = await api('/api/family/status-page/clear', { method: 'POST' });
  assert.equal(cleared.response.status, 200, cleared.text);
  assert.equal(cleared.json.ok, true);
  assert.equal(cleared.json.cleared, true);
  assert.equal(Object.hasOwn(cleared.json, 'token'), false, '清除响应不得包含 token 字段');
  assert.ok(!cleared.text.includes(oldToken), '清除响应不得包含 token 明文');
  assert.ok(!cleared.text.includes(oldMask), '清除响应不得包含 token 掩码');
  const clearedConfig = cleared.json.statusPage;
  assert.equal(clearedConfig.enabled, false);
  assert.equal(clearedConfig.hasToken, false);
  assert.equal(clearedConfig.maskedToken, '');
  assert.equal(clearedConfig.slug, 'home-status');
  assert.equal(clearedConfig.publicPath, '/status/home-status');

  const status = await api('/api/family/status');
  assert.equal(status.response.status, 200, status.text);
  assert.equal(status.json.statusPage.enabled, false);
  assert.equal(status.json.statusPage.hasToken, false);
  assert.equal(status.json.statusPage.maskedToken, '');
  assert.equal(status.json.statusPage.slug, 'home-status');

  // 旧链接和缺失 token 均 404。
  const oldLink = await fetch(`${base}/status/home-status?token=${encodeURIComponent(oldToken)}`);
  assert.equal(oldLink.status, 404);
  assert.equal((await fetch(`${base}/status/home-status`)).status, 404);

  // 审计：恰好一条 clear，内容不含 token 明文/掩码，也不产生重复 update。
  const clearItems = await clearAuditItems();
  assert.equal(clearItems.length, 1);
  const entry = clearItems[0];
  assert.equal(entry.targetType, 'family_status');
  assert.equal(entry.targetName, 'home-status');
  assert.deepEqual(Object.keys(entry.detail).sort(), ['enabled', 'hadToken', 'slug']);
  assert.equal(entry.detail.slug, 'home-status');
  assert.equal(entry.detail.enabled, true);
  assert.equal(entry.detail.hadToken, true);
  assert.ok(entry.username);
  assert.ok(entry.createdAt);
  const auditDump = JSON.stringify(entry);
  assert.ok(!auditDump.includes(oldToken), '审计不得包含 token 明文');
  assert.ok(!auditDump.includes(oldMask), '审计不得包含 token 掩码');
  assert.equal(await updateAuditCount(), updatesBefore, '清除不得产生重复 update 审计');
}

async function assertStatusPageClearIdempotent({
  oldToken,
  serviceA,
  serviceB,
  serviceIdsBefore,
  historyBeforeCount,
  otherPublicPath,
  otherBody,
  otherEtag,
}) {
  // 重复清除幂等，不新增审计。
  const again = await api('/api/family/status-page/clear', { method: 'POST' });
  assert.equal(again.response.status, 200, again.text);
  assert.equal(again.json.ok, true);
  assert.equal(again.json.cleared, false);
  assert.equal(again.json.statusPage.hasToken, false);
  assert.equal((await clearAuditItems()).length, 1);

  // 重新启用生成新 token，旧 token 仍 404。
  const reenabled = await api('/api/family/status-page', {
    method: 'PUT',
    body: { enabled: true, slug: 'home-status' },
  });
  assert.equal(reenabled.response.status, 200, reenabled.text);
  const newToken = reenabled.json.token;
  assert.ok(newToken);
  assert.notEqual(newToken, oldToken);
  assert.equal(
    (await fetch(`${base}/status/home-status?token=${encodeURIComponent(oldToken)}`)).status,
    404,
  );
  const newPage = await fetch(`${base}/status/home-status?token=${encodeURIComponent(newToken)}`);
  assert.equal(newPage.status, 200);
  const newHtml = await newPage.text();
  assert.ok(newHtml.includes('家庭服务 A'));
  assert.ok(newHtml.includes('家庭服务 B'));
  assert.ok(!newHtml.includes(oldToken));
  assert.ok(!newHtml.includes(newToken));

  // 其他家庭服务与检查历史不变。
  const servicesAfter = await api('/api/family/services');
  assert.equal(servicesAfter.response.status, 200, servicesAfter.text);
  assert.deepEqual(servicesAfter.json.items.map((item) => item.id).sort(), serviceIdsBefore);
  const byId = new Map(servicesAfter.json.items.map((item) => [item.id, item]));
  assert.equal(byId.get(serviceA.id).name, '家庭服务 A');
  assert.equal(byId.get(serviceA.id).group, '家里');
  assert.equal(byId.get(serviceB.id).name, '家庭服务 B');
  assert.equal(byId.get(serviceB.id).group, '办公室');
  const historyAfter = await api(`/api/family/services/${serviceA.id}/checks`);
  assert.equal(historyAfter.response.status, 200);
  assert.equal(historyAfter.json.items.length, historyBeforeCount);

  // 其他公开资源链接不变（正文与 ETag）。
  const otherAfter = await fetch(`${base}${otherPublicPath}`);
  assert.equal(otherAfter.status, 200);
  assert.equal(await otherAfter.text(), otherBody);
  assert.equal(otherAfter.headers.get('etag'), otherEtag);
}

test('清除访问密钥：停用、删除密文、保留 slug、审计一次、旧链接 404', async () => {
  const state = await prepareStatusPageClearScenario();
  await assertStatusPageCleared(state);
  await assertStatusPageClearIdempotent(state);
});

test('停用状态下清除：cleared=true，审计记录清除前已停用，旧 token 仍 404', async () => {
  const enabled = await api('/api/family/status-page', {
    method: 'PUT',
    body: { enabled: true, slug: 'home-status-off', rotateToken: true },
  });
  assert.equal(enabled.response.status, 200, enabled.text);
  const token = enabled.json.token;
  assert.ok(token);

  const disabled = await api('/api/family/status-page', {
    method: 'PUT',
    body: { enabled: false, slug: 'home-status-off' },
  });
  assert.equal(disabled.response.status, 200, disabled.text);
  assert.equal(disabled.json.statusPage.enabled, false);
  assert.equal(disabled.json.statusPage.hasToken, true);

  const cleared = await api('/api/family/status-page/clear', { method: 'POST' });
  assert.equal(cleared.response.status, 200, cleared.text);
  assert.equal(cleared.json.cleared, true);
  assert.equal(cleared.json.statusPage.enabled, false);
  assert.equal(cleared.json.statusPage.hasToken, false);

  const items = (await clearAuditItems()).filter((item) => item.targetName === 'home-status-off');
  assert.equal(items.length, 1);
  assert.equal(items[0].detail.enabled, false);
  assert.equal(items[0].detail.hadToken, true);
  assert.equal(items[0].detail.slug, 'home-status-off');

  assert.equal(
    (await fetch(`${base}/status/home-status-off?token=${encodeURIComponent(token)}`)).status,
    404,
  );
});

test('密文损坏时清除仍成功并删除设置项', async () => {
  const database = openDb();
  try {
    database
      .prepare(
        `INSERT INTO settings (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .run('family_status_page_token_cipher', 'v1.corrupted-not-a-valid-cipher');
    database
      .prepare(
        `INSERT INTO settings (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .run('family_status_page_enabled', '1');

    const brokenStatus = await api('/api/family/status');
    assert.equal(brokenStatus.response.status, 200, brokenStatus.text);
    assert.equal(brokenStatus.json.statusPage.hasToken, true);
    assert.equal(brokenStatus.json.statusPage.maskedToken, '');

    const cleared = await api('/api/family/status-page/clear', { method: 'POST' });
    assert.equal(cleared.response.status, 200, cleared.text);
    assert.equal(cleared.json.ok, true);
    assert.equal(cleared.json.cleared, true);
    assert.equal(Object.hasOwn(cleared.json, 'token'), false);
    assert.equal(cleared.json.statusPage.hasToken, false);
    assert.equal(cleared.json.statusPage.enabled, false);

    const row = database
      .prepare('SELECT COUNT(*) AS n FROM settings WHERE key = ?')
      .get('family_status_page_token_cipher');
    assert.equal(row.n, 0, '清除后 token 密文设置项必须不存在');

    const repeat = await api('/api/family/status-page/clear', { method: 'POST' });
    assert.equal(repeat.response.status, 200, repeat.text);
    assert.equal(repeat.json.cleared, false);
  } finally {
    database.close();
  }
});
