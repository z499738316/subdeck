import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import {
  checks,
  resetWorld,
  response,
  restoreWorld,
  subscription,
  waitRun,
  world,
} from './helpers/s421-subscription-world.js';

const require = createRequire(import.meta.url);
const fixture = require('./fixtures/s421-subscription-contract.json');
test.after(restoreWorld);
test.beforeEach(resetWorld);

test('AC01 公共导出顺序、20 项 typeof/arity、__test 和值快照不可漂移', () => {
  assert.deepEqual(Object.keys(checks), fixture.exportOrder);
  assert.equal(Object.keys(checks).length, fixture.exportOrder.length);
  const signatures = Object.fromEntries(
    Object.entries(checks).map(([name, value]) => [
      name,
      {
        typeof: typeof value,
        ...(typeof value === 'function' ? { length: value.length } : {}),
        ...(name === 'DEFAULT_SUBSCRIPTION_UA' ? { value } : {}),
        ...(name === 'PROBE_ERROR_CODES' ? { size: value.size } : {}),
      },
    ]),
  );
  assert.deepEqual(signatures, fixture.signatures);
  assert.deepEqual(Object.keys(checks.__test), fixture.testKeys);
  assert.deepEqual(checks.__test.CONCURRENCY, fixture.testValues.CONCURRENCY);
  assert.deepEqual(checks.__test.MANUAL_COOLDOWN_MS, fixture.testValues.MANUAL_COOLDOWN_MS);
  assert.deepEqual(checks.__test.RUN_ALL_BUDGET_MS, fixture.testValues.RUN_ALL_BUDGET_MS);
  assert.deepEqual(checks.__test.HISTORY_LIMIT, fixture.testValues.HISTORY_LIMIT);
  assert.deepEqual(checks.__test.HISTORY_DAYS, fixture.testValues.HISTORY_DAYS);
  assert.deepEqual(checks.__test.CHECK_INTERVAL_HOURS, fixture.testValues.CHECK_INTERVAL_HOURS);
  for (const key of ['signatureOf', 'flowPercent', 'usedBytes', 'expireInfo']) {
    assert.equal(typeof checks.__test[key], fixture.testValues[key].typeof);
    assert.equal(checks.__test[key].length, fixture.testValues[key].length);
  }
  assert.ok(
    fs.statSync(new URL('./fixtures/s421-subscription-contract.json', import.meta.url)).isFile(),
  );
});

test('AC01 纯函数、错误与体检限制快照', () => {
  assert.deepEqual(checks.parseSubscriptionUserInfo(''), fixture.parseEmpty);
  assert.deepEqual(
    checks.classifyProbeError(Object.assign(new Error('s421'), { code: 'ECONNREFUSED' })),
    fixture.classify,
  );
  assert.deepEqual(checks.evaluateThreshold(null), fixture.threshold);
  assert.deepEqual(checks.runAllLimitState(0), fixture.runAllLimit);
  assert.deepEqual(Object.keys(checks.evaluateThreshold(null)), Object.keys(fixture.threshold));
  assert.deepEqual(Object.keys(checks.runAllLimitState(0)), Object.keys(fixture.runAllLimit));
});

test('AC01 probe 失败/成功键序固定', async () => {
  assert.deepEqual(await checks.probeSubscriptionUrl(''), fixture.probeFailure);
  world.probeHandler = async () => response();
  const result = await checks.probeSubscriptionUrl('http://8.8.8.8/s421');
  assert.deepEqual(Object.keys(result), fixture.keys.probeOk);
  assert.equal(result.status, 'ok');
});

test('AC01 单条/概览/详情/批次公开键序固定', async () => {
  const target = subscription();
  world.subscriptions = [target];
  const single = await checks.runSubscriptionCheck(target.name, { trigger: 'auto' });
  assert.deepEqual(Object.keys(single), fixture.keys.single);
  assert.deepEqual(Object.keys(single.check), fixture.keys.check);
  const overview = await checks.getSubscriptionCheckOverview();
  assert.deepEqual(Object.keys(overview), fixture.keys.overview);
  assert.deepEqual(Object.keys(overview.summary), fixture.keys.summary);
  assert.deepEqual(Object.keys(overview.settings), fixture.keys.overviewSettings);
  assert.deepEqual(Object.keys(overview.auto), fixture.keys.auto);
  assert.deepEqual(Object.keys(overview.items[0]), fixture.keys.item);
  assert.deepEqual(Object.keys(overview.items[0].traffic), fixture.keys.traffic);
  assert.deepEqual(Object.keys(overview.items[0].expire), fixture.keys.expire);
  assert.deepEqual(Object.keys(overview.items[0].ttfb), fixture.keys.ttfb);
  assert.deepEqual(Object.keys(overview.items[0].rateLimit), fixture.keys.rateLimit);
  const detail = await checks.getSubscriptionCheckDetail(target.name);
  assert.deepEqual(Object.keys(detail), fixture.keys.detail);
  assert.deepEqual(Object.keys(detail.settings), fixture.keys.detailSettings);
  const run = await checks.startRunAll();
  assert.deepEqual(Object.keys(run), fixture.keys.run);
  assert.deepEqual(Object.keys(run.items[0]), fixture.keys.runItem);
  const finished = await waitRun(run.runId);
  assert.equal(finished.ok, 1);
});
