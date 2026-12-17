/*
 * W1-5 AI 失败通知 failures Map 边界：全局 key 上限 + 10 分钟懒清理（无新定时器）、
 * 确定性淘汰最久未活跃 key、窗口内第 5 次触发/4 次不触发/非失败请求不清零/冷却去重。
 */
import assert from 'node:assert/strict';
import { Database } from 'node:sqlite';
import test from 'node:test';
import type { TestContext } from 'node:test';
import {
  AI_FAILURE_MAX_KEYS,
  AI_FAILURE_WINDOW_MS,
  createNotificationDispatcher,
} from '../src/modules/b6a/notifications.js';
import type { PlatformDatabase } from '../src/types/db.js';

const AI_EVENT = 'ai_gateway_error_burst';

function memoryDb(t: TestContext): Database {
  const db = new Database(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE notification_channels (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, type TEXT NOT NULL,
      enabled INTEGER NOT NULL, events TEXT NOT NULL, config_encrypted TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE notification_event_state (
      event_type TEXT NOT NULL, event_key TEXT NOT NULL, object_name TEXT NOT NULL DEFAULT '',
      last_dispatched_at TEXT NOT NULL, PRIMARY KEY (event_type, event_key)
    );
    CREATE TABLE notification_deliveries (
      id INTEGER PRIMARY KEY AUTOINCREMENT, created_at TEXT NOT NULL, event_type TEXT NOT NULL,
      object_name TEXT NOT NULL DEFAULT '', channel_id INTEGER, channel_name TEXT NOT NULL DEFAULT '',
      result TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '', attempts INTEGER NOT NULL DEFAULT 0,
      duration_ms INTEGER NOT NULL DEFAULT 0
    );
  `);
  return db;
}

function addWebhookChannel(db: Database, events: string[] = [AI_EVENT]): void {
  db.prepare(
    `INSERT INTO notification_channels (name, type, enabled, events, config_encrypted)
     VALUES ('hook', 'webhook', 1, ?, 'cipher')`,
  ).run(JSON.stringify(events));
}

function dispatcherOf(db: Database, nowRef: { value: number }) {
  return createNotificationDispatcher({
    db: db as unknown as PlatformDatabase,
    crypto: { decryptSecret: () => '{}' },
    clock: () => nowRef.value,
  });
}

function failureFor(aggregateId: number, model: string, extra: Record<string, unknown> = {}) {
  return {
    aggregateId,
    aggregateName: '测试聚合',
    model,
    clientStatus: 400,
    upstreamStatus: 400,
    requestId: '11111111-1111-4111-8111-111111111111',
    ...extra,
  };
}

function deliveryCount(db: Database): number {
  return Number(
    (db.prepare('SELECT COUNT(*) AS n FROM notification_deliveries').get() as { n: number }).n,
  );
}

test('阈值：4 次不触发、第 5 次触发一次；非失败请求不清零、冷却中不重复派发', async (t) => {
  const db = memoryDb(t);
  addWebhookChannel(db);
  const nowRef = { value: 10_000_000 };
  const dispatcher = dispatcherOf(db, nowRef);
  for (let index = 0; index < 4; index += 1) {
    dispatcher.handle(failureFor(1, 'm'));
  }
  await dispatcher.flush(300);
  assert.equal(deliveryCount(db), 0, '4 次失败不触发');
  dispatcher.handle(failureFor(1, 'm', { clientStatus: 200, upstreamStatus: 0 }));
  dispatcher.handle(failureFor(1, 'm'));
  await dispatcher.flush(300);
  assert.equal(deliveryCount(db), 1, '成功/非失败请求不清零，第 5 次失败触发');
  const row = db
    .prepare(
      'SELECT event_type, result, reason FROM notification_deliveries ORDER BY id DESC LIMIT 1',
    )
    .get() as { event_type: string; result: string; reason: string };
  assert.equal(row.event_type, AI_EVENT);
  assert.equal(row.result, 'failed');
  assert.equal(JSON.stringify(row).includes('requestId'), false);
  // 冷却内再次累计到 5 次：事件去重状态命中（新键含渠道），不再派发。
  const coolingKey = dispatcher.__test.eventChannelKey(1, '1|m');
  db.prepare(
    `INSERT OR REPLACE INTO notification_event_state
       (event_type, event_key, object_name, last_dispatched_at) VALUES (?, ?, '', ?)`,
  ).run(AI_EVENT, coolingKey, new Date(nowRef.value).toISOString());
  for (let index = 0; index < 5; index += 1) dispatcher.handle(failureFor(1, 'm'));
  await dispatcher.flush(300);
  assert.equal(deliveryCount(db), 1, '30 分钟冷却窗口内不重复派发');
});

test('时间窗口清理：超过 10 分钟旧记录不计入第 5 次阈值，过期 key 被删除', async (t) => {
  const db = memoryDb(t);
  addWebhookChannel(db);
  const nowRef = { value: 20_000_000 };
  const dispatcher = dispatcherOf(db, nowRef);
  for (let index = 0; index < 4; index += 1) dispatcher.handle(failureFor(2, 'win'));
  nowRef.value += AI_FAILURE_WINDOW_MS + 1;
  dispatcher.handle(failureFor(2, 'win'));
  await dispatcher.flush(300);
  assert.equal(deliveryCount(db), 0, '旧 4 次已过期，新窗口仅 1 次');
  for (let index = 0; index < 4; index += 1) dispatcher.handle(failureFor(2, 'win'));
  await dispatcher.flush(300);
  assert.equal(deliveryCount(db), 1, '新窗口内第 5 次触发');
  nowRef.value += AI_FAILURE_WINDOW_MS + 1;
  dispatcher.handle(failureFor(2, 'win', { clientStatus: 499 }));
  assert.equal(dispatcher.__test.failureKeyCount(), 0, '过期空 key 被清理');
  assert.deepEqual(dispatcher.__test.failureKeys(), []);
});

test('全局 key 上限：大量不同 aggregate/model 失败 key 有界且确定性淘汰最旧 key', (t) => {
  const db = memoryDb(t);
  const nowRef = { value: 30_000_000 };
  const dispatcher = dispatcherOf(db, nowRef);
  const total = AI_FAILURE_MAX_KEYS + 60;
  for (let index = 0; index < total; index += 1) {
    nowRef.value += 1;
    dispatcher.handle(failureFor(index, 'flood'));
  }
  assert.equal(dispatcher.__test.failureKeyCount(), AI_FAILURE_MAX_KEYS);
  const keys = dispatcher.__test.failureKeys();
  assert.equal(keys.length, AI_FAILURE_MAX_KEYS);
  assert.equal(keys.includes('0|flood'), false, '最久未活跃 key 被淘汰');
  assert.equal(keys.includes(`${total - 1}|flood`), true, '最新 key 保留');
  assert.equal(keys.includes('59|flood'), false);
  assert.equal(keys.includes('60|flood'), true);
});

test('上限内窗口活跃 key 的阈值触发与单调有界（不被淘汰影响）', async (t) => {
  const db = memoryDb(t);
  addWebhookChannel(db);
  const nowRef = { value: 40_000_000 };
  const dispatcher = dispatcherOf(db, nowRef);
  for (let index = 0; index < 4; index += 1) {
    nowRef.value += 1000;
    dispatcher.handle(failureFor(9999, 'active'));
  }
  dispatcher.handle(failureFor(9999, 'active'));
  await dispatcher.flush(300);
  assert.equal(deliveryCount(db), 1);
  assert.ok(dispatcher.__test.failureKeyCount() <= AI_FAILURE_MAX_KEYS);
});
