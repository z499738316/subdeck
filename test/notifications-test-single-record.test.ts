/*
 * B 批 2/3 M5：生产装配（buildApp + 真实 createNotificationDispatcher）渠道测试恰好 1 条记录。
 * 用对象 deliverOnce 代理模拟 fastify-entry 的 notifier 注入；本地回环桩，不真实外发。
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';

const { createB3bCrypto } = await import('../src/modules/b3b/crypto.js');
const { createNotificationDispatcher } = await import('../src/modules/b6a/notifications.js');
const { closeB3b, createB3bApp, json } = await import('./helpers/b3b-app.ts');
const { seedChannel } = await import('./helpers/b3b-seed.ts');

type Context = Awaited<ReturnType<typeof createB3bApp>>;

interface Hook {
  url: string;
  requests: number;
  close: () => Promise<void>;
}

async function startHook(t: TestContext, status = 200): Promise<Hook> {
  let requests = 0;
  const server = http.createServer((req, res) => {
    requests += 1;
    req.resume();
    req.on('end', () => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(status >= 400 ? 'upstream error body' : '{"ok":true}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  t.after(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  );
  return {
    url: `http://127.0.0.1:${port}`,
    get requests() {
      return requests;
    },
    close: async () => {},
  };
}

async function createProductionContext(t: TestContext, status = 200) {
  const hook = await startHook(t, status);
  const holder: { dispatcher?: ReturnType<typeof createNotificationDispatcher> } = {};
  const proxy = {
    deliverOnce: (channel: unknown, payload: unknown) => {
      assert.ok(holder.dispatcher, 'dispatcher 已装配');
      return holder.dispatcher.deliverOnce(
        channel as Parameters<typeof holder.dispatcher.deliverOnce>[0],
        payload as Parameters<typeof holder.dispatcher.deliverOnce>[1],
      );
    },
  };
  const context = (await createB3bApp({ notificationDelivery: proxy })) as Context;
  t.after(() => closeB3b(context));
  holder.dispatcher = createNotificationDispatcher({
    db: context.db,
    crypto: {
      decryptSecret: (value: unknown) =>
        createB3bCrypto(path.join(context.dir, 'secret.key')).decryptSecret(String(value)),
    },
  });
  return { context, hook, holder };
}

function testRows(context: Context) {
  return context.db
    .prepare("SELECT * FROM notification_deliveries WHERE event_type = 'test' ORDER BY id ASC")
    .all() as Array<{
    id: number;
    result: string;
    reason: string;
    attempts: number;
    duration_ms: number;
    channel_id: number | null;
    channel_name: string;
  }>;
}

function seedTestChannel(context: Context, name: string, url: string) {
  return seedChannel(context.db, context.key as Buffer, {
    name,
    type: 'webhook',
    enabled: 1,
    events: ['mcp_check_failed'],
    config: { type: 'webhook', url },
  }).id;
}

test('已保存渠道测试：成功/404 各恰好 1 条 test 记录、sent/failed、attempts=1、真实耗时与 deliveryId', async (t) => {
  const okWorld = await createProductionContext(t, 200);
  const okId = seedTestChannel(okWorld.context, '测试成功', `${okWorld.hook.url}/ok`);
  const before = testRows(okWorld.context).length;
  const okRes = await okWorld.context.request(
    'POST',
    `/api/v1/notification-channels/${okId}/actions/test`,
  );
  assert.equal(okRes.statusCode, 200, okRes.payload);
  assert.equal(json(okRes).data.ok, true);
  const okRows = testRows(okWorld.context);
  assert.equal(okRows.length, before + 1, '恰好新增 1 条记录（无双写）');
  assert.equal(okRows[0].result, 'sent');
  assert.equal(okRows[0].attempts, 1);
  assert.ok(Number.isInteger(okRows[0].duration_ms) && okRows[0].duration_ms >= 0);
  assert.equal(okRows[0].channel_id, okId);
  assert.equal(okRows[0].channel_name, '测试成功');
  assert.equal(json(okRes).data.deliveryId, okRows[0].id);
  assert.equal(okWorld.hook.requests, 1, '测试通知单次尝试');
  const channel = okWorld.context.db
    .prepare('SELECT last_test_at FROM notification_channels WHERE id = ?')
    .get(okId) as { last_test_at: string | null };
  assert.ok(channel.last_test_at);

  const failWorld = await createProductionContext(t, 404);
  const failId = seedTestChannel(failWorld.context, '测试失败', `${failWorld.hook.url}/fail`);
  const failRes = await failWorld.context.request(
    'POST',
    `/api/v1/notification-channels/${failId}/actions/test`,
  );
  assert.equal(failRes.statusCode, 200, failRes.payload);
  assert.equal(json(failRes).data.ok, false);
  assert.equal(json(failRes).data.errorKind, 'http_4xx');
  const failRows = testRows(failWorld.context);
  assert.equal(failRows.length, 1, '失败也只写 1 条');
  assert.equal(failRows[0].result, 'failed');
  assert.equal(failRows[0].attempts, 1);
  assert.match(failRows[0].reason, /HTTP 404/);
  assert.equal(failRows[0].reason.includes('upstream error body'), false);
  assert.equal(failRows[0].channel_id, failId);
  assert.equal(json(failRes).data.deliveryId, failRows[0].id);
  assert.equal(failWorld.hook.requests, 1);

  const results = failWorld.context.db
    .prepare("SELECT DISTINCT result FROM notification_deliveries WHERE event_type = 'test'")
    .all() as Array<{ result: string }>;
  assert.deepEqual(
    results.map((row) => row.result),
    ['failed'],
  );
});

test('草稿测试：成功/不可达各 1 条、channel_id 可空、不保存渠道配置、单次尝试', async (t) => {
  const { context, hook } = await createProductionContext(t, 200);
  const channelsBefore = Number(
    (context.db.prepare('SELECT COUNT(*) AS n FROM notification_channels').get() as { n: number })
      .n,
  );
  const draft = await context.request('POST', '/api/v1/notification-channels/actions/test', {
    body: { name: '草稿渠道', type: 'webhook', url: `${hook.url}/draft` },
  });
  assert.equal(draft.statusCode, 200, draft.payload);
  assert.equal(json(draft).data.ok, true);
  const okRows = testRows(context);
  assert.equal(okRows.length, 1);
  assert.equal(okRows[0].result, 'sent');
  assert.equal(okRows[0].attempts, 1);
  assert.equal(okRows[0].channel_id, null);
  assert.equal(okRows[0].channel_name, '草稿渠道（未保存）');
  assert.equal(json(draft).data.deliveryId, okRows[0].id);
  assert.equal(hook.requests, 1);
  const channelsAfter = Number(
    (context.db.prepare('SELECT COUNT(*) AS n FROM notification_channels').get() as { n: number })
      .n,
  );
  assert.equal(channelsAfter, channelsBefore, '草稿测试不落库渠道配置');

  const started = Date.now();
  const refused = await context.request('POST', '/api/v1/notification-channels/actions/test', {
    body: { name: '不可达', type: 'webhook', url: 'http://127.0.0.1:1/nope' },
  });
  const elapsed = Date.now() - started;
  assert.equal(refused.statusCode, 200, refused.payload);
  assert.equal(json(refused).data.ok, false);
  assert.equal(json(refused).data.errorKind, 'connect');
  assert.ok(elapsed < 3000, `测试通知不重试：${elapsed}ms`);
  const allRows = testRows(context);
  assert.equal(allRows.length, 2);
  assert.equal(allRows[1].result, 'failed');
  assert.equal(allRows[1].attempts, 1);
  assert.equal(allRows[1].channel_id, null);
  assert.ok(allRows[1].duration_ms >= 0);
});

test('配置不可用写 1 条失败记录；旧类型 409 不写记录', async (t) => {
  const { context } = await createProductionContext(t, 200);
  const missing = seedChannel(context.db, context.key as Buffer, {
    name: '配置不可用',
    type: 'webhook',
    enabled: 1,
    events: ['mcp_check_failed'],
    config_encrypted: 'not-a-valid-cipher',
  });
  const res = await context.request(
    'POST',
    `/api/v1/notification-channels/${missing.id}/actions/test`,
  );
  assert.equal(res.statusCode, 200, res.payload);
  assert.equal(json(res).data.ok, false);
  assert.equal(json(res).data.errorKind, 'secret_unavailable');
  const rows = testRows(context);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].result, 'failed');
  assert.equal(rows[0].attempts, 1);
  assert.equal(rows[0].channel_id, missing.id);
  assert.equal(json(res).data.deliveryId, rows[0].id);

  const legacy = seedChannel(context.db, context.key as Buffer, {
    name: '旧类型',
    type: 'slack',
    enabled: 1,
    events: ['mcp_check_failed'],
    config: { type: 'slack', url: 'http://127.0.0.1:1/legacy' },
  });
  const legacyRes = await context.request(
    'POST',
    `/api/v1/notification-channels/${legacy.id}/actions/test`,
  );
  assert.equal(legacyRes.statusCode, 409, legacyRes.payload);
  assert.equal(testRows(context).length, 1, '旧类型 409 不产生记录');
});
