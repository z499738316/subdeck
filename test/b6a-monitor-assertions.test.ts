/*
 * 4.10.0 断言失败落库与通知文案：content_mismatch / slow、单心跳、重试、隐私。
 */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { runMonitorCycle } from '../src/modules/b6a/tasks-monitor.js';
import { buildNotificationMessage } from '../src/modules/b6a/monitor-notify.js';
import type { NotifyResult } from '../src/modules/b6a/monitor-notify.js';
import { closeB4, createB4App, json } from './helpers/b4-app.ts';
import type { NotifyPayload } from '../src/modules/b6a/monitor-notify.js';

const TARGET = 'http://192.0.2.7:8080/health';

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

function fakeHttp(bodies: string[], statusRef: { value: number }): HttpRequest {
  let index = 0;
  return (options, callback) => {
    const req = new EventEmitter() as FakeRequest;
    req.destroy = () => {};
    req.end = () => {
      setImmediate(() => {
        const res = new EventEmitter() as FakeResponse;
        res.statusCode = statusRef.value;
        res.headers = {};
        res.socket = { getPeerCertificate: () => null };
        res.destroy = () => {};
        callback(res);
        const body = bodies[Math.min(index, bodies.length - 1)];
        index += 1;
        setImmediate(() => {
          res.emit('data', Buffer.from(body));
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

function cycleCtx(
  ctx: AppContext,
  statusRef: { value: number },
  payloads: CapturedPayload[],
  clockRef: { value: number },
) {
  const dispatch = (payload: NotifyPayload) => {
    // 边界：派发 seam 的负载由生产侧构造；测试记录视图在这里收窄。
    payloads.push(payload as CapturedPayload);
    payload.onSettled?.({ delivered: true, matched: 1, queued: 1 });
    return { queued: 1, matched: 1 };
  };
  return {
    db: ctx.db,
    // 直接调用 runMonitorCycle 不经调度器；补齐调度上下文占位字段。
    stopped: new Set<string>(),
    timers: new Map<string, NodeJS.Timeout>(),
    services: servicesSeamOf(ctx),
    dispatch,
    clock: () => clockRef.value,
    monitorProbeDeps: {
      now: () => clockRef.value,
      httpRequest: fakeHttp(['wrong body', 'wrong body'], statusRef),
      capability: { checked: true, supported: false },
    } as MonitorCycleContext['monitorProbeDeps'],
    log: { warn() {} } as MonitorCycleContext['log'],
  } as MonitorCycleContext;
}

async function createAssertionMonitor(ctx: AppContext) {
  const res = await ctx.request('POST', '/api/v1/monitors', {
    body: {
      name: '断言监控',
      type: 'http',
      target: TARGET,
      intervalSeconds: 60,
      timeoutSeconds: 10,
      retries: 1,
      notifyEnabled: true,
      assertions: { bodyContains: 'ok' },
    },
  });
  assert.equal(res.statusCode, 201, res.payload);
  return json(res).data.id;
}

test('断言失败：down + content_mismatch + 原因码，重试后只写一条心跳', async (t) => {
  const ctx = await createB4App();
  t.after(() => closeB4(ctx));
  await createAssertionMonitor(ctx);
  const statusRef = { value: 200 };
  const payloads: CapturedPayload[] = [];
  const clockRef = { value: Date.now() };
  await runMonitorCycle(cycleCtx(ctx, statusRef, payloads, clockRef));
  const row = ctx.db.prepare('SELECT * FROM service_monitors WHERE id = 1').get();
  assert.equal(row?.status, 'down');
  assert.equal(row?.last_error_type, 'content_mismatch');
  assert.equal(row?.last_failure_reason, 'keyword_missing');
  assert.equal(
    Number(ctx.db.prepare('SELECT COUNT(*) AS n FROM service_heartbeats').get()?.n),
    1,
    '一个周期只写一条心跳',
  );
  const heartbeat = ctx.db
    .prepare('SELECT attempts, error_type FROM service_heartbeats WHERE monitor_id = 1')
    .get();
  assert.equal(heartbeat?.attempts, 2);
  assert.equal(heartbeat?.error_type, 'content_mismatch');
  assert.equal(payloads.length, 1);
  assert.match(payloads[0].message, /错误类型：响应内容不符合断言/);
  assert.equal(payloads[0].message.includes('wrong body'), false);
  assert.equal(payloads[0].message.includes('ok'), false);
});

test('断言通过后状态恢复，last_failure_reason 清空', async (t) => {
  const ctx = await createB4App();
  t.after(() => closeB4(ctx));
  await createAssertionMonitor(ctx);
  const statusRef = { value: 200 };
  const payloads: CapturedPayload[] = [];
  const clockRef = { value: Date.now() };
  const cache = cycleCtx(ctx, statusRef, payloads, clockRef);
  await runMonitorCycle(cache);
  clockRef.value += 61_000;
  // 第二次探测目标变为正常：用新 body 的 deps 再跑一轮（清空 last_checked_at 让调度到期）。
  ctx.db.prepare('UPDATE service_monitors SET last_checked_at = NULL WHERE id = 1').run();
  const probeDeps = cache.monitorProbeDeps;
  assert.ok(probeDeps);
  probeDeps.httpRequest = fakeHttp(['ok body', 'ok body'], statusRef);
  await runMonitorCycle(cache);
  const row = ctx.db.prepare('SELECT * FROM service_monitors WHERE id = 1').get();
  assert.equal(row?.status, 'up');
  assert.equal(row?.last_error_type, '');
  assert.equal(row?.last_failure_reason, '');
  assert.equal(payloads.length, 2, 'down 与 recovered 各一条');
  assert.equal(payloads[1].eventType, 'service_recovered');
});

test('通知文案：slow 显示实际毫秒与阈值；content_mismatch 不包含断言值', () => {
  const monitor = { id: 1, name: '服务', group_name: 'g', type: 'http' };
  const slow = buildNotificationMessage({
    monitor,
    targetStatus: 'down',
    result: { errorType: 'slow', responseMs: 1234, slowLimitMs: 1000 },
    nowMs: Date.parse('2026-12-08T00:00:00.000Z'),
  });
  assert.match(slow, /错误类型：响应时间超过阈值/);
  assert.match(slow, /响应时间：1234 ms（阈值 1000 ms）/);
  const mismatch = buildNotificationMessage({
    monitor,
    targetStatus: 'down',
    result: {
      errorType: 'content_mismatch',
      responseMs: 12,
      failureReason: 'keyword_missing',
    } as NotifyResult,
    nowMs: Date.parse('2026-12-08T00:00:00.000Z'),
  });
  assert.match(mismatch, /错误类型：响应内容不符合断言/);
  assert.equal(mismatch.includes('keyword_missing'), false);
  assert.equal(mismatch.includes('关键字'), false);
  const ended = buildNotificationMessage({
    monitor,
    targetStatus: 'down',
    result: { errorType: 'timeout' },
    nowMs: Date.parse('2026-12-08T00:00:00.000Z'),
    maintenanceEnded: true,
  });
  assert.match(ended, /维护窗口已结束，服务仍离线/);
  assert.equal(ended.includes(TARGET), false);
});
