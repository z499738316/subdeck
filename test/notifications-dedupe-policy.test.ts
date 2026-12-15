/*
 * B 批 2/3 M2：去重窗口设置生效、事件×对象×渠道键、专用事件口径保留与清理安全。
 * 临时 DATA_DIR + 本地 127.0.0.1 回环 Webhook 桩 + 可控时钟；不真实外发。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';

process.env.VM_ENABLED = '0';

const { initDb } = await import('../src/platform/db.js');
const { generateSecretKey } = await import('../src/platform/crypto.js');
const { createB3bCrypto } = await import('../src/modules/b3b/crypto.js');
const { createNotificationDispatcher, eventChannelKey } =
  await import('../src/modules/b6a/notifications.js');
const { buildSourceSyncFailurePayload } = await import('../src/modules/b6a/monitor-notify.js');
const { buildSubscriptionThresholdPayload } =
  await import('../src/modules/b3c/subscription/notify.js');
const { seedChannel } = await import('./helpers/b3b-seed.ts');

const MIN = 60_000;

interface World {
  db: ReturnType<typeof initDb>['db'];
  key: Buffer;
  crypto: { decryptSecret: (value: unknown) => string | null };
  cleanup: () => void;
}

interface Hook {
  url: string;
  paths: string[];
  close: () => Promise<void>;
}

function createWorld(t: TestContext): World {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-notify-dedupe-'));
  fs.chmodSync(dir, 0o700);
  const keyPath = path.join(dir, 'secret.key');
  const key = generateSecretKey(keyPath);
  const { db } = initDb({ dataDir: dir });
  const b3bCrypto = createB3bCrypto(keyPath);
  const world: World = {
    db,
    key,
    crypto: { decryptSecret: (value) => b3bCrypto.decryptSecret(String(value)) },
    cleanup: () => {
      try {
        db.close();
      } catch {
        /* ignore */
      }
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
  t.after(() => world.cleanup());
  return world;
}

async function startHook(t: TestContext): Promise<Hook> {
  const paths: string[] = [];
  const server = http.createServer((req, res) => {
    const url = String(req.url || '/');
    paths.push(url);
    req.resume();
    req.on('end', () => {
      const failed = url.includes('fail');
      res.writeHead(failed ? 404 : 200, { 'content-type': 'application/json' });
      res.end(failed ? 'not found' : '{"ok":true}');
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
  return { url: `http://127.0.0.1:${port}`, paths, close: async () => {} };
}

function seedWebhook(
  world: World,
  url: string,
  name: string,
  events: string[] = ['mcp_check_failed'],
) {
  return seedChannel(world.db, world.key, {
    name,
    type: 'webhook',
    events,
    config: { type: 'webhook', url },
  });
}

function makeDispatcher(world: World, nowRef: { value: number }) {
  return createNotificationDispatcher({
    db: world.db,
    crypto: world.crypto,
    clock: () => nowRef.value,
  });
}

function setDedupe(world: World, value: string) {
  world.db
    .prepare(
      `INSERT INTO settings (key, value) VALUES ('notification_dedupe_minutes', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    )
    .run(value);
}

function deliver(
  dispatcher: ReturnType<typeof createNotificationDispatcher>,
  eventType: string,
  eventKey: string,
  extra: Record<string, unknown> = {},
) {
  return dispatcher.dispatch({
    eventType,
    eventKey,
    objectName: `OBJ-${eventKey}`,
    title: '标题',
    message: '正文',
    ...extra,
  });
}

function deliveryRows(world: World, objectName?: string) {
  return (
    objectName
      ? world.db
          .prepare('SELECT * FROM notification_deliveries WHERE object_name = ? ORDER BY id ASC')
          .all(objectName)
      : world.db.prepare('SELECT * FROM notification_deliveries ORDER BY id ASC').all()
  ) as Array<{ result: string; attempts: number; channel_id: number }>;
}

function stateRows(world: World, eventType: string) {
  return world.db
    .prepare('SELECT * FROM notification_event_state WHERE event_type = ? ORDER BY event_key')
    .all(eventType) as Array<{
    event_key: string;
    object_name: string;
    last_dispatched_at: string;
  }>;
}

test('默认 10 分钟窗口：窗口内同键同渠道不重复，窗口外可再发，非法设置回退 10', async (t) => {
  const world = createWorld(t);
  const hook = await startHook(t);
  seedWebhook(world, `${hook.url}/a`, 'A');
  const nowRef = { value: Date.parse('2026-12-16T00:00:00.000Z') };
  const dispatcher = makeDispatcher(world, nowRef);
  const t0 = nowRef.value;
  deliver(dispatcher, 'mcp_check_failed', 'k');
  await dispatcher.flush(1000);
  assert.equal(hook.paths.length, 1);
  nowRef.value += 9 * MIN;
  const dup = deliver(dispatcher, 'mcp_check_failed', 'k');
  await dispatcher.flush(500);
  assert.equal(hook.paths.length, 1, '窗口内不重复投递');
  assert.equal(dup.deduped, true);
  assert.equal(deliveryRows(world, 'OBJ-k').length, 1, '去重不新增发送记录');
  nowRef.value = t0 + 10 * MIN;
  deliver(dispatcher, 'mcp_check_failed', 'k');
  await dispatcher.flush(500);
  assert.equal(hook.paths.length, 2, '窗口外可再次发送');
  assert.equal(deliveryRows(world, 'OBJ-k').length, 2);

  setDedupe(world, 'bad');
  nowRef.value += 11 * MIN;
  deliver(dispatcher, 'mcp_check_failed', 'invalid-a');
  await dispatcher.flush(500);
  nowRef.value += 9 * MIN;
  deliver(dispatcher, 'mcp_check_failed', 'invalid-a');
  await dispatcher.flush(500);
  assert.equal(hook.paths.length, 3, '非法设置回退 10 分钟仍抑制');
});

test('修改设置为 1/60 分钟立即生效且边界正确', async (t) => {
  const world = createWorld(t);
  const hook = await startHook(t);
  seedWebhook(world, `${hook.url}/a`, 'A');
  const nowRef = { value: Date.parse('2026-12-16T00:00:00.000Z') };
  const dispatcher = makeDispatcher(world, nowRef);
  setDedupe(world, '1');
  deliver(dispatcher, 'mcp_check_failed', 'one');
  await dispatcher.flush(500);
  nowRef.value += 59_000;
  deliver(dispatcher, 'mcp_check_failed', 'one');
  await dispatcher.flush(500);
  assert.equal(hook.paths.length, 1, '59s 仍在 1 分钟窗口内');
  nowRef.value += 2_000;
  deliver(dispatcher, 'mcp_check_failed', 'one');
  await dispatcher.flush(500);
  assert.equal(hook.paths.length, 2, '超过 1 分钟后可再次发送');

  setDedupe(world, '60');
  const base = nowRef.value;
  deliver(dispatcher, 'mcp_check_failed', 'sixty');
  await dispatcher.flush(500);
  nowRef.value = base + 59 * MIN;
  deliver(dispatcher, 'mcp_check_failed', 'sixty');
  await dispatcher.flush(500);
  assert.equal(hook.paths.length, 3, '60 分钟窗口内不重复');
  nowRef.value = base + 60 * MIN;
  deliver(dispatcher, 'mcp_check_failed', 'sixty');
  await dispatcher.flush(500);
  assert.equal(hook.paths.length, 4, '60 分钟后可再次发送');
});

test('渠道独立：A 成功 B 失败后仅补 B；新增渠道 C 窗口内仍收到；失败不锁后续', async (t) => {
  const world = createWorld(t);
  const hook = await startHook(t);
  const chA = seedWebhook(world, `${hook.url}/a`, 'A');
  const chB = seedWebhook(world, `${hook.url}/fail`, 'B');
  const nowRef = { value: Date.parse('2026-12-16T00:00:00.000Z') };
  const dispatcher = makeDispatcher(world, nowRef);
  const first = deliver(dispatcher, 'mcp_check_failed', 'k');
  await dispatcher.flush(1500);
  assert.equal(first.matched, 2);
  assert.equal(hook.paths.filter((p) => p === '/a').length, 1);
  assert.equal(hook.paths.filter((p) => p === '/fail').length, 1);
  const keys = stateRows(world, 'mcp_check_failed').map((row) => row.event_key);
  assert.deepEqual(keys, [eventChannelKey(chA.id, 'k')], '仅成功渠道保留去重状态');

  nowRef.value += 5 * MIN;
  const retry = deliver(dispatcher, 'mcp_check_failed', 'k');
  await dispatcher.flush(1500);
  assert.equal(retry.matched, 1, 'A 命中窗口，仅 B 重新尝试');
  assert.equal(hook.paths.filter((p) => p === '/a').length, 1);
  assert.equal(hook.paths.filter((p) => p === '/fail').length, 2);
  const rows = deliveryRows(world, 'OBJ-k');
  assert.equal(rows.length, 3, 'A 1 条 + B 2 条；去重不发记录');

  const chC = seedWebhook(world, `${hook.url}/c`, 'C');
  nowRef.value += 1 * MIN;
  const withC = deliver(dispatcher, 'mcp_check_failed', 'k');
  await dispatcher.flush(1500);
  assert.equal(withC.matched, 2, '窗口内新增 C 与仍未成功的 B 均收到，A 被去重');
  assert.equal(hook.paths.filter((p) => p === '/a').length, 1, 'A 仍不重复');
  assert.equal(hook.paths.filter((p) => p === '/c').length, 1, '新增 C 收到');
  assert.equal(hook.paths.filter((p) => p === '/fail').length, 3, 'B 失败未锁死继续重试');
  assert.deepEqual(
    stateRows(world, 'mcp_check_failed')
      .map((row) => row.event_key)
      .sort(),
    [eventChannelKey(chA.id, 'k'), eventChannelKey(chC.id, 'k')].sort(),
  );
  void chB;
});

test('并发同步触发同一事件不会双发（原子占位）；不同事件键互不抑制', async (t) => {
  const world = createWorld(t);
  const hook = await startHook(t);
  seedWebhook(world, `${hook.url}/a`, 'A');
  const nowRef = { value: Date.parse('2026-12-16T00:00:00.000Z') };
  const dispatcher = makeDispatcher(world, nowRef);
  const r1 = deliver(dispatcher, 'mcp_check_failed', 'same');
  const r2 = deliver(dispatcher, 'mcp_check_failed', 'same');
  await dispatcher.flush(1000);
  assert.equal(r1.queued, 1);
  assert.equal(r2.deduped, true);
  assert.equal(hook.paths.length, 1, '并发触发只发一次');
  deliver(dispatcher, 'mcp_check_failed', 'other');
  await dispatcher.flush(1000);
  assert.equal(hook.paths.length, 2, '不同事件键独立');
});

test('去重键含渠道且编码无碰撞；清理清除全部渠道且不误删其他键/LIKE 字符/旧键', async (t) => {
  const world = createWorld(t);
  const hook = await startHook(t);
  const chA = seedWebhook(world, `${hook.url}/a`, 'A', [
    'mcp_check_failed',
    'book_source_check_failed',
  ]);
  const chB = seedWebhook(world, `${hook.url}/b`, 'B');
  const nowRef = { value: Date.parse('2026-12-16T00:00:00.000Z') };
  const dispatcher = makeDispatcher(world, nowRef);
  setDedupe(world, '60');
  const tricky = ['a%b', 'a_b', 'a:b', 'a|b', 'a b', '中文'];
  for (const key of tricky) {
    deliver(dispatcher, 'mcp_check_failed', key);
    await dispatcher.flush(500);
  }
  world.db
    .prepare(
      `INSERT INTO notification_event_state (event_type, event_key, object_name, last_dispatched_at)
       VALUES ('mcp_check_failed', '1|m', 'legacy', ?)`,
    )
    .run(new Date(nowRef.value).toISOString());
  const all = stateRows(world, 'mcp_check_failed');
  assert.ok(all.some((row) => row.event_key === eventChannelKey(chA.id, 'a%b')));
  assert.ok(all.some((row) => row.event_key === eventChannelKey(chB.id, 'a%b')));
  assert.ok(
    all.some((row) => row.event_key === '1|m'),
    '旧键保留（不迁移）',
  );
  dispatcher.clearEventState('mcp_check_failed', 'a%b');
  const after = stateRows(world, 'mcp_check_failed');
  assert.equal(
    after.some((row) => row.event_key.includes(encodeURIComponent('a%b'))),
    false,
  );
  for (const key of ['a_b', 'a:b', 'a|b', 'a b', '中文']) {
    assert.ok(
      after.some((row) => row.event_key === eventChannelKey(chA.id, key)),
      `清理 a%b 不得影响 ${key}`,
    );
  }
  assert.ok(after.some((row) => row.event_key === '1|m'));
  // 仅清理目标事件类型，不跨事件类型删除。
  deliver(dispatcher, 'book_source_check_failed', 'a%b');
  await dispatcher.flush(500);
  dispatcher.clearEventState('mcp_check_failed', 'a%b');
  assert.ok(
    stateRows(world, 'book_source_check_failed').some(
      (row) => row.event_key === eventChannelKey(chA.id, 'a%b'),
    ),
  );
});

async function checkDedicated(
  world: World,
  dispatcher: ReturnType<typeof createNotificationDispatcher>,
  hook: Hook,
  nowRef: { value: number },
  type: string,
  payload: Record<string, unknown>,
  intervalMs: number,
) {
  const before = hook.paths.length;
  deliver(dispatcher, type, 'same', payload);
  await dispatcher.flush(500);
  assert.equal(hook.paths.length, before + 1, `${type} 首次发送`);
  nowRef.value += 2 * MIN;
  deliver(dispatcher, type, 'same', payload);
  await dispatcher.flush(500);
  assert.equal(hook.paths.length, before + 1, `${type} 专用窗口内不重复（不受 1 分钟设置影响）`);
  nowRef.value += intervalMs + MIN;
  deliver(dispatcher, type, 'same', payload);
  await dispatcher.flush(500);
  assert.equal(hook.paths.length, before + 2, `${type} 专用窗口后可再次发送`);
  void world;
}

test('专用事件口径不随设置变化：来源同步 24h、订阅阈值 24h、AI 30min、节点骤降 6h、状态机 0', async (t) => {
  const world = createWorld(t);
  const hook = await startHook(t);
  seedWebhook(world, `${hook.url}/a`, 'A', [
    'mcp_check_failed',
    'source_sync_failed',
    'subscription_threshold',
    'ai_gateway_error_burst',
    'subscription_nodes_dropped',
    'service_down',
  ]);
  const nowRef = { value: Date.parse('2026-12-16T00:00:00.000Z') };
  const dispatcher = makeDispatcher(world, nowRef);
  setDedupe(world, '1');
  const sync = buildSourceSyncFailurePayload(
    { id: 7, name: '资源', kind: 'rules', source_url: 'https://example.test' },
    new Error('timeout'),
  );
  assert.equal(sync.minIntervalMinutes, 24 * 60);
  const sub = buildSubscriptionThresholdPayload({ name: 'sub' }, {
    check: { status: 'ok', noFlow: false, upload: 90, download: 20, total: 100, expire: 0 },
    percent: 110,
    expire: { known: false, expired: false, daysLeft: null, noExpiry: false },
    flowHit: true,
    expireHit: false,
  } as never);
  assert.equal(sub.minIntervalMinutes, 24 * 60);
  const cases: Array<[string, Record<string, unknown>, number]> = [
    ['source_sync_failed', sync, 24 * 60 * MIN],
    ['subscription_threshold', sub, 24 * 60 * MIN],
    ['ai_gateway_error_burst', { minIntervalMinutes: 30 }, 30 * MIN],
    ['subscription_nodes_dropped', { minIntervalMinutes: 6 * 60 }, 6 * 60 * MIN],
  ];
  for (const [type, payload, intervalMs] of cases) {
    await checkDedicated(world, dispatcher, hook, nowRef, type, payload, intervalMs);
  }
  const before = hook.paths.length;
  deliver(dispatcher, 'service_down', 'svc', { minIntervalMinutes: 0 });
  await dispatcher.flush(500);
  deliver(dispatcher, 'service_down', 'svc', { minIntervalMinutes: 0 });
  await dispatcher.flush(500);
  assert.equal(hook.paths.length, before + 2, '状态机 minIntervalMinutes=0 不参与通用去重');
});
