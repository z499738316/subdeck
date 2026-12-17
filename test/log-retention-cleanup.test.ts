/* 日志保留清理：通知投递 30 天/200 条、事件状态 90 天、AI 计数清理接线。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { closeB3b, createB3bApp } from './helpers/b3b-app.ts';
import { runLogRetention } from '../src/modules/b6a/tasks.js';

const DAY = 24 * 3600 * 1000;

type RetentionContext = Parameters<typeof runLogRetention>[0];
type RetentionDb = RetentionContext['db'];
type MinimalRetentionContext = {
  db: RetentionDb;
  services: { b5a?: { pruneAiUsageCounters?: () => number } };
};
type RunLogRetention = (ctx: MinimalRetentionContext) => void;

function isoAgo(ms: number) {
  return new Date(Date.now() - ms).toISOString();
}

function insertDeliveries(db: RetentionDb, count: number, createdAt: string) {
  const stmt = db.prepare(
    `INSERT INTO notification_deliveries
       (created_at, event_type, object_name, channel_id, channel_name, result, reason, attempts, duration_ms)
     VALUES (?, 'service_down', 'fixture', NULL, 'fixture', 'sent', '', 1, 1)`,
  );
  for (let index = 0; index < count; index += 1) stmt.run(createdAt);
}

test('保留清理：通知投递 30 天/200 条、事件状态 90 天、AI 计数调用', async (t) => {
  const ctx = await createB3bApp();
  t.after(() => closeB3b(ctx));

  insertDeliveries(ctx.db, 1, isoAgo(40 * DAY));
  insertDeliveries(ctx.db, 205, new Date().toISOString());
  ctx.db
    .prepare(
      `INSERT INTO notification_event_state (event_type, event_key, object_name, last_dispatched_at)
       VALUES ('service_down', 'old', 'old', ?), ('service_down', 'new', 'new', ?)`,
    )
    .run(isoAgo(100 * DAY), new Date().toISOString());
  ctx.db
    .prepare(
      `INSERT INTO access_logs
         (created_at, kind, target_type, target_name, slug, detail, request_id)
       VALUES (?, 'ai', 'aggregate', 'old', 'old', '{"attribution":{"v":1}}', 'req-old'),
              (?, 'ai', 'aggregate', 'new', 'new', '{"attribution":{"v":1}}', 'req-new')`,
    )
    .run(isoAgo(100 * DAY), new Date().toISOString());

  let pruned = 0;
  (runLogRetention as RunLogRetention)({
    db: ctx.db,
    services: { b5a: { pruneAiUsageCounters: () => (pruned += 1) } },
  });

  const deliveries = ctx.db
    .prepare('SELECT COUNT(*) AS n, MIN(created_at) AS oldest FROM notification_deliveries')
    .get() as { n: number; oldest: string };
  assert.equal(deliveries.n, 200, '通知投递只保留最近 200 条');
  assert.ok(Date.parse(deliveries.oldest) > Date.now() - 30 * DAY, '超过 30 天的投递必须删除');
  const states = ctx.db
    .prepare('SELECT event_key FROM notification_event_state ORDER BY event_key')
    .all()
    .map((row) => row.event_key);
  assert.deepEqual(states, ['new'], '超过 90 天的事件去重状态必须删除');
  const logs = ctx.db
    .prepare('SELECT request_id FROM access_logs ORDER BY id')
    .all()
    .map((row) => row.request_id);
  assert.deepEqual(logs, ['req-new'], '超过 log_retention_days 的访问日志及轨迹一并删除');
  assert.equal(pruned, 1, 'AI 用量计数清理必须接线');
});
