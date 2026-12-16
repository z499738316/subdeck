/*
 * B 批 2/3 M7：维护结束通知互斥、pending 成功后才清、≥60s 冷却重试、部分成功仅补失败渠道、
 * 并发/在途防重、无渠道保留、维护中恢复不补发恢复。
 * 临时 DATA_DIR + 本地回环 Webhook 桩 + 可控时钟；不真实外发。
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
const { createNotificationDispatcher } = await import('../src/modules/b6a/notifications.js');
const {
  clearPendingDown,
  hasPendingDown,
  processMaintenanceChange,
  processMaintenanceEnding,
  reconcileMaintenanceEndings,
  writePendingDown,
} = await import('../src/modules/b6a/maintenance-notify.js');
const timingModule = await import('../src/modules/notifications/delivery/timing.js');
const { seedChannel } = await import('./helpers/b3b-seed.ts');
const { seedMonitor } = await import('./helpers/b4-fixtures.ts');

const MIN = 60_000;
const NOW = Date.parse('2026-12-16T01:00:00.000Z');
const TARGET = 'http://192.0.2.7:8080/';

interface Hook {
  url: string;
  bodies: Array<{ path: string; body: string }>;
  replies: Map<string, number>;
  close: () => Promise<void>;
}

function createWorld(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-maint-notify-'));
  fs.chmodSync(dir, 0o700);
  const keyPath = path.join(dir, 'secret.key');
  const key = generateSecretKey(keyPath);
  const { db } = initDb({ dataDir: dir });
  const b3bCrypto = createB3bCrypto(keyPath);
  const world = {
    key,
    db,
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
  const hook: Hook = {
    url: '',
    bodies: [],
    replies: new Map([['/ok', 200]]),
    close: async () => {},
  };
  const server = http.createServer((req, res) => {
    const url = String(req.url || '/');
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
    req.on('end', () => {
      hook.bodies.push({ path: url, body: Buffer.concat(chunks).toString('utf8') });
      const status = hook.replies.get(url) ?? 404;
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(status < 300 ? '{"ok":true}' : 'fail');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  hook.url = `http://127.0.0.1:${port}`;
  hook.close = () =>
    new Promise<void>((resolve) => {
      server.closeAllConnections?.();
      server.close(() => resolve());
    });
  t.after(() => hook.close());
  return hook;
}

function seedWebhook(
  world: ReturnType<typeof createWorld>,
  name: string,
  urlPath: string,
  hook: Hook,
) {
  return seedChannel(world.db, world.key, {
    name,
    type: 'webhook',
    enabled: 1,
    events: ['service_down', 'service_recovered'],
    config: { type: 'webhook', url: `${hook.url}${urlPath}` },
  }).id;
}

function seedDownMonitor(world: ReturnType<typeof createWorld>, name: string) {
  return seedMonitor(world.db, world.key, {
    name,
    type: 'http',
    target: TARGET,
    notify: true,
    enabled: true,
    status: 'down',
    lastErrorType: 'http_status',
    lastResponseMs: 12,
  }).id;
}

function monitorRow(world: ReturnType<typeof createWorld>, id: number) {
  return world.db.prepare('SELECT * FROM service_monitors WHERE id = ?').get(id) as {
    id: number;
    status: string;
    last_notified_status: string;
    last_notify_result: string;
    last_notify_detail: string;
    last_notified_at: string | null;
    enabled: number;
    notify_enabled: number;
    last_error_type: string;
    last_response_ms: number | null;
  };
}

function deliveryRows(world: ReturnType<typeof createWorld>, eventType = 'service_down') {
  return world.db
    .prepare('SELECT * FROM notification_deliveries WHERE event_type = ? ORDER BY id ASC')
    .all(eventType) as Array<{
    result: string;
    reason: string;
    attempts: number;
    event_type: string;
  }>;
}

function pendingState(world: ReturnType<typeof createWorld>, id: number) {
  return world.db
    .prepare('SELECT * FROM monitor_maintenance_notify_state WHERE monitor_id = ?')
    .get(id) as { pending_down: number; updated_at: string } | undefined;
}

function preparePending(world: ReturnType<typeof createWorld>, id: number, nowMs = NOW) {
  const monitor = monitorRow(world, id);
  processMaintenanceChange({ db: world.db, monitor, nextStatus: 'down', nowMs });
  return monitorRow(world, id);
}

function captureNotify() {
  const payloads: unknown[] = [];
  const notify = (payload: unknown) => {
    payloads.push(payload);
    return { queued: 1, matched: 1 };
  };
  return { payloads, notify };
}

function makeDispatcher(world: ReturnType<typeof createWorld>, nowRef: { value: number }) {
  return createNotificationDispatcher({
    db: world.db,
    crypto: world.crypto,
    clock: () => nowRef.value,
  });
}

function useFastRetry(t: TestContext): void {
  timingModule.setNotificationTimingForTest({ retryDelaysMs: [5, 10] });
  t.after(() => timingModule.resetNotificationTimingForTest());
}

test('成功补发：pending 仅在投递完成后清除，只发 1 条离线含维护结束文案，后续不重复', async (t) => {
  const world = createWorld(t);
  const hook = await startHook(t);
  seedWebhook(world, '主渠道', '/ok', hook);
  const id = seedDownMonitor(world, '服务A');
  const nowRef = { value: NOW };
  const dispatcher = makeDispatcher(world, nowRef);
  const monitor = preparePending(world, id);
  assert.equal(hasPendingDown(world.db, id), true);
  const res = processMaintenanceEnding({
    db: world.db,
    notify: dispatcher,
    monitor,
    nowMs: NOW,
  });
  assert.equal(res.result, 'success');
  assert.equal(hasPendingDown(world.db, id), true, '派发后、投递完成前不得提前清 pending');
  await dispatcher.flush(2000);
  assert.equal(hasPendingDown(world.db, id), false, '投递成功后清除 pending');
  const row = monitorRow(world, id);
  assert.equal(row.last_notified_status, 'down');
  assert.equal(row.last_notify_result, 'success');
  assert.equal(hook.bodies.length, 1);
  assert.equal(hook.bodies[0].path, '/ok');
  const payload = JSON.parse(hook.bodies[0].body) as { event: string; message: string };
  assert.equal(payload.event, 'service_down');
  assert.match(payload.message, /维护窗口已结束，服务仍离线/);
  assert.equal(payload.message.includes('192.0.2.7'), false);
  assert.equal(payload.message.includes(TARGET), false);
  const rows = deliveryRows(world);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].result, 'sent');
  assert.equal(rows[0].attempts, 1);
  const again = processMaintenanceEnding({
    db: world.db,
    notify: dispatcher,
    monitor: row as never,
    nowMs: NOW + 2 * MIN,
  });
  assert.equal(again.result, 'none');
  await dispatcher.flush(500);
  assert.equal(hook.bodies.length, 1, '成功后不再重复');
});

test('首次失败保留 pending、记录失败/将重试；≥60s 冷却后可重试并成功清除', async (t) => {
  useFastRetry(t);
  const world = createWorld(t);
  const hook = await startHook(t);
  hook.replies.set('/fail', 500);
  const chId = seedWebhook(world, '失败渠道', '/fail', hook);
  const id = seedDownMonitor(world, '服务B');
  const nowRef = { value: NOW };
  const dispatcher = makeDispatcher(world, nowRef);
  const monitor = preparePending(world, id);
  processMaintenanceEnding({ db: world.db, notify: dispatcher, monitor, nowMs: NOW });
  await dispatcher.flush(2000);
  assert.equal(hasPendingDown(world.db, id), true);
  let row = monitorRow(world, id);
  assert.equal(row.last_notified_status, '');
  assert.equal(row.last_notify_result, 'failed');
  assert.match(row.last_notify_detail, /将重试/);
  let rows = deliveryRows(world);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].result, 'failed');
  assert.equal(rows[0].attempts, 3, '500 可重试共 3 次尝试');
  assert.equal(hook.bodies.length, 3);
  const failedState = JSON.parse(pendingState(world, id)?.updated_at || '{}') as {
    attemptAt?: string;
  };
  assert.ok(failedState.attemptAt, '失败后保留尝试时间用于冷却');

  const early = processMaintenanceEnding({
    db: world.db,
    notify: dispatcher,
    monitor: row as never,
    nowMs: NOW + 30_000,
  });
  assert.equal(early.result, 'none', '60 秒冷却内不重试');
  assert.equal(hook.bodies.length, 3);

  hook.replies.set('/fail', 200);
  nowRef.value = NOW + 61_000;
  const retry = processMaintenanceEnding({
    db: world.db,
    notify: dispatcher,
    monitor: row as never,
    nowMs: nowRef.value,
  });
  assert.equal(retry.result, 'success');
  await dispatcher.flush(2000);
  row = monitorRow(world, id);
  assert.equal(row.last_notified_status, 'down');
  assert.equal(row.last_notify_result, 'success');
  assert.equal(hasPendingDown(world.db, id), false);
  rows = deliveryRows(world);
  assert.equal(rows.length, 2);
  assert.equal(rows[1].result, 'sent');
  assert.equal(hook.bodies.length, 4);
  assert.equal(hook.bodies[3].path, '/fail');
  void chId;
});

test('无可用渠道保留 pending 并冷却；新增渠道后重试成功', async (t) => {
  const world = createWorld(t);
  const hook = await startHook(t);
  const id = seedDownMonitor(world, '服务C');
  const nowRef = { value: NOW };
  const dispatcher = makeDispatcher(world, nowRef);
  const monitor = preparePending(world, id);
  const first = processMaintenanceEnding({
    db: world.db,
    notify: dispatcher,
    monitor,
    nowMs: NOW,
  });
  assert.equal(first.result, 'skipped');
  assert.match(first.detail, /没有启用且订阅/);
  assert.equal(hasPendingDown(world.db, id), true);
  const skippedRow = monitorRow(world, id);
  assert.equal(skippedRow.last_notify_result, 'skipped');
  assert.equal(skippedRow.last_notify_detail, '没有启用且订阅服务通知的渠道');
  assert.ok(skippedRow.last_notify_detail.trim().length > 0);
  seedWebhook(world, '后加渠道', '/ok', hook);
  const cooldown = processMaintenanceEnding({
    db: world.db,
    notify: dispatcher,
    monitor: monitorRow(world, id) as never,
    nowMs: NOW + 30_000,
  });
  assert.equal(cooldown.result, 'none');
  nowRef.value = NOW + 61_000;
  const second = processMaintenanceEnding({
    db: world.db,
    notify: dispatcher,
    monitor: monitorRow(world, id) as never,
    nowMs: nowRef.value,
  });
  assert.equal(second.result, 'success');
  await dispatcher.flush(2000);
  assert.equal(hook.bodies.length, 1);
  assert.equal(hasPendingDown(world.db, id), false);
  assert.equal(monitorRow(world, id).last_notified_status, 'down');
});

test('部分成功：保留 pending，仅补发失败渠道，已成功渠道不重复打扰', async (t) => {
  const world = createWorld(t);
  const hook = await startHook(t);
  hook.replies.set('/b', 404);
  const a = seedWebhook(world, '渠道A', '/ok', hook);
  const b = seedWebhook(world, '渠道B', '/b', hook);
  const id = seedDownMonitor(world, '服务D');
  const nowRef = { value: NOW };
  const dispatcher = makeDispatcher(world, nowRef);
  const monitor = preparePending(world, id);
  const first = processMaintenanceEnding({
    db: world.db,
    notify: dispatcher,
    monitor,
    nowMs: NOW,
  });
  assert.equal(first.result, 'success');
  await dispatcher.flush(2000);
  assert.equal(hook.bodies.filter((x) => x.path === '/ok').length, 1);
  assert.equal(hook.bodies.filter((x) => x.path === '/b').length, 1);
  assert.equal(hasPendingDown(world.db, id), true, '部分失败保留 pending');
  assert.equal(monitorRow(world, id).last_notify_result, 'failed');
  const state = JSON.parse(pendingState(world, id)?.updated_at || '{}') as {
    delivered?: number[];
  };
  assert.deepEqual(state.delivered, [a]);

  hook.replies.set('/b', 200);
  nowRef.value = NOW + 61_000;
  const second = processMaintenanceEnding({
    db: world.db,
    notify: dispatcher,
    monitor: monitorRow(world, id) as never,
    nowMs: nowRef.value,
  });
  assert.equal(second.result, 'success');
  await dispatcher.flush(2000);
  assert.equal(hook.bodies.filter((x) => x.path === '/ok').length, 1, '已成功渠道 A 不再收');
  assert.equal(hook.bodies.filter((x) => x.path === '/b').length, 2, '失败渠道 B 补收');
  assert.equal(hasPendingDown(world.db, id), false);
  const row = monitorRow(world, id);
  assert.equal(row.last_notified_status, 'down');
  assert.equal(row.last_notify_result, 'success');
  const deliveries = deliveryRows(world);
  assert.equal(deliveries.filter((d) => d.result === 'sent').length, 2);
  assert.equal(deliveries.filter((d) => d.result === 'failed').length, 1);
  void b;
});

test('在途防重：投递完成前并发/对账不重复派发；完成回调后清除 pending', (t) => {
  const world = createWorld(t);
  const id = seedDownMonitor(world, '服务E');
  const monitor = preparePending(world, id);
  const payloads: Array<{ onSettled?: ((outcome: Record<string, unknown>) => void) | null }> = [];
  const notify = Object.assign(
    (payload: { onSettled?: ((outcome: Record<string, unknown>) => void) | null }) => {
      payloads.push(payload);
      return { queued: 1, matched: 1 };
    },
    { dispatch: () => ({ queued: 0 }) },
  );
  const first = processMaintenanceEnding({ db: world.db, notify, monitor, nowMs: NOW });
  assert.equal(first.result, 'success');
  const second = processMaintenanceEnding({
    db: world.db,
    notify,
    monitor: monitorRow(world, id) as never,
    nowMs: NOW + 1,
  });
  assert.equal(second.result, 'none');
  const reconciled = reconcileMaintenanceEndings({
    db: world.db,
    notify,
    nowMs: NOW + 2,
  });
  assert.equal(reconciled, 0);
  assert.equal(payloads.length, 1, '同一 pending 在途期间只派发一次');
  assert.equal(hasPendingDown(world.db, id), true);
  payloads[0].onSettled?.({
    delivered: true,
    matched: 1,
    queued: 1,
    deliveredCount: 1,
    failedCount: 0,
    deliveredChannelIds: [],
  });
  assert.equal(hasPendingDown(world.db, id), false);
  const row = monitorRow(world, id);
  assert.equal(row.last_notified_status, 'down');
  assert.equal(row.last_notify_result, 'success');
});

test('维护中离线只记一次 pending；维护中恢复结束后不补发恢复', (t) => {
  const world = createWorld(t);
  const id = seedDownMonitor(world, '服务F');
  const monitor = monitorRow(world, id);
  processMaintenanceChange({ db: world.db, monitor, nextStatus: 'down', nowMs: NOW });
  const firstState = pendingState(world, id);
  assert.equal(Number(firstState?.pending_down), 1);
  processMaintenanceChange({
    db: world.db,
    monitor: monitorRow(world, id),
    nextStatus: 'down',
    nowMs: NOW + 1000,
  });
  assert.equal(pendingState(world, id)?.updated_at, firstState?.updated_at, 'pending 只记一次');
  const maintenanceDownRow = monitorRow(world, id);
  assert.equal(maintenanceDownRow.last_notify_result, 'skipped');
  assert.equal(maintenanceDownRow.last_notify_detail, '维护中，未发送通知');
  assert.ok(maintenanceDownRow.last_notify_detail.trim().length > 0);
  assert.equal(
    Number(
      (
        world.db.prepare('SELECT COUNT(*) AS n FROM monitor_maintenance_notify_state').get() as {
          n: number;
        }
      ).n,
    ),
    1,
  );
  const { payloads, notify } = captureNotify();
  processMaintenanceChange({
    db: world.db,
    monitor: monitorRow(world, id),
    nextStatus: 'up',
    nowMs: NOW + 2000,
  });
  world.db.prepare("UPDATE service_monitors SET status = 'up' WHERE id = ?").run(id);
  assert.equal(hasPendingDown(world.db, id), false);
  const recoveredRow = monitorRow(world, id);
  assert.equal(recoveredRow.last_notify_result, 'none');
  assert.equal(recoveredRow.last_notify_detail, '维护中恢复，未发送通知');
  assert.ok(recoveredRow.last_notify_detail.trim().length > 0);
  const endedUp = processMaintenanceEnding({
    db: world.db,
    notify,
    monitor: monitorRow(world, id) as never,
    nowMs: NOW + 3000,
  });
  assert.equal(endedUp.result, 'none');
  assert.equal(payloads.length, 0, '维护中恢复后结束不补发恢复');
  assert.equal(monitorRow(world, id).last_notified_status, 'up');
  clearPendingDown(world.db, id);
  assert.equal(hasPendingDown(world.db, id), false);
  writePendingDown(world.db, id, NOW);
  assert.equal(hasPendingDown(world.db, id), true);
});

test('结束前已恢复不补发恢复；维护前已发离线结束仍离线不重复', (t) => {
  const world = createWorld(t);
  const { payloads, notify } = captureNotify();
  const id3 = seedDownMonitor(world, '服务G2');
  preparePending(world, id3);
  world.db.prepare("UPDATE service_monitors SET status = 'up' WHERE id = ?").run(id3);
  const endedRecovered = processMaintenanceEnding({
    db: world.db,
    notify,
    monitor: monitorRow(world, id3) as never,
    nowMs: NOW + 3000,
  });
  assert.equal(endedRecovered.result, 'none');
  assert.equal(hasPendingDown(world.db, id3), false);
  const endedRecoveredRow = monitorRow(world, id3);
  assert.equal(endedRecoveredRow.last_notified_status, 'up');
  assert.equal(endedRecoveredRow.last_notify_result, 'none');
  assert.equal(endedRecoveredRow.last_notify_detail, '维护结束前已恢复，未发送通知');
  assert.ok(endedRecoveredRow.last_notify_detail.trim().length > 0);
  assert.equal(payloads.length, 0, '结束前已恢复不补发恢复');

  const id2 = seedDownMonitor(world, '服务G');
  world.db
    .prepare("UPDATE service_monitors SET last_notified_status = 'down' WHERE id = ?")
    .run(id2);
  processMaintenanceChange({
    db: world.db,
    monitor: monitorRow(world, id2),
    nextStatus: 'down',
    nowMs: NOW,
  });
  assert.equal(hasPendingDown(world.db, id2), false, '维护前已发离线不记 pending');
  const endedDown = processMaintenanceEnding({
    db: world.db,
    notify,
    monitor: monitorRow(world, id2) as never,
    nowMs: NOW + 1000,
  });
  assert.equal(endedDown.result, 'none');
  assert.equal(payloads.length, 0, '维护前已发离线、结束仍离线不重复');
});

test('重叠维护窗口最后一个结束才补发；pending 状态恢复后可重试', (t) => {
  const world = createWorld(t);
  const id = seedDownMonitor(world, '服务H');
  preparePending(world, id);
  const insertWindow = world.db.prepare(
    `INSERT INTO monitor_maintenance_windows
      (title, scope_type, scope_monitor_ids, scope_group, starts_at, ends_at, note, created_at, updated_at)
     VALUES (?, 'all', '[]', '', ?, ?, '', ?, ?)`,
  );
  const start = new Date(NOW - MIN).toISOString();
  const end = new Date(NOW + 60 * MIN).toISOString();
  insertWindow.run('W1', start, end, start, start);
  insertWindow.run('W2', start, end, start, start);
  const calls: unknown[] = [];
  const notify = (payload: unknown) => {
    calls.push(payload);
    return { queued: 1, matched: 1 };
  };
  assert.equal(reconcileMaintenanceEndings({ db: world.db, notify, nowMs: NOW }), 0);
  const windows = world.db
    .prepare('SELECT id FROM monitor_maintenance_windows ORDER BY id')
    .all() as Array<{ id: number }>;
  world.db
    .prepare('UPDATE monitor_maintenance_windows SET ends_at = ? WHERE id = ?')
    .run(new Date(NOW - 1000).toISOString(), windows[0].id);
  assert.equal(reconcileMaintenanceEndings({ db: world.db, notify, nowMs: NOW }), 0);
  assert.equal(calls.length, 0, '仍有窗口覆盖');
  world.db
    .prepare('UPDATE monitor_maintenance_windows SET ends_at = ? WHERE id = ?')
    .run(new Date(NOW - 1000).toISOString(), windows[1].id);
  assert.equal(reconcileMaintenanceEndings({ db: world.db, notify, nowMs: NOW }), 1);
  assert.equal(calls.length, 1);
  const payload = calls[0] as { onSettled?: (outcome: Record<string, unknown>) => void };
  payload.onSettled?.({ delivered: true, matched: 1, queued: 1, failedCount: 0 });
  assert.equal(hasPendingDown(world.db, id), false);
  assert.equal(monitorRow(world, id).last_notified_status, 'down');
});

function maintenanceDown(world: ReturnType<typeof createWorld>, id: number, nowMs: number): void {
  processMaintenanceChange({
    db: world.db,
    monitor: monitorRow(world, id),
    nextStatus: 'down',
    nowMs,
  });
}

function pendingJson(world: ReturnType<typeof createWorld>, id: number) {
  return JSON.parse(pendingState(world, id)?.updated_at || '{}') as {
    attemptAt?: string;
    delivered?: number[];
  };
}

function hookBodies(hook: Hook, urlPath: string) {
  return hook.bodies.filter((item) => item.path === urlPath);
}

test('跨维护周期：部分成功后进入新周期再次 down 重置 delivered/attemptAt，新周期结束 A/B 均收到新通知', async (t) => {
  const world = createWorld(t);
  const hook = await startHook(t);
  hook.replies.set('/b', 404);
  const a = seedWebhook(world, '周期渠道A', '/ok', hook);
  const b = seedWebhook(world, '周期渠道B', '/b', hook);
  const id = seedDownMonitor(world, '服务I');
  const nowRef = { value: NOW };
  const dispatcher = makeDispatcher(world, nowRef);
  const monitor = preparePending(world, id);
  // 第一周期结束：A 送达，B 404 失败（不可重试），pending 保留 delivered=[A] 与 attemptAt。
  const first = processMaintenanceEnding({ db: world.db, notify: dispatcher, monitor, nowMs: NOW });
  assert.equal(first.result, 'success');
  await dispatcher.flush(2000);
  assert.equal(hookBodies(hook, '/ok').length, 1);
  assert.equal(hookBodies(hook, '/b').length, 1);
  assert.equal(hasPendingDown(world.db, id), true, '部分失败保留 pending');
  let state = pendingJson(world, id);
  assert.deepEqual(state.delivered, [a]);
  assert.ok(state.attemptAt);

  // 进入新的维护周期并再次 down：旧周期的 delivered/attemptAt 重置为新周期初始状态。
  const newDownAt = NOW + 10_000;
  maintenanceDown(world, id, newDownAt);
  state = pendingJson(world, id);
  assert.equal(state.attemptAt, '', '新维护周期重置旧尝试时间');
  assert.deepEqual(state.delivered, [], '新维护周期重置旧已送达渠道');
  const frozen = pendingState(world, id)?.updated_at;
  maintenanceDown(world, id, newDownAt + 1000);
  assert.equal(pendingState(world, id)?.updated_at, frozen, '同一新窗口重复 down 不重置状态');

  // 新周期结束：B 恢复，A/B 都应收到新周期结束通知，且不被旧 60 秒冷却阻挡。
  hook.replies.set('/b', 200);
  const endedAt = NOW + 30_000;
  nowRef.value = endedAt;
  const second = processMaintenanceEnding({
    db: world.db,
    notify: dispatcher,
    monitor: monitorRow(world, id) as never,
    nowMs: endedAt,
  });
  assert.equal(second.result, 'success');
  await dispatcher.flush(2000);
  assert.equal(hookBodies(hook, '/ok').length, 2, 'A 在新周期重新收到');
  assert.equal(hookBodies(hook, '/b').length, 2, 'B 在新周期收到');
  for (const urlPath of ['/ok', '/b']) {
    const latest = hookBodies(hook, urlPath)[1];
    const payload = JSON.parse(latest.body) as { message: string };
    assert.match(payload.message, /维护窗口已结束，服务仍离线/);
  }
  assert.equal(hasPendingDown(world.db, id), false);
  const row = monitorRow(world, id);
  assert.equal(row.last_notified_status, 'down');
  assert.equal(row.last_notify_result, 'success');
  void b;
});

test('维护结束补发跳过路径落库非空 detail：通知关闭/无渠道/无匹配', (t) => {
  const world = createWorld(t);
  const offId = seedDownMonitor(world, '服务J1');
  preparePending(world, offId);
  world.db.prepare('UPDATE service_monitors SET notify_enabled = 0 WHERE id = ?').run(offId);
  const offResult = processMaintenanceEnding({
    db: world.db,
    notify: captureNotify().notify,
    monitor: monitorRow(world, offId) as never,
    nowMs: NOW,
  });
  assert.equal(offResult.result, 'skipped');
  assert.equal(offResult.detail, '监控项通知已关闭');
  const offRow = monitorRow(world, offId);
  assert.equal(offRow.last_notify_result, 'skipped');
  assert.equal(offRow.last_notify_detail, '监控项通知已关闭');
  assert.ok(offRow.last_notify_detail.trim().length > 0);

  const noChannelId = seedDownMonitor(world, '服务J2');
  preparePending(world, noChannelId);
  const noChannelResult = processMaintenanceEnding({
    db: world.db,
    notify: null,
    monitor: monitorRow(world, noChannelId) as never,
    nowMs: NOW,
  });
  assert.equal(noChannelResult.result, 'skipped');
  assert.equal(noChannelResult.detail, '没有启用且订阅服务通知的渠道');
  const noChannelRow = monitorRow(world, noChannelId);
  assert.equal(noChannelRow.last_notify_result, 'skipped');
  assert.equal(noChannelRow.last_notify_detail, '没有启用且订阅服务通知的渠道');
  assert.ok(noChannelRow.last_notify_detail.trim().length > 0);

  const noMatchId = seedDownMonitor(world, '服务J3');
  preparePending(world, noMatchId);
  const noMatchResult = processMaintenanceEnding({
    db: world.db,
    notify: () => ({ matched: 0, queued: 0 }),
    monitor: monitorRow(world, noMatchId) as never,
    nowMs: NOW,
  });
  assert.equal(noMatchResult.result, 'skipped');
  assert.equal(noMatchResult.detail, '没有启用且订阅服务通知的渠道');
  const noMatchRow = monitorRow(world, noMatchId);
  assert.equal(noMatchRow.last_notify_result, 'skipped');
  assert.equal(noMatchRow.last_notify_detail, '没有启用且订阅服务通知的渠道');
  assert.ok(noMatchRow.last_notify_detail.trim().length > 0);
});
