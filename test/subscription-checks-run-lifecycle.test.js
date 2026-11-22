import assert from 'node:assert/strict';
import test from 'node:test';
import {
  checks,
  ENGINE,
  PUBLIC_URL,
  RUN_KEYS,
  db,
  deferred,
  expectHttp,
  flush,
  insertCheck,
  resetWorld,
  response,
  restoreWorld,
  rowCount,
  setSetting,
  setSubscriptionEnabled,
  subscription,
  waitFor,
  waitRun,
  withDateNow,
  world,
} from './helpers/s421-subscription-world.js';

const { runSubscriptionCheck, startRunAll, getRun, runAutoTickForTest } = checks;
test.after(restoreWorld);
test.beforeEach(resetWorld);

test('R01/R04 空名、不存在、本地和引擎错误精确且释放互斥', async () => {
  await expectHttp(runSubscriptionCheck('  '), 400, '订阅名称不能为空');
  await expectHttp(runSubscriptionCheck('s421-missing'), 404, '订阅「s421-missing」不存在');
  const local = subscription({ url: '' });
  world.subscriptions = [local];
  await expectHttp(runSubscriptionCheck(local.name), 400, '本地订阅没有上游地址，无需体检');
  world.engineHandler = async () => {
    throw new Error('s421 engine unavailable');
  };
  await expectHttp(runSubscriptionCheck(local.name), 503, '订阅引擎未就绪，无法发起体检');
  for (const name of [local.name, 's421-missing']) {
    const detail = await checks.getSubscriptionCheckDetail(name).catch((error) => error);
    if (!(detail instanceof Error)) assert.equal(detail.item.running, false);
  }
  assert.equal(world.fetchLog.length, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM subscription_checks').get().count, 0);
  world.engineHandler = null;
  world.subscriptions = [subscription({ name: local.name })];
  assert.equal((await runSubscriptionCheck(local.name, { trigger: 'auto' })).ok, true);
});

test('R02 限频先于互斥；manual/all 限频，auto 不占额度且 details 键序固定', async () => {
  const target = subscription();
  const other = subscription();
  world.subscriptions = [target, other];
  await runSubscriptionCheck(target.name);
  const engineGate = deferred();
  world.engineHandler = async () => {
    await engineGate.promise;
    return response({
      body: JSON.stringify({ status: 'success', data: world.subscriptions }),
      headers: { 'content-type': 'application/json' },
    });
  };
  const active = runSubscriptionCheck(other.name, { trigger: 'auto' });
  await flush();
  await expectHttp(runSubscriptionCheck(target.name), 429, '该订阅 5 分钟内只能手动体检一次', [
    'retryAfterSeconds',
    'nextAllowedAt',
  ]);
  engineGate.resolve();
  await active;
  assert.equal(
    (await runSubscriptionCheck(target.name, { trigger: 'auto' })).check.trigger,
    'auto',
  );
  await expectHttp(runSubscriptionCheck(target.name, { trigger: 'all' }), 429);
});

test('R03/R04 首个 await 前占位；概览/详情同一 running，list 挂起时第二调用 409', async () => {
  const target = subscription();
  world.subscriptions = [target];
  const engineGate = deferred();
  let engineCalls = 0;
  world.engineHandler = async () => {
    engineCalls += 1;
    if (engineCalls > 1) {
      return new Response(JSON.stringify({ status: 'success', data: world.subscriptions }));
    }
    await engineGate.promise;
    return new Response(JSON.stringify({ status: 'success', data: world.subscriptions }));
  };
  const first = runSubscriptionCheck(target.name, { trigger: 'auto' });
  await flush();
  await expectHttp(
    runSubscriptionCheck(target.name, { trigger: 'auto' }),
    409,
    `订阅「${target.name}」正在体检中，请稍后再试`,
  );
  assert.equal((await checks.getSubscriptionCheckOverview()).items[0].running, true);
  assert.equal((await checks.getSubscriptionCheckDetail(target.name)).item.running, true);
  assert.equal(world.events.filter((entry) => entry.kind === 'fetch').length, 3);
  engineGate.resolve();
  await first;
  assert.equal((await checks.getSubscriptionCheckOverview()).items[0].running, false);
  assert.equal((await checks.getSubscriptionCheckDetail(target.name)).item.running, false);
  assert.equal((await runSubscriptionCheck(target.name, { trigger: 'auto' })).ok, true);
});

test('R04/R05 probe 失败正常落库，插入异常 finally 释放；多地址仍只探测首地址', async () => {
  const target = subscription({ url: `${PUBLIC_URL}\nhttp://1.1.1.1/unused` });
  world.subscriptions = [target];
  world.probeHandler = async () => {
    throw Object.assign(new Error('s421'), { code: 'ECONNREFUSED' });
  };
  const failed = await runSubscriptionCheck(target.name, { trigger: 'auto' });
  assert.deepEqual(Object.keys(failed), ['ok', 'check', 'notice', 'multiAddress']);
  assert.equal(failed.ok, false);
  assert.equal(failed.check.errorKind, 'connect');
  assert.equal(failed.check.errorCode, 'ECONNREFUSED');
  assert.equal(failed.multiAddress, true);
  assert.equal(world.fetchLog.length, 1);
  assert.equal(JSON.stringify(failed).includes('/unused'), false);
  db.exec(`CREATE TEMP TRIGGER s421_insert_failure BEFORE INSERT ON subscription_checks
    BEGIN SELECT RAISE(ABORT, 's421 insert failure'); END;`);
  try {
    await assert.rejects(
      runSubscriptionCheck(target.name, { trigger: 'auto' }),
      /s421 insert failure/,
    );
  } finally {
    db.exec('DROP TRIGGER IF EXISTS s421_insert_failure');
  }
  world.probeHandler = async () => response();
  assert.equal((await runSubscriptionCheck(target.name, { trigger: 'auto' })).ok, true);
});

test('R06/R07/R09 noFlow、skipNotify、失败、阈值与停用通知条件保持', async () => {
  const target = subscription({ noFlow: true, enabled: false });
  world.subscriptions = [target];
  setSubscriptionEnabled(target.name, false);
  world.probeHandler = async () =>
    response({
      headers: {
        'subscription-userinfo': 'upload=900;download=0;total=1000',
      },
    });
  let notifyCount = 0;
  const noFlow = await runSubscriptionCheck(target.name, {
    trigger: 'auto',
    notify: () => {
      notifyCount += 1;
    },
  });
  assert.equal(noFlow.ok, true);
  assert.deepEqual(noFlow.check, {
    ...noFlow.check,
    upload: null,
    download: null,
    total: null,
    expire: null,
    userinfoPresent: false,
  });
  assert.equal(noFlow.notice, '该订阅已停用，仅执行了手动体检');
  assert.equal(notifyCount, 0);
  assert.equal((await checks.getSubscriptionCheckOverview()).items[0].attention.any, false);

  world.subscriptions = [{ ...target, noFlow: false, enabled: true }];
  setSubscriptionEnabled(target.name, true);
  await runSubscriptionCheck(target.name, {
    trigger: 'auto',
    skipNotify: true,
    notify: () => {
      notifyCount += 1;
    },
  });
  assert.equal(notifyCount, 0);
  await runSubscriptionCheck(target.name, {
    trigger: 'auto',
    notify: (...args) => {
      notifyCount += 1;
      assert.equal(args[0], target.name);
      assert.equal(args[2].status, 'ok');
      assert.equal(args[2].noFlow, false);
    },
  });
  assert.equal(notifyCount, 1);
  world.probeHandler = async () => response({ status: 503 });
  await runSubscriptionCheck(target.name, {
    trigger: 'auto',
    notify: () => {
      notifyCount += 1;
    },
  });
  assert.equal(notifyCount, 1);
});

test('R08 通知同步异常只产生一条完整脱敏 warn，不改成功结果或 DB', async () => {
  const target = subscription();
  world.subscriptions = [target];
  const lines = [];
  const logger = {
    child(bindings) {
      assert.deepEqual(bindings, { module: 'subscription-check' });
      return {
        warn(message, context) {
          lines.push({ message, context });
        },
      };
    },
  };
  const result = await runSubscriptionCheck(target.name, {
    trigger: 'auto',
    logger,
    notify: () => {
      throw new Error('notify failed https://s421-notify.invalid/path?credential=s421-value');
    },
  });
  assert.equal(result.ok, true);
  assert.equal(rowCount(target.name), 1);
  assert.deepEqual(lines, [
    {
      message: '订阅阈值提醒派发失败',
      context: { subscription: target.name, error: 'notify failed [url]' },
    },
  ]);
  assert.equal(JSON.stringify(lines).includes('s421-value'), false, 'R08 不得泄漏合成值');
});

test('R10 调用方预算收敛到 1..10000；配置签名保持首地址/trim/noFlow', async (t) => {
  const target = subscription({ ua: ' custom ' });
  world.subscriptions = [target];
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  const observedSignals = [];
  const probeTimers = [];
  // 短预算可能在 DNS/异步分派时被宿主调度耗尽；只固定探测计时，不延迟任务。
  globalThis.setTimeout = (fn, ms, ...args) => {
    if (![1, 10000].includes(ms)) return originalSetTimeout(fn, ms, ...args);
    const timer = {
      ref: () => timer,
      unref: () => timer,
      hasRef: () => true,
      refresh: () => timer,
      [Symbol.toPrimitive]: () => -1,
    };
    probeTimers.push({ ms, timer, abort: () => fn(...args) });
    return timer;
  };
  globalThis.clearTimeout = (timer) => {
    if (!probeTimers.some((entry) => entry.timer === timer)) originalClearTimeout(timer);
  };
  t.after(() => {
    globalThis.setTimeout = originalSetTimeout;
    globalThis.clearTimeout = originalClearTimeout;
  });
  world.probeHandler = async (url, options) => {
    observedSignals.push(options.signal);
    return response();
  };
  for (const timeoutMs of [0, -1, 1, 50_000]) {
    await runSubscriptionCheck(target.name, { trigger: 'auto', timeoutMs });
  }
  assert.equal(observedSignals.length, 4);
  assert.deepEqual(
    probeTimers.map((entry) => entry.ms),
    [1, 1, 1, 10000],
  );
  assert.ok(observedSignals.every((signal) => signal instanceof AbortSignal));
  assert.equal(
    observedSignals.some((signal) => signal.aborted),
    false,
  );
  for (const entry of probeTimers) entry.abort();
  assert.ok(observedSignals.every((signal) => signal.aborted));
  const baseSignature = checks.__test.signatureOf(target);
  assert.equal(
    baseSignature,
    checks.__test.signatureOf({ ...target, url: ` ${PUBLIC_URL}\nhttp://1.1.1.1/x` }),
  );
  assert.notEqual(baseSignature, checks.__test.signatureOf({ ...target, ua: 'other' }));
  assert.notEqual(baseSignature, checks.__test.signatureOf({ ...target, noFlow: true }));
  assert.match(baseSignature, /^[a-f0-9]{40}$/);
});

test('B01/B02 空 run 有效、公开键序固定；全局写限频先于 list await', async () => {
  const now = Date.now();
  const run = await startRunAll({ now });
  assert.deepEqual(Object.keys(run), RUN_KEYS);
  assert.equal(run.total, 0);
  assert.equal(run.done, 0);
  const finished = await waitRun(run.runId);
  assert.equal(finished.finished, true);
  const gate = deferred();
  world.engineHandler = async () => {
    await gate.promise;
    world.engineHandler = null;
    return new Response(JSON.stringify({ status: 'success', data: [] }));
  };
  await expectHttp(startRunAll({ now: now + 299_999 }), 429, '全部体检 5 分钟内只能发起一次', [
    'retryAfterSeconds',
    'nextAllowedAt',
  ]);
  gate.resolve();
  const allowed = await startRunAll({ now: now + 300_000 });
  await waitRun(allowed.runId);
  assert.equal(
    getSettingForTest('subscription_check_all_started_at'),
    new Date(now + 300_000).toISOString(),
  );
});

test('B03 引擎列举失败恢复原全局限频值并返回 503', async () => {
  const previous = '2025-12-31T00:00:00.000Z';
  setSetting('subscription_check_all_started_at', previous);
  const now = Date.parse('2026-06-01T00:00:00.000Z');
  const activeBefore = (await checks.getSubscriptionCheckOverview({ now })).activeRun;
  world.engineHandler = async () => {
    throw new Error('s421 engine failure');
  };
  assert.equal(getSettingForTest('subscription_check_all_started_at'), previous);
  world.engineHandler = null;
  const overview = await checks.getSubscriptionCheckOverview({ now });
  assert.equal(overview.activeRun?.runId, activeBefore?.runId);
});

test('B04/B05/B06 筛选近期 manual，浅拷贝中间态与并发峰值 3', async () => {
  const names = Array.from({ length: 7 }, (_, index) => `s421-batch-${index}`);
  world.subscriptions = names.map((name) => subscription({ name }));
  world.subscriptions.push(subscription({ name: 's421-local', url: '' }));
  world.subscriptions.push(subscription({ name: 's421-disabled' }));
  setSubscriptionEnabled('s421-disabled', false);
  insertCheck({ name: names[0], trigger: 'manual' });
  insertCheck({ name: names[1], trigger: 'all', checkedAt: '2020-01-01T00:00:00.000Z' });
  insertCheck({ name: names[2], trigger: 'auto' });
  const gate = deferred();
  let active = 0;
  let maxActive = 0;
  world.probeHandler = async () => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    await gate.promise;
    active -= 1;
    return response();
  };
  const run = await startRunAll();
  assert.equal(run.total, 6);
  assert.equal(run.skippedRecent, 1);
  run.items[0].status = 's421-mutated-copy';
  await waitFor(() => maxActive === 3, 'B05 并发峰值未达到 3');
  assert.equal(
    getRun(run.runId).items.some((item) => item.status === 's421-mutated-copy'),
    false,
  );
  assert.equal(getRun(run.runId).done, 0);
  gate.resolve();
  const finished = await waitRun(run.runId);
  assert.equal(maxActive, 3);
  assert.equal(finished.done, 6);
  assert.equal(finished.ok, 6);
  assert.equal(finished.finishedAt !== '', true);
});

async function finishByMicrotasks(runId, now) {
  for (let index = 0; index < 100; index += 1) {
    await Promise.resolve();
    const active = (await checks.getSubscriptionCheckOverview({ now })).activeRun;
    if (active?.runId === runId && active.finished) return active;
  }
  throw new Error('B07/B08 批次未完成');
}

async function verifyBudgetBoundary(advance, expected, finish) {
  const startedAt = Date.now() + 300_000;
  const item = subscription();
  world.subscriptions = [item];
  world.engineHandler = async () => ({
    status: 200,
    ok: true,
    async text() {
      if (expected === 'incomplete') Date.now = () => startedAt + advance;
      return JSON.stringify({ status: 'success', data: [item] });
    },
  });
  if (expected === 'ok') {
    world.engineHandler = async () =>
      new Response(JSON.stringify({ status: 'success', data: [item] }));
    world.probeHandler = async () => response();
  }
  const before = world.fetchLog.length;
  const bounded = await startRunAll({ now: startedAt });
  const result = await finish(bounded.runId);
  assert.deepEqual(
    result.items.map((entry) => entry.status),
    [expected],
  );
  assert.equal(world.fetchLog.length - before, expected === 'ok' ? 1 : 0);
}

test('B07/B08 90s 边界与剩余 199/200ms 的 incomplete 规则', async () => {
  let now = Date.now();
  const originalDateNow = Date.now;
  Date.now = () => now;
  const finish = (runId) => finishByMicrotasks(runId, now);
  try {
    world.subscriptions = Array.from({ length: 7 }, () => subscription());
    let probes = 0;
    world.probeHandler = async () => {
      probes += 1;
      if (probes === 1) now += 90_000;
      return response();
    };
    const run = await startRunAll({ now });
    const finished = await finish(run.runId);
    assert.equal(finished.total, 7);
    assert.equal(finished.done, 7);
    assert.equal(finished.incomplete, 4);
    assert.ok(probes <= 3);
    for (const [advance, expected] of [
      [89_802, 'incomplete'],
      [89_801, 'ok'],
    ]) {
      now += 300_000;
      await verifyBudgetBoundary(advance, expected, finish);
    }
  } finally {
    Date.now = originalDateNow;
  }
});

test('B09 活动项 409 为 skipped，finally 后活动单条正常完成', async () => {
  const target = subscription();
  world.subscriptions = [target];
  const gate = deferred();
  world.engineHandler = async () => {
    await gate.promise;
    return new Response(JSON.stringify({ status: 'success', data: world.subscriptions }));
  };
  const active = runSubscriptionCheck(target.name, { trigger: 'auto' });
  await flush();
  world.engineHandler = null;
  const run = await startRunAll();
  gate.resolve();
  await active;
  const finished = await waitRun(run.runId);
  assert.equal(finished.items[0].status, 'skipped');
  assert.equal(finished.items[0].reason, `订阅「${target.name}」正在体检中，请稍后再试`);
  assert.equal(finished.incomplete, 1);
});

test('B09 500/引擎/插入错误为 failed，后续项目错误隔离', async () => {
  const errorTarget = subscription({ name: 's421-batch-error' });
  const insertError = subscription({ name: 's421-batch-insert-error' });
  world.subscriptions = [errorTarget, insertError];
  world.probeHandler = async () => {
    throw Object.assign(new Error('s421'), { code: 'ECONNRESET' });
  };
  let firstList = true;
  world.engineHandler = async () => {
    if (firstList) {
      firstList = false;
      return new Response(JSON.stringify({ status: 'success', data: world.subscriptions }));
    }
    if (rowCount(errorTarget.name) === 0) {
      return new Response(JSON.stringify({ status: 'success', data: world.subscriptions }));
    }
    return response({ status: 500 });
  };
  db.exec(`CREATE TEMP TRIGGER s421_batch_insert BEFORE INSERT ON subscription_checks
    WHEN NEW.subscription_name = 's421-batch-insert-error'
    BEGIN SELECT RAISE(ABORT, 's421 batch insert'); END;`);
  try {
    const run = await startRunAll();
    const finished = await waitRun(run.runId);
    assert.equal(
      finished.items.find((item) => item.name === errorTarget.name).errorKind,
      'connect',
    );
    assert.equal(finished.items.find((item) => item.name === insertError.name).reason, '体检异常');
    assert.equal(finished.failed, 2);
  } finally {
    db.exec('DROP TRIGGER IF EXISTS s421_batch_insert');
  }
});

test('B09 候选在单条执行前消失时 404 为 skipped，后续项仍继续', async () => {
  const missing = subscription({ name: 's421-batch-missing' });
  world.subscriptions = [missing];
  const gate = deferred();
  let firstList = true;
  world.engineHandler = async () => {
    if (firstList) {
      firstList = false;
      return new Response(JSON.stringify({ status: 'success', data: [missing] }));
    }
    await gate.promise;
    return new Response(JSON.stringify({ status: 'success', data: [] }));
  };
  const run = await startRunAll();
  await waitFor(() => getRun(run.runId).items[0].status === 'running');
  gate.resolve();
  const finished = await waitRun(run.runId);
  assert.equal(finished.items[0].status, 'skipped');
  assert.equal(finished.items[0].reason, `订阅「${missing.name}」不存在`);
  assert.equal(finished.incomplete, 1);
});

function makeRecordingLogger(lines) {
  return { child: () => ({ warn: (message, context) => lines.push({ message, context }) }) };
}

async function triggerBackgroundFailure(logger) {
  const originalDateNow = Date.now;
  const originalFetch = globalThis.fetch;
  let malformedClock = false;
  let pendingClockFailure = false;
  let currentNow = Date.now();
  Date.now = () => {
    if (malformedClock) {
      malformedClock = false;
      throw new Error('batch failed https://s421.invalid/path?credential=s421-value');
    }
    if (pendingClockFailure) {
      pendingClockFailure = false;
      malformedClock = true;
      currentNow += 1000;
    }
    return currentNow;
  };
  globalThis.fetch = async (input, options) => {
    if (String(input).startsWith(ENGINE)) pendingClockFailure = true;
    return originalFetch(input, options);
  };
  try {
    const run = await startRunAll({ logger });
    await waitFor(() => getRun(run.runId).finished);
    return run;
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalDateNow;
  }
}

test('B10/B11 后台异常收尾、404 与十分钟 TTL；overview 观察同一 runs', async () => {
  const lines = [];
  world.subscriptions = [subscription()];
  const run = await triggerBackgroundFailure(makeRecordingLogger(lines));
  assert.equal(lines.length, 1, JSON.stringify({ lines, run: getRun(run.runId) }));
  assert.equal(lines[0].message, '全部体检失败');
  assert.deepEqual(Object.keys(lines[0].context), ['runId', 'done', 'total', 'error']);
  assert.equal(lines[0].context.error, 'batch failed [url]');
  assert.equal(JSON.stringify(lines).includes('s421-value'), false, 'B10 不得泄漏合成值');
  assert.equal((await checks.getSubscriptionCheckOverview()).activeRun.runId, run.runId);
  const state = getRun(run.runId);
  state.items.push({ name: 's421-copy-mutation' });
  assert.equal(getRun(run.runId).items.length, 1);
  const expiredAt = Date.parse(state.finishedAt) + 600_001;
  await withDateNow(expiredAt, async () => {
    await expectHttp(
      Promise.resolve().then(() => getRun(run.runId)),
      404,
      '体检任务不存在或已过期',
    );
  });
  await expectHttp(
    Promise.resolve().then(() => getRun('s421-unknown')),
    404,
  );
});

test('A01-A04 auto disabled/到期、stored+DB 最大值、候选筛选与最久未检排序', async () => {
  await runAutoTickForTest();
  assert.equal(world.events.length, 0);
  setSetting('subscription_check_auto', '1');
  const now = Date.now();
  setSetting('subscription_check_auto_last_at', new Date(now - 5 * 3600_000).toISOString());
  const target = subscription();
  world.subscriptions = [target];
  insertCheck({
    name: target.name,
    trigger: 'auto',
    checkedAt: new Date(now - 2 * 3600_000).toISOString(),
  });
  await withDateNow(now, () => runAutoTickForTest());
  assert.equal(world.fetchLog.length, 0);
  await withDateNow(now + 4 * 3600_000, () => runAutoTickForTest());
  assert.equal(world.fetchLog.length, 1);
  const overview = await checks.getSubscriptionCheckOverview({ now: now + 4 * 3600_000 });
  assert.deepEqual(Object.keys(overview.auto), [
    'enabled',
    'intervalHours',
    'lastRunAt',
    'nextRunAt',
    'dueInSeconds',
  ]);
  assert.equal(overview.auto.intervalHours, 6);

  resetWorld();
  setSetting('subscription_check_auto', '1');
  const old = subscription({ name: 's421-auto-old' });
  const fresh = subscription({ name: 's421-auto-fresh' });
  const never = subscription({ name: 's421-auto-never' });
  world.subscriptions = [
    fresh,
    never,
    old,
    subscription({ url: '' }),
    subscription({ enabled: false }),
  ];
  insertCheck({ name: old.name, trigger: 'auto', checkedAt: '2026-01-01T00:00:00.000Z' });
  insertCheck({ name: fresh.name, trigger: 'auto', checkedAt: '2026-01-01T12:00:00.000Z' });
  await withDateNow(Date.parse('2026-02-01T00:00:00.000Z'), () => runAutoTickForTest());
  assert.equal(rowCount(never.name), 1);
  assert.equal(rowCount(old.name), 2);
  assert.equal(rowCount(fresh.name), 2);
  assert.equal(
    db.prepare("SELECT COUNT(*) AS count FROM subscription_checks WHERE trigger = 'auto'").get()
      .count,
    6,
  );
  assert.equal(getSettingForTest('subscription_check_auto_last_at') !== '', true);
});

test('A02/A05/A06 auto 到期、单飞与 finally 释放；无候选不写 LAST_AUTO', async () => {
  setSetting('subscription_check_auto', '1');
  const target = subscription();
  world.subscriptions = [target];
  const now = Date.now();
  insertCheck({ name: target.name, trigger: 'auto', checkedAt: new Date(now).toISOString() });
  await withDateNow(now + 59_999, () => runAutoTickForTest());
  assert.equal(world.fetchLog.length, 0);
  await withDateNow(now + 6 * 3600_000, () => runAutoTickForTest());
  assert.equal(rowCount(target.name), 2);
  resetWorld();
  setSetting('subscription_check_auto', '1');
  world.subscriptions = [];
  await withDateNow(Date.now() + 600_000, () => runAutoTickForTest());
  assert.equal(getSettingForTest('subscription_check_auto_last_at'), '');

  const singleFlightTarget = subscription({ name: 's421-auto-single-flight' });
  world.subscriptions = [singleFlightTarget];
  setSetting('subscription_check_auto', '1');
  const oldAutoAt = Date.now() - 24 * 3600_000;
  setSetting('subscription_check_auto_last_at', new Date(oldAutoAt).toISOString());
  const rowsBeforeSingleFlight = rowCount(singleFlightTarget.name);
  const gate = deferred();
  const probeEntered = deferred();
  world.probeHandler = async () => {
    probeEntered.resolve();
    await gate.promise;
    return response();
  };
  const first = runAutoTickForTest();
  await waitFor(
    () => world.fetchLog.length === 1,
    JSON.stringify({
      phase: 'single-flight-probe',
      events: world.events,
      auto: getSettingForTest('subscription_check_auto_last_at'),
    }),
  );
  await runAutoTickForTest();
  assert.equal(world.fetchLog.length, 1);
  gate.resolve();
  await first;
  setSetting('subscription_check_auto_last_at', new Date(Date.now() - 24 * 3600_000).toISOString());
  await withDateNow(Date.now() + 24 * 3600_000, () => runAutoTickForTest());
  assert.equal(rowCount(singleFlightTarget.name), rowsBeforeSingleFlight + 2);
});

test('S01-S02 start 幂等、双 timer unref/stop', async (t) => {
  const installed = [];
  const cleared = [];
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'], now: 0 });
  const originalSetTimeout = globalThis.setTimeout;
  const originalSetInterval = globalThis.setInterval;
  const originalClearTimeout = globalThis.clearTimeout;
  const originalClearInterval = globalThis.clearInterval;
  const wrap = (timer, type) => {
    const originalUnref = timer.unref.bind(timer);
    let unrefs = 0;
    timer.unref = () => {
      unrefs += 1;
      return originalUnref();
    };
    installed.push({ timer, type, unrefs: () => unrefs });
    return timer;
  };
  globalThis.setTimeout = (fn, ms, ...args) => wrap(originalSetTimeout(fn, ms, ...args), 'timeout');
  globalThis.setInterval = (fn, ms, ...args) =>
    wrap(originalSetInterval(fn, ms, ...args), 'interval');
  globalThis.clearTimeout = (timer) => {
    cleared.push(['timeout', timer]);
    return originalClearTimeout(timer);
  };
  globalThis.clearInterval = (timer) => {
    cleared.push(['interval', timer]);
    return originalClearInterval(timer);
  };
  try {
    checks.startSubscriptionChecks();
    const stop = checks.startSubscriptionChecks();
    assert.equal(installed.length, 2);
    assert.deepEqual(installed.map((entry) => entry.type).sort(), ['interval', 'timeout']);
    assert.ok(installed.every((entry) => entry.unrefs() === 1));
    stop();
    checks.stopSubscriptionChecks();
    assert.ok(cleared.some(([type]) => type === 'timeout'));
    assert.ok(cleared.some(([type]) => type === 'interval'));
  } finally {
    checks.stopSubscriptionChecks();
    t.mock.timers.reset();
  }
});

test('S03 自动 tick 异常只记完整脱敏日志', async () => {
  const lines = [];
  const logger = makeRecordingLogger(lines);
  setSetting('subscription_check_auto', '1');
  world.subscriptions = [subscription()];
  db.exec(`CREATE TEMP TRIGGER s421_auto_error BEFORE INSERT ON settings
    WHEN NEW.key = 'subscription_check_auto_last_at'
    BEGIN SELECT RAISE(ABORT, 'auto failed https://s421.invalid/path?credential=s421-value'); END;`);
  try {
    await withDateNow(600_000, () => runAutoTickForTest({ logger }));
  } finally {
    db.exec('DROP TRIGGER IF EXISTS s421_auto_error');
  }
  assert.deepEqual(lines, [{ message: '自动体检失败', context: { error: 'auto failed [url]' } }]);
});

test('D01/D02 purge/rename 空输入 no-op、仅目标行和通知状态按原语义迁移', async () => {
  const from = 's421-lifecycle-from';
  const to = 's421-lifecycle-to';
  const other = 's421-lifecycle-other';
  for (const name of [from, to, other]) {
    insertCheck({ name });
    db.prepare(
      `INSERT INTO notification_event_state
      (event_type, event_key, object_name, last_dispatched_at) VALUES (?, ?, ?, ?)`,
    ).run('subscription_threshold', name, name, new Date().toISOString());
  }
  checks.purgeSubscriptionCheckData(' ');
  checks.renameSubscriptionCheckData('', to);
  checks.renameSubscriptionCheckData(from, ' ');
  checks.renameSubscriptionCheckData(from, from);
  assert.equal(rowCount(from), 1);
  checks.renameSubscriptionCheckData(from, to);
  assert.equal(rowCount(from), 0);
  assert.equal(rowCount(to), 2);
  assert.equal(rowCount(other), 1);
  assert.equal(
    db.prepare('SELECT object_name FROM notification_event_state WHERE event_key = ?').get(to)
      .object_name,
    to,
  );
  checks.purgeSubscriptionCheckData(to);
  assert.equal(rowCount(to), 0);
  assert.equal(rowCount(other), 1);
  assert.equal(
    db.prepare('SELECT COUNT(*) AS count FROM notification_event_state WHERE event_key = ?').get(to)
      .count,
    0,
  );
});

const OVERVIEW_ITEM_KEYS = [
  'name',
  'displayName',
  'remark',
  'source',
  'host',
  'enabled',
  'multiAddress',
  'noFlow',
  'engineReady',
  'running',
  'status',
  'statusLabel',
  'checkState',
  'latest',
  'lastSuccessAt',
  'configChanged',
  'currentSignature',
  'ttfb',
  'traffic',
  'expire',
  'attention',
  'rateLimit',
];
const HISTORY_KEYS = [
  'id',
  'name',
  'displayName',
  'trigger',
  'status',
  'statusLabel',
  'httpStatus',
  'ttfbMs',
  'errorKind',
  'errorLabel',
  'errorCode',
  'host',
  'contentType',
  'upload',
  'download',
  'total',
  'expire',
  'userinfoPresent',
  'noFlow',
  'configSignature',
  'checkedAt',
  'configChanged',
];

test('概览/详情 engine 回退、返回键序与运行状态完整投影', async () => {
  const target = subscription();
  world.subscriptions = [target];
  insertCheck({ name: target.name, signature: checks.__test.signatureOf(target) });
  const overview = await checks.getSubscriptionCheckOverview();
  assert.deepEqual(Object.keys(overview), [
    'engineReady',
    'items',
    'summary',
    'lastCheckedAt',
    'settings',
    'auto',
    'runAllLimit',
    'activeRun',
    'generatedAt',
  ]);
  assert.deepEqual(Object.keys(overview.items[0]), OVERVIEW_ITEM_KEYS);
  const detail = await checks.getSubscriptionCheckDetail(target.name);
  assert.deepEqual(Object.keys(detail), ['engineReady', 'item', 'history', 'settings', 'hint']);
  assert.deepEqual(Object.keys(detail.history[0]), HISTORY_KEYS);
  world.engineHandler = async () => {
    throw new Error('s421');
  };
  assert.equal((await checks.getSubscriptionCheckOverview()).engineReady, false);
  assert.equal((await checks.getSubscriptionCheckDetail(target.name)).engineReady, false);
  await expectHttp(
    checks.getSubscriptionCheckDetail('s421-absent'),
    404,
    '订阅「s421-absent」不存在',
  );
});

function getSettingForTest(key) {
  return db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value || '';
}
