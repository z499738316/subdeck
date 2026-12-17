/*
 * B 批 2/3 M13：慢探测不阻塞其他监控；全局在途上限 10；同一监控最多 1 个周期；
 * 超限顺延按到期顺序公平处理；停止调度后不再启动新周期。
 * 注入假探测（门控 Promise），不真实探测外部目标。
 */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';

process.env.VM_ENABLED = '0';

const { initDb } = await import('../src/platform/db.js');
const { generateSecretKey } = await import('../src/platform/crypto.js');
const { createB4Crypto } = await import('../src/modules/b4/common/crypto.js');
const { createMonitorStore } = await import('../src/modules/b4/monitors/store.js');
const { runMonitorCycle, startMonitorScheduler } =
  await import('../src/modules/b6a/tasks-monitor.js');
const { seedMonitor } = await import('./helpers/b4-fixtures.ts');

type MonitorCycleContext = Parameters<typeof runMonitorCycle>[0];
type FakeRequest = EventEmitter & { destroy: () => void; end: () => void };
type FakeResponse = EventEmitter & {
  statusCode: number;
  headers: Record<string, string>;
  socket: { getPeerCertificate: () => null };
  destroy: () => void;
};
type Callback = (response: FakeResponse) => void;

interface ProbeStub {
  httpRequest: (options: Record<string, unknown>, callback: Callback) => FakeRequest;
  requests: string[];
  active: number;
  maxActive: number;
  holdPaths: Set<string>;
  held: Map<string, Array<{ callback: Callback }>>;
  delayMs: number;
  release: (pathPrefix: string, status?: number) => number;
}

function createProbeStub(): ProbeStub {
  const stub: ProbeStub = {
    requests: [],
    active: 0,
    maxActive: 0,
    holdPaths: new Set(),
    held: new Map(),
    delayMs: 0,
    release(prefix: string, status = 200): number {
      let count = 0;
      for (const [key, list] of stub.held) {
        if (!key.startsWith(prefix)) continue;
        for (const item of list.splice(0)) {
          respond(item.callback, status);
          count += 1;
        }
      }
      return count;
    },
    httpRequest: () => {
      throw new Error('unused');
    },
  };
  const respond = (callback: Callback, status = 200) => {
    const res = new EventEmitter() as FakeResponse;
    res.statusCode = status;
    res.headers = {};
    res.socket = { getPeerCertificate: () => null };
    res.destroy = () => {
      stub.active = Math.max(0, stub.active - 1);
    };
    callback(res);
    setImmediate(() => {
      res.emit('data', Buffer.from('ok'));
      setImmediate(() => {
        res.emit('end');
        stub.active = Math.max(0, stub.active - 1);
      });
    });
  };
  stub.httpRequest = probeHttpRequest(stub, respond);
  return stub;
}

function probeHttpRequest(
  stub: ProbeStub,
  respond: (callback: Callback, status?: number) => void,
): ProbeStub['httpRequest'] {
  return (options, callback) => {
    const pathName = String(options.path || '/');
    const req = new EventEmitter() as FakeRequest;
    req.destroy = () => {};
    req.end = () => {
      stub.requests.push(pathName);
      stub.active += 1;
      stub.maxActive = Math.max(stub.maxActive, stub.active);
      if (stub.holdPaths.has(pathName)) {
        const list = stub.held.get(pathName) || [];
        list.push({ callback });
        stub.held.set(pathName, list);
        return;
      }
      if (stub.delayMs > 0) setTimeout(() => respond(callback), stub.delayMs);
      else setImmediate(() => respond(callback));
    };
    return req;
  };
}

function createWorld(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-monitor-sched-'));
  fs.chmodSync(dir, 0o700);
  const keyPath = path.join(dir, 'secret.key');
  const key = generateSecretKey(keyPath);
  const { db } = initDb({ dataDir: dir });
  const crypto = createB4Crypto(keyPath);
  const store = createMonitorStore({ db, crypto });
  const world = {
    dir,
    key,
    db,
    store,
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

function seedHttpMonitor(
  world: ReturnType<typeof createWorld>,
  name: string,
  pathName: string,
  nowMs: number,
) {
  const { id } = seedMonitor(world.db, world.key, {
    name,
    type: 'http',
    target: `http://192.0.2.7:8080${pathName}`,
    status: 'pending',
    notify: false,
    enabled: true,
    retries: 0,
    timeoutSeconds: 5,
    intervalSeconds: 60,
    lastCheckedAt: new Date(nowMs - 3600_000).toISOString(),
  });
  return id;
}

function makeCtx(
  world: ReturnType<typeof createWorld>,
  stub: ProbeStub,
  nowRef: { value: number },
): MonitorCycleContext {
  const store = world.store;
  return {
    db: world.db,
    services: {
      b4: {
        monitors: {
          store: {
            decryptMonitorTarget: (row: unknown) =>
              store.decryptMonitorTarget(row as Parameters<typeof store.decryptMonitorTarget>[0]),
          },
        },
      },
    },
    monitorProbeDeps: {
      now: () => nowRef.value,
      httpRequest: stub.httpRequest,
      capability: { checked: true, supported: false },
    },
    clock: () => nowRef.value,
    log: { warn() {} },
    stopped: new Set<string>(),
    timers: new Map<string, NodeJS.Timeout>(),
  } as unknown as MonitorCycleContext;
}

function heartbeatCount(world: ReturnType<typeof createWorld>, id: number): number {
  return Number(
    (
      world.db
        .prepare('SELECT COUNT(*) AS n FROM service_heartbeats WHERE monitor_id = ?')
        .get(id) as { n: number }
    ).n,
  );
}

async function waitFor(check: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
  }
  assert.fail('等待条件超时');
}

test('慢探测 A 在途时：B/C 到期仍正常探测写入心跳，A 不被重复启动', async (t) => {
  const world = createWorld(t);
  const stub = createProbeStub();
  stub.holdPaths.add('/slow-a');
  const nowRef = { value: Date.now() };
  const a = seedHttpMonitor(world, 'A', '/slow-a', nowRef.value);
  const aCtx = makeCtx(world, stub, nowRef);
  const slowCycle = runMonitorCycle(aCtx);
  await waitFor(() => stub.requests.includes('/slow-a'));
  assert.equal(heartbeatCount(world, a), 0, 'A 慢探测尚未完成');

  const b = seedHttpMonitor(world, 'B', '/fast-b', nowRef.value);
  const c = seedHttpMonitor(world, 'C', '/fast-c', nowRef.value);
  nowRef.value += 5000;
  const second = await runMonitorCycle(aCtx);
  assert.equal(second, 2, 'B/C 在 A 慢探测期间被探测');
  assert.equal(heartbeatCount(world, b), 1);
  assert.equal(heartbeatCount(world, c), 1);
  assert.equal(heartbeatCount(world, a), 0);
  assert.equal(stub.requests.filter((p) => p === '/slow-a').length, 1, 'A 同时最多 1 个周期');
  assert.equal(stub.held.get('/slow-a')?.length, 1);

  stub.release('/slow-a');
  await slowCycle;
  assert.equal(heartbeatCount(world, a), 1, 'A 完成后只写 1 条心跳');
});

test('调度器 tick：慢探测不阻塞后续 tick 启动其他到期监控', async (t) => {
  const world = createWorld(t);
  const stub = createProbeStub();
  stub.holdPaths.add('/slow-a');
  const nowRef = { value: Date.now() };
  const a = seedHttpMonitor(world, 'A', '/slow-a', nowRef.value);
  const ctx = makeCtx(world, stub, nowRef);
  const tracked: Promise<unknown>[] = [];
  ctx.trackPromise = (promise) => tracked.push(promise);
  t.mock.timers.enable({ apis: ['setInterval'] });
  t.after(() => t.mock.timers.reset());
  startMonitorScheduler(ctx);
  await waitFor(() => stub.requests.includes('/slow-a'));
  assert.equal(tracked.length, 1);
  const b = seedHttpMonitor(world, 'B', '/fast-b', nowRef.value);
  const c = seedHttpMonitor(world, 'C', '/fast-c', nowRef.value);
  nowRef.value += 5000;
  t.mock.timers.tick(5000);
  await waitFor(() => heartbeatCount(world, b) === 1 && heartbeatCount(world, c) === 1);
  assert.equal(tracked.length, 2, '新 tick 正常启动');
  assert.equal(heartbeatCount(world, a), 0);
  assert.equal(stub.requests.filter((p) => p === '/slow-a').length, 1);
  stub.release('/slow-a');
  await Promise.allSettled(tracked);
  assert.equal(heartbeatCount(world, a), 1);
  ctx.stopped.add('monitor-scheduler');
  const timer = ctx.timers.get('monitor-scheduler');
  if (timer) clearInterval(timer);
  const countAfterStop = tracked.length;
  t.mock.timers.tick(15_000);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(tracked.length, countAfterStop, '停止后不再启动新 tick');
});

test('全局在途探测周期 ≤10；超限到期项顺延下一轮并公平处理', async (t) => {
  const world = createWorld(t);
  const stub = createProbeStub();
  stub.delayMs = 30;
  const nowRef = { value: Date.now() };
  const ids: number[] = [];
  for (let index = 0; index < 12; index += 1) {
    ids.push(seedHttpMonitor(world, `M-${index}`, `/p-${index}`, nowRef.value));
  }
  const ctx = makeCtx(world, stub, nowRef);
  const first = runMonitorCycle(ctx);
  await waitFor(() => stub.requests.length === 10);
  assert.equal(stub.maxActive, 10, '同时在途达到上限 10 但不超过');
  const second = await runMonitorCycle(ctx);
  assert.equal(second, 0, '在途已满时本轮顺延');
  await first;
  assert.ok(stub.maxActive <= 10);
  assert.equal(stub.requests.length, 10);
  for (const id of ids.slice(0, 10)) assert.equal(heartbeatCount(world, id), 1);
  for (const id of ids.slice(10)) assert.equal(heartbeatCount(world, id), 0);

  const third = await runMonitorCycle(ctx);
  assert.equal(third, 2, '顺延项在后续 tick 被处理');
  for (const id of ids) assert.equal(heartbeatCount(world, id), 1, '每项只写 1 条心跳');
  assert.equal(stub.requests.length, 12);
  assert.ok(stub.maxActive <= 10);
});

test('停止调度后不再启动新周期', async (t) => {
  const world = createWorld(t);
  const stub = createProbeStub();
  const nowRef = { value: Date.now() };
  seedHttpMonitor(world, 'S', '/s', nowRef.value);
  const ctx = makeCtx(world, stub, nowRef);
  const tracked: Promise<unknown>[] = [];
  ctx.trackPromise = (promise) => tracked.push(promise);
  t.mock.timers.enable({ apis: ['setInterval'] });
  t.after(() => t.mock.timers.reset());
  startMonitorScheduler(ctx);
  await waitFor(() => stub.requests.length === 1);
  await Promise.allSettled(tracked);
  const before = tracked.length;
  ctx.stopped.add('monitor-scheduler');
  const timer = ctx.timers.get('monitor-scheduler');
  if (timer) clearInterval(timer);
  t.mock.timers.tick(15_000);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(tracked.length, before, '停止后 tick 不再启动新周期');
  assert.equal(stub.requests.length, 1);
});

test('调度/关闭信号中止在途 HTTP 探测：不等待超时、不写心跳/不发通知', async (t) => {
  const world = createWorld(t);
  const stub = createProbeStub();
  stub.holdPaths.add('/abort-me');
  const nowRef = { value: Date.now() };
  const id = seedHttpMonitor(world, 'Abort', '/abort-me', nowRef.value);
  const ctx = makeCtx(world, stub, nowRef);
  const controller = new AbortController();
  (ctx as unknown as { signal?: AbortSignal }).signal = controller.signal;
  const cycle = runMonitorCycle(ctx);
  await waitFor(() => stub.requests.includes('/abort-me'));
  assert.equal(stub.requests.length, 1);
  controller.abort();
  const count = await cycle;
  assert.equal(count, 0, '已取消探测不计入本轮完成数');
  assert.equal(heartbeatCount(world, id), 0, '取消后不得写迟到心跳');
});
