import assert from 'node:assert/strict';
import test from 'node:test';
import fixture from './fixtures/s423-holiday-contract.json' with { type: 'json' };
import { projectHolidayContract } from './helpers/s423-holiday-contract.js';
import { dataDir, db, holidays, quietLogger, setDns, world } from './helpers/s423-holiday-world.js';

test('C1 AC01：BASE 19 常量、11 函数与测试钩子的值、键序、typeof 和 arity 全部冻结', () => {
  const actual = projectHolidayContract(holidays);
  assert.deepEqual(actual, fixture);
  assert.equal(actual.exportNames.length, 31);
  assert.equal(actual.constants.length, 19);
  assert.equal(actual.functions.length, 11);
  assert.equal(world.fetchCalls.length, 0);
  assert.equal(world.dnsCalls.length, 0);
  assert.ok(dataDir.includes('subdeck-s423-'));
});

test('C1 AC01：未声明 fetch/DNS fail closed，禁止未覆盖分支落到真实网络', async () => {
  await assert.rejects(fetch('https://s423-undeclared.example.test/path'), /fail-closed fetch/);
  setDns(holidays.HOLIDAY_PRIMARY_HOSTS[0], null);
  world.fetchCalls = [];
  world.dnsCalls = [];
  const result = await holidays.refreshHolidayWindow({
    years: [2026],
    trigger: 'auto',
    now: Date.now(),
    logger: quietLogger,
  });
  assert.equal(result.ok, false);
  assert.equal(result.results[0].code, 'connect');
  assert.equal(
    world.fetchCalls.filter((call) => call.host === holidays.HOLIDAY_PRIMARY_HOSTS[0]).length,
    0,
  );
  assert.ok(world.dnsCalls.includes(holidays.HOLIDAY_PRIMARY_HOSTS[0]));
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM holiday_cache').get().count, 0);
});
test('C1 AC01：公开常量保持既有键序，读取配置和缓存版本不触发外呼', () => {
  assert.deepEqual(Object.keys(holidays.readHolidayRemoteConfig()), [
    'enabled',
    'refreshHours',
    'lastManualRefreshAt',
  ]);
  const version = holidays.getHolidayCacheVersion();
  assert.equal(holidays.getHolidayCacheVersion(), version);
  assert.deepEqual(
    holidays.holidayWindowYears(Date.parse('2000-01-01T00:00:00+08:00')),
    [1999, 2000, 2001, 2002].filter((year) => year >= 2000),
  );
  assert.equal(world.fetchCalls.length, 0);
  assert.equal(world.dnsCalls.length, 0);
});
