import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-holiday-fetch-test-'));
process.env.DATA_DIR = dataDir;
process.env.SUB_DECK_HOLIDAY_SCHEDULER = '0';

const { db, getSetting, setSetting } = await import('../src/db.js');
const {
  HOLIDAY_PRIMARY_HOSTS,
  HOLIDAY_REMOTE_ENABLED_SETTING,
  HOLIDAY_REFRESH_HOURS_SETTING,
  __holidayFetchTest,
  clearHolidayRemoteCache,
  listHolidayFetchStates,
  readHolidayCacheSnapshot,
  readHolidayRemoteConfig,
  refreshHolidayCalendar,
  refreshHolidayWindow,
  saveHolidayRemoteConfig,
} = await import('../src/holiday-fetch.js');
const {
  HOLIDAY_OVERRIDES_SETTING,
  resolveHolidayDay,
} = await import('../src/shared/ai/holidays/index.js');
const {
  describeHolidayCalendar,
  invalidateHolidayCalendarCache,
  loadHolidayCalendar,
  saveHolidayOverrides,
} = await import('../src/infra/holidays.js');

const originalFetch = globalThis.fetch;
const originalLookup = dns.lookup;
let fetchCalls = [];
let fetchHandler = null;

globalThis.fetch = async (input, options = {}) => {
  const url = String(input);
  fetchCalls.push({ url, options });
  if (!fetchHandler) throw new Error(`unexpected fetch: ${url}`);
  return fetchHandler(new URL(url), options);
};
dns.lookup = async () => [{ address: '93.184.216.34', family: 4 }];

test.after(() => {
  globalThis.fetch = originalFetch;
  dns.lookup = originalLookup;
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test.beforeEach(() => {
  fetchCalls = [];
  fetchHandler = null;
  clearHolidayRemoteCache();
  setSetting(HOLIDAY_REMOTE_ENABLED_SETTING, '1');
  setSetting(HOLIDAY_REFRESH_HOURS_SETTING, '24');
  setSetting(HOLIDAY_OVERRIDES_SETTING, '');
  invalidateHolidayCalendarCache();
  __holidayFetchTest.resetState();
});

function jsonResponse(value, { status = 200, headers = {} } = {}) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function holidayCnDoc(year, days) {
  return { year, days };
}

function timorDoc(entries) {
  return { code: 0, holiday: entries };
}

function offDay(date, name = '节假日') {
  return { date, isOffDay: true, name };
}

function workDay(date, name = '补班') {
  return { date, isOffDay: false, name };
}

function primaryPath(year) {
  return `/gh/NateScarlet/holiday-cn@master/${year}.json`;
}

function cacheCount() {
  return Number(db.prepare('SELECT COUNT(*) AS count FROM holiday_cache').get().count) || 0;
}

function rawCache(year) {
  return db.prepare('SELECT * FROM holiday_cache WHERE year = ?').get(year) || null;
}

function dayOf(year, month, day) {
  return {
    year,
    month,
    day,
    weekday: new Date(Date.UTC(year, month - 1, day)).getUTCDay(),
    dateText: `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
  };
}

/* ------------------------------------------------------------------ */
/* 成功抓取、缓存与求值                                                */
/* ------------------------------------------------------------------ */

test('主源成功：只请求 jsDelivr，写 ok 缓存，求值不产生任何外部请求', async () => {
  fetchHandler = (url) => {
    assert.equal(url.hostname, 'cdn.jsdelivr.net');
    assert.equal(url.pathname, primaryPath(2026));
    return jsonResponse(
      holidayCnDoc(2026, [
        offDay('2026-01-01', '元旦'),
        offDay('2026-06-01', '远程独有假日'),
        workDay('2026-06-02'),
      ])
    );
  };

  const now = Date.now();
  const result = await refreshHolidayCalendar({ year: 2026, now });
  assert.equal(result.ok, true);
  assert.equal(result.results.length, 1);
  assert.equal(result.results[0].status, 'success');
  assert.equal(result.results[0].source, 'holiday-cn');
  assert.equal(fetchCalls.length, 1, '主源成功不应请求备用源');
  assert.equal(fetchCalls[0].options.method, 'GET');
  assert.equal(fetchCalls[0].options.headers['user-agent'], 'Sub-Deck-HolidayFetcher/1.0');
  assert.equal(fetchCalls[0].options.headers.accept, 'application/json');
  assert.equal(fetchCalls[0].options.headers.cookie, undefined);
  assert.equal(fetchCalls[0].options.headers.authorization, undefined);

  const row = rawCache(2026);
  assert.ok(row);
  assert.equal(row.source, 'holiday-cn');
  assert.equal(row.status, 'ok');
  assert.equal(row.entries, 3);

  const snapshot = readHolidayCacheSnapshot({ now });
  assert.equal(snapshot.rows.get(2026).status, 'fresh');
  const calendar = loadHolidayCalendar();
  const resolved = resolveHolidayDay(calendar, dayOf(2026, 6, 1));
  assert.equal(resolved.holiday, true);
  assert.equal(resolved.missingYear, null);

  const before = fetchCalls.length;
  describeHolidayCalendar({ now });
  loadHolidayCalendar();
  assert.equal(fetchCalls.length, before, '求值/管理端描述不得发起外部请求');
});

test('主源失败立即尝试 timor 备用源并写 timor 缓存', async () => {
  fetchHandler = (url) => {
    if (HOLIDAY_PRIMARY_HOSTS.includes(url.hostname)) {
      return new Response('primary down', { status: 500 });
    }
    assert.equal(url.hostname, 'timor.tech');
    assert.equal(url.pathname, '/api/holiday/year/2026');
    return jsonResponse(
      timorDoc({
        '01-01': { holiday: true, name: '元旦', date: '2026-01-01' },
        '06-01': { holiday: true, name: '远程独有假日', date: '2026-06-01' },
      })
    );
  };

  const result = await refreshHolidayCalendar({ year: 2026, now: Date.now() });
  assert.equal(result.ok, true);
  assert.equal(result.results[0].source, 'timor');
  assert.equal(fetchCalls.length, 3, '两个主源地址失败后请求一次备用源');
  assert.equal(rawCache(2026).source, 'timor');
  assert.equal(rawCache(2026).status, 'ok');
});

test('304 只更新 checked_at：保留数据、延长新鲜期、不再请求备用源', async () => {
  fetchHandler = () =>
    jsonResponse(
      holidayCnDoc(2026, [offDay('2026-01-01', '元旦'), workDay('2026-02-20')]),
      { headers: { etag: '"v1"', 'last-modified': 'Mon, 05 Jan 2026 00:00:00 GMT' } }
    );
  await refreshHolidayCalendar({ year: 2026, now: Date.now() });
  const old = new Date(Date.now() - 26 * 3600_000).toISOString();
  db.prepare('UPDATE holiday_cache SET fetched_at = ?, checked_at = ? WHERE year = 2026').run(
    old,
    old
  );
  await new Promise((resolve) => setTimeout(resolve, 5));
  const before = rawCache(2026);

  fetchHandler = (url) => {
    assert.equal(url.pathname, primaryPath(2026));
    assert.equal(fetchCalls.at(-1).options.headers['if-none-match'], '"v1"');
    assert.equal(
      fetchCalls.at(-1).options.headers['if-modified-since'],
      'Mon, 05 Jan 2026 00:00:00 GMT'
    );
    return new Response(null, { status: 304, headers: { etag: '"v1"' } });
  };
  const result = await refreshHolidayWindow({
    years: [2026],
    trigger: 'auto',
    now: Date.now(),
  });
  assert.equal(result.ok, true);
  assert.equal(fetchCalls.filter((call) => call.url.includes('timor.tech')).length, 0);

  const after = rawCache(2026);
  assert.equal(after.holidays_json, before.holidays_json);
  assert.equal(after.workdays_json, before.workdays_json);
  assert.equal(after.status, 'ok');
  assert.notEqual(after.checked_at, before.checked_at);
  assert.equal(readHolidayCacheSnapshot().rows.get(2026).status, 'fresh');
});

/* ------------------------------------------------------------------ */
/* 严格校验与回退                                                      */
/* ------------------------------------------------------------------ */

test('非法响应整份拒绝且不写缓存；最终回退内置', async () => {
  const cases = [
    {
      name: '截断 JSON',
      body: '{"year":2026,"days":[',
    },
    {
      name: 'days 为空',
      body: JSON.stringify(holidayCnDoc(2026, [])),
    },
    {
      name: 'isOffDay 为字符串',
      body: JSON.stringify(
        holidayCnDoc(2026, [{ date: '2026-01-01', isOffDay: 'true', name: '元旦' }])
      ),
    },
    {
      name: '非法日期',
      body: JSON.stringify(holidayCnDoc(2026, [offDay('2026-02-30')])),
    },
    {
      name: '年份不符',
      body: JSON.stringify(holidayCnDoc(2027, [offDay('2026-01-01')])),
    },
  ];

  for (const item of cases) {
    clearHolidayRemoteCache();
    __holidayFetchTest.resetState();
    fetchHandler = (url) => {
      if (HOLIDAY_PRIMARY_HOSTS.includes(url.hostname)) {
        return new Response(item.body, {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('not found', { status: 404 });
    };
    const result = await refreshHolidayCalendar({ year: 2026, now: Date.now() });
    assert.equal(result.ok, false, `${item.name} 应失败`);
    assert.equal(cacheCount(), 0, `${item.name} 不得写缓存`);
    const calendar = loadHolidayCalendar();
    assert.equal(calendar.sources.get(2026), 'builtin', `${item.name} 应回退内置`);
  }
});

test('timor holiday 为字符串、空对象、超限响应均拒绝', async () => {
  const bodies = [
    JSON.stringify({ code: 0, holiday: { '01-01': { holiday: 'true' } } }),
    JSON.stringify({ code: 0, holiday: {} }),
  ];
  for (const body of bodies) {
    clearHolidayRemoteCache();
    __holidayFetchTest.resetState();
    fetchHandler = (url) =>
      HOLIDAY_PRIMARY_HOSTS.includes(url.hostname)
        ? new Response('primary down', { status: 500 })
        : new Response(body, { status: 200, headers: { 'content-type': 'application/json' } });
    const result = await refreshHolidayCalendar({ year: 2026, now: Date.now() });
    assert.notEqual(result.results[0].status, 'success');
    assert.equal(cacheCount(), 0);
  }

  clearHolidayRemoteCache();
  __holidayFetchTest.resetState();
  fetchHandler = () =>
    new Response('{}', {
      status: 200,
      headers: { 'content-type': 'application/json', 'content-length': String(2 * 1024 * 1024) },
    });
  const result = await refreshHolidayCalendar({ year: 2026, now: Date.now() });
  assert.equal(result.ok, false);
  assert.equal(cacheCount(), 0);
});

test('主备均失败且已有 26h 缓存：保留缓存并标记 stale，求值继续可用', async () => {
  fetchHandler = () =>
    jsonResponse(holidayCnDoc(2026, [offDay('2026-06-01', '远程独有假日')]));
  await refreshHolidayCalendar({ year: 2026, now: Date.now() });
  const old = new Date(Date.now() - 26 * 3600_000).toISOString();
  db.prepare('UPDATE holiday_cache SET fetched_at = ?, checked_at = ? WHERE year = 2026').run(
    old,
    old
  );

  fetchHandler = () => {
    throw new TypeError('network down');
  };
  const result = await refreshHolidayWindow({
    years: [2026],
    trigger: 'auto',
    now: Date.now(),
  });
  assert.equal(result.ok, false);
  assert.equal(rawCache(2026).holidays_json.includes('2026-06-01'), true);

  const snapshot = readHolidayCacheSnapshot();
  assert.equal(snapshot.rows.get(2026).status, 'stale');
  const calendar = loadHolidayCalendar();
  assert.equal(calendar.sources.get(2026), 'remote');
  assert.equal(resolveHolidayDay(calendar, dayOf(2026, 6, 1)).holiday, true);
  const description = describeHolidayCalendar();
  const yearRow = description.remote.years.find((row) => row.year === 2026);
  assert.equal(yearRow.status, 'stale');
  assert.equal(yearRow.remoteStatus, 'stale');
});

test('手动覆盖优先于远程；非法覆盖被忽略并继续使用远程', async () => {
  fetchHandler = () =>
    jsonResponse(holidayCnDoc(2026, [offDay('2026-06-01', '远程独有假日')]));
  await refreshHolidayCalendar({ year: 2026, now: Date.now() });

  const saved = saveHolidayOverrides(
    JSON.stringify({
      version: 'test-1',
      source: 'manual',
      years: { 2026: { holidays: ['2026-06-02'], workdays: ['2026-06-01'] } },
    })
  );
  assert.equal(saved.ok, true);
  let calendar = loadHolidayCalendar();
  assert.equal(calendar.sources.get(2026), 'manual');
  assert.equal(resolveHolidayDay(calendar, dayOf(2026, 6, 1)).holiday, false);
  assert.equal(resolveHolidayDay(calendar, dayOf(2026, 6, 1)).workday, true);
  assert.equal(resolveHolidayDay(calendar, dayOf(2026, 6, 2)).holiday, true);

  setSetting(HOLIDAY_OVERRIDES_SETTING, '{"version":1,"years":"broken"}');
  invalidateHolidayCalendarCache();
  calendar = loadHolidayCalendar();
  assert.equal(calendar.sources.get(2026), 'remote');
  assert.equal(resolveHolidayDay(calendar, dayOf(2026, 6, 1)).holiday, true);
  assert.ok(calendar.warnings.some((text) => text.includes('覆盖数据无效')));
});

/* ------------------------------------------------------------------ */
/* 安全、重定向与冲突                                                  */
/* ------------------------------------------------------------------ */

test('跨域重定向中止且不访问目标 host；解析到内网时不发起任何请求', async () => {
  fetchHandler = (url) => {
    if (url.hostname === 'evil.example') {
      throw new Error('evil.example 不应被访问');
    }
    if (HOLIDAY_PRIMARY_HOSTS.includes(url.hostname)) {
      return new Response(null, {
        status: 302,
        headers: { location: 'https://evil.example/2026.json' },
      });
    }
    return new Response('not found', { status: 404 });
  };
  const redirectResult = await refreshHolidayCalendar({ year: 2026, now: Date.now() });
  assert.equal(redirectResult.ok, false);
  assert.equal(redirectResult.results[0].primaryError.code, 'blocked_redirect');
  assert.equal(fetchCalls.some((call) => call.url.includes('evil.example')), false);
  assert.equal(cacheCount(), 0);

  clearHolidayRemoteCache();
  __holidayFetchTest.resetState();
  fetchCalls = [];
  dns.lookup = async () => [{ address: '10.0.0.1', family: 4 }];
  fetchHandler = () => {
    throw new Error('内网解析不应发起 fetch');
  };
  const privateResult = await refreshHolidayCalendar({ year: 2026, now: Date.now() });
  dns.lookup = async () => [{ address: '93.184.216.34', family: 4 }];
  assert.equal(privateResult.ok, false);
  assert.equal(privateResult.results[0].primaryError.code, 'blocked_private');
  assert.equal(fetchCalls.length, 0);
});

test('跨年文件同一天结论冲突：不参与求值、标记 conflict、回退内置', async () => {
  fetchHandler = (url) => {
    if (url.pathname === primaryPath(2026)) {
      return jsonResponse(
        holidayCnDoc(2026, [offDay('2026-01-01', '元旦'), offDay('2027-01-01', '元旦')])
      );
    }
    if (url.pathname === primaryPath(2027)) {
      return jsonResponse(
        holidayCnDoc(2027, [workDay('2027-01-01', '补班'), offDay('2027-02-06', '春节')])
      );
    }
    return new Response('not found', { status: 404 });
  };
  const result = await refreshHolidayWindow({ years: [2026, 2027], trigger: 'auto', now: Date.now() });
  assert.equal(result.ok, false);
  assert.deepEqual(result.conflictYears, [2027]);
  const row2027 = rawCache(2027);
  assert.equal(row2027.status, 'conflict');
  const snapshot = readHolidayCacheSnapshot();
  assert.equal(snapshot.conflictYears.has(2027), true);
  assert.equal(snapshot.rows.has(2027), false);
  const calendar = loadHolidayCalendar();
  assert.equal(calendar.sources.get(2027), 'builtin');
  const description = describeHolidayCalendar();
  assert.equal(description.remote.years.find((row) => row.year === 2027).status, 'conflict');
});

/* ------------------------------------------------------------------ */
/* 手动刷新限频、并发、关闭与清除                                      */
/* ------------------------------------------------------------------ */

test('手动刷新 60 秒限频 429、并发 409、关闭总开关 409 且无请求', async () => {
  fetchHandler = () => jsonResponse(holidayCnDoc(2026, [offDay('2026-01-01')]));
  const base = Date.now();
  await refreshHolidayCalendar({ year: 2026, now: base });
  await assert.rejects(
    refreshHolidayCalendar({ year: 2026, now: base + 1_000 }),
    (err) => err.status === 429 && err.extra.code === 'refresh_too_frequent'
  );

  clearHolidayRemoteCache();
  __holidayFetchTest.resetState();
  fetchCalls = [];
  let release;
  const blocker = new Promise((resolve) => {
    release = resolve;
  });
  fetchHandler = async () => {
    await blocker;
    return jsonResponse(holidayCnDoc(2026, [offDay('2026-01-01')]));
  };
  const running = refreshHolidayCalendar({ year: 2026, now: base });
  await assert.rejects(
    refreshHolidayCalendar({ year: 2026, now: base }),
    (err) => err.status === 409 && err.extra.code === 'refresh_in_progress'
  );
  release();
  await running;

  saveHolidayRemoteConfig({ enabled: false, refreshHours: 24 });
  const before = fetchCalls.length;
  await assert.rejects(
    refreshHolidayCalendar({ year: 2026, now: Date.now() }),
    (err) => err.status === 409 && err.extra.code === 'remote_disabled'
  );
  assert.equal(fetchCalls.length, before);
  assert.equal(readHolidayRemoteConfig().enabled, false);
});

test('总时限用尽时返回已完成年份与未完成标记', async () => {
  const result = await refreshHolidayWindow({
    years: [2026, 2027],
    trigger: 'auto',
    now: Date.now() - 31_000,
  });
  assert.equal(result.ok, false);
  assert.equal(result.partial, true);
  assert.deepEqual(result.incompleteYears, [2026, 2027]);
  assert.equal(fetchCalls.length, 0, '截止时间已过时不得再发起请求');
});

test('关闭总开关后缓存保留但不参与求值；清除缓存不删手动覆盖', async () => {
  fetchHandler = () =>
    jsonResponse(holidayCnDoc(2026, [offDay('2026-06-01', '远程独有假日')]));
  await refreshHolidayCalendar({ year: 2026, now: Date.now() });
  saveHolidayOverrides(
    JSON.stringify({
      version: 'keep',
      source: 'manual',
      years: { 2026: { holidays: ['2026-06-02'], workdays: [] } },
    })
  );
  saveHolidayRemoteConfig({ enabled: false });
  invalidateHolidayCalendarCache();

  let calendar = loadHolidayCalendar();
  assert.equal(calendar.sources.get(2026), 'manual');
  const reset = saveHolidayOverrides('');
  assert.equal(reset.ok, true);
  calendar = loadHolidayCalendar();
  assert.equal(calendar.sources.get(2026), 'builtin');
  assert.equal(resolveHolidayDay(calendar, dayOf(2026, 6, 1)).holiday, false);
  assert.equal(cacheCount(), 1, '关闭总开关不得删除缓存');

  const cleared = clearHolidayRemoteCache();
  assert.equal(cleared.clearedYears, 1);
  assert.equal(cacheCount(), 0);
  assert.equal(getSetting(HOLIDAY_OVERRIDES_SETTING), '', '清除缓存不改变手动覆盖');
  assert.equal(listHolidayFetchStates().length, 0);
});

test('未发布 404 记录 not_published 且 24 小时内不自动重试', async () => {
  fetchHandler = () => new Response('not found', { status: 404 });
  const base = Date.now();
  const result = await refreshHolidayCalendar({ now: base });
  assert.equal(result.ok, true);
  assert.ok(result.results.every((row) => row.status === 'not_published'));
  assert.equal(cacheCount(), 0);
  const states = listHolidayFetchStates();
  assert.ok(states.length >= 4);
  assert.ok(states.every((row) => row.lastErrorCode === 'not_published'));
  assert.ok(states.every((row) => Date.parse(row.nextRetryAt) > base + 23 * 3600_000));

  const attempts = fetchCalls.length;
  await __holidayFetchTest.autoRefreshTick(base + 3600_000);
  assert.equal(fetchCalls.length, attempts, 'not_published 在新鲜期内不应重试');
});

test('来源配置校验：enabled 布尔、refreshHours 6–168', () => {
  assert.throws(
    () => saveHolidayRemoteConfig({ enabled: 'true' }),
    (err) => err.status === 400 && err.extra.field === 'enabled'
  );
  assert.throws(
    () => saveHolidayRemoteConfig({ refreshHours: 5 }),
    (err) => err.status === 400 && err.extra.field === 'refreshHours'
  );
  assert.throws(
    () => saveHolidayRemoteConfig({ refreshHours: 169 }),
    (err) => err.status === 400 && err.extra.field === 'refreshHours'
  );
  assert.equal(readHolidayRemoteConfig().refreshHours, 24);
});

test('S3-6a 刷新结果与自动刷新失败走注入 logger：info/warn 级、module=holiday，只带 host 不带 URL', async () => {
  const { createLogger } = await import('../src/infra/logger.js');
  const lines = [];
  const logger = createLogger({ sink: (line) => lines.push(line) }).child({ module: 'holiday' });
  const records = () => lines.map((line) => JSON.parse(line));
  fetchHandler = () => jsonResponse(holidayCnDoc(2026, [offDay('2026-01-01', '元旦')]));
  const result = await refreshHolidayWindow({ years: [2026], trigger: 'auto', now: Date.now(), logger });
  assert.equal(result.ok, true);
  const info = records().find((record) => record.message === '节假日刷新结果');
  assert.equal(info.level, 'info');
  assert.equal(info.module, 'holiday');
  assert.equal(info.context.year, 2026);
  assert.equal(info.context.status, 'ok');
  assert.equal(info.context.http, 200);
  assert.equal(info.context.entries, 1);
  assert.ok(HOLIDAY_PRIMARY_HOSTS.includes(info.context.host));
  assert.equal(lines.join('\n').includes('holiday-cn@master'), false, '不记完整 URL 路径');

  lines.length = 0;
  clearHolidayRemoteCache();
  const raise = 'blocked https://evil.example/p/tok-path-s36a?token=tok-query-s36a';
  db.exec(`CREATE TEMP TRIGGER s36a_block_cache BEFORE INSERT ON holiday_cache
    BEGIN SELECT RAISE(ABORT, '${raise}'); END;`);
  try {
    await assert.doesNotReject(() => __holidayFetchTest.autoRefreshTick(Date.now(), logger));
  } finally {
    db.exec('DROP TRIGGER IF EXISTS s36a_block_cache;');
  }
  const warn = records().find((record) => record.message === '节假日自动刷新失败');
  assert.equal(warn.level, 'warn');
  assert.equal(warn.module, 'holiday');
  assert.ok(Array.isArray(warn.context.years) && warn.context.years.length > 0);
  assert.equal(warn.context.error, 'ERR_SQLITE_ERROR', '错误码优先，不落原始 message');
  for (const leaked of ['tok-path-s36a', 'tok-query-s36a', 'evil.example/p']) {
    assert.equal(lines.join('\n').includes(leaked), false, leaked);
  }
});
