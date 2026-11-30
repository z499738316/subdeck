import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Database } from 'node:sqlite';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { sendJson, startFakeServer } from './helpers/fake-http-server.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-notify-api-test-'));
const FEISHU_TOKEN = 'feishu-api-fake-token-0001';
const FEISHU_URL = `https://open.feishu.cn/open-apis/bot/v2/hook/${FEISHU_TOKEN}`;
const PUSHPLUS_TOKEN = 'pushplus-api-fake-token-0001';

let child = null;
let base = '';
let cookie = '';
let serverLog = '';
let db = null;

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

function seedLegacy(type, { name = `旧类型-${type}`, config = '', enabled = 1 } = {}) {
  const now = new Date().toISOString();
  const info = db
    .prepare(
      `INSERT INTO notification_channels
        (name, type, enabled, events, allow_private, config_encrypted, created_at, updated_at)
       VALUES (?, ?, ?, ?, 1, ?, ?, ?)`
    )
    .run(
      name,
      type,
      enabled,
      JSON.stringify(['source_sync_failed', 'subscription_threshold']),
      config,
      now,
      now
    );
  return Number(info.lastInsertRowid);
}

function seedDelivery({
  createdAt = new Date().toISOString(),
  channelId = null,
  channelName = '测试渠道',
  eventType = 'source_sync_failed',
  result = 'success',
  reason = '',
  objectName = '资源 A',
} = {}) {
  db.prepare(
    `INSERT INTO notification_deliveries
      (created_at, event_type, object_name, channel_id, channel_name, result, reason, attempts, duration_ms)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, 10)`
  ).run(createdAt, eventType, objectName, channelId, channelName, result, reason);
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
    body: { username: 'notifytest', password: 'notify-test-password-123' },
  });
  assert.equal(setup.response.status, 201, setup.text);
  cookie = setup.response.headers.getSetCookie().map((item) => item.split(';')[0]).join('; ');
  assert.ok(cookie);

  db = new Database(path.join(dataDir, 'subdeck.db'));
  db.exec('PRAGMA journal_mode = WAL;');
});

test.after(async () => {
  try {
    db?.close();
  } catch {
    /* ignore */
  }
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
  try {
    fs.rmSync(dataDir, { recursive: true, force: true });
  } catch {
    /* 保留临时目录即可 */
  }
});

test.beforeEach(() => {
  db.exec('DELETE FROM notification_channels');
  db.exec('DELETE FROM notification_deliveries');
});

test('未登录访问通知渠道与发送记录返回 401', async () => {
  const channels = await api('/api/notification-channels', { auth: false });
  assert.equal(channels.response.status, 401);
  const deliveries = await api('/api/notification-deliveries', { auth: false });
  assert.equal(deliveries.response.status, 401);
});

test('GET 旧类型行：200、降级字段完整、空配置不崩', async () => {
  const ntfyId = seedLegacy('serverchan');
  const unknownId = seedLegacy('teams', {
    name: '未来类型',
    config: 'not-a-valid-encrypted-payload',
  });

  const list = await api('/api/notification-channels');
  assert.equal(list.response.status, 200, list.text);
  assert.equal(list.json.items.length, 2);
  for (const channel of list.json.items) {
    assert.equal(channel.legacy, true);
    assert.equal(channel.sendable, false);
    assert.equal(channel.enabled, false);
    assert.equal(channel.typeLabel, '旧类型（已下线）');
    assert.equal(channel.configAvailable, false);
    assert.equal(channel.hasSecret, false);
    assert.equal(channel.maskedTarget, '');
    assert.equal(channel.allowPrivate, undefined);
    assert.deepEqual(channel.events, ['source_sync_failed', 'subscription_threshold']);
  }
  assert.equal(list.json.items.find((item) => item.id === ntfyId).type, 'serverchan');
  assert.equal(list.json.items.find((item) => item.id === unknownId).type, 'teams');

  // 页面外壳正常返回，旧类型行不会让设置页崩溃。
  const html = await api('/');
  assert.equal(html.response.status, 200);
});

test('POST 旧类型/未知类型 400「该通知渠道类型已下线」且不落库', async () => {
  for (const type of ['serverchan', 'pushdeer', 'oldtype', 'teams']) {
    const result = await api('/api/notification-channels', {
      method: 'POST',
      body: { name: `非法-${type}`, type, url: 'https://example.com', token: '12345678' },
    });
    assert.equal(result.response.status, 400, result.text);
    assert.equal(result.json.error.message, '该通知渠道类型已下线');
    assert.ok(Array.isArray(result.json.error.errors));
  }
  const { count } = db.prepare('SELECT COUNT(*) AS count FROM notification_channels').get();
  assert.equal(Number(count), 0);
});

test('旧类型启停/测试被拒绝，PUT 可转换且默认停用', async () => {
  const id = seedLegacy('pushdeer', { config: 'bad-config' });

  const enabled = await api(`/api/notification-channels/${id}/enabled`, {
    method: 'PATCH',
    body: { enabled: true },
  });
  assert.equal(enabled.response.status, 400, enabled.text);
  assert.equal(enabled.json.error.message, '旧类型渠道不可启用，请先转换类型或删除');

  const savedTest = await api(`/api/notification-channels/${id}/test`, { method: 'POST' });
  assert.equal(savedTest.response.status, 400, savedTest.text);
  assert.equal(savedTest.json.error.message, '该通知渠道类型已下线，无法发送测试');

  const draftTest = await api('/api/notification-channels/test', {
    method: 'POST',
    body: { name: '旧草稿', type: '' },
  });
  assert.equal(draftTest.response.status, 400, draftTest.text);
  assert.equal(draftTest.json.error.message, '请选择通知渠道类型');

  const noType = await api(`/api/notification-channels/${id}`, {
    method: 'PUT',
    body: { name: '待转换' },
  });
  assert.equal(noType.response.status, 400, noType.text);
  assert.equal(noType.json.error.message, '请选择新的渠道类型');

  const converted = await api(`/api/notification-channels/${id}`, {
    method: 'PUT',
    body: {
      name: '已转换',
      type: 'feishu',
      enabled: true,
      events: ['source_sync_failed'],
      url: FEISHU_URL,
    },
  });
  assert.equal(converted.response.status, 200, converted.text);
  assert.equal(converted.json.channel.type, 'feishu');
  assert.equal(converted.json.channel.legacy, false);
  assert.equal(converted.json.channel.enabled, false);
  assert.equal(converted.json.channel.sendable, true);
  assert.equal(converted.json.channel.maskedTarget, 'https://open.feishu.cn/****');
  assert.deepEqual(converted.json.channel.events, ['source_sync_failed']);
  assert.ok(!converted.text.includes(FEISHU_TOKEN));

  const reenabled = await api(`/api/notification-channels/${id}/enabled`, {
    method: 'PATCH',
    body: { enabled: true },
  });
  assert.equal(reenabled.response.status, 200, reenabled.text);
  assert.equal(reenabled.json.channel.enabled, true);
});

test('创建飞书/PushPlus：响应只有掩码，不泄露 token', async () => {
  const feishu = await api('/api/notification-channels', {
    method: 'POST',
    body: {
      name: '飞书通知',
      type: 'feishu',
      enabled: true,
      url: FEISHU_URL,
      events: ['source_sync_failed', 'subscription_threshold'],
    },
  });
  assert.equal(feishu.response.status, 201, feishu.text);
  assert.equal(feishu.json.channel.maskedTarget, 'https://open.feishu.cn/****');
  assert.equal(feishu.json.channel.hasSecret, true);
  assert.equal(feishu.json.channel.allowPrivate, undefined);
  assert.ok(!feishu.text.includes(FEISHU_TOKEN));
  assert.ok(!feishu.text.includes('/open-apis/bot/v2/hook/'));

  const pushplus = await api('/api/notification-channels', {
    method: 'POST',
    body: {
      name: '微信通知',
      type: 'pushplus',
      enabled: true,
      token: PUSHPLUS_TOKEN,
      events: ['subscription_threshold'],
    },
  });
  assert.equal(pushplus.response.status, 201, pushplus.text);
  assert.equal(pushplus.json.channel.maskedTarget, 'https://www.pushplus.plus/****');
  assert.ok(!pushplus.text.includes(PUSHPLUS_TOKEN));

  const list = await api('/api/notification-channels');
  assert.equal(list.response.status, 200, list.text);
  assert.equal(list.json.items.length, 2);
  assert.ok(!list.text.includes(FEISHU_TOKEN));
  assert.ok(!list.text.includes(PUSHPLUS_TOKEN));

  const raw = db
    .prepare('SELECT config_encrypted FROM notification_channels ORDER BY id')
    .all();
  for (const row of raw) {
    assert.ok(!row.config_encrypted.includes(FEISHU_TOKEN));
    assert.ok(!row.config_encrypted.includes(PUSHPLUS_TOKEN));
  }
});

test('非法飞书 URL / PushPlus token 返回字段错误', async () => {
  const feishu = await api('/api/notification-channels', {
    method: 'POST',
    body: { name: '错误飞书', type: 'feishu', url: 'https://example.com/hook' },
  });
  assert.equal(feishu.response.status, 400, feishu.text);
  assert.match(feishu.json.error.message, /open\.feishu\.cn/);

  const pushplus = await api('/api/notification-channels', {
    method: 'POST',
    body: { name: '错误微信', type: 'pushplus', token: 'short' },
  });
  assert.equal(pushplus.response.status, 400, pushplus.text);
  assert.match(pushplus.json.error.message, /PushPlus Token/);
});

async function seedNotificationDeliveryHistory() {
  const channel = await api('/api/notification-channels', {
    method: 'POST',
    body: {
      name: '待删除渠道',
      type: 'webhook',
      url: 'https://example.com/hook',
      events: ['source_sync_failed'],
    },
  });
  assert.equal(channel.response.status, 201, channel.text);
  const channelId = channel.json.channel.id;

  const now = new Date().toISOString();
  const old = new Date(Date.now() - 31 * 86400_000).toISOString();
  seedDelivery({
    createdAt: now,
    channelId,
    channelName: '待删除渠道',
    result: 'success',
  });
  seedDelivery({
    createdAt: now,
    channelId,
    channelName: '待删除渠道',
    eventType: 'subscription_threshold',
    objectName: '订阅 A',
    result: 'failed',
    reason: 'HTTP 503',
  });
  seedDelivery({
    createdAt: now,
    channelId: null,
    channelName: '测试渠道（未保存）',
    eventType: 'test',
    result: 'skipped',
    reason: '10 分钟内重复',
  });
  seedDelivery({
    createdAt: old,
    channelId,
    channelName: '待删除渠道',
    result: 'success',
  });
  return channelId;
}

async function assertNotificationDeliveryList(channelId) {
  const list = await api('/api/notification-deliveries');
  assert.equal(list.response.status, 200, list.text);
  assert.equal(list.json.days, 30);
  assert.equal(list.json.total, 3);
  assert.equal(list.json.items.length, 3);
  for (const item of list.json.items) {
    for (const key of [
      'id',
      'createdAt',
      'eventType',
      'eventLabel',
      'objectName',
      'channelId',
      'channelName',
      'result',
      'reason',
      'attempts',
      'durationMs',
    ]) {
      assert.ok(key in item, `missing ${key}`);
    }
  }
  assert.equal(
    list.json.items.find((item) => item.eventType === 'test').eventLabel,
    '测试'
  );

  const limited = await api('/api/notification-deliveries?limit=1');
  assert.equal(limited.response.status, 200, limited.text);
  assert.equal(limited.json.items.length, 1);
  assert.equal(limited.json.total, 3);

  const removed = await api(`/api/notification-channels/${channelId}`, {
    method: 'DELETE',
  });
  assert.equal(removed.response.status, 200, removed.text);

  const after = await api('/api/notification-deliveries');
  assert.equal(after.response.status, 200, after.text);
  assert.equal(after.json.items.length, 3);
  assert.ok(after.json.items.some((item) => item.channelName === '待删除渠道'));
}

test('发送记录 API：字段、30 天窗口、limit 与删除渠道后保留', async () => {
  const channelId = await seedNotificationDeliveryHistory();
  await assertNotificationDeliveryList(channelId);
});

function buildNotificationChannelFixtures(server, secrets) {
  return [
    {
      type: 'ntfy',
      name: 'ntfy API',
      body: { type: 'ntfy', url: server.url, topic: 'api-alerts', token: secrets.ntfy },
      expectedMask: `${server.url}/****`,
      expectedPath: '/api-alerts',
    },
    {
      type: 'bark',
      name: 'Bark API',
      body: { type: 'bark', url: server.url, key: secrets.bark },
      expectedMask: `${server.url}/****`,
      expectedPath: `/${secrets.bark}`,
    },
    {
      type: 'gotify',
      name: 'Gotify API',
      body: { type: 'gotify', url: server.url, token: secrets.gotify, priority: 4 },
      expectedMask: `${server.url}/****`,
      expectedPath: '/message',
    },
  ];
}

async function assertNotificationChannelCrud(server, secrets, fixtures) {
  const ids = [];
  for (const fixture of fixtures) {
    const created = await api('/api/notification-channels', {
      method: 'POST',
      body: { name: fixture.name, allowPrivate: true, ...fixture.body },
    });
    assert.equal(created.response.status, 201, created.text);
    assert.equal(created.json.channel.type, fixture.type);
    assert.equal(created.json.channel.maskedTarget, fixture.expectedMask);
    assert.equal(created.json.channel.allowPrivate, undefined);
    assert.equal(created.json.channel.hasSecret, true);
    const serialized = JSON.stringify(created.json);
    assert.equal(serialized.includes(secrets[fixture.type]), false);
    ids.push(created.json.channel.id);

    const before = server.requests.length;
    const tested = await api(`/api/notification-channels/${created.json.channel.id}/test`, {
      method: 'POST',
    });
    assert.equal(tested.response.status, 200, tested.text);
    assert.equal(tested.json.result.ok, true);
    assert.equal(server.requests.length, before + 1);
    const request = server.requests.at(-1);
    assert.equal(request.method, 'POST');
    assert.ok(request.url.startsWith(fixture.expectedPath));
    if (fixture.type === 'ntfy') {
      assert.equal(request.headers.authorization, `Bearer ${secrets.ntfy}`);
    }
    if (fixture.type === 'gotify') {
      assert.match(request.url, new RegExp(`\\?token=${secrets.gotify}$`));
      assert.equal(request.headers.authorization, undefined);
    }
  }

  const list = await api('/api/notification-channels');
  assert.equal(list.response.status, 200, list.text);
  assert.equal(list.json.items.length, 3);
  const listText = JSON.stringify(list.json);
  for (const secret of Object.values(secrets)) {
    assert.equal(listText.includes(secret), false, '列表不得返回完整 secret');
  }
  assert.ok(listText.includes(`${server.url}/****`), '列表应返回掩码后的目标');
  assert.equal(listText.includes('/api-alerts'), false);

  const audit = await api('/api/logs/audit?q=notification&pageSize=100');
  assert.equal(audit.response.status, 200, audit.text);
  const auditText = JSON.stringify(audit.json);
  for (const secret of Object.values(secrets)) {
    assert.equal(auditText.includes(secret), false, '审计不得记录完整 secret');
  }
  assert.equal(auditText.includes('/api-alerts'), false);
  return ids;
}

test('D5 新渠道 API：CRUD、掩码、测试发送走本地假服务器且审计不泄漏 secret', async () => {
  const server = await startFakeServer((req, res) => sendJson(res, 200, { ok: true }));
  const secrets = {
    ntfy: 'ntfy-api-secret-0001',
    bark: 'bark-api-secret-0001',
    gotify: 'gotify-api-secret-0001',
  };
  try {
    const fixtures = buildNotificationChannelFixtures(server, secrets);
    const ids = await assertNotificationChannelCrud(server, secrets, fixtures);

    for (const id of ids) {
      const removed = await api(`/api/notification-channels/${id}`, { method: 'DELETE' });
      assert.equal(removed.response.status, 200, removed.text);
    }
  } finally {
    await server.close();
  }
});
