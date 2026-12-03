import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-alert-test-'));
process.env.DATA_DIR = dataDir;

const { db, setSetting } = await import('../src/db.js');
const {
  clearNotificationEventState,
  createChannel,
  listChannels,
  listDeliveries,
  updateChannel,
  waitForNotificationsIdle,
} = await import('../src/notifications.js');
const {
  AI_GATEWAY_ERROR_EVENT,
  aiGatewayAlertStateSize,
  buildAiGatewayAlertNotification,
  categorizeAiGatewayFailure,
  configureAiGatewayAlertsForTest,
  recordAiGatewayFailure,
  resetAiGatewayAlertsForTest,
  sanitizeAiGatewayAlertName,
} = await import('../src/modules/ai-gateway/alerts.js');

const UUID = '11111111-2222-4333-8444-555555555555';
let receiver = null;
let receiverPort = 0;
let received = [];

function listen(server) {
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test.before(async () => {
  receiver = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      received.push({ path: req.url, body: raw });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    });
  });
  await listen(receiver);
  receiverPort = receiver.address().port;
});

test.after(async () => {
  await waitForNotificationsIdle();
  if (receiver) await new Promise((resolve) => receiver.close(resolve));
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test.beforeEach(async () => {
  await waitForNotificationsIdle();
  db.exec('DELETE FROM notification_channels');
  db.exec('DELETE FROM notification_deliveries');
  db.exec('DELETE FROM notification_event_state');
  setSetting('notification_dedupe_minutes', '10');
  resetAiGatewayAlertsForTest();
  received = [];
});

function makeChannel(overrides = {}) {
  return createChannel({
    name: 'AI 报错接收端',
    type: 'webhook',
    enabled: true,
    allowPrivate: true,
    url: `http://127.0.0.1:${receiverPort}/hook`,
    events: [AI_GATEWAY_ERROR_EVENT],
    ...overrides,
  });
}

function fail(overrides = {}) {
  return recordAiGatewayFailure({
    aggregateId: 1,
    aggregateName: '聚合 A',
    model: 'claude-test',
    requestId: UUID,
    clientStatus: 502,
    upstreamStatus: 503,
    errorType: 'upstream',
    ...overrides,
  });
}

function payloadOf(entry) {
  return JSON.parse(entry.body);
}

/* ------------------------------ 批量触发 ------------------------------ */

test('同一聚合+模型 5 次失败只发 1 条，正文含固定字段与请求 ID', async () => {
  makeChannel();
  const results = [];
  for (let index = 0; index < 5; index += 1) results.push(fail());

  assert.deepEqual(
    results.map((item) => item.count),
    [1, 2, 3, 4, 5]
  );
  assert.ok(results.slice(0, 4).every((item) => item.dispatched === false));
  assert.equal(results[4].dispatched, true);
  assert.equal(results[4].queued, 1);

  await waitForNotificationsIdle();
  assert.equal(received.length, 1);
  const payload = payloadOf(received[0]);
  assert.equal(payload.event, 'ai_gateway_error_burst');
  assert.equal(payload.object, '聚合 A / claude-test');
  assert.equal(payload.title, 'AI 网关批量报错：聚合 A / claude-test');
  assert.match(payload.message, /聚合：聚合 A/);
  assert.match(payload.message, /模型：claude-test/);
  assert.match(payload.message, /统计窗口：最近 10 分钟/);
  assert.match(payload.message, /失败次数：5 次/);
  assert.match(payload.message, /错误类别：上游不可用\/超时 5 次/);
  assert.match(payload.message, /最近状态：HTTP 502（上游 503）/);
  assert.match(payload.message, new RegExp(`最近请求 ID：${UUID}`));
  assert.ok(payload.message.length <= 1000);
  assert.ok(payload.title.length <= 100);

  const delivery = listDeliveries().items[0];
  assert.equal(delivery.eventType, 'ai_gateway_error_burst');
  assert.equal(delivery.eventLabel, 'AI 网关批量报错');
  assert.equal(delivery.objectName, '聚合 A / claude-test');
  assert.equal(delivery.result, 'success');
});

test('AI 报错通知不带 upstream_key/candidate_index/upstream_attempts 与密钥内容', async () => {
  makeChannel();
  const secrets = [
    't22-fake-upstream-key-9f3a',
    'sk-ab…wxyz',
    't22-key-cipher-value',
    'Bearer t22-fake-upstream-key-9f3a',
    'http://127.0.0.1:18797',
  ];
  for (let index = 0; index < 5; index += 1) {
    fail({
      model: 't22-key-log-model',
      upstream_key_id: 12,
      upstream_key_name: 't22-fake-upstream-key-9f3a',
      candidate_index: 2,
      upstream_attempts: 3,
      key: 't22-fake-upstream-key-9f3a',
      mask: 'sk-ab…wxyz',
      key_cipher: 't22-key-cipher-value',
      authorization: 'Bearer t22-fake-upstream-key-9f3a',
      baseUrl: 'http://127.0.0.1:18797',
    });
  }
  await waitForNotificationsIdle();
  assert.equal(received.length, 1);
  const dump = JSON.stringify(received.map(payloadOf));
  for (const secret of secrets) {
    assert.ok(!dump.includes(secret), `通知不得包含 ${secret}`);
  }
  assert.ok(!dump.includes('upstream_key'), '通知不得带 upstream_key_*');
  assert.ok(!dump.includes('candidate_index'), '通知不得带 candidate_index');
  assert.ok(!dump.includes('upstream_attempts'), '通知不得带 upstream_attempts');
});

test('4 次失败不触发', async () => {
  makeChannel();
  for (let index = 0; index < 4; index += 1) fail();
  await sleep(200);
  assert.equal(received.length, 0);
  assert.equal(listDeliveries().items.length, 0);
});

test('窗口滑出：4 次失败超过 10 分钟后第 5 次仍不触发', async () => {
  makeChannel();
  let now = 1_800_000_000_000;
  configureAiGatewayAlertsForTest({ now: () => now });
  for (let index = 0; index < 4; index += 1) fail();
  now += 10 * 60 * 1000;
  const fifth = fail();
  assert.equal(fifth.count, 1);
  assert.equal(fifth.dispatched, false);
  await sleep(200);
  assert.equal(received.length, 0);
});

test('成功不清零：4 次失败 + 1 次成功 + 1 次失败触发 1 条', async () => {
  makeChannel();
  for (let index = 0; index < 4; index += 1) fail();
  // 成功请求不会调用 recordAiGatewayFailure；这里没有计数动作。
  const requested = fail();
  assert.equal(requested.count, 5);
  assert.equal(requested.dispatched, true);
  await waitForNotificationsIdle();
  assert.equal(received.length, 1);
  assert.match(payloadOf(received[0]).message, /失败次数：5 次/);
});

/* ------------------------------ 渠道与冷却 ------------------------------ */

test('没有渠道订阅时不发送、不占用冷却；勾选后再次达到阈值可发送', async () => {
  for (let index = 0; index < 5; index += 1) fail();
  await sleep(200);
  assert.equal(received.length, 0);
  assert.equal(listDeliveries().items.length, 0);

  makeChannel();
  const next = fail();
  assert.equal(next.count, 6);
  assert.equal(next.queued, 1);
  await waitForNotificationsIdle();
  assert.equal(received.length, 1);
});

test('30 分钟事件级冷却：冷却内不再发送，到期后可再次发送', async () => {
  // 测试压缩冷却到 0.6s；生产固定 30 分钟。
  configureAiGatewayAlertsForTest({ cooldownMinutes: 0.01 });
  makeChannel();
  for (let index = 0; index < 5; index += 1) fail();
  await waitForNotificationsIdle();
  assert.equal(received.length, 1);

  for (let index = 0; index < 3; index += 1) {
    const blocked = fail();
    assert.equal(blocked.queued, 0);
  }
  await waitForNotificationsIdle();
  assert.equal(received.length, 1);

  // 清掉渠道级去重记录，只验证事件级冷却本身。
  db.exec('DELETE FROM notification_deliveries');
  await sleep(700);
  const afterCooldown = fail();
  assert.equal(afterCooldown.queued, 1);
  await waitForNotificationsIdle();
  assert.equal(received.length, 2);
  assert.equal(listDeliveries().items[0].result, 'success');
});

test('渠道去重 60 分钟时，事件冷却到期后仍不重复发送', async () => {
  setSetting('notification_dedupe_minutes', '60');
  configureAiGatewayAlertsForTest({ cooldownMinutes: 0.01 });
  makeChannel();
  for (let index = 0; index < 5; index += 1) fail({ model: 'dedupe-60' });
  await waitForNotificationsIdle();
  assert.equal(received.length, 1);

  await sleep(700); // 压缩后的事件级冷却已到期，渠道级去重仍应拦截
  for (let index = 0; index < 5; index += 1) fail({ model: 'dedupe-60' });
  await waitForNotificationsIdle();
  assert.equal(received.length, 1, '渠道级 60 分钟去重仍应生效');
  assert.ok(listDeliveries().items.some((item) => item.result === 'skipped'));
});

test('渠道去重 1 分钟时，30 分钟事件级冷却仍生效', async () => {
  setSetting('notification_dedupe_minutes', '1');
  makeChannel();
  for (let index = 0; index < 5; index += 1) fail({ model: 'dedupe-1' });
  await waitForNotificationsIdle();
  assert.equal(received.length, 1);

  // 清掉渠道级记录，只保留事件级冷却状态。
  db.exec('DELETE FROM notification_deliveries');
  for (let index = 0; index < 5; index += 1) fail({ model: 'dedupe-1' });
  await waitForNotificationsIdle();
  assert.equal(received.length, 1, '事件级 30 分钟冷却仍应生效');
});

test('不同聚合/模型隔离，一个分组发送不抑制其他分组', async () => {
  makeChannel();
  for (let index = 0; index < 5; index += 1) fail({ model: 'model-1' });
  for (let index = 0; index < 4; index += 1) fail({ model: 'model-2' });
  for (let index = 0; index < 5; index += 1) fail({ aggregateId: 2, aggregateName: '聚合 B', model: 'model-1' });
  await waitForNotificationsIdle();
  assert.equal(received.length, 2);

  const fifth = fail({ model: 'model-2' });
  assert.equal(fifth.dispatched, true);
  await waitForNotificationsIdle();
  assert.equal(received.length, 3);
  assert.equal(
    received.filter((entry) => payloadOf(entry).object === '聚合 A / model-2').length,
    1
  );
});

/* ------------------------------ 类别与状态 ------------------------------ */

test('多类别合并为 1 条，按次数排序并显示最近状态', async () => {
  makeChannel();
  fail({ upstreamStatus: 503 });
  fail({ upstreamStatus: 503 });
  fail({ clientStatus: 429, upstreamStatus: 429 });
  fail({ clientStatus: 429, upstreamStatus: 429 });
  fail({ clientStatus: 200, upstreamStatus: 0, streamError: true });
  await waitForNotificationsIdle();
  assert.equal(received.length, 1);
  const { message } = payloadOf(received[0]);
  assert.match(message, /错误类别：上游限流 429 2 次、上游不可用\/超时 2 次、流式中途错误 1 次/);
  assert.match(message, /最近状态：HTTP 200（流式中途错误）/);
});

test('类别超过 3 个时其余合并为其他 N 次', async () => {
  makeChannel();
  fail({ clientStatus: 200, upstreamStatus: 0, streamError: true });
  fail({ clientStatus: 429, upstreamStatus: 429 });
  fail({ clientStatus: 400, upstreamStatus: 422 });
  fail({ clientStatus: 502, upstreamStatus: 401 });
  fail({ clientStatus: 502, upstreamStatus: 503 });
  await waitForNotificationsIdle();
  assert.equal(received.length, 1);
  const { message } = payloadOf(received[0]);
  assert.match(message, /错误类别：流式中途错误 1 次、上游限流 429 1 次、上游拒绝请求 400\/422 1 次、其他 2 次/);
});

/* ------------------------------ 失败口径 ------------------------------ */

test('失败口径：客户端错误、499、status 0、成功均不计入', () => {
  const excluded = [
    { errorType: 'http', clientStatus: 400 },
    { errorType: 'http', clientStatus: 401 },
    { errorType: 'http', clientStatus: 403 },
    { errorType: 'http', clientStatus: 404 },
    { errorType: 'http', clientStatus: 405 },
    { errorType: 'http', clientStatus: 413 },
    { errorType: 'http', clientStatus: 499 },
    { errorType: 'upstream', clientStatus: 0, upstreamStatus: 0 },
    { errorType: 'upstream', clientStatus: 200, upstreamStatus: 0 },
  ];
  for (const input of excluded) {
    assert.equal(categorizeAiGatewayFailure(input), '', JSON.stringify(input));
    assert.equal(recordAiGatewayFailure({ ...input, aggregateId: 9 }).counted, false);
  }
  assert.equal(categorizeAiGatewayFailure({ clientStatus: 500, errorType: 'internal' }), 'gateway_error');
  assert.equal(
    categorizeAiGatewayFailure({ clientStatus: 400, upstreamStatus: 422, errorType: 'upstream' }),
    'upstream_rejected'
  );
  assert.equal(
    categorizeAiGatewayFailure({ clientStatus: 502, upstreamStatus: 404, errorType: 'upstream' }),
    'upstream_auth'
  );
  assert.equal(
    categorizeAiGatewayFailure({ clientStatus: 504, upstreamStatus: 0, errorType: 'upstream' }),
    'upstream_unavailable'
  );
});

/* ---------------------------- 脱敏与正文边界 ---------------------------- */

test('名称清理控制字符/换行并截断；正文与标题不超限', () => {
  const raw = `聚合\u0000A\n第二行  ${'长'.repeat(120)}`;
  const cleaned = sanitizeAiGatewayAlertName(raw);
  assert.ok(!/[\u0000-\u001f]/.test(cleaned)); // eslint-disable-line no-control-regex -- 断言清洗后的告警名不含 C0 控制字符，正则必须匹配控制字符
  assert.ok(!cleaned.includes('\n'));
  assert.ok(cleaned.length <= 60);

  const notification = buildAiGatewayAlertNotification({
    aggregateName: `聚合\r\n${'甲'.repeat(120)}`,
    model: `模型\t${'乙'.repeat(120)}`,
    count: 99,
    categories: [['upstream_unavailable', 99]],
    last: {
      clientStatus: 502,
      upstreamStatus: 0,
      streamError: false,
      requestId: 'not-a-uuid',
      // 不应被正文使用：
      message: 'SUBDECK_SECRET_MARKER',
      detail: 'SUBDECK_SECRET_MARKER',
      url: 'https://upstream.example/secret',
    },
    extra: 'SUBDECK_SECRET_MARKER',
  });
  assert.ok(notification.title.length <= 100);
  assert.ok(notification.message.length <= 1000);
  assert.ok(notification.objectName.length <= 200);
  assert.ok(!notification.message.includes('SUBDECK_SECRET_MARKER'));
  assert.ok(!notification.message.includes('upstream.example'));
  assert.doesNotMatch(notification.message, /最近请求 ID/);
  assert.match(notification.message, /最近状态：HTTP 502（未取得上游状态码）/);
  assert.match(notification.message, /…/);
});

test('无渠道/无计数时内存不会无界增长', async () => {
  configureAiGatewayAlertsForTest({
    threshold: 5,
    maxGroups: 3,
    maxFailuresPerGroup: 5,
  });
  for (let index = 0; index < 20; index += 1) {
    fail({ model: `random-${index}` });
  }
  assert.ok(aiGatewayAlertStateSize() <= 3);
  // 达到上限后计数不再增长，批次阈值仍成立。
  const last = recordAiGatewayFailure({
    aggregateId: 1,
    aggregateName: '聚合 A',
    model: 'random-19',
    clientStatus: 502,
    upstreamStatus: 503,
    errorType: 'upstream',
  });
  assert.ok(last.count <= 5);
  await sleep(50);
});

/* --------------------------- 重启与渠道默认值 --------------------------- */

test('重启后计数清零；事件冷却仍持久化', async () => {
  makeChannel();
  for (let index = 0; index < 5; index += 1) fail({ model: 'restart-model' });
  await waitForNotificationsIdle();
  assert.equal(received.length, 1);

  resetAiGatewayAlertsForTest();
  for (let index = 0; index < 5; index += 1) fail({ model: 'restart-model' });
  await waitForNotificationsIdle();
  assert.equal(received.length, 1, '冷却状态在重启后仍有效');

  clearNotificationEventState(AI_GATEWAY_ERROR_EVENT, '1\u0000restart-model');
  db.exec('DELETE FROM notification_deliveries');
  const after = fail({ model: 'restart-model' });
  assert.equal(after.queued, 1);
  await waitForNotificationsIdle();
  assert.equal(received.length, 2);
});

test('重启后重新累计 5 次可发送', async () => {
  makeChannel();
  for (let index = 0; index < 4; index += 1) fail({ model: 'restart-again' });
  resetAiGatewayAlertsForTest();
  const first = fail({ model: 'restart-again' });
  assert.equal(first.count, 1);
  assert.equal(first.dispatched, false);
  for (let index = 0; index < 4; index += 1) fail({ model: 'restart-again' });
  await waitForNotificationsIdle();
  assert.equal(received.length, 1);
});

test('已有渠道 events 原样保留；新渠道默认十个事件；编辑不勾选仍不订阅', () => {
  // 模拟升级前的渠道：保存时只有三个旧事件，升级后不自动追加新事件。
  const upgraded = makeChannel({
    name: '升级前渠道',
    events: ['source_sync_failed', 'subscription_threshold', 'book_source_check_failed'],
  });
  const before = listChannels().find((item) => item.id === upgraded.id);
  assert.deepEqual(before.events, [
    'source_sync_failed',
    'subscription_threshold',
    'book_source_check_failed',
  ]);

  const renamed = updateChannel(upgraded.id, { name: '升级前渠道（改）' });
  assert.deepEqual(renamed.events, [
    'source_sync_failed',
    'subscription_threshold',
    'book_source_check_failed',
  ]);

  const fresh = makeChannel({ name: '新渠道默认值', events: undefined });
  assert.deepEqual(fresh.events, [
    'source_sync_failed',
    'subscription_threshold',
    'book_source_check_failed',
    'ai_gateway_error_burst',
    'tvbox_check_failed',
    'mcp_check_failed',
    'mcp_tools_changed',
    'ai_budget_alert',
    'service_down',
    'service_recovered',
  ]);

  const edited = updateChannel(fresh.id, {
    name: '新渠道默认值',
    events: ['source_sync_failed', 'subscription_threshold', 'book_source_check_failed'],
  });
  assert.deepEqual(edited.events, [
    'source_sync_failed',
    'subscription_threshold',
    'book_source_check_failed',
  ]);
});
