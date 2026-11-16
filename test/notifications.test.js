import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-notify-test-'));
process.env.DATA_DIR = dataDir;

const { db, setSetting } = await import('../src/db.js');
const { encryptSecret } = await import('../src/crypto.js');
const {
  buildChannelRequest,
  clearNotificationEventState,
  createChannel,
  deleteChannel,
  deliverOnce,
  dispatchEvent,
  getChannel,
  listChannels,
  listDeliveries,
  normalizeChannelInput,
  resetNotificationTimingForTest,
  setChannelEnabled,
  setNotificationTimingForTest,
  TEST_NOTIFICATION_PAYLOAD,
  testDraftChannel,
  testSavedChannel,
  updateChannel,
  waitForNotificationsIdle,
} = await import('../src/notifications.js');

const FEISHU_URL = 'https://open.feishu.cn/open-apis/bot/v2/hook/feishu-test-token-0001';
const PUSHPLUS_TOKEN = 'pushplus-test-token-1234';
const originalFetch = globalThis.fetch;
const originalDnsLookup = dns.lookup;
let fetchCalls = [];

function jsonResponse(status = 200, body = { ok: true }, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function textResponse(status, body, headers = {}) {
  return new Response(body, { status, headers });
}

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

function payload(overrides = {}) {
  return {
    eventType: 'source_sync_failed',
    eventKey: 'resource-a',
    objectName: '资源 A',
    title: '来源同步失败：资源 A',
    message: '资源「资源 A」自动同步失败。',
    ...overrides,
  };
}

function makeFeishu(overrides = {}) {
  return createChannel({
    name: '飞书通知',
    type: 'feishu',
    events: ['source_sync_failed', 'subscription_threshold'],
    enabled: true,
    url: FEISHU_URL,
    ...overrides,
  });
}

function makePushplus(overrides = {}) {
  return createChannel({
    name: '微信通知',
    type: 'pushplus',
    events: ['source_sync_failed', 'subscription_threshold'],
    enabled: true,
    token: PUSHPLUS_TOKEN,
    ...overrides,
  });
}

function makeWebhook(overrides = {}) {
  return createChannel({
    name: 'Webhook 通知',
    type: 'webhook',
    events: ['source_sync_failed', 'subscription_threshold'],
    enabled: true,
    allowPrivate: true,
    url: 'http://127.0.0.1:8080/hook',
    ...overrides,
  });
}

function seedLegacy(type, { name = `旧渠道-${type}`, enabled = 1, config = '' } = {}) {
  const now = new Date().toISOString();
  const info = db
    .prepare(
      `INSERT INTO notification_channels
        (name, type, enabled, events, allow_private, config_encrypted, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      name,
      type,
      enabled,
      JSON.stringify(['source_sync_failed', 'subscription_threshold']),
      1,
      config,
      now,
      now
    );
  return Number(info.lastInsertRowid);
}

test.before(() => {
  // 单元测试不依赖外网 DNS；assertSafeUrl 对域名会做解析校验。
  dns.lookup = async () => [{ address: '93.184.216.34', family: 4 }];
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

/* ------------------------------ 加密与掩码 ------------------------------ */

test('飞书渠道：配置加密保存，公开结构只有固定掩码', () => {
  const channel = makeFeishu();
  const raw = db
    .prepare('SELECT config_encrypted FROM notification_channels WHERE id = ?')
    .get(channel.id);
  assert.ok(raw.config_encrypted);
  assert.ok(!raw.config_encrypted.includes(FEISHU_URL));
  assert.ok(!raw.config_encrypted.includes('feishu-test-token-0001'));

  assert.equal(channel.type, 'feishu');
  assert.equal(channel.typeLabel, '飞书群机器人');
  assert.equal(channel.maskedTarget, 'https://open.feishu.cn/****');
  assert.equal(channel.hasSecret, true);
  assert.equal(channel.configAvailable, true);
  assert.equal(channel.allowPrivate, false);
  assert.equal(channel.legacy, false);
  assert.equal(channel.sendable, true);

  const serialized = JSON.stringify(channel);
  assert.ok(!serialized.includes('feishu-test-token-0001'));
  assert.ok(!serialized.includes('/open-apis/bot/v2/hook/'));
});

test('PushPlus 渠道：只保存 token，掩码固定且不泄露 token', () => {
  const channel = makePushplus();
  const raw = db
    .prepare('SELECT config_encrypted FROM notification_channels WHERE id = ?')
    .get(channel.id);
  assert.ok(!raw.config_encrypted.includes(PUSHPLUS_TOKEN));

  assert.equal(channel.type, 'pushplus');
  assert.equal(channel.typeLabel, 'PushPlus');
  assert.equal(channel.maskedTarget, 'https://www.pushplus.plus/****');
  assert.equal(channel.hasSecret, true);
  assert.equal(channel.allowPrivate, false);
  const serialized = JSON.stringify(channel);
  assert.ok(!serialized.includes(PUSHPLUS_TOKEN));
});

test('三种渠道请求构造：固定端点、正文格式与 Webhook 兼容', () => {
  const eventPayload = payload({
    eventType: 'subscription_threshold',
    objectName: '订阅 A',
    title: '订阅需关注：订阅 A',
    message: '流量已用 80%。',
  });

  const feishu = buildChannelRequest(
    { type: 'feishu', config: { url: FEISHU_URL } },
    eventPayload
  );
  assert.equal(feishu.url, FEISHU_URL);
  assert.equal(feishu.parsedBody.msg_type, 'text');
  assert.equal(
    feishu.parsedBody.content.text,
    '订阅控制台（Sub-Deck）\n订阅需关注：订阅 A\n流量已用 80%。'
  );
  assert.equal(feishu.headers['user-agent'], 'Sub-Deck-Notify/1.22.0');
  assert.equal(feishu.headers.authorization, undefined);

  const pushplus = buildChannelRequest(
    { type: 'pushplus', config: { token: PUSHPLUS_TOKEN } },
    {
      ...eventPayload,
      title: '标'.repeat(150),
      message: '正'.repeat(1200),
    }
  );
  assert.equal(pushplus.url, 'https://www.pushplus.plus/send');
  assert.equal(pushplus.parsedBody.token, PUSHPLUS_TOKEN);
  assert.equal(pushplus.parsedBody.template, 'txt');
  assert.equal(pushplus.parsedBody.title.length, 100);
  assert.equal(pushplus.parsedBody.content.length, 1000);
  assert.equal(pushplus.parsedBody.content.startsWith('正'.repeat(1000)), true);
  assert.ok(!('url' in pushplus.parsedBody));

  const webhook = buildChannelRequest(
    {
      type: 'webhook',
      config: {
        url: 'https://example.com/hook?token=secret',
        headerName: 'X-Auth',
        headerValue: 'header-secret',
      },
    },
    eventPayload
  );
  assert.equal(webhook.url, 'https://example.com/hook?token=secret');
  assert.equal(webhook.headers['X-Auth'], 'header-secret');
  assert.equal(webhook.parsedBody.event, 'subscription_threshold');
  assert.equal(webhook.parsedBody.object, '订阅 A');
  assert.equal(webhook.parsedBody.message, '流量已用 80%。');
});

/* -------------------------------- 校验 -------------------------------- */

test('类型收敛：旧类型与未知类型被拒绝，Webhook 规则保持', () => {
  assert.throws(
    () => createChannel({ name: '旧渠道', type: 'serverchan', url: 'https://example.com' }),
    /该通知渠道类型已下线/
  );
  assert.throws(
    () => createChannel({ name: '未知渠道', type: 'teams', url: 'https://example.com' }),
    /该通知渠道类型已下线/
  );
  assert.throws(
    () => createChannel({ name: 'x', type: 'webhook', url: 'ftp://example.com' }),
    /只支持 http\/https/
  );
  assert.throws(
    () => createChannel({ name: 'x', type: 'webhook', url: 'https://u:p@example.com' }),
    /账号密码/
  );
  assert.throws(
    () => createChannel({ name: '', type: 'webhook', url: 'https://example.com' }),
    /渠道名称不能为空/
  );

  makeWebhook({ name: '重名渠道' });
  assert.throws(
    () => createChannel({ name: '重名渠道', type: 'webhook', url: 'https://example.com' }),
    /渠道名称已存在/
  );

  const created = createChannel({
    name: '只订阅阈值',
    type: 'webhook',
    url: 'https://example.com/hook',
    events: ['subscription_threshold', 'unknown-event'],
  });
  assert.deepEqual(created.events, ['subscription_threshold']);
});

test('飞书 URL：只接受官方 hook 地址，拒绝 http/query/端口/账号密码', () => {
  const badUrls = [
    '',
    'http://open.feishu.cn/open-apis/bot/v2/hook/token',
    'https://open.feishu.cn.evil.example/open-apis/bot/v2/hook/token',
    'https://evil.example/open-apis/bot/v2/hook/token',
    'https://open.feishu.cn/open-apis/bot/v2/hook/',
    'https://open.feishu.cn/open-apis/bot/v2/hook/token/extra',
    'https://open.feishu.cn/open-apis/bot/v2/hook/token?x=1',
    'https://open.feishu.cn:8443/open-apis/bot/v2/hook/token',
    'https://user:pass@open.feishu.cn/open-apis/bot/v2/hook/token',
    'https://open.feishu.cn/other/token',
  ];
  for (const url of badUrls) {
    assert.throws(
      () => createChannel({ name: `飞书-${url.slice(0, 12) || 'empty'}`, type: 'feishu', url }),
      /飞书/,
      url
    );
  }

  const channel = makeFeishu({ name: '官方飞书', type: 'feishu', allowPrivate: true });
  assert.equal(channel.maskedTarget, 'https://open.feishu.cn/****');
  assert.equal(channel.allowPrivate, false);
});

test('PushPlus token：8–256 字符、不可含空白；固定端点不可配置', () => {
  for (const token of ['short', 'abc defgh', 'x'.repeat(257)]) {
    assert.throws(
      () => createChannel({ name: `微信-${token.slice(0, 6)}`, type: 'pushplus', token }),
      /PushPlus Token/
    );
  }
  const channel = makePushplus({ name: '微信正常' });
  assert.equal(channel.type, 'pushplus');
  assert.equal(channel.maskedTarget, 'https://www.pushplus.plus/****');
  const raw = db
    .prepare('SELECT config_encrypted FROM notification_channels WHERE id = ?')
    .get(channel.id);
  assert.ok(!raw.config_encrypted.includes(PUSHPLUS_TOKEN));

  // 额外传入的 url 不会被保存，也不能改变请求端点。
  const request = buildChannelRequest(
    { type: 'pushplus', config: { token: PUSHPLUS_TOKEN, url: 'https://evil.example' } },
    payload()
  );
  assert.equal(request.url, 'https://www.pushplus.plus/send');
});

test('编辑渠道：敏感字段留空保持、显式清除、切换类型重新填写', () => {
  const feishu = makeFeishu();
  const kept = updateChannel(feishu.id, { name: '飞书改名', type: 'feishu' });
  assert.equal(kept.name, '飞书改名');
  assert.equal(kept.hasSecret, true);
  assert.equal(kept.maskedTarget, 'https://open.feishu.cn/****');
  assert.throws(
    () => updateChannel(feishu.id, { type: 'feishu', clearUrl: true }),
    /飞书 Webhook 地址不能为空/
  );

  const pushplus = makePushplus();
  const pushKept = updateChannel(pushplus.id, { name: '微信改名', type: 'pushplus' });
  assert.equal(pushKept.hasSecret, true);
  assert.throws(
    () => updateChannel(pushplus.id, { type: 'pushplus', clearToken: true }),
    /PushPlus Token 不能为空/
  );

  const webhook = makeWebhook({
    name: '鉴权 Webhook',
    type: 'webhook',
    url: 'https://example.com/hook',
    headerName: 'X-Auth',
    headerValue: 'header-secret',
  });
  assert.equal(webhook.hasSecret, true);
  const cleared = updateChannel(webhook.id, {
    name: '鉴权 Webhook',
    type: 'webhook',
    clearHeaderValue: true,
  });
  assert.equal(cleared.hasSecret, false);

  const switched = updateChannel(feishu.id, {
    name: '飞书改名',
    type: 'pushplus',
    token: PUSHPLUS_TOKEN,
  });
  assert.equal(switched.type, 'pushplus');
  assert.equal(switched.maskedTarget, 'https://www.pushplus.plus/****');
});

/* ---------------------------- 旧类型降级 ---------------------------- */

test('旧类型列表降级：统一字段、不可发送、不写发送记录、不发起请求', async () => {
  const validConfig = encryptSecret(JSON.stringify({ url: 'https://ntfy.sh', topic: 't' }));
  const ntfyId = seedLegacy('serverchan', { name: '旧 serverchan', config: validConfig });
  const barkId = seedLegacy('pushdeer', { name: '旧 pushdeer', config: 'not-decryptable' });
  const emptyId = seedLegacy('oldtype', { name: '空配置旧类型', config: '' });

  const channels = listChannels();
  assert.equal(channels.length, 3);
  for (const channel of channels) {
    assert.equal(channel.legacy, true);
    assert.equal(channel.sendable, false);
    assert.equal(channel.enabled, false);
    assert.equal(channel.typeLabel, '旧类型（已下线）');
    assert.equal(channel.hasSecret, false);
    assert.equal(channel.allowPrivate, false);
  }
  const ntfy = channels.find((item) => item.id === ntfyId);
  assert.equal(ntfy.configAvailable, true);
  assert.equal(ntfy.maskedTarget, 'https://ntfy.sh/****');
  const bark = channels.find((item) => item.id === barkId);
  assert.equal(bark.configAvailable, false);
  assert.equal(bark.maskedTarget, '');
  assert.equal(channels.find((item) => item.id === emptyId).maskedTarget, '');
  assert.equal(getChannel(ntfyId).legacy, true);

  captureFetch(async () => jsonResponse());
  const dispatched = dispatchEvent(payload());
  assert.equal(dispatched.matched, 0);
  assert.equal(dispatched.queued, 0);
  await waitForNotificationsIdle();
  assert.equal(fetchCalls.length, 0);
  assert.equal(listDeliveries().items.length, 0);

  assert.throws(
    () => setChannelEnabled(ntfyId, true),
    /旧类型渠道不可启用/
  );
  await assert.rejects(testSavedChannel(ntfyId), /该通知渠道类型已下线/);
  await assert.rejects(
    testDraftChannel({ name: '旧渠道', type: '' }),
    /请选择通知渠道类型/
  );

  const request = buildChannelRequest(
    { type: 'serverchan', config: { url: 'https://ntfy.sh' } },
    payload()
  );
  assert.equal(request.url, '');
  const single = await deliverOnce({
    channel: { type: 'serverchan', config: { url: 'https://ntfy.sh' } },
    payload: payload(),
  });
  assert.equal(single.ok, false);
  assert.equal(single.kind, 'invalid_url');
  assert.equal(fetchCalls.length, 0);
});

test('旧类型可编辑转换为新类型：保存后默认停用，配置只含新字段', () => {
  const id = seedLegacy('serverchan', {
    name: '待转换',
    config: encryptSecret(JSON.stringify({ url: 'https://ntfy.sh', topic: 't' })),
  });
  const converted = updateChannel(id, {
    name: '待转换',
    type: 'feishu',
    enabled: true,
    events: ['source_sync_failed'],
    url: FEISHU_URL,
  });
  assert.equal(converted.legacy, false);
  assert.equal(converted.type, 'feishu');
  assert.equal(converted.enabled, false);
  assert.equal(converted.sendable, true);
  assert.equal(converted.maskedTarget, 'https://open.feishu.cn/****');
  assert.deepEqual(converted.events, ['source_sync_failed']);

  const raw = db
    .prepare('SELECT config_encrypted FROM notification_channels WHERE id = ?')
    .get(id);
  assert.ok(!raw.config_encrypted.includes('ntfy.sh'));
  assert.ok(!raw.config_encrypted.includes('feishu-test-token-0001'));

  // 转换后可以正常启用。
  const enabled = setChannelEnabled(id, true);
  assert.equal(enabled.enabled, true);
});

test('旧类型未选新类型或未填凭据时拒绝保存', () => {
  const id = seedLegacy('pushdeer', { config: 'bad-config' });
  assert.throws(() => updateChannel(id, { name: '待转换' }), /请选择新的渠道类型/);
  const { errors } = normalizeChannelInput(
    { name: '待转换', type: 'feishu' },
    {
      type: 'pushdeer',
      name: '待转换',
      enabled: true,
      events: [],
      allowPrivate: false,
      config: null,
    }
  );
  assert.ok(errors.includes('飞书 Webhook 地址不能为空'));
});

/* ---------------------------- 飞书发送 ---------------------------- */

test('飞书成功判定：code=0 与 StatusCode=0，POST JSON 且正文含订阅控制台（Sub-Deck）', async () => {
  const channel = { type: 'feishu', allowPrivate: false, config: { url: FEISHU_URL } };

  captureFetch(async () => jsonResponse(200, { code: 0, msg: 'success' }));
  const first = await deliverOnce({ channel, payload: payload() });
  assert.equal(first.ok, true);
  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0].url, FEISHU_URL);
  assert.equal(fetchCalls[0].options.method, 'POST');
  const sent = JSON.parse(fetchCalls[0].options.body);
  assert.equal(sent.msg_type, 'text');
  assert.ok(sent.content.text.startsWith('订阅控制台（Sub-Deck）\n'));

  resetFetch();
  captureFetch(async () => jsonResponse(200, { StatusCode: 0, StatusMessage: 'success' }));
  const legacyField = await deliverOnce({ channel, payload: payload() });
  assert.equal(legacyField.ok, true);

  resetFetch();
  captureFetch(async () => jsonResponse(200, { code: 1 }));
  const business = await deliverOnce({ channel, payload: payload() });
  assert.equal(business.ok, false);
  assert.equal(business.message, '飞书返回错误 1');

  resetFetch();
  captureFetch(async () => textResponse(200, 'not-json'));
  const invalid = await deliverOnce({ channel, payload: payload() });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.kind, 'invalid_response');
  assert.equal(invalid.message, '响应格式错误');

  resetFetch();
  captureFetch(async () => jsonResponse(200, {}));
  const missingCode = await deliverOnce({ channel, payload: payload() });
  assert.equal(missingCode.ok, false);
  assert.equal(missingCode.kind, 'invalid_response');
});

test('飞书固定错误码：中文提示且只尝试 1 次', async () => {
  makeFeishu({ name: '飞书错误码' });
  setNotificationTimingForTest({ retryDelaysMs: [0, 0] });
  const cases = [
    [9499, '飞书请求体格式错误，请检查配置。'],
    [19021, '飞书签名校验失败：本版本暂不支持签名校验，请改用『自定义关键词』并填写 Sub-Deck。'],
    [19022, '飞书 IP 白名单拦截：请把服务器出口 IP 加入白名单或关闭 IP 白名单。'],
    [19024, '飞书关键词不匹配：请把机器人关键词设为 Sub-Deck。'],
    [11232, '飞书限流（100 次/分钟、5 次/秒），请稍后重试。'],
  ];
  for (const [code, message] of cases) {
    resetFetch();
    db.exec('DELETE FROM notification_deliveries');
    db.exec('DELETE FROM notification_event_state');
    captureFetch(async () => jsonResponse(200, { code }));
    const result = dispatchEvent(
      payload({ objectName: `飞书错误 ${code}`, eventKey: `feishu-${code}` })
    );
    assert.equal(result.queued, 1);
    await waitForNotificationsIdle();
    const delivery = listDeliveries().items[0];
    assert.equal(delivery.result, 'failed');
    assert.equal(delivery.attempts, 1);
    assert.equal(delivery.reason, message);
    assert.equal(fetchCalls.length, 1);
  }
});

test('飞书 HTTP 5xx 重试 2 次（共 3 次），跨源重定向不跟随', async () => {
  makeFeishu({ name: '飞书 5xx' });
  setNotificationTimingForTest({ retryDelaysMs: [0, 0] });
  captureFetch(async () => jsonResponse(503, { code: 1 }));
  assert.equal(dispatchEvent(payload()).queued, 1);
  await waitForNotificationsIdle();
  let delivery = listDeliveries().items[0];
  assert.equal(delivery.result, 'failed');
  assert.equal(delivery.attempts, 3);
  assert.equal(delivery.reason, 'HTTP 503');
  assert.equal(fetchCalls.length, 3);

  resetFetch();
  captureFetch(async () =>
    textResponse(302, '', { location: 'https://example.com/open-apis/bot/v2/hook/stolen' })
  );
  const redirected = await deliverOnce({
    channel: { type: 'feishu', allowPrivate: false, config: { url: FEISHU_URL } },
    payload: payload(),
  });
  assert.equal(redirected.ok, false);
  assert.equal(redirected.kind, 'redirects');
  assert.equal(redirected.message, '跨源重定向已阻止');
  assert.equal(fetchCalls.length, 1);
});

/* ---------------------------- PushPlus 发送 ---------------------------- */

test('PushPlus 成功与警告：code=200 成功，测试文案为已提交', async () => {
  const channel = makePushplus({ name: '微信成功' });
  captureFetch(async () => jsonResponse(200, { code: 200, msg: 'ok' }));
  const result = await testSavedChannel(channel.id);
  assert.equal(result.ok, true);
  assert.equal(result.message, '测试通知已提交至 PushPlus，请在微信中确认');
  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0].url, 'https://www.pushplus.plus/send');
  const body = JSON.parse(fetchCalls[0].options.body);
  assert.equal(body.token, PUSHPLUS_TOKEN);
  assert.equal(body.template, 'txt');
  assert.ok(body.title.length <= 100);
  assert.ok(body.content.length <= 1000);
  assert.ok(!fetchCalls[0].url.includes(PUSHPLUS_TOKEN));
});

test('PushPlus 固定错误码：中文提示且只尝试 1 次', async () => {
  makePushplus({ name: '微信错误码' });
  setNotificationTimingForTest({ retryDelaysMs: [0, 0] });
  const cases = [
    [903, 'PushPlus token 无效，请重新复制；不要连续重试，以免 IP 被限制。'],
    [905, 'PushPlus 账号未实名认证，请完成实名后再试。'],
    [900, 'PushPlus 账号触发限额/限制，请稍后再试。'],
    [888, 'PushPlus 积分不足，请充值或稍后再试。'],
    [999, 'PushPlus 服务端校验失败，请稍后重试。'],
    [401, 'PushPlus 未授权：请检查 token 或 IP 白名单。'],
    [403, 'PushPlus 未授权：请检查 token 或 IP 白名单。'],
  ];
  for (const [code, message] of cases) {
    resetFetch();
    db.exec('DELETE FROM notification_deliveries');
    db.exec('DELETE FROM notification_event_state');
    captureFetch(async () => jsonResponse(200, { code }));
    const result = dispatchEvent(
      payload({ objectName: `PushPlus 错误 ${code}`, eventKey: `pushplus-${code}` })
    );
    assert.equal(result.queued, 1);
    await waitForNotificationsIdle();
    const delivery = listDeliveries().items[0];
    assert.equal(delivery.result, 'failed');
    assert.equal(delivery.attempts, 1);
    assert.equal(delivery.reason, message);
    assert.equal(fetchCalls.length, 1);
  }
});

test('PushPlus 业务码 500 重试 2 次，非 JSON 不重试', async () => {
  makePushplus({ name: '微信 500' });
  setNotificationTimingForTest({ retryDelaysMs: [0, 0] });
  captureFetch(async () => jsonResponse(200, { code: 500, msg: 'system error' }));
  assert.equal(dispatchEvent(payload({ objectName: 'PushPlus 500' })).queued, 1);
  await waitForNotificationsIdle();
  let delivery = listDeliveries().items[0];
  assert.equal(delivery.result, 'failed');
  assert.equal(delivery.attempts, 3);
  assert.equal(delivery.reason, 'PushPlus 系统异常，请稍后重试。');
  assert.equal(fetchCalls.length, 3);

  resetFetch();
  db.exec('DELETE FROM notification_deliveries');
  db.exec('DELETE FROM notification_event_state');
  captureFetch(async () => textResponse(200, '<html>maintenance</html>'));
  assert.equal(dispatchEvent(payload({ objectName: 'PushPlus 非 JSON' })).queued, 1);
  await waitForNotificationsIdle();
  delivery = listDeliveries().items[0];
  assert.equal(delivery.result, 'failed');
  assert.equal(delivery.attempts, 1);
  assert.equal(delivery.reason, '响应格式错误');
  assert.equal(fetchCalls.length, 1);
});

/* ------------------------------ Webhook ------------------------------ */

test('默认阻止本机/内网，渠道显式放行后才发送', async () => {
  const privateChannel = {
    type: 'webhook',
    allowPrivate: false,
    config: { url: 'http://127.0.0.1:8080/hook' },
  };
  captureFetch(async () => jsonResponse());
  const blocked = await deliverOnce({ channel: privateChannel, payload: payload() });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.kind, 'blocked_private');
  assert.equal(fetchCalls.length, 0);

  const allowed = await deliverOnce({
    channel: { ...privateChannel, allowPrivate: true },
    payload: payload(),
  });
  assert.equal(allowed.ok, true);
  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0].options.method, 'POST');
  assert.equal(fetchCalls[0].options.redirect, 'manual');
});

test('Webhook 重定向逐跳复检，跨源重定向丢弃自定义鉴权头', async () => {
  const channel = {
    type: 'webhook',
    allowPrivate: false,
    config: {
      url: 'http://8.8.8.8/hook',
      headerName: 'X-Auth',
      headerValue: 'header-secret',
    },
  };
  captureFetch(async (url, options, index) => {
    if (index === 1) {
      return textResponse(302, '', { location: 'http://1.1.1.1/hook' });
    }
    assert.equal(options.headers['X-Auth'], undefined);
    return jsonResponse();
  });

  const result = await deliverOnce({ channel, payload: payload() });
  assert.equal(result.ok, true);
  assert.equal(fetchCalls.length, 2);
  assert.equal(fetchCalls[0].options.headers['X-Auth'], 'header-secret');

  resetFetch();
  captureFetch(async (url, options, index) => {
    if (index === 1) {
      return textResponse(307, '', { location: 'http://127.0.0.1/internal' });
    }
    return jsonResponse();
  });
  const redirected = await deliverOnce({ channel, payload: payload() });
  assert.equal(redirected.ok, false);
  assert.equal(redirected.kind, 'blocked_private');
  assert.equal(fetchCalls.length, 1);
});

test('Webhook 响应超过 64KB 拒绝，超时归类为 timeout', async () => {
  const channel = {
    type: 'webhook',
    allowPrivate: true,
    config: { url: 'http://127.0.0.1:8080/hook' },
  };
  captureFetch(async () =>
    new Response('', {
      status: 200,
      headers: { 'content-length': String(64 * 1024 + 1) },
    })
  );
  const tooLarge = await deliverOnce({ channel, payload: payload() });
  assert.equal(tooLarge.ok, false);
  assert.equal(tooLarge.kind, 'too_large');

  setNotificationTimingForTest({ timeoutMs: 20 });
  captureFetch(
    async (url, options) =>
      new Promise((resolve, reject) => {
        const abort = () => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        };
        if (options.signal.aborted) abort();
        else options.signal.addEventListener('abort', abort, { once: true });
      })
  );
  const timeout = await deliverOnce({ channel, payload: payload() });
  assert.equal(timeout.ok, false);
  assert.equal(timeout.kind, 'timeout');
});

test('响应流异常也记录失败，不向调用方抛错', async () => {
  makeWebhook({ name: '流异常 Webhook' });
  setNotificationTimingForTest({ retryDelaysMs: [0, 0] });
  captureFetch(
    async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.error(new Error('stream broken'));
          },
        }),
        { status: 200 }
      )
  );
  assert.doesNotThrow(() => dispatchEvent(payload()));
  await waitForNotificationsIdle();
  const delivery = listDeliveries().items[0];
  assert.equal(delivery.result, 'failed');
  assert.equal(delivery.attempts, 3);
  assert.equal(delivery.reason, '连接失败');
});

test('测试通知绕过启停与事件订阅，单次尝试并记录发送结果', async () => {
  assert.equal(TEST_NOTIFICATION_PAYLOAD.title, '订阅控制台（Sub-Deck）· 测试通知');
  assert.equal(
    TEST_NOTIFICATION_PAYLOAD.message,
    '这是一条来自订阅控制台（Sub-Deck）的测试通知。测试只尝试 1 次，最长 10 秒。'
  );
  const channel = makeWebhook({
    name: '停用渠道',
    events: ['subscription_threshold'],
  });
  setChannelEnabled(channel.id, false);
  captureFetch(async () => jsonResponse());
  const result = await testSavedChannel(channel.id);
  assert.equal(result.ok, true);
  assert.equal(result.message, '测试通知已发送');
  assert.equal(fetchCalls.length, 1);
  const deliveries = listDeliveries().items;
  assert.equal(deliveries[0].result, 'success');
  assert.equal(deliveries[0].eventType, 'test');
  const refreshed = listChannels().find((item) => item.id === channel.id);
  assert.ok(refreshed.lastTestAt);

  resetFetch();
  captureFetch(async (url, options) => {
    assert.equal(options.headers['X-Auth'], 'draft-secret');
    return jsonResponse();
  });
  const draft = await testDraftChannel({
    name: '草稿渠道',
    type: 'webhook',
    url: 'http://127.0.0.1:8080/hook',
    allowPrivate: true,
    headerName: 'X-Auth',
    headerValue: 'draft-secret',
  });
  assert.equal(draft.ok, true);
  const draftDelivery = listDeliveries().items[0];
  assert.equal(draftDelivery.channelName, '草稿渠道（未保存）');
  assert.equal(draftDelivery.channelId, null);
});

test('事件派发成功记录、失败重试 2 次且不影响调用方', async () => {
  makeWebhook({ name: 'Webhook 成功' });
  captureFetch(async () => jsonResponse());
  const dispatched = dispatchEvent(payload());
  assert.equal(dispatched.queued, 1);
  await waitForNotificationsIdle();
  let deliveries = listDeliveries().items;
  assert.equal(deliveries[0].result, 'success');
  assert.equal(deliveries[0].attempts, 1);
  assert.equal(fetchCalls.length, 1);

  db.exec('DELETE FROM notification_deliveries');
  db.exec('DELETE FROM notification_event_state');
  setNotificationTimingForTest({ retryDelaysMs: [0, 0] });
  resetFetch();
  captureFetch(async () => jsonResponse(503, { error: 'unavailable' }));
  assert.doesNotThrow(() => dispatchEvent(payload({ objectName: '资源 B' })));
  await waitForNotificationsIdle();
  deliveries = listDeliveries().items;
  assert.equal(deliveries[0].result, 'failed');
  assert.equal(deliveries[0].attempts, 3);
  assert.equal(deliveries[0].reason, 'HTTP 503');
  assert.equal(fetchCalls.length, 3);
});

test('10 分钟去重：队列内与发送记录都跳过并写入 skipped', async () => {
  makeWebhook({ name: '慢 Webhook' });

  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  captureFetch(async () => {
    await gate;
    return jsonResponse();
  });

  const first = dispatchEvent({ ...payload(), minIntervalMinutes: 0 });
  assert.equal(first.queued, 1);
  const second = dispatchEvent({ ...payload(), minIntervalMinutes: 0 });
  assert.equal(second.matched, 1);
  assert.equal(second.queued, 0);
  release();
  await waitForNotificationsIdle();

  const deliveries = listDeliveries().items;
  assert.ok(deliveries.some((item) => item.result === 'success'));
  assert.ok(
    deliveries.some(
      (item) => item.result === 'skipped' && item.reason === '10 分钟内重复'
    )
  );
  assert.equal(fetchCalls.length, 1);

  clearNotificationEventState('source_sync_failed', 'resource-a');
  db.exec('DELETE FROM notification_deliveries');
  const third = dispatchEvent({ ...payload(), minIntervalMinutes: 0 });
  assert.equal(third.queued, 1);
  await waitForNotificationsIdle();
  const fourth = dispatchEvent({ ...payload(), minIntervalMinutes: 0 });
  assert.equal(fourth.queued, 0);
  await waitForNotificationsIdle();
  const after = listDeliveries().items;
  assert.ok(after.some((item) => item.result === 'skipped'));
});

test('24 小时事件限频按 eventType + eventKey 生效，清除后可再次派发', async () => {
  makeWebhook({ name: '限频 Webhook' });
  captureFetch(async () => jsonResponse());
  assert.equal(dispatchEvent(payload()).queued, 1);
  await waitForNotificationsIdle();
  const repeat = dispatchEvent(payload());
  assert.equal(repeat.deduped, true);
  assert.equal(repeat.queued, 0);

  clearNotificationEventState('source_sync_failed', 'resource-a');
  db.exec('DELETE FROM notification_deliveries');
  assert.equal(dispatchEvent(payload()).queued, 1);
  await waitForNotificationsIdle();
});

test('只派发给启用且订阅该事件的渠道，删除渠道保留发送记录', async () => {
  const channel = makeWebhook({
    name: '只订阅阈值',
    events: ['subscription_threshold'],
  });
  captureFetch(async () => jsonResponse());
  const ignored = dispatchEvent(payload());
  assert.equal(ignored.matched, 0);
  assert.equal(ignored.queued, 0);
  assert.equal(fetchCalls.length, 0);

  setChannelEnabled(channel.id, false);
  const disabled = dispatchEvent(payload({ eventType: 'subscription_threshold' }));
  assert.equal(disabled.matched, 0);

  setChannelEnabled(channel.id, true);
  assert.equal(
    dispatchEvent(payload({ eventType: 'subscription_threshold' })).queued,
    1
  );
  await waitForNotificationsIdle();
  deleteChannel(channel.id);
  assert.equal(listChannels().length, 0);
  const deliveries = listDeliveries().items;
  assert.equal(deliveries.length, 1);
  assert.equal(deliveries[0].channelName, '只订阅阈值');
  assert.equal(deliveries[0].result, 'success');
});

test('S3-6a 事件入队失败走注入 logger：warn 级、带事件类型，不抛出且不入队', async () => {
  const { createLogger } = await import('../src/infra/logger.js');
  const lines = [];
  const logger = createLogger({ sink: (line) => lines.push(line) }).child({ module: 'notify' });
  captureFetch(async () => jsonResponse());
  db.exec('ALTER TABLE notification_event_state RENAME TO s36a_event_state');
  let result;
  try {
    result = dispatchEvent(payload({ eventKey: 's36a-key' }), { logger });
  } finally {
    db.exec('ALTER TABLE s36a_event_state RENAME TO notification_event_state');
  }
  assert.deepEqual(result, { matched: 0, queued: 0, deduped: false });
  await waitForNotificationsIdle();
  assert.equal(fetchCalls.length, 0);
  assert.equal(lines.length, 1);
  const record = JSON.parse(lines[0]);
  assert.equal(record.level, 'warn');
  assert.equal(record.module, 'notify');
  assert.equal(record.message, '事件入队失败');
  assert.equal(record.context.eventType, 'source_sync_failed');
  assert.match(record.context.error, /notification_event_state/);
  assert.equal(lines[0].includes('s36a-key'), false);
});
