/*
 * B2 节假日远程刷新动态调度：调度始终注册、内部读取最新配置；保存 source 后无需重启，
 * 关闭态 no-op（手动刷新仍 409）、开启后按 refreshHours 拉取；重复保存不重复定时器；
 * env SUB_DECK_HOLIDAY_SCHEDULER=0 仍禁用；stopAll 停止调度。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { createB3aApp, closeB3a, inject, setupAdmin } from './helpers/b3a-app.ts';
import { createBackgroundTasks } from '../src/modules/b6a/tasks.js';
import type { HolidayFetchResult } from '../src/modules/holidays/fetch/document.js';

const NOW = Date.parse('2026-06-01T00:00:00.000Z');
const HOUR = 3600 * 1000;

function stubResult(year: number): HolidayFetchResult {
  return {
    requestedYear: Number(year),
    year: Number(year),
    ok: true,
    source: 'holiday-cn',
    records: [{ date: `${year}-10-01`, year: Number(year), offDay: true }],
    bytes: 32,
    etag: '',
    lastModified: '',
    papers: [],
  } as unknown as HolidayFetchResult;
}

type Request = (
  method: string,
  url: string,
  body?: unknown,
) => Promise<{ statusCode: number; payload: string }>;

async function createWorld(t: TestContext) {
  const fetchYears: number[] = [];
  const context = await createB3aApp({
    holidaysFetchForYear: async (year: number) => {
      fetchYears.push(year);
      return stubResult(year);
    },
  });
  t.after(() => closeB3a(context));
  const { cookie } = await setupAdmin(context.app);
  const request = inject(context.app, cookie) as unknown as Request;
  const services = context.app.services;
  assert.ok(services, '3.0 服务必须存在');
  const holidays = services.holidayFetch as {
    autoRefreshTick(now?: number): Promise<void>;
    readHolidayRemoteConfig(): { enabled: boolean; refreshHours: number };
  };
  const holidayFetch = services.holidayFetch as {
    readHolidayRemoteConfig(): { enabled: boolean; refreshHours: number };
  };
  return { context, request, fetchYears, services, holidays, holidayFetch };
}

async function putSource(request: Request, body: Record<string, unknown>): Promise<void> {
  const response = await request('PUT', '/api/v1/settings/ai-holidays/source', body);
  assert.equal(response.statusCode, 200, response.payload);
}

async function settle(): Promise<void> {
  for (let index = 0; index < 5; index += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

test('autoRefreshTick 动态读取 enabled/refreshHours：关闭 no-op、开启拉取、间隔生效', async (t) => {
  const { request, fetchYears, holidays } = await createWorld(t);
  await putSource(request, { enabled: false });
  await holidays.autoRefreshTick(NOW);
  assert.equal(fetchYears.length, 0, '关闭态自动刷新 no-op');
  await putSource(request, { enabled: true, refreshHours: 24 });
  await holidays.autoRefreshTick(NOW);
  const first = fetchYears.length;
  assert.ok(first > 0, '开启后无需重启即拉取');
  await putSource(request, { enabled: true, refreshHours: 24 });
  await putSource(request, { enabled: true });
  await holidays.autoRefreshTick(NOW);
  assert.equal(fetchYears.length, first, '重复保存/窗口内不重复拉取');
  await putSource(request, { enabled: true, refreshHours: 6 });
  await holidays.autoRefreshTick(NOW + 7 * HOUR);
  const second = fetchYears.length;
  assert.ok(second > first, '改为 6 小时且经过 7 小时后重新拉取');
  await putSource(request, { enabled: true, refreshHours: 24 });
  await holidays.autoRefreshTick(NOW + 14 * HOUR);
  assert.equal(fetchYears.length, second, '改为 24 小时后 7 小时不拉取');
  await putSource(request, { enabled: false });
  await holidays.autoRefreshTick(NOW + 72 * HOUR);
  assert.equal(fetchYears.length, second, '运行中关闭后自动调度停止拉取');
});

test('M3 节假日刷新中止后不写缓存（迟到 fetch 被丢弃）', async (t) => {
  let release: (() => void) | null = null;
  let fetchCalled = false;
  const context = await createB3aApp({
    holidaysFetchForYear: async (year: number) => {
      fetchCalled = true;
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return stubResult(year);
    },
  });
  t.after(() => closeB3a(context));
  const { cookie } = await setupAdmin(context.app);
  const request = inject(context.app, cookie) as unknown as Request;
  await putSource(request, { enabled: true, refreshHours: 24 });
  const snapshot = () =>
    JSON.stringify({
      cache: context.db.prepare('SELECT COUNT(*) AS n FROM holiday_cache').get(),
      state: context.db.prepare('SELECT COUNT(*) AS n FROM holiday_fetch_state').get(),
    });
  const before = snapshot();
  const service = context.app.services?.holidayFetch as {
    refreshHolidayWindow: (opts: Record<string, unknown>) => Promise<{ skipped?: boolean }>;
  };
  const controller = new AbortController();
  const pending = service.refreshHolidayWindow({
    years: [2026],
    trigger: 'auto',
    now: NOW,
    signal: controller.signal,
  });
  for (let index = 0; index < 100 && !fetchCalled; index += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(fetchCalled, true);
  controller.abort();
  release!();
  const result = await pending;
  assert.equal(result.skipped, true);
  assert.equal(snapshot(), before);
});

test('手动刷新开关状态、配置持久化与 app+tasks 调度动态启停/stopAll', async (t) => {
  const { context, request, fetchYears, services, holidayFetch } = await createWorld(t);
  await putSource(request, { enabled: false });
  const off = await request('POST', '/api/v1/settings/ai-holidays/refresh', { year: 2026 });
  assert.equal(off.statusCode, 409);
  assert.equal(JSON.parse(off.payload).error.code, 'remote_disabled');
  await putSource(request, { enabled: true, refreshHours: 12 });
  const on = await request('POST', '/api/v1/settings/ai-holidays/refresh', { year: 2026 });
  assert.equal(on.statusCode, 200, on.payload);
  assert.ok(fetchYears.includes(2026));
  assert.equal(holidayFetch.readHolidayRemoteConfig().enabled, true);
  assert.equal(holidayFetch.readHolidayRemoteConfig().refreshHours, 12);
  const stored = context.db
    .prepare(
      "SELECT key, value FROM settings WHERE key IN ('ai_holiday_remote_enabled','ai_holiday_refresh_hours')",
    )
    .all() as Array<{ key: string; value: string }>;
  assert.deepEqual(Object.fromEntries(stored.map((row) => [row.key, row.value])), {
    ai_holiday_remote_enabled: '1',
    ai_holiday_refresh_hours: '12',
  });
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  let now = Date.now() + 13 * HOUR;
  const tasks = createBackgroundTasks({
    db: context.db,
    services: services as unknown as Parameters<typeof createBackgroundTasks>[0]['services'],
    env: { SUB_DECK_HOLIDAY_SCHEDULER: '1' },
    clock: () => now,
  });
  tasks.startHolidayRefreshScheduler();
  t.after(() => tasks.stopAll());
  t.mock.timers.tick(5000);
  await settle();
  const afterEnable = fetchYears.length;
  assert.ok(afterEnable > 1, '调度 tick 按最新配置拉取');
  await putSource(request, { enabled: true, refreshHours: 12 });
  t.mock.timers.tick(60_000);
  await settle();
  assert.equal(fetchYears.length, afterEnable, '重复保存不产生重复拉取');
  await putSource(request, { enabled: false });
  now += 48 * HOUR;
  t.mock.timers.tick(60_000);
  await settle();
  assert.equal(fetchYears.length, afterEnable, '运行中关闭后调度不再拉取');
  tasks.stopAll();
  await putSource(request, { enabled: true, refreshHours: 6 });
  now += 48 * HOUR;
  t.mock.timers.tick(120_000);
  await settle();
  assert.equal(fetchYears.length, afterEnable, 'stopAll 后调度停止');
});

test('调度单定时器（重复 start 不叠加）、传入注入 clock；env=0 禁用远端调度', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  let calls = 0;
  let lastNow: unknown;
  const services = {
    holidaysService: {
      readHolidayRemoteConfig: () => ({ enabled: true }),
      autoRefreshTick: (now: unknown) => {
        calls += 1;
        lastNow = now;
      },
    },
  };
  const tasks = createBackgroundTasks({
    db: {} as never,
    services: services as never,
    env: { SUB_DECK_HOLIDAY_SCHEDULER: '1' },
    clock: () => 123456,
  });
  tasks.startHolidayRefreshScheduler();
  tasks.startHolidayRefreshScheduler();
  t.mock.timers.tick(5000);
  await settle();
  assert.equal(calls, 1, '重复 start 不产生重复定时器');
  assert.equal(lastNow, 123456, '调度传入注入 clock');
  t.mock.timers.tick(60_000);
  await settle();
  assert.equal(calls, 2);
  tasks.stopAll();
  t.mock.timers.tick(120_000);
  await settle();
  assert.equal(calls, 2, 'stopAll 停止调度');
  let disabledCalls = 0;
  const disabledTasks = createBackgroundTasks({
    db: {} as never,
    services: {
      holidaysService: {
        readHolidayRemoteConfig: () => ({ enabled: true }),
        autoRefreshTick: () => {
          disabledCalls += 1;
        },
      },
    } as never,
    env: { SUB_DECK_HOLIDAY_SCHEDULER: '0' },
    clock: () => 123456,
  });
  disabledTasks.startHolidayRefreshScheduler();
  t.mock.timers.tick(120_000);
  await settle();
  assert.equal(disabledCalls, 0, 'env=0 仍禁用自动调度');
  disabledTasks.stopAll();
});
