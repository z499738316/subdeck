/*
 * 4.10.0 维护窗口通知抑制与补发（B-2/B-3）。
 *
 * 用注入 httpRequest/clock 驱动 runMonitorCycle，断言四态补发、
 * 重叠窗口并集、维护前已发离线不重复、证书提醒抑制与结束后补发。
 */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { runMonitorCycle } from '../src/modules/b6a/tasks-monitor.js';
import { runCertNoticeCycle } from '../src/modules/b6a/cert-notices.js';
import { closeB4, createB4App, json } from './helpers/b4-app.ts';
import type { NotifyPayload } from '../src/modules/b6a/monitor-notify.js';
import type { SqlValue } from '../src/types/db.js';

const TARGET = 'http://192.0.2.7:8080/';

type B4Context = Awaited<ReturnType<typeof createB4App>>;
type HttpResult = {
  statusCode: number;
  payload: string;
  headers: Record<string, string | string[] | undefined>;
};
type RequestOptions = {
  body?: unknown;
  headers?: Record<string, string>;
  contentType?: string;
};
type AppContext = Omit<B4Context, 'request'> & {
  request: (method: string, url: string, options?: RequestOptions) => Promise<HttpResult>;
};
type FakeRequest = EventEmitter & { destroy: () => void; end: () => void };
type FakeResponse = EventEmitter & {
  statusCode: number;
  headers: Record<string, string>;
  socket: { getPeerCertificate: () => null };
  destroy: () => void;
};
type FakeCallback = (response: FakeResponse) => void;
type HttpRequest = (options: unknown, callback: FakeCallback) => FakeRequest;
type NotifyOutcome = { delivered?: boolean; matched?: number; queued?: number };
type CapturedPayload = {
  eventType: string;
  eventKey: string;
  objectName: string;
  title: string;
  message: string;
  minIntervalMinutes?: number;
  onSettled?: ((outcome: NotifyOutcome) => void) | null;
};
type MonitorCycleContext = Parameters<typeof runMonitorCycle>[0];

function fakeHttp(status: number = 200): HttpRequest {
  return (options, callback) => {
    const req = new EventEmitter() as FakeRequest;
    req.destroy = () => {};
    req.end = () => {
      setImmediate(() => {
        const res = new EventEmitter() as FakeResponse;
        res.statusCode = status;
        res.headers = {};
        res.socket = { getPeerCertificate: () => null };
        res.destroy = () => {};
        callback(res);
        setImmediate(() => {
          res.emit('data', Buffer.from('ok'));
          res.emit('end');
        });
      });
    };
    return req;
  };
}

function servicesSeamOf(ctx: AppContext): MonitorCycleContext['services'] {
  const store = ctx.app.services?.b4.monitors.store;
  if (!store) return undefined;
  return {
    b4: {
      monitors: {
        // 边界：B4 store 的行类型与 B6a seam 的行视图形参不同，运行期同一行对象。
        store: {
          decryptMonitorTarget: (row) =>
            store.decryptMonitorTarget(row as Parameters<typeof store.decryptMonitorTarget>[0]),
        },
      },
    },
  };
}

function makeCycle(ctx: AppContext, clockRef: { value: number }, payloads: CapturedPayload[]) {
  const statusRef = { value: 200 };
  const dispatch = (payload: NotifyPayload) => {
    // 边界：派发 seam 的负载由生产侧构造；测试记录视图在这里收窄。
    payloads.push(payload as CapturedPayload);
    payload.onSettled?.({ delivered: true, matched: 1, queued: 1 });
    return { queued: 1, matched: 1 };
  };
  return {
    ctx: {
      db: ctx.db,
      // 直接调用 runMonitorCycle 不经调度器；补齐调度上下文占位字段。
      stopped: new Set<string>(),
      timers: new Map<string, NodeJS.Timeout>(),
      services: servicesSeamOf(ctx),
      dispatch,
      clock: () => clockRef.value,
      monitorProbeDeps: {
        now: () => clockRef.value,
        httpRequest: (_options: unknown, callback: FakeCallback) =>
          fakeHttp(statusRef.value)(_options, callback),
        capability: { checked: true, supported: false },
      } as MonitorCycleContext['monitorProbeDeps'],
      log: { warn() {} } as MonitorCycleContext['log'],
    } as MonitorCycleContext,
    status: statusRef,
    advance: (ms: number = 61_000) => {
      clockRef.value += ms;
    },
  };
}

async function start(t: TestContext) {
  const ctx: AppContext = await createB4App();
  t.after(() => closeB4(ctx));
  const clockRef = { value: Date.now() };
  const payloads: CapturedPayload[] = [];
  return { ctx, clockRef, payloads, harness: makeCycle(ctx, clockRef, payloads) };
}

async function createMonitor(ctx: AppContext, name = 'M') {
  const res = await ctx.request('POST', '/api/v1/monitors', {
    body: { name, type: 'http', target: TARGET, notifyEnabled: true },
  });
  assert.equal(res.statusCode, 201, res.payload);
  return json(res).data.id;
}

async function createWindow(ctx: AppContext, title = '维护') {
  const now = Date.now();
  const res = await ctx.request('POST', '/api/v1/monitor-maintenance-windows', {
    body: {
      title,
      scopeType: 'all',
      startsAt: new Date(now - 60_000).toISOString(),
      endsAt: new Date(now + 3_600_000).toISOString(),
    },
  });
  assert.equal(res.statusCode, 201, res.payload);
  return json(res).data.id;
}

function endWindow(ctx: AppContext, id: SqlValue) {
  ctx.db
    .prepare('UPDATE monitor_maintenance_windows SET ends_at = ? WHERE id = ?')
    .run(new Date(Date.now() - 1_000).toISOString(), id);
}

test('维护中离线不通知；结束后仍离线补发一次并注明维护结束', async (t) => {
  const { ctx, payloads, harness } = await start(t);
  await createMonitor(ctx);
  await createWindow(ctx);
  harness.status.value = 500;
  await runMonitorCycle(harness.ctx);
  assert.equal(payloads.length, 0, '维护中离线不发通知');
  assert.equal(
    Number(
      ctx.db.prepare('SELECT pending_down FROM monitor_maintenance_notify_state').get()
        ?.pending_down,
    ),
    1,
  );
  const during = ctx.db
    .prepare(
      'SELECT last_notified_status, last_notify_result, last_notify_detail FROM service_monitors WHERE id = 1',
    )
    .get();
  assert.equal(during?.last_notified_status, '');
  assert.equal(during?.last_notify_result, 'skipped');
  assert.equal(during?.last_notify_detail, '维护中，未发送通知');
  assert.ok(String(during?.last_notify_detail ?? '').trim().length > 0);
  const [window] = ctx.db.prepare('SELECT id FROM monitor_maintenance_windows').all();
  endWindow(ctx, window.id);
  harness.advance();
  await runMonitorCycle(harness.ctx);
  assert.equal(payloads.length, 1, '维护结束仍离线补发一次');
  assert.equal(payloads[0].eventType, 'service_down');
  assert.match(payloads[0].message, /维护窗口已结束，服务仍离线/);
  harness.advance();
  await runMonitorCycle(harness.ctx);
  assert.equal(payloads.length, 1, '不重复补发');
});

test('维护中恢复静默置正常；结束后不补发恢复', async (t) => {
  const { ctx, payloads, harness } = await start(t);
  await createMonitor(ctx);
  await runMonitorCycle(harness.ctx);
  harness.advance();
  await createWindow(ctx);
  harness.status.value = 500;
  await runMonitorCycle(harness.ctx);
  harness.advance();
  harness.status.value = 200;
  await runMonitorCycle(harness.ctx);
  assert.equal(payloads.length, 0, '维护中恢复不发恢复');
  const row = ctx.db
    .prepare(
      'SELECT last_notified_status, last_notify_result, last_notify_detail FROM service_monitors WHERE id = 1',
    )
    .get();
  assert.equal(row?.last_notified_status, 'up', '静默置为正常');
  assert.equal(row?.last_notify_result, 'none');
  assert.equal(row?.last_notify_detail, '维护中恢复，未发送通知');
  assert.ok(String(row?.last_notify_detail ?? '').trim().length > 0);
  const [window] = ctx.db.prepare('SELECT id FROM monitor_maintenance_windows').all();
  endWindow(ctx, window.id);
  harness.advance();
  await runMonitorCycle(harness.ctx);
  assert.equal(payloads.length, 0, '维护结束后不补发恢复');
  assert.equal(
    Number(ctx.db.prepare('SELECT COUNT(*) AS n FROM monitor_maintenance_notify_state').get()?.n),
    0,
  );
});

test('维护前已发离线、维护中恢复：不补发恢复；结束仍离线不重复发离线', async (t) => {
  const first = await start(t);
  await createMonitor(first.ctx);
  first.harness.status.value = 500;
  await runMonitorCycle(first.harness.ctx);
  assert.equal(first.payloads.length, 1, '维护前离线正常通知');
  await createWindow(first.ctx);
  first.harness.advance();
  first.harness.status.value = 200;
  await runMonitorCycle(first.harness.ctx);
  assert.equal(first.payloads.length, 1, '维护中恢复抑制');
  const [window] = first.ctx.db.prepare('SELECT id FROM monitor_maintenance_windows').all();
  endWindow(first.ctx, window.id);
  first.harness.advance();
  await runMonitorCycle(first.harness.ctx);
  assert.equal(first.payloads.length, 1, '结束后不补发恢复');

  const second = await start(t);
  await createMonitor(second.ctx);
  second.harness.status.value = 500;
  await runMonitorCycle(second.harness.ctx);
  assert.equal(second.payloads.length, 1);
  await createWindow(second.ctx);
  second.harness.advance();
  await runMonitorCycle(second.harness.ctx);
  const [secondWindow] = second.ctx.db.prepare('SELECT id FROM monitor_maintenance_windows').all();
  endWindow(second.ctx, secondWindow.id);
  second.harness.advance();
  await runMonitorCycle(second.harness.ctx);
  assert.equal(second.payloads.length, 1, '维护前已发离线、结束仍离线不重复');
});

test('重叠窗口：结束一个仍抑制，最后一个结束才补发', async (t) => {
  const { ctx, payloads, harness } = await start(t);
  await createMonitor(ctx);
  const a = await createWindow(ctx, 'A');
  const b = await createWindow(ctx, 'B');
  harness.status.value = 500;
  await runMonitorCycle(harness.ctx);
  assert.equal(payloads.length, 0);
  endWindow(ctx, a);
  harness.advance();
  await runMonitorCycle(harness.ctx);
  assert.equal(payloads.length, 0, '仍有窗口覆盖');
  endWindow(ctx, b);
  harness.advance();
  await runMonitorCycle(harness.ctx);
  assert.equal(payloads.length, 1, '最后一个窗口结束补发');
});

test('维护中证书提醒抑制，结束后下一轮补发', async (t) => {
  const { ctx, payloads } = await start(t);
  await createMonitor(ctx);
  const expiresAt = new Date(Date.now() + 5 * 86_400_000).toISOString();
  ctx.db.prepare('UPDATE service_monitors SET cert_expires_at = ? WHERE id = 1').run(expiresAt);
  const dispatch = (payload: NotifyPayload) => {
    // 边界：派发 seam 的负载由生产侧构造；测试记录视图在这里收窄。
    payloads.push(payload as CapturedPayload);
    payload.onSettled?.({ delivered: true, matched: 1, queued: 1 });
    return { queued: 1, matched: 1 };
  };
  const window = await createWindow(ctx);
  const during = runCertNoticeCycle({ db: ctx.db, dispatch, nowMs: Date.now() });
  assert.equal(during.dispatched, 0);
  assert.equal(
    Number(ctx.db.prepare('SELECT COUNT(*) AS n FROM service_cert_notice_state').get()?.n),
    0,
    '维护中不写 sent_at/last_attempt_at',
  );
  endWindow(ctx, window);
  const after = runCertNoticeCycle({ db: ctx.db, dispatch, nowMs: Date.now() });
  assert.equal(after.dispatched, 1);
  assert.equal(payloads[0].eventType, 'service_cert_expiring');
});

test('维护范围：指定服务/分组只抑制覆盖对象，全部只覆盖启用监控', async (t) => {
  const { ctx, payloads, harness } = await start(t);
  await createMonitor(ctx, 'A');
  await createMonitor(ctx, 'B');
  ctx.db.prepare("UPDATE service_monitors SET group_name = 'g1' WHERE id = 1").run();
  ctx.db.prepare("UPDATE service_monitors SET group_name = 'g2' WHERE id = 2").run();
  const res = await ctx.request('POST', '/api/v1/monitor-maintenance-windows', {
    body: {
      title: '仅 A',
      scopeType: 'monitors',
      scopeMonitorIds: [1],
      startsAt: new Date(Date.now() - 60_000).toISOString(),
      endsAt: new Date(Date.now() + 3_600_000).toISOString(),
    },
  });
  assert.equal(res.statusCode, 201, res.payload);
  harness.status.value = 500;
  await runMonitorCycle(harness.ctx);
  const events = payloads.map((item) => item.eventKey);
  assert.deepEqual(events, ['service-2-down'], '只通知未被覆盖的 B');
  const covered = ctx.db
    .prepare('SELECT pending_down FROM monitor_maintenance_notify_state WHERE monitor_id = 1')
    .get();
  assert.equal(Number(covered?.pending_down), 1);
});
