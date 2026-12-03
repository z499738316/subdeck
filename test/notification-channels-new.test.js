import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-notify-new-'));
process.env.DATA_DIR = dataDir;

const { db, setSetting } = await import('../src/db.js');
const { decryptSecret } = await import('../src/infra/crypto.js');
const {
  NOTIFICATION_EVENTS,
  NOTIFICATION_TYPES,
  buildChannelRequest,
  channelAuditState,
  createChannel,
  deliverOnce,
  dispatchEvent,
  getChannel,
  listChannels,
  normalizeChannelInput,
  resetNotificationTimingForTest,
  setNotificationTimingForTest,
  updateChannel,
  waitForNotificationsIdle,
} = await import('../src/notifications.js');
const { notificationCreateAudit, notificationUpdateAudit } = await import(
  '../src/audit-detail.js'
);
const { startFakeServer, sendJson } = await import('./helpers/fake-http-server.js');

const originalFetch = globalThis.fetch;
const originalDnsLookup = dns.lookup;
let fetchCalls = [];

function captureFetch(handler) {
  globalThis.fetch = async (url, options = {}) => {
    fetchCalls.push({ url: String(url), options });
    return handler(String(url), options, fetchCalls.length);
  };
}

function resetFetch() {
  globalThis.fetch = originalFetch;
  fetchCalls = [];
}

function eventPayload(overrides = {}) {
  return {
    eventType: 'source_sync_failed',
    eventKey: 'resource-a',
    objectName: '资源 A',
    title: '来源同步失败：资源 A',
    message: '资源「资源 A」自动同步失败。',
    ...overrides,
  };
}

function readStoredConfig(id) {
  const row = db
    .prepare('SELECT config_encrypted FROM notification_channels WHERE id = ?')
    .get(id);
  return JSON.parse(decryptSecret(row.config_encrypted));
}

test.before(() => {
  // 不访问真实 DNS：普通域名返回公网地址，官方 ntfy/Bark host 返回本机地址，
  // 用于验证「官方 host 强制阻断内网」。
  dns.lookup = async (host) => {
    if (host === 'ntfy.sh' || host === 'ntfy.sh.' || host === 'api.day.app' || host === 'api.day.app.') {
      return [{ address: '127.0.0.1', family: 4 }];
    }
    return [{ address: '93.184.216.34', family: 4 }];
  };
});

test.after(() => {
  dns.lookup = originalDnsLookup;
  resetFetch();
  resetNotificationTimingForTest();
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test.beforeEach(async () => {
  db.exec('DELETE FROM notification_channels');
  db.exec('DELETE FROM notification_deliveries');
  db.exec('DELETE FROM notification_event_state');
  setSetting('notification_dedupe_minutes', '10');
  resetNotificationTimingForTest();
  resetFetch();
  await waitForNotificationsIdle();
});

/* ------------------------- 类型与事件扩展 ------------------------- */

test('类型与事件扩展：六种渠道、十个事件，顺序稳定', () => {
  assert.deepEqual(NOTIFICATION_TYPES, [
    'feishu',
    'pushplus',
    'webhook',
    'ntfy',
    'bark',
    'gotify',
  ]);
  assert.deepEqual(NOTIFICATION_EVENTS.slice(0, 4), [
    'source_sync_failed',
    'subscription_threshold',
    'book_source_check_failed',
    'ai_gateway_error_burst',
  ]);
  assert.deepEqual(NOTIFICATION_EVENTS.slice(4), [
    'tvbox_check_failed',
    'mcp_check_failed',
    'mcp_tools_changed',
    'ai_budget_alert',
    'service_down',
    'service_recovered',
  ]);
  assert.equal(NOTIFICATION_EVENTS.length, 10);
});

test('旧订阅事件原样保留，新事件不会被自动追加', () => {
  const oldEvents = [
    'source_sync_failed',
    'subscription_threshold',
    'book_source_check_failed',
    'ai_gateway_error_burst',
  ];
  const limited = createChannel({
    name: '旧事件订阅',
    type: 'ntfy',
    topic: 'legacy-events',
    events: oldEvents,
  });
  assert.deepEqual(limited.events, oldEvents);
  const ignored = dispatchEvent({
    eventType: 'ai_budget_alert',
    eventKey: 'budget-1',
    objectName: 'AI 聚合 A',
    title: '预算告警',
    message: '已达软阈值',
    minIntervalMinutes: 0,
  });
  assert.equal(ignored.matched, 0);
  assert.equal(ignored.queued, 0);
});

test('新渠道默认订阅全部十个事件，新事件可入队并发送', async () => {
  const server = await startFakeServer((req, res) => sendJson(res, 200, {}));
  try {
    const channel = createChannel({
      name: '默认事件',
      type: 'ntfy',
      url: server.url,
      topic: 'alerts',
      allowPrivate: true,
    });
    assert.deepEqual(channel.events, NOTIFICATION_EVENTS);
    assert.equal(channel.typeLabel, 'ntfy');
    const dispatched = dispatchEvent({
      eventType: 'tvbox_check_failed',
      eventKey: 'tvbox-1',
      objectName: 'TVBox A',
      title: 'TVBox 体检失败',
      message: 'TVBox「TVBox A」体检失败',
      minIntervalMinutes: 0,
    });
    assert.equal(dispatched.matched, 1);
    assert.equal(dispatched.queued, 1);
    await waitForNotificationsIdle();
    assert.equal(server.requests.length, 1);
    assert.equal(server.requests[0].url, '/alerts');
    const row = db
      .prepare(
        'SELECT event_type, result FROM notification_deliveries ORDER BY id DESC LIMIT 1'
      )
      .get();
    assert.equal(row.event_type, 'tvbox_check_failed');
    assert.equal(row.result, 'success');
  } finally {
    await server.close();
  }
});

/* --------------------------- ntfy 校验 --------------------------- */

test('ntfy：默认服务器、优先级/tags 默认值、加密保存与掩码', () => {
  const channel = createChannel({ name: 'ntfy 默认', type: 'ntfy', topic: 'alerts_1' });
  assert.equal(channel.type, 'ntfy');
  assert.equal(channel.typeLabel, 'ntfy');
  assert.equal(channel.legacy, false);
  assert.equal(channel.sendable, true);
  assert.equal(channel.maskedTarget, 'https://ntfy.sh/****');
  assert.equal(channel.hasSecret, false);
  assert.equal(channel.allowPrivate, undefined);
  assert.deepEqual(channel.meta, { priority: 3, tags: [] });

  const stored = readStoredConfig(channel.id);
  assert.deepEqual(stored, {
    type: 'ntfy',
    url: 'https://ntfy.sh',
    topic: 'alerts_1',
    priority: 3,
    tags: [],
  });
  const raw = db
    .prepare('SELECT config_encrypted FROM notification_channels WHERE id = ?')
    .get(channel.id);
  assert.ok(!raw.config_encrypted.includes('alerts_1'));

  const serialized = JSON.stringify(channel);
  assert.ok(!serialized.includes('alerts_1'));
  assert.ok(!serialized.includes('https://ntfy.sh/alerts_1'));
  assert.ok(!('ntfyTokenRaw' in getChannel(channel.id)));
});

test('ntfy：自建服务器、token 加密、允许内网；官方 host 强制不允许', () => {
  const custom = createChannel({
    name: 'ntfy 自建',
    type: 'ntfy',
    url: 'https://ntfy.example/',
    topic: 'alerts',
    token: 'ntfy-token-123',
    priority: 2,
    tags: ['备份', '体检'],
    allowPrivate: true,
  });
  assert.equal(custom.maskedTarget, 'https://ntfy.example/****');
  assert.equal(custom.hasSecret, true);
  assert.equal(custom.allowPrivate, undefined);
  assert.deepEqual(custom.meta, { priority: 2, tags: ['备份', '体检'] });
  const serialized = JSON.stringify(custom);
  assert.ok(!serialized.includes('ntfy-token-123'));
  assert.ok(!serialized.includes('/alerts'));
  const raw = db
    .prepare('SELECT config_encrypted FROM notification_channels WHERE id = ?')
    .get(custom.id);
  assert.ok(!raw.config_encrypted.includes('ntfy-token-123'));

  const official = createChannel({
    name: '官方 ntfy',
    type: 'ntfy',
    topic: 'official',
    allowPrivate: true,
  });
  assert.equal(official.allowPrivate, undefined);
  assert.equal(readStoredConfig(official.id).url, 'https://ntfy.sh');
});

test('ntfy：topic/token/优先级/tags/服务器地址非法值被拒绝', () => {
  const cases = [
    [{ topic: '' }, /topic/],
    [{ topic: 'bad topic' }, /topic/],
    [{ topic: 'bad/topic' }, /topic/],
    [{ topic: 'x'.repeat(65) }, /topic/],
    [{ topic: 'ok', token: 'bad token' }, /Token/],
    [{ topic: 'ok', token: 'x'.repeat(513) }, /Token/],
    [{ topic: 'ok', priority: 0 }, /优先级/],
    [{ topic: 'ok', priority: 6 }, /优先级/],
    [{ topic: 'ok', priority: 2.5 }, /优先级/],
    [{ topic: 'ok', tags: Array.from({ length: 11 }, (_, index) => `t${index}`) }, /tags/],
    [{ topic: 'ok', tags: ['x'.repeat(33)] }, /tag/],
    [{ topic: 'ok', url: 'ftp://ntfy.example' }, /http\/https/],
    [{ topic: 'ok', url: 'https://u:p@ntfy.example' }, /账号密码/],
    [{ topic: 'ok', url: 'https://ntfy.example/?x=1' }, /查询参数/],
  ];
  for (const [input, pattern] of cases) {
    assert.throws(
      () => createChannel({ name: `ntfy 非法-${Math.random()}`, type: 'ntfy', ...input }),
      pattern
    );
  }
  const { errors, value } = normalizeChannelInput({ name: '空类型', type: '' });
  assert.ok(errors.includes('请选择通知渠道类型'));
  assert.equal(value, null);
});

test('ntfy：编辑留空保持、显式清除 token、优先级/tags 可更新', () => {
  const channel = createChannel({
    name: 'ntfy 编辑',
    type: 'ntfy',
    url: 'https://ntfy.example',
    topic: 'alerts',
    token: 'keep-token',
    priority: 2,
    tags: ['a'],
  });

  const kept = updateChannel(channel.id, { name: 'ntfy 改名', type: 'ntfy' });
  assert.equal(kept.hasSecret, true);
  assert.equal(kept.maskedTarget, 'https://ntfy.example/****');
  assert.equal(kept.meta.priority, 2);
  assert.deepEqual(kept.meta.tags, ['a']);
  const keptConfig = readStoredConfig(channel.id);
  assert.equal(keptConfig.topic, 'alerts');
  assert.equal(keptConfig.token, 'keep-token');

  const updated = updateChannel(channel.id, {
    name: 'ntfy 改名',
    type: 'ntfy',
    priority: 5,
    tags: 'x, y',
  });
  assert.equal(updated.meta.priority, 5);
  assert.deepEqual(updated.meta.tags, ['x', 'y']);

  const cleared = updateChannel(channel.id, {
    name: 'ntfy 改名',
    type: 'ntfy',
    clearToken: true,
  });
  assert.equal(cleared.hasSecret, false);
  assert.equal(readStoredConfig(channel.id).token, undefined);
});

/* --------------------------- Bark 校验 --------------------------- */

test('Bark：默认服务器/device key/level，掩码与加密，官方 host 阻断内网', () => {
  const channel = createChannel({ name: 'Bark 默认', type: 'bark', key: 'device-key-123' });
  assert.equal(channel.typeLabel, 'Bark');
  assert.equal(channel.maskedTarget, 'https://api.day.app/****');
  assert.equal(channel.hasSecret, true);
  assert.equal(channel.allowPrivate, undefined);
  assert.deepEqual(channel.meta, { group: '', sound: '', level: 'active' });
  const stored = readStoredConfig(channel.id);
  assert.equal(stored.url, 'https://api.day.app');
  assert.equal(stored.key, 'device-key-123');
  assert.equal(stored.level, 'active');
  const raw = db
    .prepare('SELECT config_encrypted FROM notification_channels WHERE id = ?')
    .get(channel.id);
  assert.ok(!raw.config_encrypted.includes('device-key-123'));
  assert.ok(!JSON.stringify(channel).includes('device-key-123'));

  const official = createChannel({
    name: '官方 Bark',
    type: 'bark',
    key: 'k',
    allowPrivate: true,
  });
  assert.equal(official.allowPrivate, undefined);

  const custom = createChannel({
    name: 'Bark 自建',
    type: 'bark',
    url: 'http://bark.example:8080/',
    key: 'custom-key',
    group: '家庭',
    sound: 'alarm',
    level: 'timeSensitive',
    allowPrivate: true,
  });
  assert.equal(custom.maskedTarget, 'http://bark.example:8080/****');
  assert.equal(custom.allowPrivate, undefined);
  assert.deepEqual(custom.meta, { group: '家庭', sound: 'alarm', level: 'timeSensitive' });
  assert.equal(readStoredConfig(custom.id).url, 'http://bark.example:8080');
});

test('Bark：device key/level/group/sound 非法值被拒绝，编辑留空保持与清除', () => {
  for (const [input, pattern] of [
    [{ key: '' }, /device key/],
    [{ key: 'bad key' }, /device key/],
    [{ key: 'x'.repeat(257) }, /device key/],
    [{ key: 'ok', level: 'urgent' }, /level/],
    [{ key: 'ok', group: 'x'.repeat(65) }, /group/],
    [{ key: 'ok', sound: 'x'.repeat(65) }, /sound/],
    [{ key: 'ok', url: 'ftp://api.day.app' }, /http\/https/],
  ]) {
    assert.throws(
      () => createChannel({ name: `Bark 非法-${Math.random()}`, type: 'bark', ...input }),
      pattern
    );
  }

  const channel = createChannel({
    name: 'Bark 编辑',
    type: 'bark',
    key: 'keep-key',
    group: '组',
    level: 'passive',
  });
  const kept = updateChannel(channel.id, { name: 'Bark 改名', type: 'bark' });
  assert.equal(kept.hasSecret, true);
  assert.deepEqual(kept.meta, { group: '组', sound: '', level: 'passive' });
  assert.equal(readStoredConfig(channel.id).key, 'keep-key');

  assert.throws(
    () => updateChannel(channel.id, { name: 'Bark 改名', type: 'bark', clearKey: true }),
    /device key 不能为空/
  );

  const cleared = updateChannel(channel.id, {
    name: 'Bark 改名',
    type: 'bark',
    key: 'new-key',
  });
  assert.equal(cleared.hasSecret, true);
  assert.equal(readStoredConfig(channel.id).key, 'new-key');
});

/* -------------------------- Gotify 校验 -------------------------- */

test('Gotify：服务器与 app token 必填，优先级默认 5，掩码/加密/编辑保持', () => {
  assert.throws(
    () => createChannel({ name: 'Gotify 无地址', type: 'gotify', token: 'token-123' }),
    /服务器地址不能为空/
  );
  assert.throws(
    () => createChannel({ name: 'Gotify 无 token', type: 'gotify', url: 'https://gotify.example' }),
    /app token 不能为空/
  );
  for (const [input, pattern] of [
    [{ url: 'https://gotify.example', token: 'bad token' }, /app token/],
    [{ url: 'https://gotify.example', token: 'x'.repeat(513) }, /app token/],
    [{ url: 'https://gotify.example', token: 'ok', priority: -1 }, /优先级/],
    [{ url: 'https://gotify.example', token: 'ok', priority: 11 }, /优先级/],
    [{ url: 'https://gotify.example', token: 'ok', priority: 1.5 }, /优先级/],
    [{ url: 'ftp://gotify.example', token: 'ok' }, /http\/https/],
    [{ url: 'https://u:p@gotify.example', token: 'ok' }, /账号密码/],
  ]) {
    assert.throws(
      () => createChannel({ name: `Gotify 非法-${Math.random()}`, type: 'gotify', ...input }),
      pattern
    );
  }

  const channel = createChannel({
    name: 'Gotify 默认',
    type: 'gotify',
    url: 'https://gotify.example/',
    token: 'app-token-123',
    allowPrivate: true,
  });
  assert.equal(channel.maskedTarget, 'https://gotify.example/****');
  assert.equal(channel.hasSecret, true);
  assert.equal(channel.allowPrivate, undefined);
  assert.deepEqual(channel.meta, { priority: 5 });
  assert.equal(readStoredConfig(channel.id).url, 'https://gotify.example');
  assert.ok(!JSON.stringify(channel).includes('app-token-123'));

  const kept = updateChannel(channel.id, { name: 'Gotify 改名', type: 'gotify' });
  assert.equal(kept.hasSecret, true);
  assert.equal(readStoredConfig(channel.id).token, 'app-token-123');
  const updated = updateChannel(channel.id, {
    name: 'Gotify 改名',
    type: 'gotify',
    priority: 9,
  });
  assert.equal(updated.meta.priority, 9);
});

test('类型切换不继承旧类型字段', () => {
  const ntfy = createChannel({
    name: '待切换',
    type: 'ntfy',
    url: 'https://ntfy.example',
    topic: 'alerts',
    token: 'ntfy-token',
    tags: ['a'],
    priority: 4,
  });
  assert.throws(
    () =>
      updateChannel(ntfy.id, {
        name: '待切换',
        type: 'gotify',
        url: 'https://gotify.example',
      }),
    /app token 不能为空/
  );
  const switched = updateChannel(ntfy.id, {
    name: '待切换',
    type: 'gotify',
    url: 'https://gotify.example',
    token: 'gotify-token',
  });
  assert.equal(switched.type, 'gotify');
  assert.equal(switched.hasSecret, true);
  const config = readStoredConfig(ntfy.id);
  assert.deepEqual(Object.keys(config).sort(), ['priority', 'token', 'type', 'url']);
  assert.equal(config.priority, 5);
});

/* ------------------------ 请求构造（纯函数） ------------------------ */

function buildLongEventPayload() {
  return eventPayload({
    title: '标'.repeat(150),
    message: '文'.repeat(1200),
  });
}

function assertNtfyChannelRequest(longPayload) {
  const ntfy = buildChannelRequest(
    {
      type: 'ntfy',
      config: {
        url: 'https://ntfy.example/',
        topic: 'alerts',
        token: 'ntfy-token',
        priority: 4,
        tags: ['备份', '体检'],
      },
    },
    longPayload
  );
  assert.equal(ntfy.url, 'https://ntfy.example/alerts');
  assert.equal(ntfy.parsedBody.title.length, 100);
  assert.equal(ntfy.parsedBody.message.length, 1000);
  assert.equal(ntfy.parsedBody.priority, 4);
  assert.deepEqual(ntfy.parsedBody.tags, ['备份', '体检']);
  assert.equal(ntfy.headers.Authorization, 'Bearer ntfy-token');
  assert.ok(ntfy.authHeaders.includes('Authorization'));
  assert.equal(ntfy.parsedBody.title, '标'.repeat(100));

  const ntfyDefaults = buildChannelRequest(
    { type: 'ntfy', config: { url: 'https://ntfy.sh', topic: 'alerts' } },
    eventPayload()
  );
  assert.equal(ntfyDefaults.parsedBody.priority, 3);
  assert.deepEqual(ntfyDefaults.parsedBody.tags, []);
  assert.equal(ntfyDefaults.headers.Authorization, undefined);
  assert.equal(ntfyDefaults.authHeaders.length, 0);
}

function assertBarkChannelRequest(longPayload) {
  const bark = buildChannelRequest(
    {
      type: 'bark',
      config: {
        url: 'https://api.day.app',
        key: 'bark-key',
        group: '家庭',
        sound: 'alarm',
        level: 'passive',
      },
    },
    longPayload
  );
  assert.equal(bark.url, 'https://api.day.app/bark-key');
  assert.equal(bark.parsedBody.title.length, 100);
  assert.equal(bark.parsedBody.body.length, 1000);
  assert.equal(bark.parsedBody.group, '家庭');
  assert.equal(bark.parsedBody.sound, 'alarm');
  assert.equal(bark.parsedBody.level, 'passive');
  assert.equal(bark.headers.Authorization, undefined);

  const barkDefault = buildChannelRequest(
    { type: 'bark', config: { url: 'https://api.day.app', key: 'k' } },
    eventPayload()
  );
  assert.equal(barkDefault.parsedBody.level, 'active');
  assert.equal(barkDefault.parsedBody.group, '');
  assert.equal(barkDefault.parsedBody.sound, '');
}

function assertGotifyChannelRequest(longPayload) {
  const gotify = buildChannelRequest(
    {
      type: 'gotify',
      config: { url: 'https://gotify.example/', token: 'gotify-token', priority: 7 },
    },
    longPayload
  );
  assert.equal(gotify.url, 'https://gotify.example/message?token=gotify-token');
  assert.equal(gotify.parsedBody.title.length, 100);
  assert.equal(gotify.parsedBody.message.length, 1000);
  assert.equal(gotify.parsedBody.priority, 7);
  assert.equal(gotify.headers.Authorization, undefined);
  assert.ok(!JSON.stringify(gotify.parsedBody).includes('gotify-token'));

  const gotifyDefault = buildChannelRequest(
    { type: 'gotify', config: { url: 'https://gotify.example', token: 't' } },
    eventPayload()
  );
  assert.equal(gotifyDefault.parsedBody.priority, 5);
}

test('buildChannelRequest：ntfy/Bark/Gotify 的路径、JSON 字段与鉴权位置', () => {
  const longPayload = buildLongEventPayload();
  assertNtfyChannelRequest(longPayload);
  assertBarkChannelRequest(longPayload);
  assertGotifyChannelRequest(longPayload);
});

/* ---------------------- deliverOnce 本地假服务器 ---------------------- */

async function deliverThreeChannelsToFakeServer(server) {
  const ntfy = await deliverOnce({
    channel: {
      type: 'ntfy',
      allowPrivate: true,
      config: {
        url: server.url,
        topic: 'alerts',
        token: 'ntfy-secret',
        priority: 2,
        tags: ['x'],
      },
    },
    payload: eventPayload(),
  });
  assert.equal(ntfy.ok, true);
  assert.equal(ntfy.status, 200);

  const bark = await deliverOnce({
    channel: {
      type: 'bark',
      allowPrivate: true,
      config: { url: server.url, key: 'bark-secret', level: 'active' },
    },
    payload: eventPayload(),
  });
  assert.equal(bark.ok, true);

  const gotify = await deliverOnce({
    channel: {
      type: 'gotify',
      allowPrivate: true,
      config: { url: server.url, token: 'gotify-secret', priority: 6 },
    },
    payload: eventPayload(),
  });
  assert.equal(gotify.ok, true);
  assert.equal(gotify.status, 201);
}

function assertFakeServerDeliveryRequests(server) {
  assert.equal(server.requests.length, 3);
  const [ntfyRequest, barkRequest, gotifyRequest] = server.requests;
  assert.equal(ntfyRequest.method, 'POST');
  assert.equal(ntfyRequest.url, '/alerts');
  assert.equal(ntfyRequest.headers.authorization, 'Bearer ntfy-secret');
  const ntfyBody = JSON.parse(ntfyRequest.body);
  assert.equal(ntfyBody.priority, 2);
  assert.deepEqual(ntfyBody.tags, ['x']);
  assert.ok(ntfyBody.title && ntfyBody.message);

  assert.equal(barkRequest.method, 'POST');
  assert.equal(barkRequest.url, '/bark-secret');
  assert.equal(barkRequest.headers.authorization, undefined);
  const barkBody = JSON.parse(barkRequest.body);
  assert.equal(barkBody.level, 'active');
  assert.ok('body' in barkBody);

  assert.equal(gotifyRequest.method, 'POST');
  assert.equal(gotifyRequest.url, '/message?token=gotify-secret');
  assert.equal(gotifyRequest.headers.authorization, undefined);
  assert.equal(JSON.parse(gotifyRequest.body).priority, 6);
}

test('三类渠道向 127.0.0.1 假服务器发送：方法/路径/JSON/鉴权，2xx 成功', async () => {
  const server = await startFakeServer((req, res, body, entry) => {
    if (entry.url.startsWith('/message')) return sendJson(res, 201, { id: 9 });
    if (entry.url.startsWith('/alerts')) return sendJson(res, 200, { id: 'ntfy-ok' });
    return sendJson(res, 200, { code: 200 });
  });
  try {
    await deliverThreeChannelsToFakeServer(server);
    assertFakeServerDeliveryRequests(server);
  } finally {
    await server.close();
  }
});

test('默认放行内网：三类渠道访问 127.0.0.1 均发送成功', async () => {
  const server = await startFakeServer((req, res) => sendJson(res, 200, {}));
  try {
    const cases = [
      { type: 'ntfy', config: { url: server.url, topic: 'alerts' } },
      { type: 'bark', config: { url: server.url, key: 'bark-key' } },
      { type: 'gotify', config: { url: server.url, token: 'gotify-token' } },
    ];
    for (const item of cases) {
      const result = await deliverOnce({ channel: item, payload: eventPayload() });
      assert.equal(result.ok, true, item.type);
    }
    assert.equal(server.requests.length, 3);
  } finally {
    await server.close();
  }
});

test('官方 ntfy.sh / api.day.app 即使 allowPrivate=true 仍阻断内网解析', async () => {
  captureFetch(async () => {
    throw new Error('不应发起请求');
  });
  const ntfy = await deliverOnce({
    channel: {
      type: 'ntfy',
      allowPrivate: true,
      config: { url: 'https://ntfy.sh', topic: 'alerts', token: 't' },
    },
    payload: eventPayload(),
  });
  assert.equal(ntfy.ok, false);
  assert.equal(ntfy.kind, 'blocked_private');

  const bark = await deliverOnce({
    channel: {
      type: 'bark',
      allowPrivate: true,
      config: { url: 'https://api.day.app', key: 'k' },
    },
    payload: eventPayload(),
  });
  assert.equal(bark.ok, false);
  assert.equal(bark.kind, 'blocked_private');
  assert.equal(fetchCalls.length, 0);
});

test('逐跳官方域名：自建 ntfy 302 到解析到内网的 ntfy.sh 仍阻断', async () => {
  captureFetch(async () =>
    new Response('', {
      status: 302,
      headers: { location: 'https://ntfy.sh/alerts' },
    })
  );
  const result = await deliverOnce({
    channel: {
      type: 'ntfy',
      config: { url: 'https://notify.example', topic: 'alerts', token: 'secret-token' },
    },
    payload: eventPayload(),
  });
  assert.equal(result.ok, false);
  assert.equal(result.kind, 'blocked_private');
  assert.equal(fetchCalls.length, 1);
});

test('逐跳官方域名：自建 Bark 302 到解析到内网的 api.day.app 仍阻断', async () => {
  captureFetch(async () =>
    new Response('', {
      status: 302,
      headers: { location: 'https://api.day.app/device-key' },
    })
  );
  const result = await deliverOnce({
    channel: {
      type: 'bark',
      config: { url: 'https://bark.example', key: 'device-key' },
    },
    payload: eventPayload(),
  });
  assert.equal(result.ok, false);
  assert.equal(result.kind, 'blocked_private');
  assert.equal(fetchCalls.length, 1);
});

test('官方域名尾点写法仍被识别并阻断内网解析', async () => {
  captureFetch(async () => {
    throw new Error('不应发起请求');
  });
  for (const url of ['https://ntfy.sh./alerts', 'https://NTFY.SH/alerts', 'https://api.day.app./k']) {
    const result = await deliverOnce({
      channel: {
        type: url.includes('day.app') ? 'bark' : 'ntfy',
        config: url.includes('day.app')
          ? { url, key: 'device-key' }
          : { url, topic: 'alerts' },
      },
      payload: eventPayload(),
    });
    assert.equal(result.ok, false, url);
    assert.equal(result.kind, 'blocked_private', url);
  }
  assert.equal(fetchCalls.length, 0);
});

test('Webhook 指向官方 ntfy.sh 且解析到内网也被阻断', async () => {
  captureFetch(async () => {
    throw new Error('不应发起请求');
  });
  const result = await deliverOnce({
    channel: {
      type: 'webhook',
      config: { url: 'https://ntfy.sh/alerts', headerName: 'X-Token', headerValue: 'secret' },
    },
    payload: eventPayload(),
  });
  assert.equal(result.ok, false);
  assert.equal(result.kind, 'blocked_private');
  assert.equal(fetchCalls.length, 0);
});

test('Webhook 从官方域名 302 到内网地址仍被阻断（官方链路不放宽）', async () => {
  const originalLookup = dns.lookup;
  // 首跳 ntfy.sh 解析公网（允许建立第一跳），下一跳 Location 指向内网。
  dns.lookup = async (host) =>
    host === 'ntfy.sh'
      ? [{ address: '93.184.216.34', family: 4 }]
      : [{ address: '127.0.0.1', family: 4 }];
  try {
    captureFetch(async () =>
      new Response('', { status: 302, headers: { location: 'http://127.0.0.1:9/hook' } })
    );
    const result = await deliverOnce({
      channel: { type: 'webhook', config: { url: 'https://ntfy.sh/hook' } },
      payload: eventPayload(),
    });
    assert.equal(result.ok, false);
    assert.equal(result.kind, 'blocked_private');
    assert.equal(fetchCalls.length, 1, '内网跳不应被请求');
  } finally {
    dns.lookup = originalLookup;
    resetFetch();
  }
});

test('新渠道跨源重定向阻断，同源重定向允许且保留鉴权头', async () => {
  captureFetch(
    async () =>
      new Response('', {
        status: 302,
        headers: { location: 'https://other.example/hook' },
      })
  );
  const blocked = await deliverOnce({
    channel: {
      type: 'ntfy',
      allowPrivate: false,
      config: { url: 'https://notify.example', topic: 'alerts', token: 'secret-token' },
    },
    payload: eventPayload(),
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.kind, 'redirects');
  assert.equal(blocked.message, '跨源重定向已阻止');
  assert.equal(fetchCalls.length, 1);

  resetFetch();
  const server = await startFakeServer((req, res, body, entry) => {
    if (entry.url === '/alerts') {
      res.writeHead(302, { location: '/moved' });
      res.end();
      return;
    }
    sendJson(res, 200, {});
  });
  try {
    const followed = await deliverOnce({
      channel: {
        type: 'ntfy',
        allowPrivate: true,
        config: { url: server.url, topic: 'alerts', token: 'secret-token' },
      },
      payload: eventPayload(),
    });
    assert.equal(followed.ok, true);
    assert.equal(server.requests.length, 2);
    assert.equal(server.requests[1].url, '/moved');
    assert.equal(server.requests[1].headers.authorization, 'Bearer secret-token');
  } finally {
    await server.close();
  }
});

test('非 Webhook 渠道重定向到 127.0.0.1 仍因跨源直接失败', async () => {
  captureFetch(
    async () =>
      new Response('', {
        status: 307,
        headers: { location: 'http://127.0.0.1:9/internal' },
      })
  );
  const result = await deliverOnce({
    channel: {
      type: 'gotify',
      config: { url: 'https://gotify.example', token: 'gotify-token' },
    },
    payload: eventPayload(),
  });
  assert.equal(result.ok, false);
  assert.equal(result.kind, 'redirects');
  assert.equal(result.message, '跨源重定向已阻止');
  assert.equal(fetchCalls.length, 1);
});

test('新渠道复用 64KB 响应上限与超时配置', async () => {
  const large = await startFakeServer((req, res) => {
    res.writeHead(200, { 'content-length': String(70 * 1024) });
    res.end('x');
  });
  try {
    const result = await deliverOnce({
      channel: {
        type: 'bark',
        allowPrivate: true,
        config: { url: large.url, key: 'bark-key' },
      },
      payload: eventPayload(),
    });
    assert.equal(result.ok, false);
    assert.equal(result.kind, 'too_large');
  } finally {
    await large.close();
  }

  const slow = await startFakeServer(async (req, res) => {
    await new Promise((resolve) => setTimeout(resolve, 300));
    if (!res.writableEnded) sendJson(res, 200, {});
  });
  setNotificationTimingForTest({ timeoutMs: 60 });
  try {
    const result = await deliverOnce({
      channel: {
        type: 'gotify',
        allowPrivate: true,
        config: { url: slow.url, token: 'gotify-token' },
      },
      payload: eventPayload(),
    });
    assert.equal(result.ok, false);
    assert.equal(result.kind, 'timeout');
  } finally {
    await slow.close();
  }
});

/* -------------------- 既有飞书 / PushPlus / Webhook -------------------- */

function assertLegacyChannelMasks() {
  const feishu = createChannel({
    name: '飞书旧渠道',
    type: 'feishu',
    url: 'https://open.feishu.cn/open-apis/bot/v2/hook/feishu-token',
    allowPrivate: true,
  });
  assert.equal(feishu.typeLabel, '飞书群机器人');
  assert.equal(feishu.maskedTarget, 'https://open.feishu.cn/****');
  assert.equal(feishu.allowPrivate, undefined);
  assert.equal(feishu.hasSecret, true);
  assert.ok(!JSON.stringify(feishu).includes('feishu-token'));

  const pushplus = createChannel({
    name: 'PushPlus 旧渠道',
    type: 'pushplus',
    token: 'pushplus-token-1234',
    allowPrivate: true,
  });
  assert.equal(pushplus.typeLabel, 'PushPlus');
  assert.equal(pushplus.maskedTarget, 'https://www.pushplus.plus/****');
  assert.equal(pushplus.allowPrivate, undefined);
  assert.ok(!JSON.stringify(pushplus).includes('pushplus-token-1234'));

  const webhook = createChannel({
    name: 'Webhook 旧渠道',
    type: 'webhook',
    url: 'https://example.com/hook',
    headerName: 'X-Auth',
    headerValue: 'header-secret',
    allowPrivate: true,
  });
  assert.equal(webhook.typeLabel, 'Webhook');
  assert.equal(webhook.maskedTarget, 'https://example.com/****');
  assert.equal(webhook.allowPrivate, undefined);
  assert.equal(webhook.hasSecret, true);
  assert.ok(!JSON.stringify(webhook).includes('header-secret'));
}

function assertLegacyChannelRequests() {
  const feishuRequest = buildChannelRequest(
    { type: 'feishu', config: { url: 'https://open.feishu.cn/open-apis/bot/v2/hook/t' } },
    eventPayload()
  );
  assert.equal(feishuRequest.parsedBody.msg_type, 'text');
  assert.ok(feishuRequest.headers['user-agent'].startsWith('Sub-Deck-Notify/'));

  const pushplusRequest = buildChannelRequest(
    { type: 'pushplus', config: { token: 'pushplus-token-1234' } },
    eventPayload()
  );
  assert.equal(pushplusRequest.url, 'https://www.pushplus.plus/send');
  assert.equal(pushplusRequest.parsedBody.token, 'pushplus-token-1234');

  const webhookRequest = buildChannelRequest(
    {
      type: 'webhook',
      config: {
        url: 'https://example.com/hook',
        headerName: 'X-Auth',
        headerValue: 'header-secret',
      },
    },
    eventPayload()
  );
  assert.equal(webhookRequest.url, 'https://example.com/hook');
  assert.equal(webhookRequest.headers['X-Auth'], 'header-secret');
  assert.equal(webhookRequest.parsedBody.event, 'source_sync_failed');
  assert.equal(webhookRequest.parsedBody.object, '资源 A');
}

test('既有三渠道行为不变：类型、掩码、允许内网与请求构造', () => {
  assertLegacyChannelMasks();
  assertLegacyChannelRequests();
});

/* ------------------------------ 审计 ------------------------------ */

function assertCreateAuditEntries() {
  const ntfy = createChannel({
    name: '审计 ntfy',
    type: 'ntfy',
    topic: 'audit-topic',
    token: 'AUDIT_NTFY_SECRET',
  });
  const bark = createChannel({
    name: '审计 Bark',
    type: 'bark',
    key: 'AUDIT_BARK_SECRET',
  });
  const gotify = createChannel({
    name: '审计 Gotify',
    type: 'gotify',
    url: 'https://gotify.example',
    token: 'AUDIT_GOTIFY_SECRET',
  });

  const cases = [
    [ntfy, 'ntfyToken', 'ntfy Token', 'AUDIT_NTFY_SECRET'],
    [bark, 'barkKey', 'Bark device key', 'AUDIT_BARK_SECRET'],
    [gotify, 'gotifyToken', 'Gotify app token', 'AUDIT_GOTIFY_SECRET'],
  ];
  for (const [channel, field, label, secret] of cases) {
    const state = channelAuditState(channel.id);
    const detail = notificationCreateAudit(state);
    assert.equal(detail.snapshot, true);
    const entry = detail.changes.find((item) => item.field === field);
    assert.ok(entry, field);
    assert.equal(entry.type, 'secret');
    assert.equal(entry.change, 'set');
    assert.equal(entry.label, label);
    assert.ok(!JSON.stringify(detail).includes(secret), secret);
    assert.ok(!JSON.stringify(detail).includes('audit-topic'));
    assert.equal(getChannel(channel.id).maskedTarget.includes('****'), true);
  }
  return ntfy;
}

function assertUpdateClearAndLegacyAudit(ntfy) {
  // updated
  const beforeUpdate = channelAuditState(ntfy.id);
  updateChannel(ntfy.id, {
    name: '审计 ntfy',
    type: 'ntfy',
    token: 'AUDIT_NTFY_SECRET_2',
  });
  const updated = notificationUpdateAudit(beforeUpdate, channelAuditState(ntfy.id));
  const updateEntry = updated.changes.find((item) => item.field === 'ntfyToken');
  assert.equal(updateEntry.change, 'updated');
  assert.ok(!JSON.stringify(updated).includes('AUDIT_NTFY_SECRET'));

  // cleared
  const beforeClear = channelAuditState(ntfy.id);
  updateChannel(ntfy.id, { name: '审计 ntfy', type: 'ntfy', clearToken: true });
  const cleared = notificationUpdateAudit(beforeClear, channelAuditState(ntfy.id));
  const clearEntry = cleared.changes.find((item) => item.field === 'ntfyToken');
  assert.equal(clearEntry.change, 'cleared');
  assert.ok(!JSON.stringify(cleared).includes('AUDIT_NTFY_SECRET_2'));

  // 既有 PushPlus 标签保持不变
  const pushplus = createChannel({
    name: '审计 PushPlus',
    type: 'pushplus',
    token: 'pushplus-token-1234',
  });
  const pushplusDetail = notificationCreateAudit(channelAuditState(pushplus.id));
  const pushplusEntry = pushplusDetail.changes.find((item) => item.field === 'token');
  assert.equal(pushplusEntry.label, 'PushPlus Token');
  assert.equal(pushplusEntry.change, 'set');
  assert.ok(!JSON.stringify(pushplusDetail).includes('pushplus-token-1234'));
}

test('审计：ntfy/Bark/Gotify secret 只记 set/updated/cleared，不落原文', () => {
  const ntfy = assertCreateAuditEntries();
  assertUpdateClearAndLegacyAudit(ntfy);
});

test('渠道公开列表不包含审计原始字段与完整目标地址', () => {
  createChannel({
    name: '列表 ntfy',
    type: 'ntfy',
    url: 'https://ntfy.example',
    topic: 'list-topic',
    token: 'list-token',
  });
  createChannel({
    name: '列表 Bark',
    type: 'bark',
    url: 'https://bark.example',
    key: 'list-key',
  });
  createChannel({
    name: '列表 Gotify',
    type: 'gotify',
    url: 'https://gotify.example',
    token: 'list-gotify-token',
  });
  const serialized = JSON.stringify(listChannels());
  for (const secret of [
    'list-topic',
    'list-token',
    'list-key',
    'list-gotify-token',
    'ntfyTokenRaw',
    'barkKeyRaw',
    'gotifyTokenRaw',
    '/message?token=',
  ]) {
    assert.ok(!serialized.includes(secret), secret);
  }
});
