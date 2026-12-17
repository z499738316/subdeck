/*
 * B6a 返工 F1：服务监控调度（HTTP/TCP/Ping）+ 状态变化通知真实落库。
 *
 * 全部使用临时 DATA_DIR/secret.key；只连本机私网地址或 127.0.0.1 回环
 * （私网字面量由 target-guard 允许，回环被纯探测链 fail-closed 阻断，用于
 * 证明 resolver 注入不产生外呼），不访问真实外网。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import type { MonitorLike, NotifyResult } from '../src/modules/b6a/monitor-notify.js';
import type { SqlValue } from '../src/types/db.js';

process.env.VM_ENABLED = '0';

const { initDb } = await import('../src/platform/db.js');
const { generateSecretKey } = await import('../src/platform/crypto.js');
const { createB4Crypto } = await import('../src/modules/b4/common/crypto.js');
const { createMonitorStore } = await import('../src/modules/b4/monitors/store.js');
const { createB3bCrypto } = await import('../src/modules/b3b/crypto.js');
const { createNotificationDispatcher } = await import('../src/modules/b6a/notifications.js');
const { applyProbeResultTx, runMonitorCycle } = await import('../src/modules/b6a/tasks-monitor.js');
const { processStatusChange, sendMaintenanceEndedNotification } =
  await import('../src/modules/b6a/monitor-notify.js');
const { seedMonitor } = await import('./helpers/b4-fixtures.ts');
const { seedChannel } = await import('./helpers/b3b-seed.ts');

type MonitorCycleContext = Parameters<typeof runMonitorCycle>[0];
type MonitorServices = NonNullable<MonitorCycleContext['services']>;
type World = ReturnType<typeof createWorld>;
type TestServer = { port: number; url: string; close: () => Promise<void> };
type HeartbeatRow = {
  status: SqlValue;
  attempts: SqlValue;
  http_status: SqlValue;
  error_type: SqlValue;
  [key: string]: SqlValue;
};

const TIME = () => Date.now();
let sequence = 0;

function uniqueName(label: string) {
  sequence += 1;
  return `R6A-MON-${process.pid}-${sequence}-${label}`;
}

function privateIpv4() {
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries || []) {
      if (entry.family === 'IPv4' && !entry.internal) return entry.address;
    }
  }
  return '';
}

const PRIVATE_IP = privateIpv4();

function createWorld() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-b6a-mon-'));
  fs.chmodSync(dir, 0o700);
  const keyPath = path.join(dir, 'secret.key');
  const key = generateSecretKey(keyPath);
  const { db } = initDb({ dataDir: dir });
  const crypto = createB4Crypto(keyPath);
  const store = createMonitorStore({ db, crypto });
  return {
    dir,
    key,
    keyPath,
    db,
    store,
    cleanup() {
      try {
        db.close();
      } catch {
        /* ignore */
      }
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function makeCtx(
  world: World,
  {
    deps = {},
    notificationDelivery = null,
  }: {
    deps?: Record<string, unknown>;
    notificationDelivery?: MonitorServices['notificationDelivery'];
  } = {},
): MonitorCycleContext {
  // 边界：B4 store 的行类型与 B6a seam 的行视图形参不同，运行期同一行对象。
  const store = world.store;
  const services: MonitorServices = {
    b4: {
      monitors: {
        store: {
          decryptMonitorTarget: (row) =>
            store.decryptMonitorTarget(row as Parameters<typeof store.decryptMonitorTarget>[0]),
        },
      },
    },
    notificationDelivery,
  };
  return {
    db: world.db,
    services,
    monitorProbeDeps: {
      now: TIME,
      // 默认不触发真实 ping 能力检测；Ping 用例显式覆盖。
      getPingCapability: () => ({
        supported: false,
        reason: 'missing',
        checkedAt: Date.now(),
        checked: true,
      }),
      ...deps,
    } as MonitorCycleContext['monitorProbeDeps'],
    clock: TIME,
    log: { warn() {} } as MonitorCycleContext['log'],
    stopped: new Set<string>(),
    timers: new Map<string, NodeJS.Timeout>(),
  } as MonitorCycleContext;
}

/** 边界：dispatcher seam 接受 SQL 值；该列运行期恒为 TEXT，按字符串解密。 */
function notificationCrypto(world: World) {
  const crypto = createB3bCrypto(world.keyPath);
  return {
    decryptSecret: (payload: unknown) => crypto.decryptSecret(String(payload)),
  };
}

function startHttpServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
  host: string,
): Promise<TestServer> {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler);
    server.once('error', reject);
    server.listen(0, host, () => {
      resolve({
        port: (server.address() as AddressInfo).port,
        url: `http://${host}:${(server.address() as AddressInfo).port}`,
        close: () => new Promise((done) => server.close(done as () => void)),
      });
    });
  });
}

function heartbeatRows(world: World, monitorId: unknown) {
  return world.db
    .prepare('SELECT * FROM service_heartbeats WHERE monitor_id = ? ORDER BY id ASC')
    .all(Number(monitorId)) as HeartbeatRow[];
}

function monitorRow(world: World, monitorId: unknown) {
  return world.db
    .prepare('SELECT * FROM service_monitors WHERE id = ?')
    .get(Number(monitorId)) as MonitorLike;
}

function makeDueAgain(world: World, monitorId: unknown) {
  const stale = new Date(Date.now() - 180_000).toISOString();
  world.db
    .prepare('UPDATE service_monitors SET last_checked_at = ? WHERE id = ?')
    .run(stale, Number(monitorId));
}

function deliveryRows(world: World, objectName: string) {
  return world.db
    .prepare('SELECT * FROM notification_deliveries WHERE object_name = ? ORDER BY id ASC')
    .all(objectName);
}

async function setupHttpNotifyWorld(t: TestContext, { mode = 500 }: { mode?: number } = {}) {
  const world = createWorld();
  t.after(() => world.cleanup());
  const name = uniqueName('http');
  const state = { mode };
  const server = await startHttpServer((req, res) => {
    res.writeHead(state.mode, { 'content-type': 'text/plain' });
    res.end('probe');
  }, PRIVATE_IP);
  t.after(() => server.close());
  const hookBodies: string[] = [];
  const hook = await startHttpServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      hookBodies.push(Buffer.concat(chunks).toString('utf8'));
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{}');
    });
  }, PRIVATE_IP);
  t.after(() => hook.close());
  const dispatcher = createNotificationDispatcher({
    db: world.db,
    crypto: notificationCrypto(world),
  });
  seedChannel(world.db, world.key, {
    name: uniqueName('hook'),
    type: 'webhook',
    events: ['service_down', 'service_recovered'],
    config: { type: 'webhook', url: `${hook.url}/notify` },
  });
  const { id } = seedMonitor(world.db, world.key, {
    name,
    group: '核心',
    type: 'http',
    target: `http://${PRIVATE_IP}:${server.port}/health`,
    method: 'GET',
    expectedStatus: 200,
    retries: 1,
    timeoutSeconds: 5,
    notify: true,
    status: 'pending',
  });
  return {
    world,
    id,
    name,
    server,
    hookBodies,
    dispatcher,
    ctx: makeCtx(world, {
      notificationDelivery: dispatcher as MonitorServices['notificationDelivery'],
    }),
    setMode: (next: number) => {
      state.mode = next;
    },
  };
}

test('HTTP：500 重试写 down 心跳并真实派发 service_down', { skip: !PRIVATE_IP }, async (t) => {
  const { world, id, name, server, hookBodies, dispatcher, ctx } = await setupHttpNotifyWorld(t);
  assert.equal(await runMonitorCycle(ctx), 1);
  await dispatcher.flush(5000);
  const beats = heartbeatRows(world, id);
  assert.equal(beats.length, 1, '一个周期只写一条心跳');
  assert.equal(beats[0].status, 'down');
  assert.equal(beats[0].attempts, 2, 'retries=1 时 1+N 次尝试');
  assert.equal(beats[0].http_status, 500);
  assert.equal(beats[0].error_type, 'http_status');
  assert.equal(monitorRow(world, id).status, 'down');
  assert.equal(monitorRow(world, id).last_notified_status, 'down');
  const deliveries = deliveryRows(world, name);
  assert.equal(deliveries.length, 1, 'service_down 必须真实落 notification_deliveries');
  assert.equal(deliveries[0].event_type, 'service_down');
  assert.equal(deliveries[0].result, 'sent');
  assert.equal(hookBodies.length, 1);
  const body = JSON.parse(hookBodies[0]);
  assert.equal(body.event, 'service_down');
  assert.match(body.message, /离线/);
  for (const forbidden of [PRIVATE_IP, String(server.port), '/health', 'http://']) {
    assert.equal(body.message.includes(forbidden), false, `通知正文不得含 ${forbidden}`);
  }
});

test('HTTP：down→up 恢复派发 service_recovered', { skip: !PRIVATE_IP }, async (t) => {
  const { world, id, name, hookBodies, dispatcher, ctx, setMode } = await setupHttpNotifyWorld(t);
  assert.equal(await runMonitorCycle(ctx), 1);
  await dispatcher.flush(5000);
  setMode(200);
  makeDueAgain(world, id);
  // 旧语义：两条通知至少间隔 60 秒；把上次通知时间拨回冷却期外再测恢复。
  world.db
    .prepare('UPDATE service_monitors SET last_notified_at = ? WHERE id = ?')
    .run(new Date(Date.now() - 120_000).toISOString(), id);
  assert.equal(await runMonitorCycle(ctx), 1);
  await dispatcher.flush(5000);
  const beats = heartbeatRows(world, id);
  assert.equal(beats.length, 2);
  assert.equal(beats[1].status, 'up');
  assert.equal(monitorRow(world, id).status, 'up');
  assert.equal(monitorRow(world, id).last_notified_status, 'up');
  const deliveries = deliveryRows(world, name);
  assert.equal(deliveries.length, 2);
  assert.equal(deliveries[1].event_type, 'service_recovered');
  assert.equal(hookBodies.length, 2);
  assert.equal(JSON.parse(hookBodies[1]).event, 'service_recovered');
});

test(
  'HTTP：retries/expectedStatus：第一次 500 第二次 200 判 up、attempts=2、单心跳',
  {
    skip: !PRIVATE_IP,
  },
  async (t) => {
    const world = createWorld();
    t.after(() => world.cleanup());
    const name = uniqueName('retry');
    let calls = 0;
    const server = await startHttpServer((req, res) => {
      calls += 1;
      res.writeHead(calls === 1 ? 500 : 200, { 'content-type': 'text/plain' });
      res.end('x');
    }, PRIVATE_IP);
    t.after(() => server.close());
    const { id } = seedMonitor(world.db, world.key, {
      name,
      type: 'http',
      target: `http://${PRIVATE_IP}:${server.port}/`,
      method: 'GET',
      expectedStatus: 200,
      retries: 1,
      timeoutSeconds: 5,
      notify: true,
      status: 'pending',
    });
    assert.equal(await runMonitorCycle(makeCtx(world)), 1);
    const beats = heartbeatRows(world, id);
    assert.equal(beats.length, 1);
    assert.equal(beats[0].status, 'up');
    assert.equal(beats[0].attempts, 2);
    assert.equal(beats[0].http_status, 200);
    assert.equal(monitorRow(world, id).status, 'up');
    assert.equal(monitorRow(world, id).last_notified_status, 'up', 'pending→up 静默不发送');
  },
);

test('TCP：开放端口 up、关闭端口 down，两条心跳与状态翻转', { skip: !PRIVATE_IP }, async (t) => {
  const world = createWorld();
  t.after(() => world.cleanup());
  const name = uniqueName('tcp');
  const tcpServer = net.createServer((socket) => socket.end());
  await new Promise<void>((resolve, reject) => {
    tcpServer.once('error', reject);
    tcpServer.listen(0, PRIVATE_IP, resolve);
  });
  const port = (tcpServer.address() as AddressInfo).port;
  const { id } = seedMonitor(world.db, world.key, {
    name,
    type: 'tcp',
    target: `${PRIVATE_IP}:${port}`,
    timeoutSeconds: 3,
    retries: 0,
    notify: false,
    status: 'pending',
  });
  const ctx = makeCtx(world);
  assert.equal(await runMonitorCycle(ctx), 1);
  assert.equal(monitorRow(world, id).status, 'up');
  assert.equal(heartbeatRows(world, id).length, 1);
  await new Promise((done) => tcpServer.close(done));
  makeDueAgain(world, id);
  assert.equal(await runMonitorCycle(ctx), 1);
  const beats = heartbeatRows(world, id);
  assert.equal(beats.length, 2);
  assert.equal(beats[1].status, 'down');
  assert.equal(monitorRow(world, id).status, 'down');
  assert.ok(['refused', 'reset'].includes(beats[1].error_type as string));
});

test(
  'Ping：能力支持时写 up 心跳；能力不支持标记 unsupported 且不写心跳/不通知',
  {
    skip: !PRIVATE_IP,
  },
  async (t) => {
    const world = createWorld();
    t.after(() => world.cleanup());
    const supportedName = uniqueName('ping-up');
    const unsupportedName = uniqueName('ping-off');
    let pingCalls = 0;
    const supportedDeps = {
      getPingCapability: () => ({
        supported: true,
        reason: '',
        checkedAt: Date.now(),
        checked: true,
      }),
      ensurePingCapability: async () => ({ supported: true, checked: true, checkedAt: Date.now() }),
      binary: '/bin/ping',
      pingRunner: async () => {
        pingCalls += 1;
        return { ok: true, responseMs: 2 };
      },
    };
    const supported = seedMonitor(world.db, world.key, {
      name: supportedName,
      type: 'ping',
      target: PRIVATE_IP,
      timeoutSeconds: 3,
      retries: 0,
      notify: false,
      status: 'pending',
    });
    assert.equal(await runMonitorCycle(makeCtx(world, { deps: supportedDeps })), 1);
    assert.equal(monitorRow(world, supported.id).status, 'up');
    assert.equal(heartbeatRows(world, supported.id).length, 1);
    assert.equal(pingCalls, 1);

    const unsupported = seedMonitor(world.db, world.key, {
      name: unsupportedName,
      type: 'ping',
      target: PRIVATE_IP,
      timeoutSeconds: 3,
      retries: 0,
      notify: false,
      status: 'pending',
    });
    const unsupportedDeps = {
      getPingCapability: () => ({
        supported: false,
        reason: 'missing',
        checkedAt: Date.now(),
        checked: true,
      }),
      ensurePingCapability: async () => ({ supported: false, checked: true }),
    };
    assert.equal(await runMonitorCycle(makeCtx(world, { deps: unsupportedDeps })), 1);
    assert.equal(monitorRow(world, unsupported.id).status, 'unsupported');
    assert.equal(heartbeatRows(world, unsupported.id).length, 0);
    assert.equal(pingCalls, 1, 'unsupported 不得调用 pingRunner');
  },
);

test('unsupported 行不挤占普通探测槽位：10 个 unsupported + 1 个 HTTP 仍处理 HTTP', async (t) => {
  const world = createWorld();
  t.after(() => world.cleanup());
  const stale = new Date(Date.now() - 10 * 60_000).toISOString();
  for (let index = 0; index < 10; index += 1) {
    seedMonitor(world.db, world.key, {
      name: uniqueName(`unsupported-${index}`),
      type: 'ping',
      target: PRIVATE_IP,
      status: 'unsupported',
      lastCheckedAt: stale,
      timeoutSeconds: 1,
      retries: 0,
      notify: false,
    });
  }
  const http = seedMonitor(world.db, world.key, {
    name: uniqueName('http-after-unsupported'),
    type: 'http',
    target: 'http://192.0.2.10:9/',
    timeoutSeconds: 1,
    retries: 0,
    notify: false,
    status: 'pending',
  });
  const processed = await runMonitorCycle(makeCtx(world));
  assert.equal(processed, 3, '只处理 2 个 unsupported 复检 + 1 个 HTTP');
  assert.equal(heartbeatRows(world, http.id).length, 1, 'HTTP 不得被 unsupported 挡住');
  assert.equal(monitorRow(world, http.id).status, 'down');
});

test('落库事务竞态：target_version 变化或已停用时不写心跳', async (t) => {
  const world = createWorld();
  t.after(() => world.cleanup());
  const { id } = seedMonitor(world.db, world.key, {
    name: uniqueName('race'),
    type: 'http',
    target: 'http://192.0.2.10:9/',
    status: 'pending',
  });
  const input: Parameters<typeof applyProbeResultTx>[1] = {
    monitorId: id,
    targetVersion: 1,
    status: 'up',
    checkedAt: new Date().toISOString(),
    responseMs: 5,
    attempts: 1,
    errorType: '',
    httpStatus: 200,
    certExpiresAt: null,
    redirects: 0,
  };
  assert.equal(applyProbeResultTx(world.db, input).applied, true);
  assert.equal(heartbeatRows(world, id).length, 1);
  world.db.prepare('UPDATE service_monitors SET target_version = 2 WHERE id = ?').run(id);
  assert.deepEqual(applyProbeResultTx(world.db, input), { applied: false });
  assert.equal(heartbeatRows(world, id).length, 1, 'target_version 变化后丢弃在途结果');
  world.db.prepare('UPDATE service_monitors SET enabled = 0 WHERE id = ?').run(id);
  assert.deepEqual(applyProbeResultTx(world.db, { ...input, targetVersion: 2 }), {
    applied: false,
  });
  assert.equal(heartbeatRows(world, id).length, 1, '停用后丢弃在途结果');
});

test(
  '0 全局 fetch：探测链只走注入依赖，resolver 返回回环地址被 fail-closed 阻断',
  {
    skip: !PRIVATE_IP,
  },
  async (t) => {
    const world = createWorld();
    t.after(() => world.cleanup());
    let serverHits = 0;
    const server = await startHttpServer((req, res) => {
      serverHits += 1;
      res.writeHead(200);
      res.end('ok');
    }, PRIVATE_IP);
    t.after(() => server.close());
    const localName = uniqueName('local');
    const blockedName = uniqueName('blocked');
    seedMonitor(world.db, world.key, {
      name: localName,
      type: 'http',
      target: `http://${PRIVATE_IP}:${server.port}/`,
      timeoutSeconds: 3,
      retries: 0,
      status: 'pending',
    });
    const blocked = seedMonitor(world.db, world.key, {
      name: blockedName,
      type: 'http',
      target: 'http://monitor.invalid:9/',
      timeoutSeconds: 3,
      retries: 0,
      status: 'pending',
    });
    const resolver = async () => [{ address: '127.0.0.1', family: 4 }];
    const originalFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = () => {
      fetchCalls += 1;
      throw new Error('global fetch must not be used');
    };
    try {
      const processed = await runMonitorCycle(makeCtx(world, { deps: { resolver } }));
      assert.equal(processed, 2);
      assert.equal(fetchCalls, 0, 'runMonitorCycle 不得使用全局 fetch');
      assert.equal(serverHits, 1, '只有本机私网目标被实际连接');
      assert.equal(monitorRow(world, blocked.id).status, 'down');
      assert.equal(heartbeatRows(world, blocked.id)[0].error_type, 'blocked_target');
    } finally {
      globalThis.fetch = originalFetch;
    }
  },
);

test('通知渠道全部失败：清空已通知状态，允许下次重试', async (t) => {
  const world = createWorld();
  t.after(() => world.cleanup());
  const { id } = seedMonitor(world.db, world.key, {
    name: uniqueName('notify-fail'),
    type: 'http',
    target: 'http://192.0.2.10:9/',
    notify: true,
    status: 'up',
    lastNotifiedStatus: 'up',
    lastNotifiedAt: new Date(Date.now() - 120_000).toISOString(),
  });
  const outcome = processStatusChange({
    db: world.db,
    notify: (payload) => {
      payload.onSettled?.({ delivered: false });
      return { queued: 1 };
    },
    monitor: monitorRow(world, id),
    prevStatus: 'up',
    nextStatus: 'down',
    result: { ok: false, errorType: 'http_status', httpStatus: 500, attempts: 1 } as NotifyResult,
    nowMs: Date.now(),
    log: { warn() {} },
  });
  assert.equal(outcome.result, 'success', '已提交渠道仍返回 success');
  const row = monitorRow(world, id);
  assert.equal(row.last_notified_status, '', '投递失败不得保留已通知状态');
  assert.equal(row.last_notify_result, 'failed');
  assert.match(String(row.last_notify_detail), /投递失败/);
});

test('通知渠道投递成功：写入已通知状态', async (t) => {
  const world = createWorld();
  t.after(() => world.cleanup());
  const { id } = seedMonitor(world.db, world.key, {
    name: uniqueName('notify-ok'),
    type: 'http',
    target: 'http://192.0.2.10:9/',
    notify: true,
    status: 'up',
    lastNotifiedStatus: 'up',
    lastNotifiedAt: new Date(Date.now() - 120_000).toISOString(),
  });
  processStatusChange({
    db: world.db,
    notify: (payload) => {
      payload.onSettled?.({ delivered: true });
      return { queued: 1 };
    },
    monitor: monitorRow(world, id),
    prevStatus: 'up',
    nextStatus: 'down',
    result: { ok: false, errorType: 'http_status', httpStatus: 500, attempts: 1 } as NotifyResult,
    nowMs: Date.now(),
    log: { warn() {} },
  });
  const row = monitorRow(world, id);
  assert.equal(row.last_notified_status, 'down');
  assert.equal(row.last_notify_result, 'success');
});

function assertSkippedDetail(world: World, monitorId: unknown, expected: string): void {
  const row = monitorRow(world, monitorId);
  assert.equal(row.last_notify_result, 'skipped');
  assert.equal(row.last_notify_detail, expected);
  assert.ok(String(row.last_notify_detail ?? '').trim().length > 0, 'skipped 必须落库非空 detail');
  assert.ok(!String(row.last_notify_detail).includes('http'), 'detail 不得包含上游 URL/地址');
  assert.ok(!String(row.last_notify_detail).includes('token'), 'detail 不得包含 token');
}

test('skipped 路径 detail 非空：无渠道/无匹配', async (t) => {
  const world = createWorld();
  t.after(() => world.cleanup());
  const old = new Date(Date.now() - 120_000).toISOString();
  const base = {
    type: 'http',
    target: 'http://192.0.2.10:9/',
    notify: true,
    enabled: true,
    status: 'up',
    lastNotifiedStatus: 'up',
    lastNotifiedAt: old,
  } as const;

  const noDispatch = seedMonitor(world.db, world.key, {
    ...base,
    name: uniqueName('skip-no-dispatch'),
  });
  const noDispatchOutcome = processStatusChange({
    db: world.db,
    notify: null,
    monitor: monitorRow(world, noDispatch.id),
    prevStatus: 'up',
    nextStatus: 'down',
    result: { errorType: 'http_status' } as NotifyResult,
    nowMs: Date.now(),
    log: { warn() {} },
  });
  assert.equal(noDispatchOutcome.result, 'skipped');
  assert.equal(noDispatchOutcome.detail, '没有启用且订阅服务通知的渠道');
  assertSkippedDetail(world, noDispatch.id, '没有启用且订阅服务通知的渠道');

  const noMatch = seedMonitor(world.db, world.key, {
    ...base,
    name: uniqueName('skip-no-match'),
  });
  const noMatchOutcome = processStatusChange({
    db: world.db,
    notify: () => ({ matched: 0, queued: 0 }),
    monitor: monitorRow(world, noMatch.id),
    prevStatus: 'up',
    nextStatus: 'down',
    result: { errorType: 'http_status' } as NotifyResult,
    nowMs: Date.now(),
    log: { warn() {} },
  });
  assert.equal(noMatchOutcome.result, 'skipped');
  assertSkippedDetail(world, noMatch.id, '没有启用且订阅服务通知的渠道');
});

test('skipped 路径 detail 非空：冷却', async (t) => {
  const world = createWorld();
  t.after(() => world.cleanup());
  const old = new Date(Date.now() - 120_000).toISOString();
  const base = {
    type: 'http',
    target: 'http://192.0.2.10:9/',
    notify: true,
    enabled: true,
    status: 'up',
    lastNotifiedStatus: 'up',
    lastNotifiedAt: old,
  } as const;

  const cooldownAt = new Date(Date.now() - 30_000).toISOString();
  const cooldown = seedMonitor(world.db, world.key, {
    ...base,
    name: uniqueName('skip-cooldown'),
    status: 'down',
    lastNotifiedAt: cooldownAt,
  });
  world.db
    .prepare("UPDATE service_monitors SET last_notified_status = 'up' WHERE id = ?")
    .run(cooldown.id);
  let cooldownCalls = 0;
  const cooldownNotify = () => {
    cooldownCalls += 1;
    return { matched: 1, queued: 1 };
  };
  const cooldownOutcome = processStatusChange({
    db: world.db,
    notify: cooldownNotify,
    monitor: monitorRow(world, cooldown.id),
    prevStatus: 'down',
    nextStatus: 'down',
    result: { errorType: 'http_status' } as NotifyResult,
    nowMs: Date.now(),
    log: { warn() {} },
  });
  assert.equal(cooldownOutcome.result, 'skipped');
  assert.equal(cooldownCalls, 0);
  assertSkippedDetail(world, cooldown.id, '通知冷却中，稍后补发');
});

test('skipped 路径 detail 非空：监控项通知关闭/停用', async (t) => {
  const world = createWorld();
  t.after(() => world.cleanup());
  const old = new Date(Date.now() - 120_000).toISOString();
  const base = {
    type: 'http',
    target: 'http://192.0.2.10:9/',
    notify: true,
    enabled: true,
    status: 'up',
    lastNotifiedStatus: 'up',
    lastNotifiedAt: old,
  } as const;

  const notifyOff = seedMonitor(world.db, world.key, {
    ...base,
    name: uniqueName('skip-notify-off'),
    notify: false,
  });
  const notifyOffOutcome = processStatusChange({
    db: world.db,
    notify: null,
    monitor: monitorRow(world, notifyOff.id),
    prevStatus: 'up',
    nextStatus: 'down',
    result: { errorType: 'http_status' } as NotifyResult,
    nowMs: Date.now(),
    log: { warn() {} },
  });
  assert.equal(notifyOffOutcome.result, 'skipped');
  assertSkippedDetail(world, notifyOff.id, '监控项通知已关闭');

  const disabled = seedMonitor(world.db, world.key, {
    ...base,
    name: uniqueName('skip-disabled'),
    enabled: false,
  });
  const disabledOutcome = processStatusChange({
    db: world.db,
    notify: null,
    monitor: monitorRow(world, disabled.id),
    prevStatus: 'up',
    nextStatus: 'down',
    result: { errorType: 'http_status' } as NotifyResult,
    nowMs: Date.now(),
    log: { warn() {} },
  });
  assert.equal(disabledOutcome.result, 'skipped');
  assertSkippedDetail(world, disabled.id, '监控项通知已关闭');
});

test('首次成功静默记录路径 detail 非空', (t) => {
  const world = createWorld();
  t.after(() => world.cleanup());
  const first = seedMonitor(world.db, world.key, {
    name: uniqueName('first-success'),
    type: 'http',
    target: 'http://192.0.2.10:9/',
    notify: true,
    enabled: true,
    status: 'up',
    lastNotifiedStatus: '',
  });
  const firstOutcome = processStatusChange({
    db: world.db,
    notify: null,
    monitor: monitorRow(world, first.id),
    prevStatus: 'pending',
    nextStatus: 'up',
    result: { responseMs: 12 } as NotifyResult,
    nowMs: Date.now(),
    log: { warn() {} },
  });
  assert.equal(firstOutcome.result, 'none');
  const firstRow = monitorRow(world, first.id);
  assert.equal(firstRow.last_notify_result, 'none');
  assert.equal(firstRow.last_notify_detail, '首次成功，未发送通知');
  assert.ok(String(firstRow.last_notify_detail ?? '').trim().length > 0);
});

test('维护结束补发跳过路径 detail 非空', (t) => {
  const world = createWorld();
  t.after(() => world.cleanup());
  const old = new Date(Date.now() - 120_000).toISOString();
  const endedNotifyOff = seedMonitor(world.db, world.key, {
    name: uniqueName('ending-notify-off'),
    type: 'http',
    target: 'http://192.0.2.10:9/',
    notify: false,
    enabled: true,
    status: 'down',
    lastErrorType: 'http_status',
    lastNotifiedStatus: '',
    lastNotifiedAt: old,
  });
  const endedOutcome = sendMaintenanceEndedNotification({
    db: world.db,
    notify: null,
    monitor: monitorRow(world, endedNotifyOff.id),
    nowMs: Date.now(),
  });
  assert.equal(endedOutcome.result, 'skipped');
  assertSkippedDetail(world, endedNotifyOff.id, '监控项通知已关闭');

  const endedNoChannel = seedMonitor(world.db, world.key, {
    name: uniqueName('ending-no-channel'),
    type: 'http',
    target: 'http://192.0.2.10:9/',
    notify: true,
    enabled: true,
    status: 'down',
    lastErrorType: 'http_status',
    lastNotifiedStatus: '',
    lastNotifiedAt: old,
  });
  const endedNoChannelOutcome = sendMaintenanceEndedNotification({
    db: world.db,
    notify: null,
    monitor: monitorRow(world, endedNoChannel.id),
    nowMs: Date.now(),
  });
  assert.equal(endedNoChannelOutcome.result, 'skipped');
  assertSkippedDetail(world, endedNoChannel.id, '没有启用且订阅服务通知的渠道');
});
