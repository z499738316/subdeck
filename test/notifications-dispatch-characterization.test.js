import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 's415-q-'));
process.env.DATA_DIR = dataDir;

const { db, setSetting } = await import('../src/db.js');
const { encryptSecret } = await import('../src/infra/crypto.js');
const {
  cancelPendingNotifications,
  createChannel,
  dispatchEvent,
  listDeliveries,
  renameNotificationEventState,
  resetNotificationTimingForTest,
  setChannelEnabled,
  setNotificationTimingForTest,
  waitForNotificationsIdle,
} = await import('../src/notifications.js');

const originalFetch = globalThis.fetch;
const originalDnsLookup = dns.lookup;
let fetchCalls = [];

test.before(() => {
  // 域名解析一律指向合成公网地址；官方 host 指向本机以验证强制阻断。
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
  await waitForNotificationsIdle();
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

function jsonResponse(status = 200, body = { code: 0 }) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function event(overrides = {}) {
  return {
    eventType: 'source_sync_failed',
    eventKey: 's415-q-key',
    objectName: 's415-q-object',
    title: 'S415 派发标题',
    message: 'S415 派递正文',
    minIntervalMinutes: 0,
    ...overrides,
  };
}

function makeWebhook(overrides = {}) {
  return createChannel({
    name: `s415-q-${Math.random().toString(36).slice(2, 8)}`,
    type: 'webhook',
    events: ['source_sync_failed'],
    enabled: true,
    allowPrivate: true,
    url: 'http://127.0.0.1:9/hook',
    ...overrides,
  });
}

function seedRow(
  type,
  {
    name = `s415-q-seed-${Math.random()}`,
    enabled = 1,
    events = ['source_sync_failed'],
    config = '',
  } = {},
) {
  const now = new Date().toISOString();
  const info = db
    .prepare(
      `INSERT INTO notification_channels
      (name, type, enabled, events, allow_private, config_encrypted, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(name, type, enabled, JSON.stringify(events), 1, config, now, now);
  return Number(info.lastInsertRowid);
}

function deliveryRows() {
  return db
    .prepare(
      'SELECT event_type, object_name, channel_id, result, reason, attempts FROM notification_deliveries ORDER BY id ASC',
    )
    .all();
}

function eventStateRow(eventType, key) {
  return db
    .prepare(
      'SELECT event_type, event_key, object_name, last_dispatched_at FROM notification_event_state WHERE event_type = ? AND event_key = ?',
    )
    .get(eventType, key);
}

test('Q0：非法/无匹配输入不派发、不记状态、不外呼', async () => {
  for (const input of [
    { eventType: 'unknown', eventKey: 'q0', objectName: 'x' },
    { eventType: '', eventKey: 'q0', objectName: 'x' },
    { eventType: 'source_sync_failed', eventKey: '', objectName: 'x' },
    {},
  ]) {
    assert.deepEqual(
      dispatchEvent(input),
      { matched: 0, queued: 0, deduped: false },
      'Q0 非法输入',
    );
  }
  makeWebhook({ events: ['subscription_threshold'] });
  setChannelEnabled(makeWebhook().id, false);
  seedRow('serverchan', { config: encryptSecret(JSON.stringify({ url: 'https://example.test' })) });
  for (const key of ['q0-a', 'q0-b']) {
    assert.deepEqual(dispatchEvent(event({ eventKey: key })).matched, 0, 'Q0 无匹配');
  }
  await waitForNotificationsIdle();
  assert.equal(fetchCalls.length, 0, 'Q0 无外呼');
  assert.equal(listDeliveries().items.length, 0, 'Q0 无发送记录');
  assert.equal(
    db.prepare('SELECT COUNT(*) AS count FROM notification_event_state').get().count,
    0,
    'Q0 无事件状态',
  );
});

test('Q1：事件窗口内去重、窗口外可派发且仅入队成功标记状态', async () => {
  makeWebhook();
  captureFetch(async () => jsonResponse());
  const first = dispatchEvent(
    event({ eventKey: 's415-q-window', objectName: 's415-q-object', minIntervalMinutes: 1440 }),
  );
  assert.deepEqual(first, { matched: 1, queued: 1, deduped: false }, 'Q1 首次入队');
  await waitForNotificationsIdle();
  const within = dispatchEvent(
    event({ eventKey: 's415-q-window', objectName: 's415-q-object', minIntervalMinutes: 1440 }),
  );
  assert.deepEqual(within, { matched: 0, queued: 0, deduped: true }, 'Q1 窗口内早返');
  assert.equal(fetchCalls.length, 1, 'Q1 窗口内无第二次外呼');
  const state = eventStateRow('source_sync_failed', 's415-q-window');
  assert.ok(state, 'Q1 已标记事件状态');
  assert.equal(state.object_name, 's415-q-object', 'Q1 对象名快照');
  db.prepare(
    'UPDATE notification_event_state SET last_dispatched_at = ? WHERE event_type = ? AND event_key = ?',
  ).run(new Date(Date.now() - 2 * 86400_000).toISOString(), 'source_sync_failed', 's415-q-window');
  db.exec('DELETE FROM notification_deliveries');
  const outside = dispatchEvent(
    event({ eventKey: 's415-q-window', objectName: 's415-q-object', minIntervalMinutes: 1440 }),
  );
  assert.deepEqual(outside, { matched: 1, queued: 1, deduped: false }, 'Q1 窗口外重新入队');
  await waitForNotificationsIdle();
  assert.equal(fetchCalls.length, 2, 'Q1 窗口外实际发送');
  const noQueue = dispatchEvent(
    event({
      eventKey: 's415-q-no-queue',
      objectName: 's415-q-object',
      eventType: 'subscription_threshold',
      minIntervalMinutes: 1440,
    }),
  );
  assert.deepEqual(noQueue, { matched: 0, queued: 0, deduped: false }, 'Q1 无匹配不标状态');
  assert.equal(
    eventStateRow('subscription_threshold', 's415-q-no-queue'),
    undefined,
    'Q1 未写事件状态',
  );
});

test('Q2：pending 与近期非 skipped 记录去重，skipped 不参与去重', async () => {
  makeWebhook();
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  captureFetch(async () => {
    await gate;
    return jsonResponse();
  });
  const first = dispatchEvent(event({ eventKey: 's415-q-pending', objectName: 's415-q-pending' }));
  assert.equal(first.queued, 1, 'Q2 第一笔入队');
  const pending = dispatchEvent(
    event({ eventKey: 's415-q-pending', objectName: 's415-q-pending' }),
  );
  assert.deepEqual(pending, { matched: 1, queued: 0, deduped: false }, 'Q2 pending 不重复入队');
  release();
  await waitForNotificationsIdle();
  let rows = deliveryRows();
  assert.equal(rows.filter((row) => row.result === 'success').length, 1, 'Q2 一笔成功');
  assert.equal(
    rows.filter((row) => row.result === 'skipped' && row.reason === '10 分钟内重复').length,
    1,
    'Q2 pending skipped 记录',
  );
  assert.equal(fetchCalls.length, 1, 'Q2 只有一次外呼');
});

test('Q2b：近期 success/failed/skipped 记录与窗口外对象', async () => {
  const channel = makeWebhook();
  captureFetch(async () => jsonResponse());
  db.exec('DELETE FROM notification_deliveries');
  db.exec('DELETE FROM notification_event_state');
  dispatchEvent(event({ eventKey: 's415-q-recent', objectName: 's415-q-recent' }));
  await waitForNotificationsIdle();
  const recentRepeat = dispatchEvent(
    event({ eventKey: 's415-q-recent', objectName: 's415-q-recent' }),
  );
  assert.equal(recentRepeat.queued, 0, 'Q2 近期成功记录去重');
  assert.ok(
    deliveryRows().some((row) => row.result === 'skipped'),
    'Q2 近期 skipped 记录',
  );
  for (const [result, expectedQueued] of [
    ['failed', 0],
    ['skipped', 1],
  ]) {
    db.exec('DELETE FROM notification_deliveries');
    db.exec('DELETE FROM notification_event_state');
    db.prepare(
      `INSERT INTO notification_deliveries
        (created_at, event_type, object_name, channel_id, channel_name, result, reason, attempts, duration_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      new Date().toISOString(),
      'source_sync_failed',
      `s415-q-${result}`,
      channel.id,
      channel.name,
      result,
      result === 'failed' ? '连接失败' : '10 分钟内重复',
      result === 'failed' ? 3 : 0,
      10,
    );
    const dispatched = dispatchEvent(
      event({ eventKey: `s415-q-${result}`, objectName: `s415-q-${result}` }),
    );
    assert.equal(dispatched.queued, expectedQueued, `Q2 近期 ${result} 去重规则`);
    await waitForNotificationsIdle();
  }
  const outside = dispatchEvent(event({ eventKey: 's415-q-outside', objectName: 's415-q-old' }));
  assert.equal(outside.queued, 1, 'Q2 不同对象/渠道可入队');
  await waitForNotificationsIdle();
});

test('Q3：成功与重试耗尽的记录、attempts/reason 与 pending 清理', async () => {
  makeWebhook();
  captureFetch(async () => jsonResponse());
  dispatchEvent(event({ eventKey: 's415-q-success', objectName: 's415-q-success' }));
  await waitForNotificationsIdle();
  let rows = deliveryRows();
  assert.equal(rows[0].result, 'success', 'Q3 成功记录');
  assert.equal(rows[0].attempts, 1, 'Q3 成功一次');
  assert.equal(rows[0].reason, '', 'Q3 成功无原因');
});

test('Q3b：可重试失败耗尽与清理后重新入队', async () => {
  makeWebhook();
  db.exec('DELETE FROM notification_deliveries');
  db.exec('DELETE FROM notification_event_state');
  setNotificationTimingForTest({ retryDelaysMs: [0, 0] });
  captureFetch(async () => jsonResponse(500, { code: 1 }));
  dispatchEvent(event({ eventKey: 's415-q-failed', objectName: 's415-q-failed' }));
  await waitForNotificationsIdle();
  const failedRows = deliveryRows();
  assert.equal(failedRows[0].result, 'failed', 'Q3 失败记录');
  assert.equal(failedRows[0].attempts, 3, 'Q3 默认三次尝试');
  assert.equal(failedRows[0].reason, 'HTTP 500', 'Q3 失败原因');
  assert.equal(fetchCalls.length, 3, 'Q3 失败三次外呼');

  db.exec('DELETE FROM notification_deliveries');
  db.exec('DELETE FROM notification_event_state');
  captureFetch(async () => jsonResponse());
  const again = dispatchEvent(event({ eventKey: 's415-q-failed', objectName: 's415-q-failed' }));
  assert.equal(again.queued, 1, 'Q3 清理后可再次入队');
  await waitForNotificationsIdle();
  assert.equal(deliveryRows()[0].result, 'success', 'Q3 新窗口成功');
});

test('Q4：消费时删除/停用/退订/配置不可用分别跳过或失败，不外呼', async () => {
  const cases = [
    {
      id: 'deleted',
      mutate: (id) => db.prepare('DELETE FROM notification_channels WHERE id = ?').run(id),
      expected: ['skipped', '渠道已删除'],
    },
    {
      id: 'disabled',
      mutate: (id) =>
        db.prepare('UPDATE notification_channels SET enabled = 0 WHERE id = ?').run(id),
      expected: ['skipped', '渠道已停用'],
    },
    {
      id: 'not-subscribed',
      mutate: (id) =>
        db
          .prepare(
            'UPDATE notification_channels SET events = \'["subscription_threshold"]\' WHERE id = ?',
          )
          .run(id),
      expected: ['skipped', '未订阅该事件'],
    },
    {
      id: 'secret-unavailable',
      mutate: (id) =>
        db
          .prepare(
            "UPDATE notification_channels SET config_encrypted = 's415-not-decryptable' WHERE id = ?",
          )
          .run(id),
      expected: ['failed', '配置不可用，请重新填写'],
    },
  ];
  for (const item of cases) {
    db.exec('DELETE FROM notification_deliveries');
    db.exec('DELETE FROM notification_event_state');
    const channel = makeWebhook();
    captureFetch(async () => jsonResponse());
    const dispatched = dispatchEvent(
      event({
        eventKey: `s415-q-${item.id}`,
        objectName: `s415-q-${item.id}`,
      }),
    );
    assert.equal(dispatched.queued, 1, `Q4 ${item.id} 已入队`);
    item.mutate(channel.id);
    await waitForNotificationsIdle();
    assert.equal(fetchCalls.length, 0, `Q4 ${item.id} 不外呼`);
    const rows = deliveryRows();
    assert.equal(rows.length, 1, `Q4 ${item.id} 单条记录`);
    assert.equal(rows[0].result, item.expected[0], `Q4 ${item.id} 结果`);
    assert.equal(rows[0].reason, item.expected[1], `Q4 ${item.id} 原因`);
  }
});

test('Q4b：旧类型消费不外呼且不写降级记录', async () => {
  db.exec('DELETE FROM notification_deliveries');
  db.exec('DELETE FROM notification_event_state');
  db.exec('DELETE FROM notification_channels');
  seedRow('serverchan', { config: encryptSecret(JSON.stringify({ url: 'https://example.test' })) });
  captureFetch(async () => jsonResponse());
  dispatchEvent(event({ eventKey: 's415-q-legacy', objectName: 's415-q-legacy' }));
  await waitForNotificationsIdle();
  assert.equal(fetchCalls.length, 0, 'Q4 legacy 不外呼');
  assert.equal(deliveryRows().length, 0, 'Q4 legacy 不产生降级记录');
});

test('Q5：队列 200 上限、第 201 笔记录 queue_full 且不残留 pending', async () => {
  makeWebhook();
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  captureFetch(async () => {
    await gate;
    return jsonResponse();
  });
  const results = [];
  for (let index = 0; index < 201; index += 1) {
    results.push(
      dispatchEvent(
        event({
          eventKey: `s415-q-full-${index}`,
          objectName: `s415-q-full-${index}`,
        }),
      ),
    );
  }
  const queuedCount = results.filter((item) => item.queued === 1).length;
  assert.equal(queuedCount, 200, 'Q5 队列恰好 200');
  const fullResult = results.find((item) => item.queued === 0);
  assert.ok(fullResult, 'Q5 存在被拒任务');
  assert.equal(fullResult.matched, 1, 'Q5 满队 matched 保持');
  const rows = deliveryRows();
  assert.equal(rows.filter((row) => row.reason === '队列已满').length, 1, 'Q5 queue_full 先断言');
  assert.ok(
    !eventStateRow('source_sync_failed', `s415-q-full-${results.indexOf(fullResult)}`),
    'Q5 满队事件不标状态',
  );
  release();
  await waitForNotificationsIdle();
  assert.equal(fetchCalls.length, 200, 'Q5 只发送 200 笔');
  const finalRows = deliveryRows();
  assert.equal(finalRows.filter((row) => row.result === 'success').length, 200, 'Q5 全部成功');
});

test('Q6：cancelPendingNotifications 只取消未运行任务，执行中任务继续', async () => {
  makeWebhook();
  makeWebhook();
  let release;
  let markStarted;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const started = new Promise((resolve) => {
    markStarted = resolve;
  });
  captureFetch(async () => {
    markStarted();
    await gate;
    return jsonResponse();
  });
  const dispatched = dispatchEvent(
    event({ eventKey: 's415-q-cancel', objectName: 's415-q-cancel' }),
  );
  assert.deepEqual(dispatched, { matched: 2, queued: 2, deduped: false }, 'Q6 两渠道各入一队');
  await started;
  cancelPendingNotifications('subscription_threshold', 's415-q-cancel');
  cancelPendingNotifications('source_sync_failed', 's415-q-cancel');
  release();
  await waitForNotificationsIdle();
  const rows = deliveryRows();
  assert.equal(rows.filter((row) => row.result === 'success').length, 1, 'Q6 执行中任务完成');
  assert.equal(fetchCalls.length, 1, 'Q6 待执行任务被取消');
});

test('Q7：renameNotificationEventState 的早退、迁移与对象名截断', () => {
  const unchanged = renameNotificationEventState('source_sync_failed', '', 'new', 'x');
  assert.equal(unchanged, undefined, 'Q7 缺 old 早退');
  assert.equal(
    renameNotificationEventState('source_sync_failed', 'same', 'same', 'x'),
    undefined,
    'Q7 相同 key 早退',
  );
  assert.equal(
    renameNotificationEventState('source_sync_failed', 'missing', 'new', 'x'),
    undefined,
    'Q7 old 不存在早退',
  );
  db.prepare(
    `INSERT INTO notification_event_state (event_type, event_key, object_name, last_dispatched_at)
     VALUES (?, ?, ?, ?)`,
  ).run('source_sync_failed', 's415-q-old-key', 'old-object', new Date().toISOString());
  renameNotificationEventState(
    'source_sync_failed',
    's415-q-old-key',
    's415-q-new-key',
    'x'.repeat(300),
  );
  assert.equal(eventStateRow('source_sync_failed', 's415-q-old-key'), undefined, 'Q7 旧状态移除');
  const moved = eventStateRow('source_sync_failed', 's415-q-new-key');
  assert.equal(moved.object_name.length, 200, 'Q7 对象名截断 200');
  db.prepare(
    `INSERT INTO notification_event_state (event_type, event_key, object_name, last_dispatched_at)
     VALUES (?, ?, ?, ?)`,
  ).run('source_sync_failed', 's415-q-new-key-2', 'old-object', new Date().toISOString());
  renameNotificationEventState(
    'source_sync_failed',
    's415-q-new-key',
    's415-q-new-key-2',
    'object',
  );
  const rows = db
    .prepare('SELECT event_key FROM notification_event_state ORDER BY event_key')
    .all();
  assert.deepEqual(
    rows.map((row) => row.event_key),
    ['s415-q-new-key-2'],
    'Q7 目标已有状态先清再迁移',
  );
});

test('Q8：dispatch 同步返回、异常隔离且日志不含事件 key/正文/URL', async () => {
  const { createLogger } = await import('../src/infra/logger.js');
  const lines = [];
  const logger = createLogger({ sink: (line) => lines.push(line) });
  makeWebhook();
  setNotificationTimingForTest({ retryDelaysMs: [0, 0] });
  db.exec('ALTER TABLE notification_event_state RENAME TO s415_q_missing');
  let result;
  try {
    result = dispatchEvent(
      event({ eventKey: 's415-q-sensitive-key', message: 's415-q-sensitive-body' }),
      { logger },
    );
  } finally {
    db.exec('ALTER TABLE s415_q_missing RENAME TO notification_event_state');
  }
  assert.deepEqual(result, { matched: 0, queued: 0, deduped: false }, 'Q8 异常隔离返回');
  assert.equal(fetchCalls.length, 0, 'Q8 同步返回时无外呼');
  await waitForNotificationsIdle();
  assert.equal(lines.length, 1, 'Q8 单条 warn 日志');
  const record = JSON.parse(lines[0]);
  assert.equal(record.level, 'warn', 'Q8 warn 级别');
  assert.equal(record.module, 'notify', 'Q8 模块名');
  assert.equal(record.context.eventType, 'source_sync_failed', 'Q8 事件类型');
  assert.equal(lines[0].includes('s415-q-sensitive-key'), false, 'Q8 无 eventKey');
  assert.equal(lines[0].includes('s415-q-sensitive-body'), false, 'Q8 无正文');
  assert.equal(lines[0].includes('/hook'), false, 'Q8 无 URL 路径');
});
