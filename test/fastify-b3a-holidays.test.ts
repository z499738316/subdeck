/*
 * B3a-AC-05：节假日六端点。所有刷新使用注入 stub，不访问真实外网；
 * 调度器在测试进程内不启动。
 */
import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { closeB3a, createB3aApp, inject, setupAdmin } from './helpers/b3a-app.ts';
import { createHolidayFetchService } from '../src/modules/holidays/core/service.js';
import { createHolidayCalendarAccess } from '../src/modules/holidays/calendar.js';
import { createHolidayCalendarService } from '../src/modules/holidays/calendar-service.js';
import { HOLIDAY_SOURCE_RESPONSE_MAX_BYTES } from '../src/modules/holidays/constants.js';
import type { HolidayFetchResult } from '../src/modules/holidays/fetch/document.js';
import type { HolidayCacheSnapshot } from '../src/modules/holidays/window/snapshot.js';
import type { HolidayCalendar } from '../src/modules/holidays/calendar.js';
import {
  HOLIDAY_OVERRIDE_MAX_BYTES,
  HOLIDAY_OVERRIDE_STORE_MAX_BYTES,
  validateHolidayOverrides,
} from '../src/shared/ai/holidays/index.js';

const RAW_SENTINEL = 'HOLIDAY-RAW-SENTINEL-abc123';

type StubFetchResult = {
  requestedYear: number;
  year: number;
  ok: boolean;
  source: string;
  records: Array<{ date: string; year: number; offDay: boolean }>;
  bytes: number;
  etag: string;
  lastModified: string;
  papers: string[];
};

function stubResult(year: number): StubFetchResult {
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
  };
}

function validOverrideJson() {
  return JSON.stringify({
    version: 'b3a-holiday-1',
    source: RAW_SENTINEL,
    years: { 2026: { holidays: ['2026-10-01'], workdays: [] } },
  });
}

/** 生成 N 年、每年 M 个连续日期的合法覆盖（用于归一化后体积边界）。 */
function bulkOverrideJson(yearCount: number, perYear: number, version: string = 'b3a-bulk') {
  const years: Record<number, { holidays: string[]; workdays: string[] }> = {};
  for (let index = 0; index < yearCount; index += 1) {
    const year = 2000 + index;
    const start = Date.UTC(year, 0, 1);
    const holidays = [];
    for (let day = 0; day < perYear; day += 1) {
      const date = new Date(start + day * 86_400_000);
      holidays.push(
        `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(
          date.getUTCDate(),
        ).padStart(2, '0')}`,
      );
    }
    years[year] = { holidays, workdays: [] };
  }
  return JSON.stringify({ version, source: 'test', years });
}

function storedOverrideText(json: string): string {
  const validated = validateHolidayOverrides(json, {
    maxBytes: HOLIDAY_OVERRIDE_STORE_MAX_BYTES,
  });
  assert.equal(validated.ok, true, JSON.stringify(validated.errors));
  return JSON.stringify(validated.value, null, 2);
}

function emptySnapshot(): HolidayCacheSnapshot {
  return { rows: new Map(), conflictYears: new Set() } as HolidayCacheSnapshot;
}

test('GET 空缓存与 PUT 非法/超大 JSON', async (t) => {
  const context = await createB3aApp();
  t.after(() => closeB3a(context));
  const { app } = context;
  const { cookie } = await setupAdmin(app);
  const request = inject(app, cookie);

  const empty = await request('GET', '/api/v1/settings/ai-holidays');
  assert.equal(empty.statusCode, 200);
  const emptyData = JSON.parse(empty.payload).data;
  assert.equal(emptyData.overrides, null);
  assert.equal(emptyData.json, '');
  assert.ok(emptyData.remote && Array.isArray(emptyData.warnings));
  assert.equal(empty.headers['cache-control'], 'no-store');

  const missing = await request('PUT', '/api/v1/settings/ai-holidays', {});
  assert.equal(missing.statusCode, 422);
  assert.equal(JSON.parse(missing.payload).error.code, 'invalid_holidays');
  const wrongType = await request('PUT', '/api/v1/settings/ai-holidays', { json: 42 });
  assert.equal(wrongType.statusCode, 422);
  assert.equal(JSON.parse(wrongType.payload).error.code, 'invalid_holidays');
  const invalid = await request('PUT', '/api/v1/settings/ai-holidays', { json: '{' });
  assert.equal(invalid.statusCode, 422);
  assert.equal(JSON.parse(invalid.payload).error.code, 'invalid_holidays');
  assert.ok(Array.isArray(JSON.parse(invalid.payload).error.fieldErrors));
  const oversized = await request('PUT', '/api/v1/settings/ai-holidays', {
    json: ' '.repeat(256 * 1024 + 1),
  });
  assert.equal(oversized.statusCode, 413);
  assert.equal(JSON.parse(oversized.payload).error.code, 'payload_too_large');
});

test('PUT 合法/64–256KiB、reset、cache 与审计不含原始 JSON', async (t) => {
  const context = await createB3aApp();
  t.after(() => closeB3a(context));
  const { app } = context;
  const { cookie } = await setupAdmin(app);
  const request = inject(app, cookie);
  const saved = await request('PUT', '/api/v1/settings/ai-holidays', {
    json: validOverrideJson(),
  });
  assert.equal(saved.statusCode, 200, saved.payload);
  assert.deepEqual(JSON.parse(saved.payload).data.overrides.years, [2026]);

  const paddedJson = `${validOverrideJson()}${' '.repeat(100 * 1024)}`;
  const padded = await request('PUT', '/api/v1/settings/ai-holidays', { json: paddedJson });
  assert.equal(padded.statusCode, 200, padded.payload);

  const reset = await request('POST', '/api/v1/settings/ai-holidays/reset');
  assert.equal(reset.statusCode, 200);
  assert.equal(JSON.parse(reset.payload).data.overrides, null);

  const cache = await request('DELETE', '/api/v1/settings/ai-holidays/cache', {});
  assert.equal(cache.statusCode, 204);
  assert.equal(cache.payload, '');
  const cacheAgain = await request('DELETE', '/api/v1/settings/ai-holidays/cache', {});
  assert.equal(cacheAgain.statusCode, 204);

  const audit = context.db
    .prepare(
      "SELECT action, detail FROM audit_logs WHERE action IN ('holiday.overrides_save','holiday.overrides_reset','holiday.cache_clear')",
    )
    .all();
  const actions = audit.map((row) => row.action);
  for (const action of [
    'holiday.overrides_save',
    'holiday.overrides_reset',
    'holiday.cache_clear',
  ]) {
    assert.ok(actions.includes(action), action);
  }
  for (const row of audit) assert.ok(!String(row.detail).includes(RAW_SENTINEL));
});

test('source 严格校验与 refresh 成功/60s 429', async (t) => {
  const context = await createB3aApp({
    holidaysFetchForYear: async (year: number) => stubResult(year) as HolidayFetchResult,
  });
  t.after(() => closeB3a(context));
  const { app, db } = context;
  const { cookie } = await setupAdmin(app);
  const request = inject(app, cookie);

  for (const body of [
    { enabled: 1 },
    { enabled: 'true' },
    { refreshHours: '24' },
    { refreshHours: 5 },
    { refreshHours: 169 },
    { refreshHours: 6.5 },
  ]) {
    const res = await request('PUT', '/api/v1/settings/ai-holidays/source', body);
    assert.equal(res.statusCode, 422, `${JSON.stringify(body)} -> ${res.payload}`);
    assert.equal(JSON.parse(res.payload).error.code, 'invalid_holiday_source');
  }
  const source = await request('PUT', '/api/v1/settings/ai-holidays/source', {
    enabled: true,
    refreshHours: 24,
  });
  assert.equal(source.statusCode, 200);
  assert.equal(JSON.parse(source.payload).data.remote.refreshHours, 24);

  const refreshed = await request('POST', '/api/v1/settings/ai-holidays/refresh', { year: 2026 });
  assert.equal(refreshed.statusCode, 200, refreshed.payload);
  const refreshData = JSON.parse(refreshed.payload).data;
  assert.deepEqual(refreshData.years, [2026]);
  assert.equal(refreshData.results[0].status, 'success');
  assert.ok(refreshData.remote);
  assert.ok(db.prepare('SELECT * FROM holiday_cache WHERE year = 2026').get());

  const frequent = await request('POST', '/api/v1/settings/ai-holidays/refresh', { year: 2026 });
  assert.equal(frequent.statusCode, 429);
  assert.equal(JSON.parse(frequent.payload).error.code, 'refresh_too_frequent');
  const retryAfter = Number(frequent.headers['retry-after']);
  assert.ok(Number.isInteger(retryAfter) && retryAfter >= 1 && retryAfter <= 60);
});

test('remote_disabled 与非法年份 422', async (t) => {
  const context = await createB3aApp({
    holidaysFetchForYear: async (year: number) => stubResult(year) as HolidayFetchResult,
  });
  t.after(() => closeB3a(context));
  const { app } = context;
  const { cookie } = await setupAdmin(app);
  const request = inject(app, cookie);

  for (const year of [1999, 2101, 1.5, '2025']) {
    const res = await request('POST', '/api/v1/settings/ai-holidays/refresh', { year });
    assert.equal(res.statusCode, 422, `${year} -> ${res.payload}`);
    assert.equal(JSON.parse(res.payload).error.code, 'invalid_holiday_year');
  }
  const disabled = await request('PUT', '/api/v1/settings/ai-holidays/source', {
    enabled: false,
  });
  assert.equal(disabled.statusCode, 200);
  const off = await request('POST', '/api/v1/settings/ai-holidays/refresh', { year: 2026 });
  assert.equal(off.statusCode, 409);
  assert.equal(JSON.parse(off.payload).error.code, 'remote_disabled');
});

test('并发 refresh：第二个请求 409 refresh_in_progress', async (t) => {
  let release: (value?: unknown) => void = () => {};
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const context = await createB3aApp({
    holidaysFetchForYear: async (year: number) => {
      await gate;
      return stubResult(year) as HolidayFetchResult;
    },
  });
  t.after(async () => {
    release?.();
    await closeB3a(context);
  });
  const { app } = context;
  const { cookie } = await setupAdmin(app);
  const request = inject(app, cookie);

  const first = request('POST', '/api/v1/settings/ai-holidays/refresh', { year: 2026 });
  await delay(20);
  const second = await request('POST', '/api/v1/settings/ai-holidays/refresh', { year: 2026 });
  assert.equal(second.statusCode, 409);
  assert.equal(JSON.parse(second.payload).error.code, 'refresh_in_progress');
  release();
  const finished = await first;
  assert.equal(finished.statusCode, 200);
});

test('覆盖保存/读取同一 256KiB：归一化后 >64KiB 仍保存并生效', async (t) => {
  const context = await createB3aApp();
  t.after(() => closeB3a(context));
  const { app, db } = context;
  const { cookie } = await setupAdmin(app);
  const request = inject(app, cookie);

  const json = bulkOverrideJson(12, 300);
  const stored = storedOverrideText(json);
  assert.ok(
    Buffer.byteLength(stored, 'utf8') > HOLIDAY_OVERRIDE_MAX_BYTES,
    '用例前提：归一化后的存储文本必须 >64KiB（旧读取上限）',
  );
  assert.ok(
    Buffer.byteLength(stored, 'utf8') <= HOLIDAY_OVERRIDE_STORE_MAX_BYTES,
    '用例前提：归一化后的存储文本必须 <=256KiB',
  );

  const saved = await request('PUT', '/api/v1/settings/ai-holidays', { json });
  assert.equal(saved.statusCode, 200, saved.payload);
  const savedData = JSON.parse(saved.payload).data;
  assert.equal(savedData.overrides.years.length, 12);
  assert.ok(
    !savedData.warnings.some((item: unknown) => String(item).includes('已回退内置表')),
    savedData.warnings.join('|'),
  );

  const fetched = await request('GET', '/api/v1/settings/ai-holidays');
  assert.equal(fetched.statusCode, 200);
  const fetchedData = JSON.parse(fetched.payload).data;
  assert.notEqual(fetchedData.overrides, null, '读取必须通过同一 256KiB 校验，不得回退内置');
  assert.ok(Buffer.byteLength(fetchedData.json, 'utf8') > HOLIDAY_OVERRIDE_MAX_BYTES);

  const dbValue = db
    .prepare("SELECT value FROM settings WHERE key = 'ai_holiday_overrides'")
    .get()?.value;
  assert.ok(Buffer.byteLength(dbValue as string, 'utf8') > HOLIDAY_OVERRIDE_MAX_BYTES);

  const pricing = await request('POST', '/api/v1/ai/pricing/preview', {
    expression: 'p * 2',
    usage: { input: 1000 },
    time: '2000-01-01T01:00:00.000Z',
  });
  assert.equal(pricing.statusCode, 200, pricing.payload);
  assert.equal(JSON.parse(pricing.payload).data.holiday, true, '试算必须读到 3.0 覆盖');
});

test('64KiB/256KiB 两侧：默认读取仍 64KiB，3.0 读取 256KiB，请求上限 256KiB', async (t) => {
  // 64KiB 以下的覆盖在默认与 3.0 读取两侧都应通过。
  const smallStored = storedOverrideText(bulkOverrideJson(4, 300));
  assert.ok(Buffer.byteLength(smallStored, 'utf8') <= HOLIDAY_OVERRIDE_MAX_BYTES);
  assert.equal(validateHolidayOverrides(smallStored).ok, true);
  assert.equal(
    validateHolidayOverrides(smallStored, { maxBytes: HOLIDAY_OVERRIDE_STORE_MAX_BYTES }).ok,
    true,
  );

  const stored = storedOverrideText(bulkOverrideJson(12, 300));
  const storedBytes = Buffer.byteLength(stored, 'utf8');
  assert.ok(
    storedBytes > HOLIDAY_OVERRIDE_MAX_BYTES && storedBytes <= HOLIDAY_OVERRIDE_STORE_MAX_BYTES,
  );

  // 默认（source/旧门面）仍按 64KiB；3.0 注入后按 256KiB。两侧都可复现。
  assert.equal(validateHolidayOverrides(stored).ok, false);
  assert.equal(
    validateHolidayOverrides(stored, { maxBytes: HOLIDAY_OVERRIDE_STORE_MAX_BYTES }).ok,
    true,
  );
  const legacyAccess = createHolidayCalendarAccess({
    getSetting: () => stored,
    readHolidayCacheSnapshot: emptySnapshot,
  });
  assert.equal(legacyAccess.readHolidayOverrides().value, null);
  const storeAccess = createHolidayCalendarAccess({
    getSetting: () => stored,
    readHolidayCacheSnapshot: emptySnapshot,
    maxOverrideBytes: HOLIDAY_OVERRIDE_STORE_MAX_BYTES,
  });
  assert.notEqual(storeAccess.readHolidayOverrides().value, null);

  const context = await createB3aApp();
  t.after(() => closeB3a(context));
  const { app } = context;
  const { cookie } = await setupAdmin(app);
  const request = inject(app, cookie);

  const small = validOverrideJson();
  const padded = small + ' '.repeat(HOLIDAY_OVERRIDE_STORE_MAX_BYTES - Buffer.byteLength(small));
  assert.equal(Buffer.byteLength(padded, 'utf8'), HOLIDAY_OVERRIDE_STORE_MAX_BYTES);
  const atLimit = await request('PUT', '/api/v1/settings/ai-holidays', { json: padded });
  assert.equal(atLimit.statusCode, 200, atLimit.payload);
  const overLimit = await request('PUT', '/api/v1/settings/ai-holidays', {
    json: `${padded} `,
  });
  assert.equal(overLimit.statusCode, 413);
  assert.equal(JSON.parse(overLimit.payload).error.code, 'payload_too_large');
});

test('保存前按归一化文本校验：超过注入上限时拒绝且不落库', () => {
  const json = bulkOverrideJson(2, 30);
  const rawBytes = Buffer.byteLength(json, 'utf8');
  const stored = storedOverrideText(json);
  assert.ok(rawBytes <= 1024, `用例前提：输入 <=1KiB（实际 ${rawBytes}）`);
  assert.ok(Buffer.byteLength(stored, 'utf8') > 1024, '用例前提：归一化后 >1KiB');

  const values = new Map([['ai_holiday_overrides', '']]);
  const service = (
    createHolidayCalendarService as (
      deps: Parameters<typeof createHolidayCalendarService>[0] & { getSetting: unknown },
    ) => ReturnType<typeof createHolidayCalendarService>
  )({
    getSetting: (key: string, fallback?: unknown) => (values.has(key) ? values.get(key) : fallback),
    setSetting: (key: string, value: string) => values.set(key, value),
    maxOverrideBytes: 1024,
    calendarAccess: {
      buildHolidayCalendar: () => ({}) as HolidayCalendar,
      readHolidayOverrides: () => ({ value: null, raw: '', warnings: [] }),
    },
    describer: () => {
      // 本用例只走超限拒绝分支，不会调用 describer；桩保持不可调用以暴露误用。
      throw new Error('describer 不应被调用');
    },
    getHolidayCacheVersion: () => 0,
  });
  const result = service.saveHolidayOverrides(json);
  assert.equal(result.ok, false);
  assert.equal(result.tooLarge, true);
  assert.equal(values.get('ai_holiday_overrides'), '', '超限不得写入半截数据');
});

test('source 拉取上限：3.0 实例 64KiB 拒绝，旧默认 1MB 仍按内容处理', async (t) => {
  const context = await createB3aApp();
  t.after(() => closeB3a(context));
  const { db } = context;
  const store = {
    getSetting(key: string, fallback: unknown = null) {
      const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
      return row ? row.value : fallback;
    },
    setSetting(key: string, value: unknown) {
      db.prepare(
        `INSERT INTO settings (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      ).run(key, String(value));
    },
  };

  const originalLookup = dns.lookup;
  (
    dns as {
      lookup: (
        host: string,
        options: { all: true; verbatim: true },
      ) => Promise<Array<{ address: string; family: number }>>;
    }
  ).lookup = async () => [{ address: '93.184.216.34', family: 4 }];
  try {
    const oversized = 'x'.repeat(HOLIDAY_SOURCE_RESPONSE_MAX_BYTES + 1);
    const oversizedFetch = async () =>
      new Response(oversized, { status: 200, headers: { 'content-type': 'application/json' } });
    const modern = createHolidayFetchService({
      db,
      ...store,
      maxSourceBytes: HOLIDAY_SOURCE_RESPONSE_MAX_BYTES,
      fetchImpl: oversizedFetch,
    });
    const tooBig = await modern.refreshHolidayWindow({ years: [2026], trigger: 'auto' });
    const modernResults = tooBig.results;
    if (modernResults === undefined) throw new Error('refreshHolidayWindow 缺少 results');
    assert.equal(modernResults[0].status, 'error');
    assert.equal(modernResults[0].code, 'payload_too_large');

    const blank = ' '.repeat(HOLIDAY_SOURCE_RESPONSE_MAX_BYTES + 1);
    const blankFetch = async () =>
      new Response(blank, { status: 200, headers: { 'content-type': 'application/json' } });
    const legacy = createHolidayFetchService({ db, ...store, fetchImpl: blankFetch });
    const legacyResult = await legacy.refreshHolidayWindow({ years: [2027], trigger: 'auto' });
    const legacyResults = legacyResult.results;
    if (legacyResults === undefined) throw new Error('refreshHolidayWindow 缺少 results');
    assert.notEqual(legacyResults[0].code, 'payload_too_large');
    assert.equal(legacyResults[0].status, 'not_published');
  } finally {
    dns.lookup = originalLookup;
  }
});
