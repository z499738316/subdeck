/*
 * 4.5.0 主机告警闭环：离线/恢复 + 资源阈值（AC-01、AC-02、AC-07、AC-08）。
 *
 * 全部使用临时 DATA_DIR/secret.key；判定用可控 nowMs 与记录型 dispatch 直接驱动，
 * 不等待真实 30 秒 tick、不真实外发；最后一组用真实通知派发器 + 本机回环捕获验证
 * 未订阅不发送、订阅后能收到，并断言正文脱敏。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { NotifyPayload } from '../src/modules/b6a/monitor-notify.js';

process.env.VM_ENABLED = '0';

const { initDb } = await import('../src/platform/db.js');
const { generateSecretKey } = await import('../src/platform/crypto.js');
const { createB3bCrypto } = await import('../src/modules/b3b/crypto.js');
const { createNotificationDispatcher } = await import('../src/modules/b6a/notifications.js');
const { setNotificationTimingForTest, resetNotificationTimingForTest } =
  await import('../src/modules/notifications/delivery/timing.js');
const { HOST_OFFLINE_WINDOW_MS, createHostAlertState, runHostAlertCycle } =
  await import('../src/modules/b6a/host-alerts.js');
const { seedHost, seedHostSample } = await import('./helpers/b4-fixtures.ts');
const { seedChannel } = await import('./helpers/b3b-seed.ts');

type World = ReturnType<typeof createWorld>;
type CycleOptions = NonNullable<Parameters<typeof runHostAlertCycle>[0]>;
type HostDispatch = NonNullable<CycleOptions['dispatch']>;
type HostState = NonNullable<CycleOptions['state']>;
type AlertPayload = {
  eventType: string;
  eventKey: string;
  objectName: string;
  title: string;
  message: string;
  onSettled?:
    ((outcome: { delivered?: boolean; matched?: number; queued?: number }) => void) | null;
};
type AlertOverrides = {
  enabledAt?: number;
  cpu?: number;
  memory?: number;
  disk?: number;
  load?: number;
  duration?: number;
};
type HostOverrides = {
  name?: string;
  group?: string;
  lastSeenMs?: number;
  lastSample?: { cpuCores: number } | null;
  alert?: AlertOverrides;
};
type SampleOverrides = {
  cpuPct?: number;
  memoryPct?: number;
  memTotalBytes?: number;
  memUsedBytes?: number;
  diskPct?: number;
  load1?: number;
};
type DeliveryRow = { result: string; reason: string; attempts: number };

const MINUTE = 60_000;
const BASE = Date.UTC(2026, 11, 7, 0, 0, 0);
let sequence = 0;

function uniqueName(label: string) {
  sequence += 1;
  return `ALERT-${process.pid}-${sequence}-${label}`;
}

function createWorld() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-host-alerts-'));
  fs.chmodSync(dir, 0o700);
  const keyPath = path.join(dir, 'secret.key');
  const key = generateSecretKey(keyPath);
  const { db } = initDb({ dataDir: dir });
  return {
    dir,
    key,
    keyPath,
    db,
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

function makeHost(world: World, overrides: HostOverrides = {}) {
  const name = overrides.name || uniqueName('host');
  const token = `hk_${(process.pid.toString(16) + String(++sequence).padStart(6, '0')).padEnd(32, '0').slice(0, 32)}`;
  const host = seedHost(world.db, world.key, {
    name,
    group: overrides.group ?? '',
    token,
    lastSeenMs: overrides.lastSeenMs ?? BASE,
    lastSample: overrides.lastSample ?? null,
  });
  if (overrides.alert) {
    world.db
      .prepare(
        `UPDATE hosts SET alert_enabled = 1, alert_enabled_at_ms = ?,
           alert_cpu_pct = ?, alert_memory_pct = ?, alert_disk_pct = ?,
           alert_load_per_core = ?, alert_duration_minutes = ?
         WHERE id = ?`,
      )
      .run(
        overrides.alert.enabledAt ?? BASE,
        overrides.alert.cpu ?? 90,
        overrides.alert.memory ?? 90,
        overrides.alert.disk ?? 90,
        overrides.alert.load ?? 2,
        overrides.alert.duration ?? 5,
        host.id,
      );
  }
  return { ...host, name };
}

function sampleAt(
  world: World,
  hostId: number,
  receivedMs: number,
  overrides: SampleOverrides = {},
) {
  seedHostSample(world.db, hostId, {
    receivedMs,
    ts: Math.floor(receivedMs / 1000),
    cpuPct: overrides.cpuPct ?? 10,
    memTotalBytes: overrides.memTotalBytes ?? 100,
    memUsedBytes: overrides.memUsedBytes ?? overrides.memoryPct ?? 10,
    diskTotalBytes: 100,
    diskUsedBytes: overrides.diskPct ?? 10,
    load1: overrides.load1 ?? 0.1,
  });
}

function series(
  world: World,
  hostId: number,
  startMs: number,
  minutes: number,
  overrides: SampleOverrides = {},
) {
  for (let index = 0; index <= minutes; index += 1) {
    sampleAt(world, hostId, startMs + index * MINUTE, overrides);
  }
}

function hostRow(world: World, id: number) {
  const row = world.db.prepare('SELECT * FROM hosts WHERE id = ?').get(Number(id));
  assert.ok(row, 'host 行必须存在');
  return row;
}

/** 边界：dispatcher seam 接受 SQL 值；该列运行期恒为 TEXT，按字符串解密。 */
function notificationCrypto(world: World) {
  const crypto = createB3bCrypto(world.keyPath);
  return {
    decryptSecret: (payload: unknown) => crypto.decryptSecret(String(payload)),
  };
}

/** 记录型 dispatch：可控制投递结果；onSettled 在 dispatch 返回后异步执行。 */
function recorder({
  delivered = true,
  matched = 1,
}: { delivered?: boolean; matched?: number } = {}) {
  const calls: AlertPayload[] = [];
  const state = { delivered, matched };
  const dispatch = (payload: NotifyPayload) => {
    // 边界：派发 seam 的负载由生产侧构造；测试记录视图在这里收窄。
    calls.push(payload as AlertPayload);
    if (state.matched > 0) {
      Promise.resolve().then(() =>
        payload.onSettled?.({
          delivered: state.delivered,
          matched: state.matched,
          queued: state.matched,
        }),
      );
    }
    return { matched: state.matched, queued: state.matched };
  };
  return { dispatch, calls, state };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

function run(world: World, ctxState: HostState, nowMs: number, dispatch: HostDispatch) {
  return runHostAlertCycle({
    db: world.db,
    dispatch,
    nowMs,
    state: ctxState,
    log: { warn() {} },
  });
}

function offlineEvents(calls: AlertPayload[]) {
  return calls.filter((payload) => payload.eventType === 'host_offline');
}

function recoveredEvents(calls: AlertPayload[]) {
  return calls.filter((payload) => payload.eventType === 'host_recovered');
}

function thresholdEvents(calls: AlertPayload[]) {
  return calls.filter((payload) => payload.eventType === 'host_threshold_alert');
}

test('AC-01 离线一次/持续离线不重复/恢复一次/10 分钟后再次离线', async (t) => {
  const world = createWorld();
  t.after(() => world.cleanup());
  const start = BASE;
  const host = makeHost(world, { lastSeenMs: start - 6 * MINUTE, name: uniqueName('A') });
  const state = createHostAlertState();
  const rec = recorder();
  await run(world, state, start, rec.dispatch);
  await flush();
  assert.equal(offlineEvents(rec.calls).length, 1);
  assert.equal(hostRow(world, host.id).offline_notified, 1);
  const firstNoticeAt = Number(hostRow(world, host.id).offline_notice_at_ms);

  await run(world, state, start + 30 * MINUTE, rec.dispatch);
  await flush();
  assert.equal(offlineEvents(rec.calls).length, 1, '持续离线不按周期重复');

  // 恢复上报（推进 last_seen）。
  const recoveredAt = start + 31 * MINUTE;
  world.db
    .prepare('UPDATE hosts SET last_seen_ms = ?, last_seen_at = ? WHERE id = ?')
    .run(recoveredAt, new Date(recoveredAt).toISOString(), host.id);
  await run(world, state, recoveredAt, rec.dispatch);
  await flush();
  assert.equal(recoveredEvents(rec.calls).length, 1);
  assert.equal(hostRow(world, host.id).offline_notified, 0);

  // 再次停止上报：距上次离线通知已超过 10 分钟，允许再次告警。
  const nextNow = firstNoticeAt + 11 * MINUTE + HOST_OFFLINE_WINDOW_MS + MINUTE;
  world.db
    .prepare('UPDATE hosts SET last_seen_ms = ? WHERE id = ?')
    .run(nextNow - HOST_OFFLINE_WINDOW_MS - MINUTE, host.id);
  await run(world, state, nextNow, rec.dispatch);
  await flush();
  assert.equal(offlineEvents(rec.calls).length, 2, '距上次通知超过 10 分钟可再次离线');
  assert.equal(recoveredEvents(rec.calls).length, 1);
});

test('AC-01 抖动抑制：10 分钟内再次离线不发离线也不发对应恢复', async (t) => {
  const world = createWorld();
  t.after(() => world.cleanup());
  const start = BASE;
  const host = makeHost(world, { lastSeenMs: start - 6 * MINUTE, name: uniqueName('E') });
  const state = createHostAlertState();
  const rec = recorder();
  await run(world, state, start, rec.dispatch);
  await flush();
  assert.equal(offlineEvents(rec.calls).length, 1);

  // 恢复后立即再次离线（距上次离线通知 < 10 分钟）。
  const recoveredAt = start + MINUTE;
  world.db.prepare('UPDATE hosts SET last_seen_ms = ? WHERE id = ?').run(recoveredAt, host.id);
  await run(world, state, recoveredAt, rec.dispatch);
  await flush();
  assert.equal(recoveredEvents(rec.calls).length, 1);

  const jitterNow = start + 2 * MINUTE;
  world.db
    .prepare('UPDATE hosts SET last_seen_ms = ? WHERE id = ?')
    .run(jitterNow - HOST_OFFLINE_WINDOW_MS - MINUTE, host.id);
  await run(world, state, jitterNow, rec.dispatch);
  await flush();
  assert.equal(offlineEvents(rec.calls).length, 1, '抖动期间不发第二次离线');
  assert.equal(hostRow(world, host.id).offline_suppressed, 1);

  // 抖动期恢复：不发恢复通知，并清除抑制标记。
  world.db.prepare('UPDATE hosts SET last_seen_ms = ? WHERE id = ?').run(jitterNow, host.id);
  await run(world, state, jitterNow, rec.dispatch);
  await flush();
  assert.equal(recoveredEvents(rec.calls).length, 1, '被抑制的离线不发恢复');
  assert.equal(hostRow(world, host.id).offline_suppressed, 0);

  // 稳定离线且距上次离线通知超过 10 分钟后才再次告警。
  const later = start + 20 * MINUTE;
  world.db
    .prepare('UPDATE hosts SET last_seen_ms = ? WHERE id = ?')
    .run(later - HOST_OFFLINE_WINDOW_MS - MINUTE, host.id);
  await run(world, state, later, rec.dispatch);
  await flush();
  assert.equal(offlineEvents(rec.calls).length, 2);
});

test('AC-01 从未上报与在线主机不产生通知；删除后不再通知且状态级联清理', async (t) => {
  const world = createWorld();
  t.after(() => world.cleanup());
  const never = makeHost(world, { lastSeenMs: 0, name: uniqueName('B') });
  const online = makeHost(world, { lastSeenMs: BASE, name: uniqueName('C') });
  const deleted = makeHost(world, {
    lastSeenMs: BASE - 6 * MINUTE,
    name: uniqueName('D'),
    alert: { enabledAt: BASE - 10 * MINUTE },
  });
  world.db
    .prepare(
      `INSERT INTO host_alert_state (host_id, metric, last_attempt_at, last_alert_at)
       VALUES (?, 'cpu', '2026-12-07T00:00:00.000Z', '2026-12-07T00:00:00.000Z')`,
    )
    .run(deleted.id);
  const state = createHostAlertState();
  const rec = recorder();
  await run(world, state, BASE, rec.dispatch);
  await flush();
  const hostNames = new Set([never.name, online.name]);
  const hostEvents = offlineEvents(rec.calls).filter((call) => hostNames.has(call.objectName));
  assert.equal(hostEvents.length, 0, 'B/C 不产生离线');
  assert.equal(hostRow(world, never.id).offline_notified, 0);
  assert.equal(hostRow(world, online.id).offline_notified, 0);

  const beforeDelete = offlineEvents(rec.calls).length;
  world.db.prepare('DELETE FROM hosts WHERE id = ?').run(deleted.id);
  assert.equal(
    world.db.prepare('SELECT COUNT(*) AS c FROM host_alert_state WHERE host_id = ?').get(deleted.id)
      ?.c,
    0,
    '删除主机级联清理阈值状态',
  );
  await run(world, state, BASE + MINUTE, rec.dispatch);
  await flush();
  assert.equal(offlineEvents(rec.calls).length, beforeDelete);
});

test('AC-01/07 真实派发：无订阅渠道不写投递、不标记已发', async (t) => {
  const world = createWorld();
  t.after(() => world.cleanup());
  const host = makeHost(world, { lastSeenMs: BASE - 6 * MINUTE, name: uniqueName('noch') });
  const dispatcher = createNotificationDispatcher({
    db: world.db,
    crypto: notificationCrypto(world),
  });
  await run(world, createHostAlertState(), BASE, dispatcher.dispatch);
  await dispatcher.flush(5000);
  assert.equal(hostRow(world, host.id).offline_notified, 0, '无渠道不标记已发');
  assert.equal(
    world.db.prepare('SELECT COUNT(*) AS c FROM notification_deliveries').get()?.c,
    0,
    '无渠道不写失败投递',
  );
});

test('AC-01/07 真实派发：订阅后收到一次离线且正文脱敏', async (t) => {
  const world = createWorld();
  t.after(() => world.cleanup());
  const host = makeHost(world, { lastSeenMs: BASE - 6 * MINUTE, name: 'ALERT 正 常' });
  world.db.prepare('UPDATE hosts SET group_name = ? WHERE id = ?').run('核心\n组', host.id);
  const dispatcher = createNotificationDispatcher({
    db: world.db,
    crypto: notificationCrypto(world),
  });
  const bodies: string[] = [];
  const server = await new Promise<http.Server>((resolve, reject) => {
    const srv = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => {
        bodies.push(Buffer.concat(chunks).toString('utf8'));
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{}');
      });
    });
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
  t.after(() => new Promise((done) => server.close(done)));
  const port = (server.address() as { port: number }).port;
  seedChannel(world.db, world.key, {
    name: uniqueName('hook'),
    type: 'webhook',
    events: ['host_offline', 'host_recovered'],
    config: { type: 'webhook', url: `http://127.0.0.1:${port}/hook` },
  });
  await run(world, createHostAlertState(), BASE, dispatcher.dispatch);
  await dispatcher.flush(5000);
  assert.equal(hostRow(world, host.id).offline_notified, 1);
  const deliveries = world.db
    .prepare("SELECT * FROM notification_deliveries WHERE event_type = 'host_offline'")
    .all();
  assert.equal(deliveries.length, 1);
  assert.equal(deliveries[0].result, 'sent');
  assert.equal(bodies.length, 1);
  const payload = JSON.parse(bodies[0]);
  assert.equal(payload.event, 'host_offline');
  assert.match(payload.title, /主机离线：ALERT 正 常/);
  assert.match(payload.message, /分组：核心 组/);
  assert.match(payload.message, /判定窗口：5 分钟无上报/);
  for (const forbidden of ['127.0.0.1', String(port), 'http://', 'hk_', '/hook']) {
    assert.equal(payload.message.includes(forbidden), false, `通知正文不得含 ${forbidden}`);
  }
});

test('AC-02 阈值：连续 5 分钟触发一次、30 分钟内不重复、60 分钟后最多再一条', async (t) => {
  const world = createWorld();
  t.after(() => world.cleanup());
  const host = makeHost(world, {
    lastSeenMs: BASE + 70 * MINUTE,
    name: uniqueName('T-A'),
    lastSample: { cpuCores: 2 },
    alert: { enabledAt: BASE, duration: 5 },
  });
  series(world, host.id, BASE, 70, { cpuPct: 95 });
  const state = createHostAlertState();
  const rec = recorder();
  await run(world, state, BASE + 5 * MINUTE, rec.dispatch);
  await flush();
  assert.equal(thresholdEvents(rec.calls).length, 1, '连续 5 分钟触发一次');
  assert.match(thresholdEvents(rec.calls)[0].title, /主机资源告警：.* · CPU 使用率/);
  assert.match(thresholdEvents(rec.calls)[0].message, /当前值：95%/);
  assert.match(thresholdEvents(rec.calls)[0].message, /阈值：90%/);

  await run(world, state, BASE + 30 * MINUTE, rec.dispatch);
  await flush();
  assert.equal(thresholdEvents(rec.calls).length, 1, '30 分钟内不重复');

  await run(world, state, BASE + 66 * MINUTE, rec.dispatch);
  await flush();
  assert.equal(thresholdEvents(rec.calls).length, 2, '冷却结束后最多再一条');
});

test('AC-02 未开启/开启后不追溯/回落静默解除/离线后不判定', async (t) => {
  const world = createWorld();
  t.after(() => world.cleanup());
  const disabled = makeHost(world, {
    lastSeenMs: BASE + 10 * MINUTE,
    name: uniqueName('B'),
  });
  series(world, disabled.id, BASE, 10, { cpuPct: 100 });

  const laterEnabled = makeHost(world, {
    lastSeenMs: BASE + 10 * MINUTE,
    name: uniqueName('E'),
    alert: { enabledAt: BASE + 9 * MINUTE, duration: 5 },
  });
  series(world, laterEnabled.id, BASE, 10, { cpuPct: 95 });

  const recovered = makeHost(world, {
    lastSeenMs: BASE + 20 * MINUTE,
    name: uniqueName('drop'),
    alert: { enabledAt: BASE, duration: 5 },
  });
  series(world, recovered.id, BASE, 4, { cpuPct: 95 });
  for (let index = 5; index <= 9; index += 1) {
    sampleAt(world, recovered.id, BASE + index * MINUTE, { cpuPct: 80 });
  }
  series(world, recovered.id, BASE + 10 * MINUTE, 5, { cpuPct: 95 });

  const offline = makeHost(world, {
    lastSeenMs: BASE - 10 * MINUTE,
    name: uniqueName('D'),
    alert: { enabledAt: BASE - 30 * MINUTE, duration: 5 },
  });
  series(world, offline.id, BASE - 20 * MINUTE, 10, { cpuPct: 99 });

  const state = createHostAlertState();
  const rec = recorder();
  await run(world, state, BASE + 10 * MINUTE, rec.dispatch);
  await flush();
  const byName = (name: string) =>
    thresholdEvents(rec.calls).filter((call) => call.objectName === name);
  assert.equal(byName(disabled.name).length, 0, '未开启告警不判定');
  assert.equal(byName(laterEnabled.name).length, 0, '开启后不追溯开启前样本');
  assert.equal(byName(offline.name).length, 0, '离线后不再基于旧样本判定');

  // 回落不发恢复事件；再次连续 5 分钟超阈值且不在冷却内时再次告警。
  const rec2 = recorder();
  const state2 = createHostAlertState();
  await run(world, state2, BASE + 15 * MINUTE, rec2.dispatch);
  await flush();
  const recoveredAlerts = thresholdEvents(rec2.calls).filter(
    (call) => call.objectName === recovered.name,
  );
  assert.equal(recoveredAlerts.length, 1, '再次连续满足后再次告警');
  assert.equal(
    rec2.calls.filter((call) => call.eventType === 'host_recovered').length,
    0,
    '不发送阈值恢复事件',
  );
});

test('AC-02 多指标独立、缺核心数跳过负载、边界 >= 与自定义连续时长', async (t) => {
  const world = createWorld();
  t.after(() => world.cleanup());
  const host = makeHost(world, {
    lastSeenMs: BASE + 10 * MINUTE,
    name: uniqueName('multi'),
    lastSample: { cpuCores: 2 },
    alert: {
      enabledAt: BASE,
      cpu: 90,
      memory: 90,
      disk: 90,
      load: 2,
      duration: 10,
    },
  });
  series(world, host.id, BASE, 10, {
    cpuPct: 90,
    memoryPct: 95,
    diskPct: 95,
    load1: 4,
  });
  const state = createHostAlertState();
  const rec = recorder();
  for (let minute = 1; minute <= 10; minute += 1) {
    await run(world, state, BASE + minute * MINUTE, rec.dispatch);
    await flush();
  }
  const metrics = thresholdEvents(rec.calls).map((call) => call.title.split(' · ')[1]);
  assert.deepEqual(
    metrics.sort(),
    ['CPU 使用率', '内存使用率', '磁盘使用率', '每核负载（1 分钟）'].sort(),
  );
  const load = thresholdEvents(rec.calls).find((call) => call.title.includes('每核负载'));
  assert.ok(load, '必须包含每核负载告警');
  assert.match(load.message, /当前值：2\.0/);
  assert.match(load.message, /阈值：2\.0/);
  assert.match(load.message, /持续时间：10 分钟/);

  const noCores = makeHost(world, {
    lastSeenMs: BASE + 10 * MINUTE,
    name: uniqueName('nocore'),
    alert: { enabledAt: BASE, duration: 5 },
  });
  series(world, noCores.id, BASE, 10, { cpuPct: 95, load1: 10 });
  const rec2 = recorder();
  await run(world, createHostAlertState(), BASE + 10 * MINUTE, rec2.dispatch);
  await flush();
  const noCoreAlerts = thresholdEvents(rec2.calls).filter(
    (call) => call.objectName === noCores.name,
  );
  assert.equal(noCoreAlerts.length, 1, '缺核心数只跳过负载');
  assert.ok(noCoreAlerts[0].title.includes('CPU 使用率'));
});

test('AC-02 只用最近窗口样本：10 分钟前超阈值、最近 5 分钟低于阈值不发', async (t) => {
  const world = createWorld();
  t.after(() => world.cleanup());
  const host = makeHost(world, {
    lastSeenMs: BASE + 10 * MINUTE,
    name: uniqueName('window'),
    alert: { enabledAt: BASE, duration: 5 },
  });
  for (let index = 0; index <= 4; index += 1) {
    sampleAt(world, host.id, BASE + index * MINUTE, { cpuPct: 95 });
  }
  for (let index = 5; index <= 10; index += 1) {
    sampleAt(world, host.id, BASE + index * MINUTE, { cpuPct: 50 });
  }
  const rec = recorder();
  await run(world, createHostAlertState(), BASE + 10 * MINUTE, rec.dispatch);
  await flush();
  assert.equal(thresholdEvents(rec.calls).length, 0);

  // 最近的 5 分钟全部超阈值才发。
  const host2 = makeHost(world, {
    lastSeenMs: BASE + 20 * MINUTE,
    name: uniqueName('window2'),
    alert: { enabledAt: BASE, duration: 5 },
  });
  for (let index = 15; index <= 20; index += 1) {
    sampleAt(world, host2.id, BASE + index * MINUTE, { cpuPct: 95 });
  }
  const rec2 = recorder();
  await run(world, createHostAlertState(), BASE + 20 * MINUTE, rec2.dispatch);
  await flush();
  assert.equal(thresholdEvents(rec2.calls).length, 1);
});

test('AC-07/08 全渠道失败按 30 分钟退避，不随 tick 重发；冷却跨重启保留', async (t) => {
  const world = createWorld();
  t.after(() => world.cleanup());
  const host = makeHost(world, {
    lastSeenMs: BASE + 50 * MINUTE,
    name: uniqueName('fail'),
    alert: { enabledAt: BASE, duration: 5 },
  });
  series(world, host.id, BASE, 50, { cpuPct: 95 });
  const state = createHostAlertState();
  const failing = recorder({ delivered: false });
  await run(world, state, BASE + 5 * MINUTE, failing.dispatch);
  await flush();
  assert.equal(thresholdEvents(failing.calls).length, 1);
  assert.equal(hostRow(world, host.id).alert_enabled, 1);

  const state2 = createHostAlertState();
  const rec2 = recorder();
  for (let index = 0; index < 10; index += 1) {
    await run(world, state2, BASE + 5 * MINUTE + 30_000 * (index + 1), rec2.dispatch);
    await flush();
  }
  assert.equal(thresholdEvents(rec2.calls).length, 0, '失败后 30 分钟内不重试');

  const rec3 = recorder();
  await run(world, state2, BASE + 5 * MINUTE + 31 * MINUTE, rec3.dispatch);
  await flush();
  assert.equal(thresholdEvents(rec3.calls).length, 1, '退避后重试一次');

  // 成功投递后冷却跨重启保留：重新创建 state（模拟重启）仍不重复。
  const restarted = createHostAlertState();
  const rec4 = recorder();
  await run(world, restarted, BASE + 5 * MINUTE + 40 * MINUTE, rec4.dispatch);
  await flush();
  assert.equal(thresholdEvents(rec4.calls).length, 0, '60 分钟冷却跨重启仍生效');
});

test('AC-08 长期离线（90 天）仍只保留一次离线通知，恢复仍发一次', async (t) => {
  const world = createWorld();
  t.after(() => world.cleanup());
  const start = BASE;
  const host = makeHost(world, { lastSeenMs: start - 6 * MINUTE, name: uniqueName('long') });
  const state = createHostAlertState();
  const rec = recorder();
  await run(world, state, start, rec.dispatch);
  await flush();
  assert.equal(offlineEvents(rec.calls).length, 1);
  // 只推进时钟，离线状态仍在 hosts 列，不被 90 天事件状态清理影响。
  for (const days of [30, 60, 90]) {
    await run(world, state, start + days * 24 * 60 * MINUTE, rec.dispatch);
    await flush();
  }
  assert.equal(offlineEvents(rec.calls).length, 1, '长期离线不重复');
  const recoveredAt = start + 90 * 24 * 60 * MINUTE + MINUTE;
  world.db.prepare('UPDATE hosts SET last_seen_ms = ? WHERE id = ?').run(recoveredAt, host.id);
  await run(world, state, recoveredAt, rec.dispatch);
  await flush();
  assert.equal(recoveredEvents(rec.calls).length, 1, '长期离线后恢复仍只发一次');
});

test('AC-07 全部渠道失败：写失败投递、原因脱敏、30 分钟内不重试', async (t) => {
  setNotificationTimingForTest({ retryDelaysMs: [5, 10] });
  t.after(() => resetNotificationTimingForTest());
  const world = createWorld();
  t.after(() => world.cleanup());
  const host = makeHost(world, { lastSeenMs: BASE - 6 * MINUTE, name: uniqueName('fail') });
  const dispatcher = createNotificationDispatcher({
    db: world.db,
    crypto: notificationCrypto(world),
  });
  const server = await new Promise<http.Server>((resolve, reject) => {
    const srv = http.createServer((req, res) => {
      res.writeHead(500, { 'content-type': 'text/plain' });
      res.end('upstream failed');
    });
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
  t.after(() => new Promise((done) => server.close(done)));
  const port = (server.address() as { port: number }).port;
  seedChannel(world.db, world.key, {
    name: uniqueName('hook500'),
    type: 'webhook',
    events: ['host_offline'],
    config: { type: 'webhook', url: `http://127.0.0.1:${port}/secret-path` },
  });
  const state = createHostAlertState();
  await run(world, state, BASE, dispatcher.dispatch);
  await dispatcher.flush(5000);
  const rows = world.db
    .prepare("SELECT * FROM notification_deliveries WHERE event_type = 'host_offline'")
    .all() as DeliveryRow[];
  assert.equal(rows.length, 1);
  assert.equal(rows[0].result, 'failed');
  assert.equal(rows[0].attempts, 3, '可重试 HTTP 500 共尝试 3 次');
  assert.match(rows[0].reason, /HTTP 500/);
  for (const forbidden of ['127.0.0.1', String(port), '/secret-path', 'http://']) {
    assert.equal(rows[0].reason.includes(forbidden), false, `失败原因不得含 ${forbidden}`);
  }
  assert.equal(hostRow(world, host.id).offline_notified, 0, '全部失败不标记已发');
  assert.ok(Number(hostRow(world, host.id).offline_attempt_at_ms) > 0);

  await run(world, state, BASE + 60_000, dispatcher.dispatch);
  await dispatcher.flush(5000);
  const after = world.db
    .prepare("SELECT COUNT(*) AS c FROM notification_deliveries WHERE event_type = 'host_offline'")
    .get();
  assert.equal(after?.c, 1, '30 分钟内不重试');
});

// ---- 第五轮安全终审返工 M-5：host_offline 重试路径不重复发布触发器事件 ----
import { runOfflineTick } from '../src/modules/b6a/host-offline-alerts.js';
import { setTriggerEventSink } from '../src/modules/ai-workbench/triggers/event-publisher.js';

test('M-5 重试路径：投递失败后 30 分钟重试不再重复发布 host_offline 触发器事件', async () => {
  const { initDb: initDbM5 } = await import('../src/platform/db.js');
  const { generateSecretKey: genKeyM5 } = await import('../src/platform/crypto.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'm5-host-'));
  fs.chmodSync(dir, 0o700);
  genKeyM5(path.join(dir, 'secret.key'));
  const { db } = initDbM5({ dataDir: dir }) as { db: World['db'] };
  const { seedHost } = await import('./helpers/b4-fixtures.ts');
  const key = Buffer.alloc(32, 7);
  const hostId = seedHost(db as never, key, {
    name: 'm5 主机',
    lastSeenMs: BASE - 20 * MINUTE,
  }).id;
  const events: Array<{ eventKey: string }> = [];
  setTriggerEventSink((item) => events.push({ eventKey: item.eventKey }));
  try {
    const host = db
      .prepare(
        'SELECT id, name, group_name, last_seen_ms, offline_notified, offline_suppressed, offline_notice_at_ms, offline_attempt_at_ms FROM hosts WHERE id = ?',
      )
      .get(hostId) as never;
    const ctx = {
      db,
      dispatch: () => false,
      notify: () => undefined,
      log: { warn: () => undefined, info: () => undefined },
      now: () => BASE,
    } as never;
    runOfflineTick(ctx, host, BASE);
    assert.equal(
      events.filter((e) => e.eventKey === 'host_offline').length,
      1,
      '首次判定发布恰一次',
    );
    const retriedHost = {
      ...(host as Record<string, unknown>),
      offline_attempt_at_ms: BASE,
      offline_notified: 0,
    } as never;
    runOfflineTick(ctx, retriedHost, BASE + 31 * MINUTE);
    assert.equal(
      events.filter((e) => e.eventKey === 'host_offline').length,
      1,
      '重试路径不重复发布（M-5）',
    );
  } finally {
    setTriggerEventSink(null);
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
