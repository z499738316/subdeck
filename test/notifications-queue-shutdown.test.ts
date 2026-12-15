/*
 * B 批 2/3 M6：有界并发 4/等待队列 100、队列满 skipped、关闭停止接收/取消队列/预算内中止在途。
 * 本地回环阻塞桩 + 临时 DATA_DIR；不真实外发。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Database } from 'node:sqlite';
import test from 'node:test';
import type { TestContext } from 'node:test';

process.env.VM_ENABLED = '0';

const { initDb } = await import('../src/platform/db.js');
const { generateSecretKey } = await import('../src/platform/crypto.js');
const { createB3bCrypto } = await import('../src/modules/b3b/crypto.js');
const { createNotificationDispatcher, NOTIFY_CONCURRENCY, NOTIFY_QUEUE_LIMIT } =
  await import('../src/modules/b6a/notifications.js');
const timingModule = await import('../src/modules/notifications/delivery/timing.js');
const { cleanupResources } = await import('../src/modules/b6a/lifecycle.js');
const { seedChannel } = await import('./helpers/b3b-seed.ts');

interface Hook {
  url: string;
  auto: boolean;
  delayMs: number;
  active: number;
  maxActive: number;
  paths: string[];
  pending: Array<{ res: http.ServerResponse; path: string }>;
  releaseAll: () => void;
  close: () => Promise<void>;
}

function createWorld(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-notify-queue-'));
  fs.chmodSync(dir, 0o700);
  const keyPath = path.join(dir, 'secret.key');
  const key = generateSecretKey(keyPath);
  const { db, dbPath } = initDb({ dataDir: dir });
  const b3bCrypto = createB3bCrypto(keyPath);
  const world = {
    key,
    db,
    dbPath,
    crypto: { decryptSecret: (value: unknown) => b3bCrypto.decryptSecret(String(value)) },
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
  const hook = {
    url: '',
    auto: false,
    delayMs: 0,
    active: 0,
    maxActive: 0,
    paths: [] as string[],
    pending: [] as Array<{ res: http.ServerResponse; path: string }>,
    releaseAll(): void {
      for (const item of hook.pending.splice(0)) {
        if (!item.res.writableEnded) {
          item.res.writeHead(200, { 'content-type': 'application/json' });
          item.res.end('{"ok":true}');
        }
      }
    },
    close: async () => {},
  };
  const finish = (res: http.ServerResponse) => {
    if (!res.writableEnded) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    }
  };
  const server = http.createServer((req, res) => {
    const url = String(req.url || '/');
    hook.active += 1;
    hook.maxActive = Math.max(hook.maxActive, hook.active);
    hook.paths.push(url);
    req.resume();
    res.on('close', () => {
      hook.active = Math.max(0, hook.active - 1);
    });
    if (hook.auto) {
      if (hook.delayMs > 0) setTimeout(() => finish(res), hook.delayMs);
      else finish(res);
      return;
    }
    hook.pending.push({ res, path: url });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  hook.url = `http://127.0.0.1:${port}`;
  hook.close = () =>
    new Promise<void>((resolve) => {
      hook.releaseAll();
      server.closeAllConnections?.();
      server.close(() => resolve());
    });
  t.after(() => hook.close());
  return hook;
}

function seedHookChannel(world: ReturnType<typeof createWorld>, hook: Hook, name: string) {
  return seedChannel(world.db, world.key, {
    name,
    type: 'webhook',
    enabled: 1,
    events: ['mcp_check_failed'],
    config: { type: 'webhook', url: `${hook.url}/${encodeURIComponent(name)}` },
  }).id;
}

function deliveries(world: ReturnType<typeof createWorld>, eventType = 'mcp_check_failed') {
  return world.db
    .prepare('SELECT * FROM notification_deliveries WHERE event_type = ? ORDER BY id ASC')
    .all(eventType) as Array<{
    id: number;
    result: string;
    reason: string;
    attempts: number;
    duration_ms: number;
    channel_id: number | null;
    channel_name: string;
  }>;
}

async function waitFor(check: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
  }
  assert.fail('等待条件超时');
}

function dispatchEvent(
  dispatcher: ReturnType<typeof createNotificationDispatcher>,
  eventKey: string,
) {
  return dispatcher.dispatch({
    eventType: 'mcp_check_failed',
    eventKey,
    objectName: `OBJ-${eventKey}`,
    title: '标题',
    message: '正文',
  });
}

test('并发上限 4、队列上限 100：超队列写 skipped（队列已满）、并发观测 ≤4、去重状态不锁死', async (t) => {
  const world = createWorld(t);
  const hook = await startHook(t);
  assert.equal(NOTIFY_CONCURRENCY, 4);
  assert.equal(NOTIFY_QUEUE_LIMIT, 100);
  const total = NOTIFY_CONCURRENCY + NOTIFY_QUEUE_LIMIT + 1;
  const ids: number[] = [];
  for (let index = 0; index < total; index += 1) {
    ids.push(seedHookChannel(world, hook, `ch-${index}`));
  }
  const dispatcher = createNotificationDispatcher({ db: world.db, crypto: world.crypto });
  const started = Date.now();
  const result = dispatchEvent(dispatcher, 'burst');
  assert.ok(Date.now() - started < 200, 'dispatch 异步返回不阻塞调用方');
  assert.equal(result.matched, total);
  assert.equal(result.queued, 104);
  assert.equal(result.skipped, 1);
  await waitFor(() => hook.paths.length === 4);
  assert.equal(hook.maxActive, 4, '同时最多 4 个在途');
  hook.auto = true;
  hook.releaseAll();
  await waitFor(() => deliveries(world).length === total, 10_000);
  assert.ok(hook.maxActive <= 4, `并发峰值 ${hook.maxActive} 不得超过 4`);
  const rows = deliveries(world);
  const skipped = rows.filter((row) => row.result === 'skipped');
  assert.equal(skipped.length, 1);
  assert.equal(skipped[0].reason, '队列已满');
  assert.equal(skipped[0].attempts, 0);
  assert.equal(skipped[0].duration_ms, 0);
  assert.equal(skipped[0].channel_id, ids[total - 1]);
  assert.equal(hook.paths.includes(`/${encodeURIComponent(`ch-${total - 1}`)}`), false);
  assert.equal(rows.filter((row) => row.result === 'sent').length, 104);
  assert.equal(hook.paths.length, 104);
  // 被丢弃渠道未记成功去重状态：同事件再次派发只补发该渠道。
  const retry = dispatchEvent(dispatcher, 'burst');
  assert.equal(retry.matched, 1, '仅溢出的渠道未记去重状态');
  await waitFor(() => deliveries(world).length === total + 1);
  assert.equal(hook.paths.length, 105);
});

test('关闭：停止接收、队列写 skipped（服务关闭, attempts=0）、在途 500ms 预算后中止写 skipped', async (t) => {
  const world = createWorld(t);
  const hook = await startHook(t);
  for (let index = 0; index < 10; index += 1) seedHookChannel(world, hook, `s-${index}`);
  const dispatcher = createNotificationDispatcher({ db: world.db, crypto: world.crypto });
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  t.after(() => process.off('unhandledRejection', onUnhandled));
  dispatchEvent(dispatcher, 'close-inflight');
  await waitFor(() => hook.paths.length === 4);
  const started = Date.now();
  await dispatcher.close(500);
  const elapsed = Date.now() - started;
  assert.ok(elapsed >= 400 && elapsed < 1500, `关闭应受 500ms 预算约束：${elapsed}ms`);
  const rows = deliveries(world);
  assert.equal(rows.length, 10, '每个已接受任务都有结果记录');
  const queuedSkip = rows.filter((row) => row.reason === '服务关闭' && row.attempts === 0);
  const inflightSkip = rows.filter((row) => row.reason === '服务关闭' && row.attempts === 1);
  assert.equal(queuedSkip.length, 6, '队列中未开始任务写 skipped attempts=0');
  assert.equal(inflightSkip.length, 4, '在途超时中止写 skipped attempts=1');
  for (const row of [...queuedSkip, ...inflightSkip]) {
    assert.equal(row.result, 'skipped');
    assert.ok(row.duration_ms >= 0);
  }
  assert.equal(
    queuedSkip.every((row) => row.duration_ms === 0),
    true,
  );

  const after = dispatchEvent(dispatcher, 'after-close');
  assert.equal(after.queued, 0);
  assert.equal(after.closing, true, '关闭后拒绝新派发');
  await dispatcher.close(100);
  await new Promise<void>((resolve) => setTimeout(resolve, 50));
  assert.equal(deliveries(world).length, 10, '关闭后不再产生记录');
  assert.equal(unhandled.length, 0, '不产生未处理 rejection');
});

test('关闭预算内完成的在途任务按真实结果写 sent，不写 skipped', async (t) => {
  const world = createWorld(t);
  const hook = await startHook(t);
  hook.auto = true;
  hook.delayMs = 120;
  seedHookChannel(world, hook, 'fast-close');
  const dispatcher = createNotificationDispatcher({ db: world.db, crypto: world.crypto });
  dispatchEvent(dispatcher, 'fast-close-key');
  await waitFor(() => hook.paths.length === 1);
  const started = Date.now();
  await dispatcher.close(500);
  assert.ok(Date.now() - started < 500);
  const rows = deliveries(world);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].result, 'sent');
  assert.equal(rows[0].attempts, 1);
  assert.equal(rows[0].reason, '');
  assert.ok(rows[0].duration_ms >= 100);
});

test('关闭中止重试 sleep：不等待 1s/4s 定时器，写 skipped 与已尝试次数，关闭后不再重试', async (t) => {
  const world = createWorld(t);
  let retryRequests = 0;
  const server = http.createServer((req, res) => {
    retryRequests += 1;
    req.resume();
    req.on('end', () => {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end('fail');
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
  seedChannel(world.db, world.key, {
    name: 'retry-sleep',
    type: 'webhook',
    enabled: 1,
    events: ['mcp_check_failed'],
    config: { type: 'webhook', url: `http://127.0.0.1:${port}/fail` },
  });
  timingModule.setNotificationTimingForTest({ retryDelaysMs: [1000, 4000] });
  t.after(() => timingModule.resetNotificationTimingForTest());
  const dispatcher = createNotificationDispatcher({ db: world.db, crypto: world.crypto });
  dispatchEvent(dispatcher, 'retry-sleep-key');
  await waitFor(() => retryRequests === 1);
  const started = Date.now();
  await dispatcher.close(100);
  assert.ok(Date.now() - started < 500, '不得等待 1s/4s 重试定时器');
  await new Promise<void>((resolve) => setTimeout(resolve, 1100));
  assert.equal(retryRequests, 1, '关闭后不再发起重试');
  const rows = deliveries(world);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].result, 'skipped');
  assert.equal(rows[0].reason, '服务关闭');
  assert.equal(rows[0].attempts, 1);
});

test('lifecycle cleanupResources 调用 notifier.close(500) 并在关库前完成', async (t) => {
  const events: string[] = [];
  const fakeDb = {
    close: () => {
      events.push('db.close');
    },
  };
  await cleanupResources(
    {
      db: fakeDb as never,
      notifier: {
        close: async (timeoutMs: number) => {
          events.push(`notifier.close:${timeoutMs}`);
        },
        flush: async () => {
          events.push('notifier.flush');
        },
      },
      flushVm: async () => {
        events.push('vm.flush');
      },
    },
    { budgetMs: 5000 },
  );
  assert.deepEqual(events, ['notifier.close:500', 'vm.flush', 'db.close']);
  void t;
});

test('lifecycle budgetMs=150：按剩余预算关闭通知，关库前真实 dispatcher 已写 skipped 终态记录且无未处理 rejection', async (t) => {
  const world = createWorld(t);
  const hook = await startHook(t);
  seedHookChannel(world, hook, 'slow-150');
  const dispatcher = createNotificationDispatcher({ db: world.db, crypto: world.crypto });
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  t.after(() => process.off('unhandledRejection', onUnhandled));
  dispatchEvent(dispatcher, 'budget-150-key');
  await waitFor(() => hook.paths.length === 1);
  const started = Date.now();
  await cleanupResources(
    {
      db: world.db,
      notifier: dispatcher,
      stopEmbedded: () => {},
      flushVm: () => {},
    },
    { budgetMs: 150 },
  );
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 150 + 250, `关闭应在预算+固定余量内完成：${elapsed}ms`);
  // cleanupResources 已关库；用独立只读连接核对已接受任务的终态记录确实落库。
  const readRows = () => {
    const disk = new Database(world.dbPath, { readOnly: true });
    try {
      return disk
        .prepare(
          "SELECT result, reason, attempts FROM notification_deliveries WHERE event_type = 'mcp_check_failed'",
        )
        .all() as Array<{ result: string; reason: string; attempts: number }>;
    } finally {
      disk.close();
    }
  };
  const rows = readRows();
  const skipped = rows.filter((row) => row.result === 'skipped');
  assert.equal(skipped.length, 1, '已接受任务必须恰好有 1 条终态记录');
  assert.equal(skipped[0].reason, '服务关闭');
  assert.equal(skipped[0].attempts, 1);
  await new Promise<void>((resolve) => setTimeout(resolve, 50));
  assert.equal(unhandled.length, 0, '不产生未处理 rejection');
  assert.equal(readRows().length, rows.length, '关库后不再有迟到记录写入');
});
