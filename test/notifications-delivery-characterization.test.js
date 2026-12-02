import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 's415-d-'));
process.env.DATA_DIR = dataDir;

const { db, setSetting } = await import('../src/db.js');
const {
  SIGNATURE_HEADER,
  TIMESTAMP_HEADER,
  buildChannelRequest,
  createChannel,
  deliverOnce,
  dispatchEvent,
  listDeliveries,
  resetNotificationTimingForTest,
  setNotificationTimingForTest,
  waitForNotificationsIdle,
} = await import('../src/notifications.js');
const { startFakeServer } = await import('./helpers/fake-http-server.js');

const originalFetch = globalThis.fetch;
const originalDnsLookup = dns.lookup;
let fetchCalls = [];

test.before(() => {
  // 外部形状域名全部解析到合成公网地址；官方 host 解析到本机以验证强制阻断。
  dns.lookup = async (host) => [
    {
      address: host === 'ntfy.sh' || host === 'api.day.app' ? '127.0.0.1' : '93.184.216.34',
      family: 4,
    },
  ];
});

test.after(async () => {
  dns.lookup = originalDnsLookup;
  globalThis.fetch = originalFetch;
  resetNotificationTimingForTest();
  await waitForNotificationsIdle(5_000);
  db.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test.beforeEach(async () => {
  db.exec('DELETE FROM notification_channels');
  db.exec('DELETE FROM notification_deliveries');
  db.exec('DELETE FROM notification_event_state');
  setSetting('notification_dedupe_minutes', '10');
  resetNotificationTimingForTest();
  fetchCalls = [];
  globalThis.fetch = async () => {
    throw Object.assign(new Error('s415 unexpected fetch'), { code: 'ECONNREFUSED' });
  };
  await waitForNotificationsIdle(5_000);
});

test.afterEach(async () => {
  await waitForNotificationsIdle(5_000);
  globalThis.fetch = originalFetch;
});

function captureFetch(handler) {
  globalThis.fetch = async (url, options = {}) => {
    fetchCalls.push({ url: String(url), options });
    return handler(String(url), options, fetchCalls.length);
  };
}

function jsonResponse(status = 200, body = {}, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function redirectResponse(status, location) {
  return new Response('', { status, headers: { location } });
}

function payload(overrides = {}) {
  return {
    eventType: 'source_sync_failed',
    objectName: 's415-d-object',
    title: 'S415 投递标题',
    message: 'S415 投递正文',
    ...overrides,
  };
}

function assertNoSecrets(text, secrets, id) {
  for (const secret of secrets) assert.ok(!text.includes(secret), `${id} 不泄漏敏感值`);
}

const D0_REQUEST_CASES = [
  {
    id: 'feishu',
    channel: {
      type: 'feishu',
      config: { url: 'https://open.feishu.cn/open-apis/bot/v2/hook/s415-d' },
    },
    url: 'https://open.feishu.cn/open-apis/bot/v2/hook/s415-d',
    keys: ['msg_type', 'content'],
    body: {
      msg_type: 'text',
      content: {
        text: `订阅控制台（Sub-Deck）\n${'标'.repeat(150).slice(0, 150)}\n${'文'.repeat(1000)}`,
      },
    },
  },
  {
    id: 'pushplus',
    channel: {
      type: 'pushplus',
      config: { token: 's415-d-push-token', url: 'https://ignored.example' },
    },
    url: 'https://www.pushplus.plus/send',
    keys: ['token', 'title', 'content', 'template'],
    body: {
      token: 's415-d-push-token',
      title: '标'.repeat(100),
      content: '文'.repeat(1000),
      template: 'txt',
    },
  },
  {
    id: 'webhook',
    channel: {
      type: 'webhook',
      config: {
        url: 'https://s415-d.example/hook',
        headerName: 'X-S415-Auth',
        headerValue: 's415-d-header',
      },
    },
    url: 'https://s415-d.example/hook',
    keys: ['event', 'object', 'title', 'message', 'timestamp'],
    body: {
      event: 'source_sync_failed',
      object: 's415-d-object',
      title: '标'.repeat(150),
      message: '文'.repeat(1000),
      timestamp: '<iso>',
    },
  },
  {
    id: 'ntfy',
    channel: {
      type: 'ntfy',
      config: {
        url: 'https://s415-d-ntfy.example/',
        topic: 's415 topic',
        token: 's415-d-ntfy',
        priority: 4,
        tags: ['a', 'b'],
      },
    },
    url: 'https://s415-d-ntfy.example/s415%20topic',
    keys: ['title', 'message', 'priority', 'tags'],
    body: { title: '标'.repeat(100), message: '文'.repeat(1000), priority: 4, tags: ['a', 'b'] },
  },
  {
    id: 'bark',
    channel: {
      type: 'bark',
      config: {
        url: 'https://s415-d-bark.example',
        key: 's415/d key',
        group: '组',
        sound: 'alarm',
        level: 'passive',
      },
    },
    url: 'https://s415-d-bark.example/s415%2Fd%20key',
    keys: ['title', 'body', 'group', 'sound', 'level'],
    body: {
      title: '标'.repeat(100),
      body: '文'.repeat(1000),
      group: '组',
      sound: 'alarm',
      level: 'passive',
    },
  },
  {
    id: 'gotify',
    channel: {
      type: 'gotify',
      config: { url: 'https://s415-d-gotify.example/', token: 's415/d token', priority: 7 },
    },
    url: 'https://s415-d-gotify.example/message?token=s415%2Fd%20token',
    keys: ['title', 'message', 'priority'],
    body: { title: '标'.repeat(100), message: '文'.repeat(1000), priority: 7 },
  },
];

test('D0：六渠道请求构造的 URL、键序与截断', () => {
  const long = payload({ title: '标'.repeat(150), message: '文'.repeat(1200) });
  for (const item of D0_REQUEST_CASES) {
    const request = buildChannelRequest(item.channel, long);
    assert.equal(request.url, item.url, `D0 ${item.id} URL`);
    assert.deepEqual(Object.keys(request.parsedBody), item.keys, `D0 ${item.id} body 键序`);
    assert.equal(request.body, JSON.stringify(request.parsedBody), `D0 ${item.id} 原始 body`);
    const expected = { ...item.body };
    if (item.id === 'webhook') {
      assert.match(
        (expected.timestamp = request.parsedBody.timestamp),
        /^\d{4}-/,
        `D0 ${item.id} ISO 时间`,
      );
    }
    assert.deepEqual(request.parsedBody, expected, `D0 ${item.id} body 内容`);
    assert.equal(request.headers['content-type'], 'application/json', `D0 ${item.id} content-type`);
    assert.equal(request.headers['user-agent'], 'Sub-Deck-Notify/1.22.0', `D0 ${item.id} UA`);
  }
});

test('D0b：可选字段默认值与未知类型', () => {
  const ntfyDefault = buildChannelRequest(
    { type: 'ntfy', config: { url: 'https://ntfy.sh', topic: 'alerts' } },
    payload(),
  );
  assert.equal(ntfyDefault.parsedBody.priority, 3, 'D0 ntfy 默认优先级');
  assert.deepEqual(ntfyDefault.parsedBody.tags, [], 'D0 ntfy 默认 tags');
  const barkDefault = buildChannelRequest(
    { type: 'bark', config: { url: 'https://api.day.app', key: 'k' } },
    payload(),
  );
  assert.equal(barkDefault.parsedBody.level, 'active', 'D0 Bark 默认 level');
  const gotifyDefault = buildChannelRequest(
    { type: 'gotify', config: { url: 'https://gotify.example', token: 't' } },
    payload(),
  );
  assert.equal(gotifyDefault.parsedBody.priority, 5, 'D0 Gotify 默认优先级');
  const unknown = buildChannelRequest({ type: 'teams', config: {} }, payload());
  assert.equal(unknown.url, '', 'D0 未知类型无 URL');
});

test('D1：Webhook 签名头、原始 body 关系与每次重建', async () => {
  const config = {
    url: 'https://s415-d.example/hook',
    headerName: 'X-S415-Auth',
    headerValue: 's415-d-header',
    signingSecret: 's415-d-signing-secret',
  };
  const request = buildChannelRequest({ type: 'webhook', config }, payload());
  assert.deepEqual(request.authHeaders, ['X-S415-Auth'], 'D1 鉴权头清单');
  assert.deepEqual(request.signatureHeaders, [TIMESTAMP_HEADER, SIGNATURE_HEADER], 'D1 签名头清单');
  const timestamp = request.headers[TIMESTAMP_HEADER];
  assert.match(timestamp, /^\d+$/, 'D1 秒级时间戳');
  assert.equal(
    request.headers[SIGNATURE_HEADER],
    `sha256=${createHmac('sha256', config.signingSecret).update(`${timestamp}.${request.body}`, 'utf8').digest('hex')}`,
    'D1 HMAC 关系',
  );
  const rebuilt = buildChannelRequest({ type: 'webhook', config }, payload());
  const rebuiltTimestamp = rebuilt.headers[TIMESTAMP_HEADER];
  assert.ok(Number(rebuiltTimestamp) >= Number(timestamp), 'D1 时间戳不回退');
  assert.equal(
    rebuilt.headers[SIGNATURE_HEADER],
    `sha256=${createHmac('sha256', config.signingSecret).update(`${rebuiltTimestamp}.${rebuilt.body}`, 'utf8').digest('hex')}`,
    'D1 重建签名关系',
  );
  assert.equal(
    rebuilt.body.replace(/"timestamp":"[^"]+"/, ''),
    request.body.replace(/"timestamp":"[^"]+"/, ''),
    'D1 非时间戳 body 稳定',
  );
  const unsigned = buildChannelRequest({ type: 'webhook', config: { url: config.url } }, payload());
  assert.deepEqual(unsigned.signatureHeaders, [], 'D1 无签名配置');
});

const D2_CHANNELS = [
  {
    id: 'feishu',
    type: 'feishu',
    config: { url: 'https://open.feishu.cn/open-apis/bot/v2/hook/s415-d' },
  },
  { id: 'pushplus', type: 'pushplus', config: { token: 's415-d-push-token' } },
  { id: 'webhook', type: 'webhook', config: { url: 'https://s415-d.example/hook' } },
  { id: 'ntfy', type: 'ntfy', config: { url: 'https://s415-d-ntfy.example', topic: 'alerts' } },
  { id: 'bark', type: 'bark', config: { url: 'https://s415-d-bark.example', key: 'k' } },
  { id: 'gotify', type: 'gotify', config: { url: 'https://s415-d-gotify.example', token: 't' } },
];

test('D2：六渠道 2xx 与 invalid_response 语义', async () => {
  for (const channel of D2_CHANNELS) {
    captureFetch(async () => jsonResponse(200, { code: channel.type === 'pushplus' ? 200 : 0 }));
    const success = await deliverOnce({ channel, payload: payload() });
    assert.deepEqual(
      success,
      { ok: true, kind: '', status: 200, message: '' },
      `D2 ${channel.id} 2xx 成功`,
    );
    resetCapture();
    captureFetch(async () => jsonResponse(200, 'not-json-object'));
    const invalid = await deliverOnce({ channel, payload: payload() });
    if (channel.id === 'feishu' || channel.id === 'pushplus') {
      assert.equal(invalid.ok, false, `D2 ${channel.id} 非 JSON 失败`);
      assert.equal(invalid.kind, 'invalid_response', `D2 ${channel.id} invalid_response`);
      assert.equal(invalid.retryable, false, `D2 ${channel.id} 不可重试`);
    } else {
      assert.equal(invalid.ok, true, `D2 ${channel.id} 任意 2xx 成功`);
    }
    resetCapture();
  }
});

test('D2b：飞书业务码与响应形状语义', async () => {
  const feishu = D2_CHANNELS[0];
  const feishuCases = [
    [{ code: 19024 }, false, '飞书关键词不匹配：请把机器人关键词设为 Sub-Deck。'],
    [{ code: 9499 }, false, '飞书请求体格式错误，请检查配置。'],
    [{ StatusCode: 0 }, true, ''],
    [{}, false, '响应格式错误'],
    [{ code: '' }, false, '响应格式错误'],
    [{ code: 'x' }, false, '响应格式错误'],
  ];
  for (const [body, ok, message] of feishuCases) {
    captureFetch(async () => jsonResponse(200, body));
    const result = await deliverOnce({ channel: feishu, payload: payload() });
    assert.equal(result.ok, ok, `D2 feishu ${JSON.stringify(Object.keys(body))}`);
    assert.equal(result.message, message, 'D2 feishu 文案');
    resetCapture();
  }
});

test('D2c：PushPlus 业务码、可重试与响应形状语义', async () => {
  const pushplus = D2_CHANNELS[1];
  const pushplusCases = [
    [{ code: 200 }, true, '', undefined],
    [
      { code: 903 },
      false,
      'PushPlus token 无效，请重新复制；不要连续重试，以免 IP 被限制。',
      false,
    ],
    [{ code: 500 }, false, 'PushPlus 系统异常，请稍后重试。', true],
    [{}, false, '响应格式错误', false],
  ];
  for (const [body, ok, message, retryable] of pushplusCases) {
    captureFetch(async () => jsonResponse(200, body));
    const result = await deliverOnce({ channel: pushplus, payload: payload() });
    assert.equal(result.ok, ok, `D2 pushplus code=${body.code ?? 'missing'}`);
    assert.equal(result.message, message, 'D2 pushplus 文案');
    assert.equal(result.retryable, retryable, 'D2 pushplus retryable');
    resetCapture();
  }
});

function abortError(name) {
  const error = new Error('s415 aborted');
  error.name = name;
  throw error;
}

function networkError(code) {
  const error = new Error('s415 network');
  error.code = code;
  throw error;
}

function resetCapture() {
  globalThis.fetch = async () => {
    throw Object.assign(new Error('s415 unexpected fetch'), { code: 'ECONNREFUSED' });
  };
  fetchCalls = [];
}

function makeDeliveryWebhook() {
  return createChannel({
    name: 's415-d-retry-webhook',
    type: 'webhook',
    events: ['source_sync_failed'],
    enabled: true,
    url: 'https://s415-d.example/hook',
  });
}

async function dispatchDelivery(handler, id) {
  db.exec('DELETE FROM notification_deliveries');
  db.exec('DELETE FROM notification_event_state');
  resetCapture();
  captureFetch(handler);
  dispatchEvent({
    eventType: 'source_sync_failed',
    eventKey: `s415-d-${id}`,
    objectName: `s415-d-${id}`,
    title: 'S415 投递标题',
    message: 'S415 投递正文',
    minIntervalMinutes: 0,
  });
  await waitForNotificationsIdle(5_000);
  const [delivery] = listDeliveries().items;
  assert.ok(delivery, `D3 ${id} 有发送记录`);
  return { delivery, calls: fetchCalls.length };
}

test('D3：HTTP/网络异常重试表与分类', async () => {
  makeDeliveryWebhook();
  setNotificationTimingForTest({ retryDelaysMs: [0, 0] });
  const retryableCases = [
    ['http-408', () => jsonResponse(408, {}), 'HTTP 408', 3],
    ['http-429', () => jsonResponse(429, {}), 'HTTP 429', 3],
    ['http-500', () => jsonResponse(500, {}), 'HTTP 500', 3],
    ['http-503', () => jsonResponse(503, {}), 'HTTP 503', 3],
    ['abort', () => abortError('AbortError'), '连接超时', 3],
    ['timeout', () => abortError('TimeoutError'), '连接超时', 3],
    ['dns', () => networkError('ENOTFOUND'), 'DNS 解析失败', 3],
    ['dns-again', () => networkError('EAI_AGAIN'), 'DNS 解析失败', 3],
    ['tls-cert', () => networkError('CERT_HAS_EXPIRED'), 'TLS 握手失败', 3],
    ['tls-eproto', () => networkError('EPROTO'), 'TLS 握手失败', 3],
    ['connect', () => networkError('ECONNRESET'), '连接失败', 3],
  ];
  for (const [id, respond, reason, attempts] of retryableCases) {
    const { delivery, calls } = await dispatchDelivery(async () => respond(), id);
    assert.equal(delivery.result, 'failed', `D3 ${id} 失败记录`);
    assert.equal(delivery.reason, reason, `D3 ${id} 原因`);
    assert.equal(delivery.attempts, attempts, `D3 ${id} 尝试次数`);
    assert.equal(calls, attempts, `D3 ${id} 外呼次数`);
  }
  const nonRetryableCases = [
    ['http-400', () => jsonResponse(400, {}), 'HTTP 400'],
    ['http-401', () => jsonResponse(401, {}), 'HTTP 401'],
    ['http-404', () => jsonResponse(404, {}), 'HTTP 404'],
  ];
  for (const [id, respond, reason] of nonRetryableCases) {
    const { delivery, calls } = await dispatchDelivery(async () => respond(), id);
    assert.equal(delivery.result, 'failed', `D3 ${id} 失败记录`);
    assert.equal(delivery.reason, reason, `D3 ${id} 原因`);
    assert.equal(delivery.attempts, 1, `D3 ${id} 不重试`);
    assert.equal(calls, 1, `D3 ${id} 单次外呼`);
  }
});

// D4 计时口径（任务 20261121013737）：请求时间采样改用 performance.now()
// （单调、亚毫秒浮点），消除 Date.now() 挂钟毫秒截断与回拨造成的测量误差；
// 但 Node 定时器到期按整数毫秒时钟判定，sleep(15) 仍可提前不足 1ms 触发：
// 本机探针 20000 次 sleep(15) 实测最小 14.082ms（0.48% 低于 15），与 S4-15
// 探针 2000 次 19 次测得 14ms（最大负偏差 1ms）一致。首个间隔下界按
// 「S4-15 探针最大负偏差 1ms × 2」登记 2ms 定时器容差；严格递增与总间隔
// 下界 25 不放宽：sleep(10)/sleep(20) 探针最小 9.152/19.170ms，两段总下限
// 约 28ms，对 25 仍有 3ms 以上余量。
const D4_TIMER_TOLERANCE_MS = 2;

test('D4：重试间隔顺序、失败后成功与最终记录', async () => {
  makeDeliveryWebhook();
  setNotificationTimingForTest({ retryDelaysMs: [15, 25] });
  const times = [];
  const { delivery: recovered, calls: recoveredCalls } = await dispatchDelivery(async () => {
    times.push(performance.now());
    if (fetchCalls.length === 1) return jsonResponse(500, {});
    return jsonResponse(200, {});
  }, 'recover');
  assert.equal(recovered.result, 'success', 'D4 第二次成功');
  assert.equal(recovered.attempts, 2, 'D4 成功即停止');
  assert.equal(recoveredCalls, 2, 'D4 两次外呼');
  assert.ok(times[1] - times[0] >= 15 - D4_TIMER_TOLERANCE_MS, 'D4 首个间隔下界');
  times.length = 0;
  setNotificationTimingForTest({ retryDelaysMs: [10, 20] });
  const { delivery: exhausted, calls: exhaustedCalls } = await dispatchDelivery(async () => {
    times.push(performance.now());
    return jsonResponse(503, {});
  }, 'exhaust');
  assert.equal(exhausted.result, 'failed', 'D4 最终失败');
  assert.equal(exhausted.attempts, 3, 'D4 三次耗尽');
  assert.equal(exhausted.reason, 'HTTP 503', 'D4 最终原因');
  assert.equal(exhaustedCalls, 3, 'D4 三次外呼');
  assert.ok(times[1] > times[0], 'D4 间隔 0 非负');
  assert.ok(times[2] > times[1], 'D4 间隔 1 非负');
  assert.ok(times[2] - times[0] >= 25, 'D4 总间隔覆盖配置序列');
});

function signedWebhookChannel(url) {
  return {
    type: 'webhook',
    config: {
      url,
      headerName: 'X-S415-Auth',
      headerValue: 's415-d-header',
      signingSecret: 's415-d-signing-secret',
    },
  };
}

const BODY_HEADERS = Object.freeze([
  'content-type',
  'content-length',
  'content-encoding',
  'content-language',
  'content-location',
]);
const GET_REDIRECTS = Object.freeze([301, 302, 303]);

function assertNoBodyHeaders(entry, id) {
  for (const name of BODY_HEADERS) {
    assert.equal(entry.headers[name], undefined, `${id} 不发送 ${name}`);
  }
}

async function assertSameOriginRedirect(status) {
  const expectsGet = GET_REDIRECTS.includes(status);
  const server = await startFakeServer((req, res, body, entry) => {
    if (entry.url === '/start') {
      res.writeHead(status, { location: '/same-final' });
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{}');
  });
  try {
    const result = await deliverOnce({
      channel: signedWebhookChannel(`${server.url}/start`),
      payload: payload({ title: `D5-${status}` }),
    });
    assert.equal(result.ok, true, `D5 ${status} 同源成功`);
    assert.equal(server.requests.length, 2, `D5 ${status} 两次请求`);
    assert.equal(server.requests[0].method, 'POST', `D5 ${status} 首跳 POST`);
    const second = server.requests[1];
    if (expectsGet) {
      assert.equal(second.method, 'GET', `D5 ${status} 重定向改 GET`);
      assert.equal(second.body, '', `D5 ${status} 无 body`);
      assertNoBodyHeaders(second, `D5 ${status} 同源`);
      assert.equal(
        second.headers[TIMESTAMP_HEADER.toLowerCase()],
        undefined,
        `D5 ${status} 同源不再发送时间戳`,
      );
      assert.equal(
        second.headers[SIGNATURE_HEADER.toLowerCase()],
        undefined,
        `D5 ${status} 同源不再发送签名`,
      );
      assert.equal(second.headers['x-s415-auth'], 's415-d-header', `D5 ${status} 同源保留鉴权头`);
    } else {
      assert.equal(second.method, 'POST', `D5 ${status} 重定向仍 POST`);
      assert.equal(second.body, server.requests[0].body, `D5 ${status} body 复用`);
      assert.equal(
        second.headers['content-type'],
        'application/json',
        `D5 ${status} 保留 content-type`,
      );
      assert.equal(second.headers['x-s415-auth'], 's415-d-header', `D5 ${status} 保留鉴权头`);
      assert.ok(second.headers[TIMESTAMP_HEADER.toLowerCase()], `D5 ${status} 保留时间戳`);
      assert.ok(second.headers[SIGNATURE_HEADER.toLowerCase()], `D5 ${status} 保留签名`);
    }
  } finally {
    await server.close();
  }
}

async function assertCrossOriginRedirect(status) {
  const expectsGet = GET_REDIRECTS.includes(status);
  const target = await startFakeServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{}');
  });
  const source = await startFakeServer((req, res) => {
    res.writeHead(status, { location: `${target.url}/final` });
    res.end();
  });
  try {
    const result = await deliverOnce({
      channel: signedWebhookChannel(`${source.url}/start`),
      payload: payload({ title: `D5-cross-${status}` }),
    });
    assert.equal(result.ok, true, `D5 ${status} 跨源成功`);
    const entry = target.requests[0];
    if (expectsGet) {
      assert.equal(entry.method, 'GET', `D5 ${status} 跨源改 GET`);
      assert.equal(entry.body, '', `D5 ${status} 跨源无 body`);
      assertNoBodyHeaders(entry, `D5 ${status} 跨源`);
    } else {
      assert.equal(entry.method, 'POST', `D5 ${status} 跨源仍 POST`);
      assert.ok(entry.body.includes('"event":"source_sync_failed"'), `D5 ${status} 跨源仍发正文`);
      assert.equal(
        entry.headers['content-type'],
        'application/json',
        `D5 ${status} 跨源保留 content-type`,
      );
    }
    assert.equal(entry.headers['x-s415-auth'], undefined, `D5 ${status} 跨源删鉴权头`);
    assert.equal(
      entry.headers[SIGNATURE_HEADER.toLowerCase()],
      undefined,
      `D5 ${status} 跨源删签名头`,
    );
    assert.equal(
      entry.headers[TIMESTAMP_HEADER.toLowerCase()],
      undefined,
      `D5 ${status} 跨源删时间戳头`,
    );
  } finally {
    await source.close();
    await target.close();
  }
}

async function assertStrippedHeadersDoNotReturn(status) {
  const expectsGet = GET_REDIRECTS.includes(status);
  let targetUrl = '';
  const source = await startFakeServer((req, res) => {
    if (req.url === '/start') {
      res.writeHead(status, { location: `${targetUrl}/final` });
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{}');
  });
  const target = await startFakeServer((req, res) => {
    res.writeHead(status, { location: `${source.url}/home` });
    res.end();
  });
  targetUrl = target.url;
  try {
    const result = await deliverOnce({
      channel: signedWebhookChannel(`${source.url}/start`),
      payload: payload({ title: `D5-back-${status}` }),
    });
    assert.equal(result.ok, true, `D5 ${status} 跨源后回源成功`);
    const home = source.requests.find((entry) => entry.url === '/home');
    assert.ok(home, `D5 ${status} 回源请求存在`);
    if (expectsGet) {
      assert.equal(home.method, 'GET', `D5 ${status} 回源仍 GET`);
      assert.equal(home.body, '', `D5 ${status} 回源无 body`);
      assertNoBodyHeaders(home, `D5 ${status} 回源`);
    } else {
      assert.equal(home.method, 'POST', `D5 ${status} 回源仍 POST`);
      assert.equal(home.body, source.requests[0].body, `D5 ${status} 回源 body 一致`);
      assert.equal(
        home.headers['content-type'],
        'application/json',
        `D5 ${status} 回源保留 content-type`,
      );
    }
    assert.equal(home.headers['x-s415-auth'], undefined, `D5 ${status} 回源不恢复鉴权头`);
    assert.equal(
      home.headers[SIGNATURE_HEADER.toLowerCase()],
      undefined,
      `D5 ${status} 回源不恢复签名头`,
    );
    assert.equal(
      home.headers[TIMESTAMP_HEADER.toLowerCase()],
      undefined,
      `D5 ${status} 回源不恢复时间戳头`,
    );
  } finally {
    await target.close();
    await source.close();
  }
}

test('D5：301/302/303 改 GET/无 body，307/308 保持 POST/body，跨源剥离不恢复', async () => {
  globalThis.fetch = originalFetch;
  fetchCalls = [];
  for (const status of [301, 302, 303, 307, 308]) {
    await assertSameOriginRedirect(status);
    await assertCrossOriginRedirect(status);
    await assertStrippedHeadersDoNotReturn(status);
  }
});

test('D6：非 Webhook 跨源在下一跳前失败，ntfy 同源保留鉴权头', async () => {
  const nonWebhook = [
    { type: 'feishu', config: { url: 'https://open.feishu.cn/open-apis/bot/v2/hook/s415-d' } },
    { type: 'pushplus', config: { token: 's415-d-push-token' } },
    {
      type: 'ntfy',
      config: { url: 'https://s415-d-ntfy.example', topic: 'alerts', token: 's415-d-ntfy' },
    },
    { type: 'bark', config: { url: 'https://s415-d-bark.example', key: 's415-d-bark-key' } },
    { type: 'gotify', config: { url: 'https://s415-d-gotify.example', token: 's415-d-gotify' } },
  ];
  for (const channel of nonWebhook) {
    captureFetch(async () => redirectResponse(302, 'https://s415-d-other.example/final'));
    const result = await deliverOnce({ channel, payload: payload() });
    assert.equal(result.ok, false, `D6 ${channel.type} 跨源失败`);
    assert.equal(result.kind, 'redirects', `D6 ${channel.type} kind`);
    assert.equal(result.message, '跨源重定向已阻止', `D6 ${channel.type} 文案`);
    assert.equal(fetchCalls.length, 1, `D6 ${channel.type} 目标请求 0`);
    resetCapture();
  }
  globalThis.fetch = originalFetch;
  fetchCalls = [];
  const server = await startFakeServer((req, res, body, entry) => {
    if (entry.url === '/alerts') {
      res.writeHead(307, { location: '/moved' });
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{}');
  });
  try {
    const result = await deliverOnce({
      channel: {
        type: 'ntfy',
        config: { url: server.url, topic: 'alerts', token: 's415-d-ntfy' },
      },
      payload: payload(),
    });
    assert.equal(result.ok, true, 'D6 ntfy 同源成功');
    assert.equal(server.requests.length, 2, 'D6 ntfy 两跳');
    assert.equal(
      server.requests[1].headers.authorization,
      'Bearer s415-d-ntfy',
      'D6 ntfy 同源保留鉴权头',
    );
  } finally {
    await server.close();
  }
});

test('D7：缺 location、私网目标、重定向上限与官方 host SSRF', async () => {
  const channel = {
    type: 'webhook',
    config: { url: 'https://s415-d.example/hook' },
  };
  captureFetch(async () => redirectResponse(302, ''));
  const missing = await deliverOnce({ channel, payload: payload() });
  assert.deepEqual(
    { ok: missing.ok, kind: missing.kind, message: missing.message },
    { ok: false, kind: 'redirects', message: '重定向过多' },
    'D7 缺 location',
  );
  resetCapture();
  captureFetch(async () => redirectResponse(302, 'http://127.0.0.1:9/internal'));
  const crossOrigin = await deliverOnce({
    channel: { type: 'bark', config: { url: 'https://s415-d.example', key: 's415-d-bark' } },
    payload: payload(),
  });
  assert.deepEqual(
    { ok: crossOrigin.ok, kind: crossOrigin.kind, message: crossOrigin.message },
    { ok: false, kind: 'redirects', message: '跨源重定向已阻止' },
    'D7 非 Webhook 跨源重定向',
  );
  assert.equal(fetchCalls.length, 1, 'D7 跨源重定向无第二跳');
  resetCapture();
  captureFetch(async () => redirectResponse(302, 'ftp://s415-d.example/final'));
  const invalidTarget = await deliverOnce({ channel, payload: payload() });
  assert.deepEqual(
    { ok: invalidTarget.ok, kind: invalidTarget.kind, message: invalidTarget.message },
    { ok: false, kind: 'invalid_url', message: '地址无效' },
    'D7 非法目标',
  );
  resetCapture();
  captureFetch(async () => redirectResponse(302, '/next'));
  const limited = await deliverOnce({ channel, payload: payload() });
  assert.deepEqual(
    { ok: limited.ok, kind: limited.kind, message: limited.message },
    { ok: false, kind: 'redirects', message: '重定向过多' },
    'D7 连续 3xx 上限',
  );
  assert.equal(fetchCalls.length, 6, 'D7 最多六次 3xx 响应');
  resetCapture();
  for (const [type, config] of [
    ['ntfy', { url: 'https://ntfy.sh', topic: 'alerts', token: 's415-d-ntfy' }],
    ['bark', { url: 'https://api.day.app', key: 's415-d-bark' }],
  ]) {
    const result = await deliverOnce({
      channel: { type, allowPrivate: true, config },
      payload: payload(),
    });
    assert.equal(result.ok, false, `D7 ${type} 官方 host 阻断`);
    assert.equal(result.kind, 'blocked_private', `D7 ${type} kind`);
  }
  assert.equal(fetchCalls.length, 0, 'D7 官方 host 不外呼');
});

function hangUntilAbort(options) {
  return new Promise((resolve, reject) => {
    const abort = () => {
      const error = new Error('s415 aborted');
      error.name = 'AbortError';
      reject(error);
    };
    if (options.signal.aborted) abort();
    else options.signal.addEventListener('abort', abort, { once: true });
  });
}

test('D8：单次 deliverOnce 共享总 deadline，不逐跳重置', async () => {
  setNotificationTimingForTest({ timeoutMs: 80 });
  captureFetch(async (url, options, index) => {
    if (index === 2) return hangUntilAbort(options);
    return redirectResponse(302, '/next');
  });
  const result = await deliverOnce({
    channel: {
      type: 'webhook',
      config: { url: 'https://s415-d.example/hook' },
    },
    payload: payload(),
  });
  assert.equal(result.ok, false, 'D8 第二跳超时');
  assert.equal(result.kind, 'timeout', 'D8 timeout kind');
  assert.equal(result.message, '连接超时', 'D8 timeout 文案');
  assert.equal(fetchCalls.length, 2, 'D8 两跳后停止');
  resetCapture();
  setNotificationTimingForTest({ timeoutMs: 30 });
  captureFetch(async (url, options) => hangUntilAbort(options));
  const direct = await deliverOnce({
    channel: {
      type: 'webhook',
      config: { url: 'https://s415-d.example/hook' },
    },
    payload: payload(),
  });
  assert.equal(direct.kind, 'timeout', 'D8 直接请求超时');
  assert.equal(fetchCalls.length, 1, 'D8 直接请求一次');
});

test('D9：64KiB 响应上限、空 body 与流异常', async () => {
  const channel = {
    type: 'webhook',
    config: { url: 'http://127.0.0.1:9/hook' },
  };
  captureFetch(
    async () =>
      new Response('x', {
        status: 200,
        headers: { 'content-length': String(64 * 1024) },
      }),
  );
  const exact = await deliverOnce({ channel, payload: payload() });
  assert.equal(exact.ok, true, 'D9 恰好 64KiB 允许');
  resetCapture();
  captureFetch(
    async () =>
      new Response('x', {
        status: 200,
        headers: { 'content-length': String(64 * 1024 + 1) },
      }),
  );
  const declared = await deliverOnce({ channel, payload: payload() });
  assert.deepEqual(
    { ok: declared.ok, kind: declared.kind, message: declared.message },
    { ok: false, kind: 'too_large', message: '响应过大' },
    'D9 声明超限',
  );
  resetCapture();
  captureFetch(async () => new Response('x'.repeat(64 * 1024 + 1), { status: 200 }));
  const streamed = await deliverOnce({ channel, payload: payload() });
  assert.equal(streamed.kind, 'too_large', 'D9 流式累计超限');
});

test('D9b：空 body 按渠道响应解释', async () => {
  const channel = {
    type: 'webhook',
    config: { url: 'http://127.0.0.1:9/hook' },
  };
  resetCapture();
  captureFetch(async () => new Response('', { status: 200 }));
  const emptyText = await deliverOnce({
    channel: {
      type: 'feishu',
      config: { url: 'https://open.feishu.cn/open-apis/bot/v2/hook/s415-d' },
    },
    payload: payload(),
  });
  assert.equal(emptyText.ok, false, 'D9 空 body 飞书失败');
  assert.equal(emptyText.kind, 'invalid_response', 'D9 空 body invalid_response');
  resetCapture();
  captureFetch(async () => new Response('', { status: 200 }));
  const emptyWebhook = await deliverOnce({ channel, payload: payload() });
  assert.equal(emptyWebhook.ok, true, 'D9 空 body Webhook 成功');
});

test('D9c：响应流异常归类连接失败并重试耗尽', async () => {
  resetCapture();
  makeDeliveryWebhook();
  setNotificationTimingForTest({ retryDelaysMs: [0, 0] });
  const { delivery: broken, calls: brokenCalls } = await dispatchDelivery(
    async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.error(new Error('s415 stream broken'));
          },
        }),
        { status: 200 },
      ),
    'stream-broken',
  );
  assert.equal(broken.result, 'failed', 'D9 流异常失败记录');
  assert.equal(broken.reason, '连接失败', 'D9 流异常归类连接失败');
  assert.equal(broken.attempts, 3, 'D9 流异常重试耗尽');
  assert.equal(brokenCalls, 3, 'D9 流异常三次外呼');
});

test('D10：结果、记录与日志不包含合成秘密', async () => {
  const secrets = [
    's415-d-header',
    's415-d-signing-secret',
    's415-d-ntfy',
    's415-d-bark-key',
    's415-d-gotify',
    's415-d-push-token',
    's415-d.example/hook',
  ];
  captureFetch(async () => jsonResponse(500, {}));
  const result = await deliverOnce({
    channel: {
      type: 'webhook',
      config: {
        url: 'https://s415-d.example/hook',
        headerName: 'X-S415-Auth',
        headerValue: 's415-d-header',
        signingSecret: 's415-d-signing-secret',
      },
    },
    payload: payload({ message: 's415-d-sensitive-body' }),
  });
  assertNoSecrets(JSON.stringify(result), secrets, 'D10 deliverOnce 结果');
  makeDeliveryWebhook();
  setNotificationTimingForTest({ retryDelaysMs: [0, 0] });
  const { delivery } = await dispatchDelivery(async () => jsonResponse(500, {}), 'sensitive');
  assert.equal(delivery.result, 'failed', 'D10 有失败记录');
  assert.equal(delivery.reason, 'HTTP 500', 'D10 记录原因');
  assertNoSecrets(JSON.stringify(delivery), secrets, 'D10 DB 记录');
  const { createLogger } = await import('../src/infra/logger.js');
  const lines = [];
  const logger = createLogger({ sink: (line) => lines.push(line) });
  db.exec('ALTER TABLE notification_event_state RENAME TO s415_d_missing');
  try {
    dispatchEvent(
      {
        eventType: 'source_sync_failed',
        eventKey: 's415-d-key',
        objectName: 's415-d-object',
        title: 's415-d-title',
        message: 's415-d-sensitive-body',
      },
      { logger },
    );
  } finally {
    db.exec('ALTER TABLE s415_d_missing RENAME TO notification_event_state');
  }
  await waitForNotificationsIdle(5_000);
  assert.ok(lines.length >= 1, 'D10 有隔离日志');
  assertNoSecrets(
    lines.join('\n'),
    [...secrets, 's415-d-key', 's415-d-sensitive-body'],
    'D10 日志',
  );
});
