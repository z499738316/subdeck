/* S4-22 C1（AC-04）：run 生命周期 start/execute/cancel/清理/中断/通知特征矩阵。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addTvbox,
  addTvboxNotifyChannel,
  captureLogger,
  checkRows,
  checks,
  db,
  deferred,
  gatedHandler,
  hangingHandler,
  jsonResponse,
  logRecords,
  resetWorld,
  restoreWorld,
  runRow,
  setTiming,
  textResponse,
  tvboxDeliveries,
  waitRun,
  waitFor,
  world,
} from './helpers/s422-tvbox-world.js';

const { HttpError } = await import('../src/errors.js');

test.after(restoreWorld);
test.beforeEach(() => {
  resetWorld();
  setTiming();
});

function sitesResource(count, { host = '11.11.71' } = {}) {
  const sites = [];
  for (let index = 1; index <= count; index += 1) {
    sites.push({ name: `S${index}`, api: `http://${host}.${index % 250}/s${index}.json` });
  }
  return addTvbox({ sites });
}

// E04b 观察桩：跟踪 timer unref/clear、abort listener 与 run/targetTimers Map 生命周期。
function installLifecycleProbes() {
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  const realAbortController = globalThis.AbortController;
  const realMapSet = Map.prototype.set;
  const realAdd = EventTarget.prototype.addEventListener;
  const realRemove = EventTarget.prototype.removeEventListener;
  const probe = {
    trackedTimers: [],
    runMaps: new Set(),
    targetTimerMaps: new Set(),
    targetTimers: [],
    listeners: new Set(),
    registeredTargetTimers: [],
  };
  globalThis.setTimeout = (callback, delay, ...args) => {
    const timer = realSetTimeout(callback, delay, ...args);
    probe.trackedTimers.push(timer);
    const unref = timer.unref.bind(timer);
    timer.unref = () => {
      timer.s422Unref = true;
      return unref();
    };
    return timer;
  };
  globalThis.clearTimeout = (timer) => {
    if (probe.trackedTimers.includes(timer)) timer.s422Cleared = true;
    return realClearTimeout(timer);
  };
  globalThis.AbortController = class extends realAbortController {
    constructor() {
      super();
      const signal = this.signal;
      signal.addEventListener = function (type, listener, options) {
        if (type === 'abort') probe.listeners.add(listener);
        return realAdd.call(this, type, listener, options);
      };
      signal.removeEventListener = function (type, listener, options) {
        if (type === 'abort') probe.listeners.delete(listener);
        return realRemove.call(this, type, listener, options);
      };
    }
  };
  Map.prototype.set = function (key, value) {
    if (value === probe.trackedTimers.at(-1) && typeof key === 'string' && key.includes(':')) {
      probe.targetTimerMaps.add(this);
      probe.registeredTargetTimers.push(value);
      if (!probe.targetTimers.includes(value)) probe.targetTimers.push(value);
    }
    if (value?.targetTimers instanceof Map && value?.controller instanceof realAbortController) {
      probe.runMaps.add(this);
    }
    return realMapSet.call(this, key, value);
  };
  return probe;
}

function assertRunCleanup(probe) {
  assert.equal(probe.runMaps.size, 1, '唯一 activeRuns Map 登记过该批次');
  assert.equal([...probe.runMaps][0].size, 0, 'finalize 后 activeRuns Map 为空');
  const deadlineTimer = probe.trackedTimers.find(
    (timer) => !probe.registeredTargetTimers.includes(timer),
  );
  assert.ok(deadlineTimer, '根入口可观察 run deadlineTimer');
  assert.equal(probe.targetTimerMaps.size, 1, '唯一 targetTimers Map 被登记');
  assert.equal(probe.targetTimers.length, 2, '两个目标各有受控 targetTimer');
  assert.equal([...probe.targetTimerMaps][0].size, 0, 'finalize 后 targetTimers 清空');
  for (const timer of [deadlineTimer, ...probe.targetTimers]) {
    assert.equal(timer.s422Unref, true, 'deadline/target timer 均 unref');
    assert.equal(timer.s422Cleared, true, 'finalize/finally 清理 timer');
  }
  assert.equal(probe.listeners.size, 0, '所有目标 abort listener 均移除');
}

function serveSites({ pass = 0, suspect = 0, hang = false } = {}) {
  let passLeft = pass;
  let suspectLeft = suspect;
  world.probeHandler = async (url, options = {}) => {
    if (hang) return hangingHandler()(url, options);
    if (suspectLeft > 0) {
      suspectLeft -= 1;
      return textResponse('missing', { status: 404 });
    }
    if (passLeft > 0) {
      passLeft -= 1;
      return jsonResponse({ sites: [{ key: 'a' }] });
    }
    return jsonResponse({ sites: [{ key: 'a' }] });
  };
}

function daysAgo(days) {
  return new Date(Date.now() - days * 24 * 3600 * 1000).toISOString();
}

function seedRunRow(runId, { startedAt = null, total = 3, checked = 1, finishedAt = null } = {}) {
  db.prepare(
    `INSERT INTO tvbox_check_runs
      (run_id, trigger, scope_mode, started_at, total, checked, created_at, finished_at)
     VALUES (?, 'manual', 'all', ?, ?, ?, ?, ?)`,
  ).run(runId, startedAt, total, checked, startedAt || new Date().toISOString(), finishedAt);
}

test('S01 活动批次冲突 409，不新增 run 行', async () => {
  sitesResource(2);
  serveSites({ hang: true });
  const first = await checks.startTvboxCheckRun({ scope: { mode: 'all' } });
  await waitFor(() => world.fetchLog.length >= 1);
  const before = db.prepare('SELECT COUNT(*) AS count FROM tvbox_check_runs').get().count;
  await assert.rejects(checks.startTvboxCheckRun({ scope: { mode: 'all' } }), (error) => {
    assert.ok(error instanceof HttpError);
    assert.equal(error.status, 409);
    assert.equal(error.message, '已有 TVBox 体检批次在运行，请稍后再试');
    return true;
  });
  const after = db.prepare('SELECT COUNT(*) AS count FROM tvbox_check_runs').get().count;
  assert.equal(after, before);
  checks.cancelTvboxCheckRun(first.runId);
  await waitRun(first.runId);
});

test('S02 无目标 400：空 / 全 disabled / 全解析失败', async () => {
  for (const [label, setup] of [
    ['空库', () => {}],
    [
      '全 disabled',
      () => addTvbox({ sites: [{ api: 'http://11.11.71.9/x.json' }] }, { enabled: false }),
    ],
    ['坏 JSON', () => addTvbox('{ not json')],
  ]) {
    resetWorld();
    setTiming();
    setup();
    await assert.rejects(checks.startTvboxCheckRun({ scope: { mode: 'all' } }), (error) => {
      assert.equal(error.status, 400, label);
      assert.equal(error.message, '所选 TVBox 资源没有可体检目标');
      return true;
    });
  }
});

test('S03 scope 归一化：非法 resourceIds / disabled 过滤', () => {
  const first = sitesResource(3);
  const second = addTvbox(
    { sites: [{ name: '禁用', api: 'http://11.11.71.8/x.json' }] },
    { enabled: false },
  );
  const universe = checks.buildTvboxUniverse({
    scope: { mode: 'selected', resourceIds: [first.id, 'abc', 0, -1, 2.5, first.id, second.id] },
  });
  assert.deepEqual(universe.scope, { mode: 'selected', resourceIds: [first.id, second.id] });
  assert.equal(universe.resources.length, 1, 'disabled 资源被过滤');
  assert.equal(universe.targets.length, 3);

  const all = checks.buildTvboxUniverse({ scope: { resourceIds: 'not-array' } });
  assert.deepEqual(all.scope, { mode: 'all', resourceIds: [] });
  assert.equal(all.resources.length, 1, 'disabled 资源不参与 all');
  const weird = checks.buildTvboxUniverse({ scope: { mode: 'weird' } });
  assert.equal(weird.scope.mode, 'all');
});

test('S04 资源 50 / 目标 1000 截断与 resourceId:hash 去重', async () => {
  for (let index = 0; index < 55; index += 1) sitesResource(1, { host: `11.11.72` });
  serveSites({ hang: true });
  const universe = checks.buildTvboxUniverse({ scope: {} });
  assert.equal(universe.resources.length, 50);
  assert.equal(universe.truncatedResources, 5);
  const started = await checks.startTvboxCheckRun({ scope: { mode: 'all' } });
  assert.deepEqual(Object.keys(started), [
    'runId',
    'total',
    'resources',
    'remaining',
    'truncatedTargets',
    'startedAt',
  ]);
  assert.equal(started.resources, 50);
  assert.equal(started.remaining, 5);
  checks.cancelTvboxCheckRun(started.runId);
  await waitRun(started.runId);

  resetWorld();
  setTiming();
  addTvbox({
    sites: Array.from({ length: 1100 }, (_, index) => ({
      name: `S${index}`,
      api: `http://11.11.73.${index % 250}/s${index}.json`,
    })),
  });
  serveSites({ hang: true });
  const capped = await checks.startTvboxCheckRun({ scope: { mode: 'all' } });
  assert.equal(capped.total, 1000);
  assert.equal(capped.truncatedTargets, 100);
  checks.cancelTvboxCheckRun(capped.runId);
  await waitRun(capped.runId);
});

test('S04b 同资源重复目标去重，跨资源不去重', () => {
  const resource = addTvbox({
    sites: [
      { name: 'A', api: 'http://11.11.74.1/same.json' },
      { name: 'B', api: 'http://11.11.74.1/same.json' },
    ],
  });
  addTvbox({ sites: [{ name: 'C', api: 'http://11.11.74.1/same.json' }] });
  const universe = checks.buildTvboxUniverse({ scope: {} });
  assert.equal(universe.targets.length, 2, '同资源按 resourceId:hash 去重为 1，跨资源保留');
  assert.equal(universe.targets.filter((item) => item.resourceId === resource.id).length, 1);
});

test('S05 多仓只入子 URL；坏 JSON 收集 parseErrors', () => {
  addTvbox({
    urls: [
      { name: '子仓 A', url: 'http://11.11.75.1/child.json' },
      { name: '子仓 B', url: 'http://11.11.75.2/child.json' },
    ],
  });
  const broken = addTvbox('{ not json', { name: '坏 JSON' });
  const ok = addTvbox({ sites: [{ name: '站点', api: 'http://11.11.75.3/a.json' }] });
  const universe = checks.buildTvboxUniverse({ scope: {} });
  assert.equal(universe.multiRepoResources, 1);
  const children = universe.targets.filter((item) => item.type === 'multirepo');
  assert.equal(children.length, 2, '多仓只探测子 URL，不递归展开');
  assert.equal(world.fetchLog.length, 0, '构造全集不发请求');
  assert.deepEqual(universe.parseErrors, [
    { id: broken.id, name: '坏 JSON', reason: 'resource_parse_error' },
  ]);
  assert.ok(universe.targets.some((item) => item.resourceId === ok.id));
});

test('E01 并发 worker = min(4, max(1, n))', async () => {
  for (const [count, expectedPeak] of [
    [1, 1],
    [2, 2],
    [5, 4],
    [9, 4],
  ]) {
    resetWorld();
    setTiming();
    sitesResource(count);
    const gate = deferred();
    world.probeHandler = gatedHandler(gate);
    const started = await checks.startTvboxCheckRun({ scope: { mode: 'all' } });
    await waitFor(() => world.inFlight === expectedPeak, `S4-22 并发未达到 ${expectedPeak}`);
    assert.equal(world.peakInFlight, expectedPeak);
    gate.resolve();
    const run = await waitRun(started.runId);
    assert.equal(run.checked, count);
    assert.equal(run.total, count);
  }
});

test('E02 run 预算 5 分钟默认 + 到期标记 notStarted', async () => {
  checks.resetTvboxCheckTimingForTest();
  assert.equal(
    checks.getTvboxCheckSummary().limits.runBudgetMs,
    5 * 60 * 1000,
    'run 预算默认 5 分钟',
  );
  setTiming({ runBudgetMs: 150 });
  sitesResource(6);
  serveSites({ hang: true });
  const started = await checks.startTvboxCheckRun({ scope: { mode: 'all' } });
  const run = await waitRun(started.runId, 5000);
  assert.equal(run.timedOut, true);
  assert.equal(run.finished, true);
  assert.ok(run.notStarted >= 1, '到期后剩余目标计入 notStarted');
  assert.equal(run.checked + run.notStarted, 6);
  const row = runRow(started.runId);
  assert.equal(row.timed_out, 1);
  assert.ok(row.duration_ms >= 0);
  assert.equal(row.not_started, run.notStarted);
});

test('E03 单目标预算 30s 可注入缩短，其余目标不受影响', async () => {
  // 单目标预算走 targetBudgetMs（30s 默认值注入缩短）。base 存在两类合法竞态路径：
  //   (a) targetTimer 先到期 → 覆盖 unknown/incomplete（绝大多数）；
  //   (b) 首次 attempt 的 hop timer 先于 targetTimer 到期 → suspect/connect_timeout，
  //       随后 targetTimedOut 关闭重试窗口。base archive 同样可复现（约 1/30）。
  // 两者都体现单目标预算生效、不拖垮批次；不赌 (a) 一定先发生。
  setTiming({ targetBudgetMs: 80, requestTimeoutMs: 3000, runBudgetMs: 5000 });
  addTvbox({
    sites: [
      { name: '慢', api: 'http://11.11.76.1/slow.json' },
      { name: '快', api: 'http://11.11.76.2/fast.json' },
    ],
  });
  world.probeHandler = async (url, options = {}) => {
    if (url.includes('/slow.json')) return hangingHandler()(url, options);
    return jsonResponse({ sites: [{ key: 'a' }] });
  };
  const started = await checks.startTvboxCheckRun({ scope: { mode: 'all' } });
  const run = await waitRun(started.runId);
  assert.equal(run.notStarted, 0);
  const rows = checkRows(started.runId);
  const slow = rows.find((row) => row.target_name === '慢');
  const fast = rows.find((row) => row.target_name === '快');
  assert.ok(['unknown', 'suspect'].includes(slow.status));
  assert.ok(['incomplete', 'connect_timeout'].includes(slow.reason_code));
  assert.equal(fast.status, 'pass');
  assert.equal(run.passed, 1);
  assert.equal(run.passed + run.suspect + run.unknown, 2);
});

test('E04 timer 卫生：finalize 后无延迟写库，可立即再发起', async () => {
  sitesResource(4);
  serveSites({ hang: true });
  const started = await checks.startTvboxCheckRun({ scope: { mode: 'all' } });
  await waitFor(() => world.fetchLog.length >= 1);
  checks.cancelTvboxCheckRun(started.runId);
  const run = await waitRun(started.runId);
  assert.equal(run.cancelled, true);
  const checkedAt = run.checked;
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(runRow(started.runId).checked, checkedAt, '取消后无延迟回调再写 run 行');

  serveSites({ pass: 4 });
  const next = await checks.startTvboxCheckRun({ scope: { mode: 'all' } });
  const finished = await waitRun(next.runId);
  assert.equal(finished.cancelled, false);
  assert.equal(finished.checked, 4);
});

test('E04b timer/unref、abort listener 与 activeRuns 清理直接观察', async () => {
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  const realAbortController = globalThis.AbortController;
  const realMapSet = Map.prototype.set;
  const realAdd = EventTarget.prototype.addEventListener;
  const realRemove = EventTarget.prototype.removeEventListener;
  const probe = installLifecycleProbes();
  try {
    setTiming({ runBudgetMs: 5000, targetBudgetMs: 5000 });
    sitesResource(2);
    world.probeHandler = async () => jsonResponse({ sites: [{ key: 'a' }] });
    probe.trackedTimers.length = 0;
    const started = await checks.startTvboxCheckRun({ scope: { mode: 'all' } });
    await waitRun(started.runId);
    assertRunCleanup(probe);
    assert.equal(checks.getTvboxCheckSummary().activeRun, null);
    const next = await checks.startTvboxCheckRun({ scope: { mode: 'all' } });
    await waitRun(next.runId);
    assert.equal([...probe.runMaps][0].size, 0, '后续批次结束后也无活动状态残留');
  } finally {
    globalThis.setTimeout = realSetTimeout;
    globalThis.clearTimeout = realClearTimeout;
    globalThis.AbortController = realAbortController;
    Map.prototype.set = realMapSet;
    EventTarget.prototype.addEventListener = realAdd;
    EventTarget.prototype.removeEventListener = realRemove;
  }
});

test('E05 结果覆盖规则：cancelled 覆盖为 unknown/cancelled', async () => {
  addTvbox({
    sites: [
      { name: '被取消 A', api: 'http://11.11.77.1/a.json' },
      { name: '被取消 B', api: 'http://11.11.77.2/b.json' },
    ],
  });
  world.probeHandler = hangingHandler();
  const started = await checks.startTvboxCheckRun({ scope: { mode: 'all' } });
  await waitFor(() => world.fetchLog.length >= 2);
  checks.cancelTvboxCheckRun(started.runId);
  const run = await waitRun(started.runId);
  assert.equal(run.cancelled, true);
  const rows = checkRows(started.runId);
  assert.equal(rows.length, 2, '在途目标写覆盖结果');
  for (const row of rows) {
    assert.equal(row.status, 'unknown');
    assert.equal(row.reason_code, 'cancelled');
  }
});

test('E06 完整 run 落库字段与计数一致', async () => {
  addTvbox({
    sites: [
      { name: '通过', api: 'http://11.11.78.1/a.json' },
      { name: '缺失', api: 'http://11.11.78.2/b.json' },
    ],
    lives: [{ name: '直播', url: 'http://11.11.78.3/live.m3u' }],
  });
  world.probeHandler = async (url) => {
    if (url.endsWith('/a.json')) return jsonResponse({ sites: [{ key: 'a' }] });
    if (url.endsWith('/b.json')) return textResponse('missing', { status: 404 });
    if (url.endsWith('/live.m3u')) {
      return textResponse(
        [
          '#EXTM3U',
          '#EXTINF:-1,CCTV1',
          'http://11.11.78.9/1.m3u8',
          '#EXTINF:-1,CCTV2',
          'http://11.11.78.9/2.m3u8',
        ].join('\n'),
        { headers: { 'content-type': 'text/plain' } },
      );
    }
    return textResponse('ok');
  };
  const started = await checks.startTvboxCheckRun({ scope: { mode: 'all' } });
  const run = await waitRun(started.runId);
  assert.equal(run.total, 3);
  assert.equal(run.checked, 3);
  assert.equal(run.passed, 2);
  assert.equal(run.suspect, 1);
  const detail = checks.getTvboxCheckDetail(started.runId);
  const byName = new Map(detail.checks.map((check) => [check.targetName, check]));
  assert.equal(byName.get('通过').statusLabel, '通过');
  assert.equal(byName.get('缺失').reasonLabel, '页面不存在（404）');
  assert.equal(byName.get('直播').targetTypeLabel, '直播列表');
  assert.equal(byName.get('直播').channelCount, 2);
  const row = runRow(started.runId);
  assert.deepEqual(
    [row.total, row.checked, row.passed, row.suspect, row.unknown, row.not_started],
    [3, 3, 2, 1, 0, 0],
  );
  assert.equal(row.request_count, run.requestCount);
  assert.equal(row.live_lists, 1);
  assert.equal(row.channels, 2);
});

test('E07 live 频道缓存 100 截断，计数保留全量', async () => {
  const lines = ['#EXTM3U'];
  for (let index = 1; index <= 105; index += 1) {
    lines.push(`#EXTINF:-1,CCTV${index}`, `http://11.11.79.9/${index}.m3u8`);
  }
  lines.push('bad-line');
  addTvbox({ lives: [{ name: '直播大表', url: 'http://11.11.79.1/live.m3u' }] });
  world.probeHandler = async (url) =>
    url.endsWith('/live.m3u')
      ? textResponse(lines.join('\n'), { headers: { 'content-type': 'text/plain' } })
      : textResponse('ok');
  const started = await checks.startTvboxCheckRun({ scope: { mode: 'all' } });
  const run = await waitRun(started.runId);
  assert.equal(run.liveLists, 1);
  assert.equal(run.channels, 105, 'state.channels 计全量');
  assert.equal(run.badLines, 1);
  const stored = db
    .prepare('SELECT COUNT(*) AS count FROM tvbox_live_channels WHERE run_id = ?')
    .get(started.runId).count;
  assert.equal(stored, 100, 'replaceCachedChannels 按 100 截断');
  const detail = checks.getTvboxCheckDetail(started.runId);
  assert.equal(detail.liveLists[0].channels.length, 100);
  const ids = db
    .prepare('SELECT id FROM tvbox_live_channels WHERE run_id = ? ORDER BY id ASC')
    .all(started.runId);
  assert.ok(
    ids.every((entry) => Number.isInteger(entry.id)),
    '缓存行带 DB id',
  );
});

test('E08 单目标异常：兜底 unknown/incomplete、attempts=1、首条 warn', async () => {
  const captured = captureLogger();
  sitesResource(3);
  serveSites({ pass: 3 });
  db.exec(`CREATE TEMP TRIGGER s422_block_pass BEFORE INSERT ON tvbox_checks
    WHEN NEW.status = 'pass' BEGIN SELECT RAISE(ABORT, 's422 blocked https://evil.example/p/tok-s422'); END;`);
  let started;
  let run;
  try {
    started = await checks.startTvboxCheckRun({ scope: { mode: 'all' }, logger: captured.logger });
    run = await waitRun(started.runId);
  } finally {
    db.exec('DROP TRIGGER IF EXISTS s422_block_pass;');
  }
  assert.equal(run.checked, 3, '异常不中断批次');
  assert.equal(run.unknown, 3);
  const rows = checkRows(started.runId);
  for (const row of rows) {
    assert.equal(row.status, 'unknown');
    assert.equal(row.reason_code, 'incomplete');
    assert.equal(row.attempts, 1);
  }
  const warns = logRecords(captured).filter(
    (record) => record.message === 'TVBox 体检单目标探测异常',
  );
  assert.equal(warns.length, 1, '同批次只记首条异常');
  assert.equal(warns[0].level, 'warn');
  assert.equal(warns[0].module, 'tvbox-check');
  assert.equal(warns[0].context.runId, started.runId);
  assert.match(warns[0].context.error, /\[url\]/);
  assert.equal(warns[0].context.error.includes('tok-s422'), false, '错误信息去 URL 后入日志');
});

test('E09 取消矩阵：404 / 已结束 409 / 已中断 409 / 幂等', async () => {
  assert.throws(
    () => checks.cancelTvboxCheckRun('s422-not-exist'),
    (error) => {
      assert.equal(error.status, 404);
      assert.equal(error.message, 'TVBox 体检批次不存在或已过期');
      return true;
    },
  );

  sitesResource(1);
  serveSites({ pass: 1 });
  const started = await checks.startTvboxCheckRun({ scope: { mode: 'all' } });
  await waitRun(started.runId);
  assert.throws(
    () => checks.cancelTvboxCheckRun(started.runId),
    (error) => {
      assert.equal(error.status, 409);
      assert.equal(error.message, 'TVBox 体检批次已结束');
      return true;
    },
  );

  seedRunRow('s422-interrupted-run', { startedAt: daysAgo(1) });
  assert.throws(
    () => checks.cancelTvboxCheckRun('s422-interrupted-run'),
    (error) => {
      assert.equal(error.status, 409);
      assert.equal(error.message, 'TVBox 体检批次已中断，请重新发起');
      return true;
    },
  );

  resetWorld();
  setTiming();
  sitesResource(6);
  serveSites({ hang: true });
  const active = await checks.startTvboxCheckRun({ scope: { mode: 'all' } });
  await waitFor(() => world.inFlight === 4);
  const first = checks.cancelTvboxCheckRun(active.runId);
  const second = checks.cancelTvboxCheckRun(active.runId);
  assert.deepEqual(first, { runId: active.runId, cancelled: true });
  assert.deepEqual(second, { runId: active.runId, cancelled: true }, '重复取消幂等');
  assert.deepEqual(Object.keys(first), ['runId', 'cancelled']);
  const run = await waitRun(active.runId);
  assert.equal(run.cancelled, true);
  assert.equal(runRow(active.runId).cancelled, 1);
  assert.ok(run.notStarted >= 1, '未开始的目标计入 notStarted');
  assert.equal(run.checked + run.notStarted, 6);
});

test('E10 finalize 清理：完成后可立即再发起，purge 清旧数据', async () => {
  seedRunRow('s422-old-run', { startedAt: daysAgo(100) });
  db.prepare(
    `INSERT INTO tvbox_checks (run_id, resource_id, resource_name, target_hash, target_type,
       target_name, host, status, reason_code, http_status, checked_at, created_at)
     VALUES ('s422-old-run', NULL, '旧', 'h', 'site', '旧目标', '11.11.80.1', 'pass', '', 200, ?, ?)`,
  ).run(daysAgo(100), daysAgo(100));
  sitesResource(2);
  serveSites({ pass: 2 });
  const started = await checks.startTvboxCheckRun({ scope: { mode: 'all' } });
  const run = await waitRun(started.runId);
  assert.equal(run.finished, true);
  assert.equal(
    db.prepare("SELECT COUNT(*) AS count FROM tvbox_check_runs WHERE run_id = 's422-old-run'").get()
      .count,
    0,
    'finalize 触发 purge 清理 90 天前的 run',
  );
  assert.equal(
    db.prepare("SELECT COUNT(*) AS count FROM tvbox_checks WHERE run_id = 's422-old-run'").get()
      .count,
    0,
  );
  const next = await checks.startTvboxCheckRun({ scope: { mode: 'all' } });
  await waitRun(next.runId);
});

test('E11 markInterrupted：重启标记中断与 duration 口径', () => {
  // schema 的 started_at 为 NOT NULL，NULL 分支（duration=0）为防御代码，不可经 DB 构造。
  seedRunRow('s422-restart-a', { startedAt: daysAgo(0.01), total: 5, checked: 2 });
  const changed = checks.markInterruptedTvboxRuns();
  assert.equal(changed, 1);
  const row = db.prepare("SELECT * FROM tvbox_check_runs WHERE run_id = 's422-restart-a'").get();
  assert.equal(row.interrupted, 1);
  assert.ok(row.finished_at);
  assert.equal(row.not_started, 3, 'MAX(0, total - checked)');
  assert.ok(row.duration_ms > 0, '按 started_at 与当前时间差计算');
});

test('E12 stopTvboxChecks 全量取消；startTvboxChecks 标记中断并清理', async () => {
  sitesResource(2);
  serveSites({ hang: true });
  const started = await checks.startTvboxCheckRun({ scope: { mode: 'all' } });
  await waitFor(() => world.fetchLog.length >= 1);
  checks.stopTvboxChecks();
  const run = await waitRun(started.runId);
  assert.equal(run.cancelled, true);
  assert.equal(runRow(started.runId).cancelled, 1);

  seedRunRow('s422-pending-run', { startedAt: daysAgo(0.01) });
  seedRunRow('s422-ancient-run', { startedAt: daysAgo(120) });
  checks.startTvboxChecks();
  assert.equal(
    db.prepare("SELECT interrupted FROM tvbox_check_runs WHERE run_id = 's422-pending-run'").get()
      .interrupted,
    1,
  );
  assert.equal(
    db
      .prepare("SELECT COUNT(*) AS count FROM tvbox_check_runs WHERE run_id = 's422-ancient-run'")
      .get().count,
    0,
  );
});

test('N01 通知阈值边界与完整批次派发门', async () => {
  const should = checks.__test.shouldNotifyTvboxRun;
  assert.equal(should({ passed: 3, suspect: 1 }), false, 'resolved<5');
  assert.equal(should({ passed: 6, suspect: 2 }), false, '25% < 30%');
  assert.equal(should({ passed: 7, suspect: 3 }), true, '30% 边界派发');
  assert.equal(should({ passed: 0, suspect: 5 }), true, '全疑似且 resolved=5');
  assert.equal(should({}), false);

  addTvboxNotifyChannel();
  addTvbox({
    sites: Array.from({ length: 10 }, (_, index) => ({
      name: `S${index}`,
      api: `http://11.11.81.${index}/s${index}.json`,
    })),
  });
  world.probeHandler = async (url) =>
    ['/s3.json', '/s5.json', '/s7.json', '/s9.json'].some((suffix) => url.endsWith(suffix))
      ? textResponse('missing', { status: 404 })
      : jsonResponse({ sites: [{ key: 'a' }] });
  const started = await checks.startTvboxCheckRun({ scope: { mode: 'all' } });
  const run = await waitRun(started.runId);
  assert.equal(run.suspect, 4);
  const { waitForNotificationsIdle } = await import('../src/notifications.js');
  await waitForNotificationsIdle(2000);
  const deliveries = tvboxDeliveries();
  assert.equal(deliveries.length, 1, '达标完整批次派发一次');
  assert.equal(deliveries[0].event_type, 'tvbox_check_failed');
});

test('N01b 取消批次不派发通知', async () => {
  addTvboxNotifyChannel();
  sitesResource(6);
  serveSites({ hang: true });
  const started = await checks.startTvboxCheckRun({ scope: { mode: 'all' } });
  await waitFor(() => world.fetchLog.length >= 1);
  checks.cancelTvboxCheckRun(started.runId);
  await waitRun(started.runId);
  const { waitForNotificationsIdle } = await import('../src/notifications.js');
  await waitForNotificationsIdle(2000);
  assert.deepEqual(tvboxDeliveries(), [], '取消批次不派发');
});

test('N02 通知构造：键序 / 百分比取整 / 名单截断与控制字符', () => {
  const payload = checks.buildTvboxNotification({
    checked: 10,
    passed: 7,
    suspect: 3,
    resourceNames: ['', '资源 A', '资源 B', '资源 C', '资源 D'],
  });
  assert.deepEqual(Object.keys(payload), [
    'title',
    'message',
    'eventType',
    'eventKey',
    'objectName',
  ]);
  assert.equal(payload.title, 'TVBox 源大面积疑似失效');
  assert.match(payload.message, /本次体检 10 个目标，通过 7 个，疑似失效 3 个（30%）/);
  assert.match(payload.message, /受影响资源：资源 A、资源 B、资源 C。/);
  assert.equal(payload.eventType, 'tvbox_check_failed');
  assert.equal(payload.eventKey, 'tvbox_check');
  assert.equal(payload.objectName, 'TVBox 体检');

  const controlled = checks.buildTvboxNotification({
    checked: 10,
    passed: 5,
    suspect: 5,
    resourceNames: [`普通\u3000\u0007名${'长'.repeat(80)}`],
  });
  assert.ok(!controlled.message.includes('\u0007'), '控制字符替换为空格');
  assert.ok(controlled.message.includes('普通\u3000 名'), '全角空格保留、控制字符换半角空格');
  assert.ok(!controlled.message.includes('长'.repeat(80)), '名单 clamp 60');
});
