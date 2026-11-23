import assert from 'node:assert/strict';
import test from 'node:test';
import {
  db,
  holidays,
  insertCache,
  NOW,
  quietLogger,
  setSetting,
  world,
} from './helpers/s423-holiday-world.js';

const RAW_KEYS = [
  'year',
  'source',
  'sourceYears',
  'holidays',
  'workdays',
  'fetchedAt',
  'checkedAt',
  'etag',
  'lastModified',
  'entries',
  'payloadBytes',
  'papers',
  'status',
  'warnings',
];
const iso = (offsetMs) => new Date(NOW + offsetMs).toISOString();

function rawProjection(snapshot) {
  return [...snapshot.rawRows.entries()].map(([year, row]) => [year, { ...row }]);
}

test('C1 S01：固定时钟下 rawRows/rows/conflictYears 完整形状与 14 键顺序', () => {
  insertCache(2025, { fetchedAt: iso(-48 * 3600_000), checkedAt: iso(-3600_000) });
  insertCache(2026, { fetchedAt: iso(-24 * 3600_000), checkedAt: iso(-24 * 3600_000) });
  insertCache(2027, { fetchedAt: iso(-24 * 3600_000 - 1), checkedAt: iso(-24 * 3600_000 - 1) });
  insertCache(2028, {
    source: 'timor',
    sourceYears: ['2028', 2028.5, 2028, null, 'bad'],
    holidays: 'not-json',
    workdays: null,
    papers: [],
    warnings: ['s423-warning'],
    fetchedAt: 'invalid',
    checkedAt: 'invalid',
    status: 'conflict',
    entries: 0,
  });
  setSetting(holidays.HOLIDAY_LAST_MANUAL_SETTING, iso(-7200_000));
  const snapshot = holidays.readHolidayCacheSnapshot({ now: NOW });
  assert.deepEqual(Object.keys(snapshot), [
    'enabled',
    'refreshHours',
    'lastManualRefreshAt',
    'rows',
    'conflictYears',
    'rawRows',
  ]);
  assert.equal(snapshot.enabled, true);
  assert.equal(snapshot.refreshHours, 24);
  assert.equal(snapshot.lastManualRefreshAt, iso(-7200_000));
  assert.deepEqual([...snapshot.rawRows.keys()], [2025, 2026, 2027, 2028]);
  assert.deepEqual([...snapshot.rows.keys()], [2025, 2026, 2027]);
  assert.deepEqual([...snapshot.conflictYears], [2028]);
  for (const raw of snapshot.rawRows.values()) assert.deepEqual(Object.keys(raw), RAW_KEYS);
  for (const row of snapshot.rows.values())
    assert.deepEqual(Object.keys(row), [...RAW_KEYS, 'ageMs']);
  assert.equal(snapshot.rows.get(2025).status, 'fresh');
  assert.equal(snapshot.rows.get(2025).ageMs, 48 * 3600_000);
  assert.equal(snapshot.rows.get(2026).status, 'fresh', '24h 整仍为 fresh');
  assert.equal(snapshot.rows.get(2027).status, 'stale', '24h+1ms 为 stale');
  assert.equal(snapshot.rows.get(2028), undefined);
  const raw = snapshot.rawRows.get(2028);
  assert.deepEqual(raw.sourceYears, [2028, 2028, 0]);
  assert.deepEqual(raw.holidays, []);
  assert.deepEqual(raw.workdays, []);
  assert.deepEqual(raw.warnings, ['s423-warning']);
  assert.equal(raw.fetchedAt, 'invalid');
  assert.equal(world.fetchCalls.length, 0);
  assert.equal(world.dnsCalls.length, 0);
});

test('C1 S02：未来 fetched_at 的 ageMs 归零，非法时间 ageMs=null', () => {
  insertCache(2026, { fetchedAt: iso(60_000), checkedAt: iso(-60_000) });
  insertCache(2027, { fetchedAt: 'invalid', checkedAt: 'invalid' });
  const snapshot = holidays.readHolidayCacheSnapshot({ now: NOW });
  assert.equal(snapshot.rows.get(2026).status, 'fresh');
  assert.equal(snapshot.rows.get(2026).ageMs, 0);
  assert.equal(snapshot.rows.get(2027).ageMs, null);
  assert.equal(snapshot.rows.get(2027).status, 'stale');
});

test('C1 S03：禁用保留 rawRows/conflictYears 且 rows 为空，读取无写缓存', () => {
  insertCache(2026);
  insertCache(2027, { status: 'conflict' });
  setSetting(holidays.HOLIDAY_REMOTE_ENABLED_SETTING, '0');
  const before = db.prepare('SELECT * FROM holiday_cache ORDER BY year').all();
  const version = holidays.getHolidayCacheVersion();
  const snapshot = holidays.readHolidayCacheSnapshot({ now: NOW });
  assert.equal(snapshot.enabled, false);
  assert.equal(snapshot.rows.size, 0);
  assert.equal(snapshot.rawRows.size, 2);
  assert.deepEqual([...snapshot.conflictYears], [2027]);
  assert.deepEqual(Object.keys(snapshot.rawRows.get(2026)), RAW_KEYS);
  assert.deepEqual(db.prepare('SELECT * FROM holiday_cache ORDER BY year').all(), before);
  assert.equal(holidays.getHolidayCacheVersion(), version);
  assert.equal(world.fetchCalls.length, 0);
  assert.equal(world.dnsCalls.length, 0);
});

test('C1 S04：开关切换不清缓存，启用恢复求值 rows 且 rawRows 内容一致', () => {
  insertCache(2026);
  setSetting(holidays.HOLIDAY_REMOTE_ENABLED_SETTING, '0');
  const disabled = holidays.readHolidayCacheSnapshot({ now: NOW });
  setSetting(holidays.HOLIDAY_REMOTE_ENABLED_SETTING, '1');
  const enabled = holidays.readHolidayCacheSnapshot({ now: NOW });
  assert.deepEqual(rawProjection(enabled), rawProjection(disabled));
  assert.equal(disabled.rows.size, 0);
  assert.equal(enabled.rows.size, 1);
  assert.equal(enabled.rows.get(2026).status, 'stale');
});

test('C1 S05：自动调度关闭时 start/stop 幂等且无 timer、网络或 DNS', () => {
  holidays.startHolidayRefreshScheduler();
  holidays.startHolidayRefreshScheduler();
  holidays.stopHolidayRefreshScheduler();
  holidays.stopHolidayRefreshScheduler();
  assert.equal(world.fetchCalls.length, 0);
  assert.equal(world.dnsCalls.length, 0);
});

test('C1 S06：读取、默认窗口、状态列表与配置读取不启动刷新', async () => {
  const years = holidays.holidayWindowYears(NOW);
  for (const year of years) {
    insertCache(year, { fetchedAt: iso(-25 * 3600_000), checkedAt: iso(-25 * 3600_000) });
  }
  await holidays.__holidayFetchTest.autoRefreshTick(NOW, quietLogger);
  const afterAutomatic = world.fetchCalls.length;
  holidays.readHolidayCacheSnapshot({ now: NOW });
  holidays.readHolidayRemoteConfig();
  holidays.listHolidayFetchStates();
  holidays.holidayWindowYears(NOW);
  assert.equal(afterAutomatic, years.length * 3, '自动窗口只请求各年三址一次');
  assert.deepEqual(
    new Set(world.fetchCalls.map((call) => call.path)),
    new Set(
      years.flatMap((year) => [
        `/gh/NateScarlet/holiday-cn@master/${year}.json`,
        `/NateScarlet/holiday-cn/master/${year}.json`,
        `/api/holiday/year/${year}`,
      ]),
    ),
  );
  assert.equal(world.fetchCalls.length, afterAutomatic);
});
