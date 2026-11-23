import assert from 'node:assert/strict';
import test from 'node:test';
import {
  cacheRow,
  cnDocument,
  db,
  deferred,
  expectHttpError,
  gatedFetch,
  holidays,
  jsonResponse,
  NOW,
  offDay,
  quietLogger,
  setSetting,
  workDay,
  world,
} from './helpers/s423-holiday-world.js';

const refresh = (years, now = NOW, trigger = 'auto') =>
  holidays.refreshHolidayWindow({ years, trigger, now, logger: quietLogger });

function successForYear(url) {
  const match = /(\d{4})\.json$/.exec(url.pathname);
  if (!match) return new Response('s423', { status: 500 });
  const year = Number(match[1]);
  return jsonResponse(cnDocument(year, [offDay(`${year}-01-01`), workDay(`${year}-01-02`)]));
}

test('C1 R01：乱序重复合法年份去重排序；空或全非法年份 400 且零请求', async () => {
  world.fetchHandler = successForYear;
  const result = await refresh([2027, 2026, '2027', 2026.0, 1999, 2101, Number.NaN]);
  assert.deepEqual(result.years, [2026, 2027]);
  assert.deepEqual(
    result.results.map((row) => row.year),
    [2026, 2027],
  );
  assert.equal(world.fetchCalls.length, 2);
  world.fetchCalls = [];
  await expectHttpError(refresh([]), 400, 'invalid_holiday_year');
  await expectHttpError(refresh([1999, 'bad']), 400, 'invalid_holiday_year');
  assert.equal(world.fetchCalls.length, 0);
  assert.equal(cacheRow(2026) !== null, true);
});

for (const year of [1999, 2101, 2026.5, 'bad']) {
  test(`C1 R02：公共手动刷新拒绝非法年份 ${year}，不占 running 或写冷却`, async () => {
    await expectHttpError(
      holidays.refreshHolidayCalendar({ year, now: NOW }),
      400,
      'invalid_holiday_year',
    );
    assert.equal(world.fetchCalls.length, 0);
    assert.equal(holidays.readHolidayRemoteConfig().lastManualRefreshAt, '');
    world.fetchHandler = successForYear;
    assert.equal((await holidays.refreshHolidayCalendar({ year: 2026, now: NOW })).ok, true);
  });
}

test('C1 R03：自动重入返回 skipped，释放 deferred 后 finally 允许再次运行', async () => {
  const gate = deferred();
  world.fetchHandler = gatedFetch(gate, successForYear);
  const running = refresh([2026]);
  await new Promise((resolve) => setImmediate(resolve));
  const skipped = await refresh([2026]);
  assert.deepEqual(skipped, { skipped: true, results: [], years: [2026] });
  assert.equal(world.fetchCalls.length, 1);
  gate.resolve();
  assert.equal((await running).ok, true);
  world.fetchHandler = successForYear;
  assert.equal((await refresh([2026])).ok, true);
  assert.equal(world.fetchCalls.length, 2);
});

test('C1 R04：内存 reset 后仍读取持久化冷却，1 秒时 retryAfter=59', async () => {
  setSetting(holidays.HOLIDAY_LAST_MANUAL_SETTING, new Date(NOW).toISOString());
  holidays.__holidayFetchTest.resetState();
  await assert.rejects(
    holidays.refreshHolidayCalendar({ year: 2026, now: NOW + 1_000 }),
    (error) =>
      error.status === 429 &&
      error.extra.code === 'refresh_too_frequent' &&
      error.extra.retryAfterSeconds === 59,
  );
  assert.equal(world.fetchCalls.length, 0);
  assert.equal(holidays.readHolidayRemoteConfig().lastManualRefreshAt, new Date(NOW).toISOString());
});

test('C1 R05：缓存写去重排序，跨年贡献仅进入自己文件也成功的年份', async () => {
  world.fetchHandler = (url) => {
    const year = Number(/(\d{4})\.json$/.exec(url.pathname)?.[1]);
    if (year === 2026) {
      return jsonResponse(
        cnDocument(2026, [
          workDay('2026-01-03'),
          offDay('2026-01-02'),
          offDay('2026-01-02'),
          offDay('2027-02-01'),
          offDay('2025-02-01'),
        ]),
      );
    }
    return jsonResponse(cnDocument(year, [offDay(`${year}-01-01`)]));
  };
  const version = holidays.getHolidayCacheVersion();
  const result = await refresh([2026, 2027]);
  assert.equal(result.ok, true);
  const row2026 = cacheRow(2026);
  assert.deepEqual(JSON.parse(row2026.holidays_json), ['2026-01-02']);
  assert.deepEqual(JSON.parse(row2026.workdays_json), ['2026-01-03']);
  assert.deepEqual(JSON.parse(row2026.source_years), [2026]);
  assert.equal(row2026.entries, 3);
  const row2027 = cacheRow(2027);
  assert.deepEqual(JSON.parse(row2027.source_years), [2027]);
  assert.equal(row2027.entries, 1);
  assert.equal(cacheRow(2025), null);
  assert.equal(holidays.getHolidayCacheVersion(), version + 2);
});

test('C1 R06a：普通部分失败不写失败年且保留旧缓存，partial=false', async () => {
  const original = JSON.parse(JSON.stringify(cacheRow(2027) || {}));
  world.fetchHandler = (url) => {
    const year = Number(/(\d{4})\.json$/.exec(url.pathname)?.[1]);
    return year === 2026 ? successForYear(url) : new Response('s423', { status: 500 });
  };
  const result = await refresh([2026, 2027]);
  assert.equal(result.ok, false);
  assert.equal(result.partial, false);
  assert.deepEqual(result.incompleteYears, []);
  assert.equal(result.results[0].status, 'success');
  assert.equal(result.results[1].status, 'error');
  assert.equal(result.results[1].primaryError.httpStatus, 500);
  assert.equal(cacheRow(2026).status, 'ok');
  assert.equal(cacheRow(2027), null);
  assert.deepEqual(original, {});
});

test('C1 R06b：已有 stale 缓存的普通失败不被覆写，timeout 才 partial', async () => {
  const { insertCache, setNow, abortableFetch } = await import('./helpers/s423-holiday-world.js');
  insertCache(2027);
  const original = cacheRow(2027);
  world.fetchHandler = (url) =>
    url.pathname.includes('2026.json')
      ? successForYear(url)
      : new Response('s423', { status: 500 });
  const result = await refresh([2026, 2027]);
  assert.equal(result.partial, false);
  assert.equal(cacheRow(2027).holidays_json, original.holidays_json);
  setNow(NOW);
  world.fetchHandler = abortableFetch();
  const timedOut = await refresh([2028], NOW - holidays.HOLIDAY_REFRESH_TOTAL_MS + 20);
  assert.equal(timedOut.partial, true);
  assert.deepEqual(timedOut.incompleteYears, [2028]);
});

test('C1 R09：异常后 finally 复位 running，可重新手动刷新', async () => {
  db.exec(`CREATE TEMP TRIGGER s423_fail_cache BEFORE INSERT ON holiday_cache
    BEGIN SELECT RAISE(ABORT, 's423 synthetic failure'); END;`);
  world.fetchHandler = successForYear;
  try {
    await assert.rejects(refresh([2026]), /s423 synthetic failure/);
  } finally {
    db.exec('DROP TRIGGER IF EXISTS s423_fail_cache');
  }
  const result = await refresh([2026]);
  assert.equal(result.ok, true);
});

test('C1 跨年冲突仍整年 conflict 且保留 BASE sourceYears/warnings', async () => {
  world.fetchHandler = (url) => {
    const year = Number(/(\d{4})\.json$/.exec(url.pathname)?.[1]);
    return jsonResponse(
      cnDocument(
        year,
        year === 2026
          ? [offDay('2026-01-01'), offDay('2027-01-01')]
          : [workDay('2027-01-01'), offDay('2027-02-06')],
      ),
    );
  };
  const version = holidays.getHolidayCacheVersion();
  const result = await refresh([2026, 2027]);
  assert.deepEqual(result.conflictYears, [2027]);
  const row = cacheRow(2027);
  assert.equal(row.status, 'conflict');
  assert.deepEqual(JSON.parse(row.source_years), [2026, 2027]);
  assert.deepEqual(JSON.parse(row.warnings_json), [
    '跨年文件对同一天给出相反的放假/补班结论，已回退内置表',
  ]);
  assert.equal(holidays.getHolidayCacheVersion(), version + 2);
});
