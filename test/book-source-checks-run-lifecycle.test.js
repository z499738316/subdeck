/*
 * S4-17 C1（run 域特征测试）：combineBookSourceProbes 全对象键序/值矩阵、
 * probeBookSourceEntry 端到端分支、workers=min(4,n)、run 生命周期（启动 409、取消、
 * 失败隔离、通知抑制、auto tick 跳过、关停）。只经 base 公共入口
 * src/book-source-checks.js 观察；全部本机 stub，零真实外呼。
 * 分组 D/E 对应 prep/test-plan.md §2；期望为 base 现状的安全投影，C2 后零改动复跑。
 */
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addCollection,
  bsc,
  bookSource,
  createLogger,
  db,
  delay,
  fetchStub,
  HttpError,
  redirectResponse,
  resetWorld,
  setSetting,
  teardownStubs,
  textResponse,
  waitRun,
} from './helpers/s417-book-source-checks.js';

const {
  BOOK_SOURCE_CHECK_MAX_REQUESTS,
  BOOK_SOURCE_CHECK_MAX_SOURCES,
  buildBookSourceNotification,
  buildBookSourceUniverse,
  cancelBookSourceCheckRun,
  combineBookSourceProbes,
  estimateBookSourceCheckScope,
  getBookSourceCheckRun,
  probeBookSourceEntry,
  runBookSourceAutoTickForTest,
  startBookSourceCheckRun,
  stopBookSourceChecks,
  __test,
} = bsc;
const { createChannel, listDeliveries, waitForNotificationsIdle } =
  await import('../src/notifications.js');

test.after(teardownStubs);
test.beforeEach(resetWorld);
test.afterEach(async () => {
  await waitForNotificationsIdle(5000).catch(() => {});
});

const hashOfUrl = (url) => createHash('sha1').update(String(url).trim()).digest('hex');

const COMBO_KEYS = [
  'status',
  'reasonCode',
  'stage',
  'probeLevel',
  'httpStatusL1',
  'httpStatusL2',
  'attemptsL1',
  'attemptsL2',
  'redirects',
  'bodyBytes',
  'truncated',
  'host',
  'l2Host',
];

function comboExpect(overrides) {
  return {
    status: 'unknown',
    reasonCode: 'no_probe_target',
    stage: 'l1',
    probeLevel: 'site',
    httpStatusL1: 0,
    httpStatusL2: 0,
    attemptsL1: 0,
    attemptsL2: 0,
    redirects: 0,
    bodyBytes: 0,
    truncated: false,
    host: '',
    l2Host: '',
    ...overrides,
  };
}

function expectCombo(input, expected) {
  const result = combineBookSourceProbes(input);
  assert.deepEqual(Object.keys(result), COMBO_KEYS);
  assert.deepEqual(result, expected);
  assert.equal(JSON.stringify(result), JSON.stringify(expected));
}

const ITEM_KEYS = [
  'runId',
  'hash',
  'name',
  'group',
  'status',
  'reasonCode',
  'stage',
  'probeLevel',
  'host',
  'l2Host',
  'httpStatusL1',
  'httpStatusL2',
  'attemptsL1',
  'attemptsL2',
  'redirects',
  'elapsedMs',
  'bodyBytes',
  'truncated',
  'trigger',
];

function itemExpect(overrides) {
  return {
    runId: 's417-d2-run',
    hash: '',
    name: '',
    group: 'S417 测试组',
    status: 'unknown',
    reasonCode: '',
    stage: 'l1',
    probeLevel: 'site',
    host: '',
    l2Host: '',
    httpStatusL1: 0,
    httpStatusL2: 0,
    attemptsL1: 0,
    attemptsL2: 0,
    redirects: 0,
    elapsedMs: 0,
    bodyBytes: 0,
    truncated: false,
    trigger: 'single',
    ...overrides,
  };
}

function expectItem(result, expected) {
  assert.deepEqual(Object.keys(result), ITEM_KEYS);
  assert.ok(Number.isFinite(result.elapsedMs) && result.elapsedMs >= 0, 'elapsedMs');
  const actual = { ...result, elapsedMs: 0 };
  const wanted = { ...expected, elapsedMs: 0 };
  assert.deepEqual(actual, wanted);
  assert.equal(JSON.stringify(actual), JSON.stringify(wanted));
}

function sourcesByName(...names) {
  const sources = buildBookSourceUniverse({ resourceIds: null }).sources;
  return names.map((name) => {
    const found = sources.find((source) => source.name === name);
    assert.ok(found, `书源 ${name} 应在全集内`);
    return found;
  });
}

/* 取某批次唯一落库行的安全投影（不含 URL/正文）。 */
function runRowShape(runId) {
  const row = db.prepare('SELECT * FROM book_source_checks WHERE run_id = ?').get(runId);
  assert.ok(row, '应有落库行');
  return {
    source_name: row.source_name,
    status: row.status,
    reason_code: row.reason_code,
    stage: row.stage,
    probe_level: row.probe_level,
    host: row.host,
    l2_host: row.l2_host,
    http_status_l1: row.http_status_l1,
    http_status_l2: row.http_status_l2,
    attempts_l1: row.attempts_l1,
    attempts_l2: row.attempts_l2,
    redirects: row.redirects,
    body_bytes: row.body_bytes,
    truncated: row.truncated,
    trigger: row.trigger,
  };
}

function recordsOf(lines, message) {
  return lines.map((line) => JSON.parse(line)).filter((record) => record.message === message);
}

/* 直调 probeBookSourceEntry 并对全对象快照（hash 由书源 URL 推导）。 */
async function expectEntryResult(source, overrides) {
  const result = await probeBookSourceEntry(source, { trigger: 'single', runId: 's417-d2-run' });
  expectItem(result, itemExpect({ hash: hashOfUrl(source.url), ...overrides }));
  return result;
}

/* D1 共用的探针结果构造：l1/l2 指标取可区分值以锁定字段归属。 */
const L1_PASS = {
  kind: 'pass',
  reasonCode: '',
  httpStatus: 201,
  attempts: 2,
  redirects: 3,
  host: 's417-l1.test',
  bodyBytes: 111,
  truncated: false,
};
const L1_PASS_MERGED = {
  httpStatusL1: 201,
  attemptsL1: 2,
  redirects: 3,
  bodyBytes: 111,
  host: 's417-l1.test',
};
const l2Probe = (kind, reasonCode, httpStatus) => ({
  kind,
  reasonCode,
  httpStatus,
  attempts: 1,
  redirects: 7,
  host: 's417-l2.test',
  bodyBytes: 222,
  truncated: true,
});

/* D2b 端到端矩阵：L1 hard-http（404/410/5xx，5xx 重试一次）× L2 三态的期望形状。 */
const HARD_L1_SPECS = [
  ['http_404', 404, 1],
  ['http_410', 410, 1],
  ['http_5xx', 500, 2],
];
const HARD_L2_SPECS = {
  pass: {
    status: 'unknown',
    reasonCode: 'l1_failed_l2_ok',
    stage: 'l2',
    bodyBytes: 4,
    l2Status: 200,
    l2Body: 'search ok',
  },
  suspect: {
    status: 'suspect',
    reasonCode: null,
    stage: 'l1',
    bodyBytes: 4,
    l2Status: 404,
    l2Body: 'search miss',
  },
  unknown: {
    status: 'unknown',
    reasonCode: 'rate_limited',
    stage: 'l2',
    bodyBytes: 14,
    l2Status: 429,
    l2Body: 'search limited',
  },
};

test('D1a 组合判定：无 L1 基线与 L1 pass 分支的全对象键序与值', () => {
  expectCombo({}, comboExpect());
  expectCombo({ l1: L1_PASS }, comboExpect({ status: 'pass', reasonCode: '', ...L1_PASS_MERGED }));
  expectCombo(
    { l1: L1_PASS, l2Unbuildable: true },
    comboExpect({
      status: 'unknown',
      reasonCode: 'l2_unbuildable',
      stage: 'l2',
      probeLevel: 'site_search',
      ...L1_PASS_MERGED,
    }),
  );
  const withL2 = (status, reasonCode, httpStatus) =>
    comboExpect({
      ...L1_PASS_MERGED,
      status,
      reasonCode,
      stage: 'l2',
      probeLevel: 'site_search',
      httpStatusL2: httpStatus,
      attemptsL2: 1,
      redirects: 7,
      bodyBytes: 222,
      truncated: true,
      l2Host: 's417-l2.test',
    });
  expectCombo(
    { l1: L1_PASS, l2: l2Probe('pass', '', 200), l2Applicable: true },
    withL2('pass', '', 200),
  );
  expectCombo(
    { l1: L1_PASS, l2: l2Probe('suspect', 'http_404', 404), l2Applicable: true },
    withL2('suspect', 'http_404', 404),
  );
  expectCombo(
    { l1: L1_PASS, l2: l2Probe('unknown', 'rate_limited', 429), l2Applicable: true },
    withL2('unknown', 'rate_limited', 429),
  );
});

test('D1b 组合判定：L1 hard-http × L2 三态的字段归属（bodyBytes/redirects 取 L1，L2 只补状态）', () => {
  const l1 = { ...L1_PASS, kind: 'suspect', reasonCode: 'http_404', httpStatus: 404, attempts: 1 };
  const merged = { ...L1_PASS_MERGED, httpStatusL1: 404, attemptsL1: 1 };
  expectCombo(
    { l1, l2Unbuildable: true },
    comboExpect({
      status: 'unknown',
      reasonCode: 'l2_unbuildable',
      stage: 'l2',
      probeLevel: 'site_search',
      ...merged,
    }),
  );
  expectCombo(
    { l1, l2: l2Probe('pass', '', 200), l2Applicable: true },
    comboExpect({
      status: 'unknown',
      reasonCode: 'l1_failed_l2_ok',
      stage: 'l2',
      probeLevel: 'site_search',
      httpStatusL2: 200,
      attemptsL2: 1,
      l2Host: 's417-l2.test',
      ...merged,
    }),
  );
  expectCombo(
    { l1, l2: l2Probe('suspect', 'http_5xx', 500), l2Applicable: true },
    comboExpect({
      status: 'suspect',
      reasonCode: 'http_404',
      stage: 'l1',
      probeLevel: 'site_search',
      httpStatusL2: 500,
      attemptsL2: 1,
      l2Host: 's417-l2.test',
      ...merged,
    }),
  );
  expectCombo(
    { l1, l2: l2Probe('unknown', 'rate_limited', 429), l2Applicable: true },
    comboExpect({
      ...merged,
      status: 'unknown',
      reasonCode: 'rate_limited',
      stage: 'l2',
      probeLevel: 'site_search',
      httpStatusL2: 429,
      attemptsL2: 1,
      bodyBytes: 222,
      truncated: true,
      l2Host: 's417-l2.test',
    }),
  );
});

test('D1c 组合判定：L1 软失败/unknown 兜底与空 reasonCode 回退 incomplete', () => {
  const l1 = {
    kind: 'suspect',
    reasonCode: 'connect_timeout',
    httpStatus: 0,
    attempts: 2,
    redirects: 3,
    host: 's417-l1.test',
    bodyBytes: 111,
    truncated: false,
  };
  const merged = {
    httpStatusL1: 0,
    attemptsL1: 2,
    redirects: 3,
    bodyBytes: 111,
    host: 's417-l1.test',
  };
  expectCombo({ l1 }, comboExpect({ status: 'suspect', reasonCode: 'connect_timeout', ...merged }));
  expectCombo(
    { l1, l2: l2Probe('pass', '', 200), l2Applicable: true },
    comboExpect({
      status: 'suspect',
      reasonCode: 'connect_timeout',
      probeLevel: 'site_search',
      ...merged,
    }),
  );
  const unknown = {
    ...l1,
    kind: 'unknown',
    reasonCode: 'http_403',
    httpStatus: 403,
    attempts: 1,
    redirects: 0,
    bodyBytes: 5,
  };
  expectCombo(
    { l1: unknown },
    comboExpect({
      status: 'unknown',
      reasonCode: 'http_403',
      httpStatusL1: 403,
      attemptsL1: 1,
      bodyBytes: 5,
      host: 's417-l1.test',
    }),
  );
  expectCombo(
    { l1: { ...unknown, reasonCode: '' } },
    comboExpect({
      status: 'unknown',
      reasonCode: 'incomplete',
      httpStatusL1: 403,
      attemptsL1: 1,
      bodyBytes: 5,
      host: 's417-l1.test',
    }),
  );
});

test('D2a L1 通过 × L2 三态与仅站点：全对象快照与 L2 占位符', async () => {
  const base = 'https://11.11.11.60';
  addCollection([
    bookSource(`${base}/l1-pass`, {
      bookSourceName: 'S417 D2 通过源',
      searchUrl: `${base}/search?q={{key}}`,
    }),
    bookSource(`${base}/l1-site`, { bookSourceName: 'S417 D2 仅站点源' }),
  ]);
  const [passSource, siteSource] = sourcesByName('S417 D2 通过源', 'S417 D2 仅站点源');
  const specs = [
    ['pass', 200, '', 9],
    ['suspect', 404, 'http_404', 11],
    ['unknown', 429, 'rate_limited', 14],
  ];
  const bodies = { pass: 'search ok', suspect: 'search miss', unknown: 'search limited' };
  for (const [kind, status, reasonCode, bodyBytes] of specs) {
    fetchStub.reset();
    fetchStub.handler = async (url) =>
      url.includes('/search') ? textResponse(bodies[kind], { status }) : textResponse('ok');
    await expectEntryResult(passSource, {
      name: 'S417 D2 通过源',
      status: kind,
      reasonCode,
      stage: 'l2',
      probeLevel: 'site_search',
      host: '11.11.11.60',
      l2Host: '11.11.11.60',
      httpStatusL1: 200,
      httpStatusL2: status,
      attemptsL1: 1,
      attemptsL2: 1,
      bodyBytes,
    });
    assert.ok(
      fetchStub.log.some((call) => call.url.includes('%E6%B5%8B%E8%AF%95')),
      kind,
    );
  }
  fetchStub.reset();
  await expectEntryResult(siteSource, {
    name: 'S417 D2 仅站点源',
    status: 'pass',
    host: '11.11.11.60',
    httpStatusL1: 200,
    attemptsL1: 1,
    bodyBytes: 2,
  });
  assert.equal(fetchStub.log.length, 1);
});

test('D2b L1 hard-http × L2 三态：全对象快照（500 重试后 attemptsL1=2）', async () => {
  const base = 'https://11.11.11.61';
  addCollection([
    bookSource(`${base}/hard-l1`, {
      bookSourceName: 'S417 D2B 硬失败源',
      searchUrl: `${base}/search?q={{key}}`,
    }),
  ]);
  const [hardSource] = sourcesByName('S417 D2B 硬失败源');
  for (const [l1Reason, l1Status, attemptsL1] of HARD_L1_SPECS) {
    for (const l2Spec of Object.values(HARD_L2_SPECS)) {
      fetchStub.reset();
      fetchStub.handler = async (url) =>
        url.includes('/search')
          ? textResponse(l2Spec.l2Body, { status: l2Spec.l2Status })
          : textResponse('hard', { status: l1Status });
      await expectEntryResult(hardSource, {
        name: 'S417 D2B 硬失败源',
        status: l2Spec.status,
        reasonCode: l2Spec.reasonCode || l1Reason,
        stage: l2Spec.stage,
        probeLevel: 'site_search',
        host: '11.11.11.61',
        l2Host: '11.11.11.61',
        httpStatusL1: l1Status,
        httpStatusL2: l2Spec.l2Status,
        attemptsL1,
        attemptsL2: 1,
        bodyBytes: l2Spec.bodyBytes,
      });
    }
  }
});

test('D2c 不可探测分支：ftp/模板/JS/超长/userinfo 全对象快照且 host 回退 safeHost', async () => {
  const base = 'https://11.11.11.62';
  addCollection([
    bookSource('ftp://11.11.11.62/ftp', { bookSourceName: 'S417 FTP 源' }),
    bookSource(`${base}/{{key}}/tpl`, { bookSourceName: 'S417 模板源' }),
    bookSource(`${base}/@js:java.ajax()`, { bookSourceName: 'S417 JS 源' }),
    bookSource('https://s417-user:pass@11.11.11.62/creds', { bookSourceName: 'S417 凭据源' }),
  ]);
  const noTarget = [
    ['S417 FTP 源', 'no_probe_target'],
    ['S417 模板源', 'no_probe_target'],
    ['S417 JS 源', 'no_probe_target'],
    ['S417 凭据源', 'invalid_url'],
  ];
  const sources = sourcesByName(...noTarget.map(([name]) => name));
  for (let index = 0; index < noTarget.length; index += 1) {
    const [name, reasonCode] = noTarget[index];
    fetchStub.reset();
    const result = await probeBookSourceEntry(sources[index], {
      trigger: 'single',
      runId: 's417-d2-run',
    });
    expectItem(
      result,
      itemExpect({
        hash: hashOfUrl(sources[index].url),
        name,
        status: 'unknown',
        reasonCode,
        host: '11.11.11.62',
      }),
    );
    assert.equal(fetchStub.log.length, 0, name);
  }
});

test('D2d 提前返回：取消/批次超时不发起请求，配置了 searchUrl 仍回落 probeLevel=site', async () => {
  const base = 'https://11.11.11.62';
  addCollection([
    bookSource(`${base}/cancelled`, {
      bookSourceName: 'S417 取消源',
      searchUrl: `${base}/search?q={{key}}`,
    }),
    bookSource(`${base}/incomplete`, { bookSourceName: 'S417 中断源' }),
  ]);
  const [cancelledSource, incompleteSource] = sourcesByName('S417 取消源', 'S417 中断源');
  const cancelled = await probeBookSourceEntry(cancelledSource, {
    trigger: 'single',
    runId: 's417-d2-run',
    isCancelled: () => true,
  });
  expectItem(
    cancelled,
    itemExpect({
      hash: hashOfUrl(`${base}/cancelled`),
      name: 'S417 取消源',
      status: 'unknown',
      reasonCode: 'cancelled',
      host: '11.11.11.62',
      attemptsL1: 1,
    }),
  );
  const incomplete = await probeBookSourceEntry(incompleteSource, {
    trigger: 'single',
    runId: 's417-d2-run',
    isRunTimedOut: () => true,
  });
  expectItem(
    incomplete,
    itemExpect({
      hash: hashOfUrl(`${base}/incomplete`),
      name: 'S417 中断源',
      status: 'unknown',
      reasonCode: 'incomplete',
      host: '11.11.11.62',
      attemptsL1: 1,
    }),
  );
  assert.equal(fetchStub.log.length, 0);
});

test('D2e l2_unbuildable 端到端：L1 pass/404 均归 l2_unbuildable 且不请求 L2', async () => {
  addCollection([
    bookSource('https://11.11.11.63/ub-pass', {
      bookSourceName: 'S417 UB 通过源',
      searchUrl: 'https://11.11.11.63:99999/search?q={{key}}',
    }),
    bookSource('https://11.11.11.63/ub-miss', {
      bookSourceName: 'S417 UB 失配源',
      searchUrl: 'https://11.11.11.63:99999/search?q={{key}}',
    }),
  ]);
  const [ubPass, ubMiss] = sourcesByName('S417 UB 通过源', 'S417 UB 失配源');
  fetchStub.handler = async (url) =>
    url.includes('/ub-miss') ? textResponse('hard', { status: 404 }) : textResponse('ok');
  await expectEntryResult(ubPass, {
    name: 'S417 UB 通过源',
    status: 'unknown',
    reasonCode: 'l2_unbuildable',
    stage: 'l2',
    probeLevel: 'site_search',
    host: '11.11.11.63',
    httpStatusL1: 200,
    attemptsL1: 1,
    bodyBytes: 2,
  });
  await expectEntryResult(ubMiss, {
    name: 'S417 UB 失配源',
    status: 'unknown',
    reasonCode: 'l2_unbuildable',
    stage: 'l2',
    probeLevel: 'site_search',
    host: '11.11.11.63',
    httpStatusL1: 404,
    attemptsL1: 1,
    bodyBytes: 4,
  });
  assert.equal(fetchStub.log.filter((call) => call.url.includes('/search')).length, 0);
});

test('D2f 超长书源 URL 在合集解析层被整包拒绝：universe 为空且登记 parseError', () => {
  addCollection([
    bookSource(`https://11.11.11.62/${'x'.repeat(2100)}`, { bookSourceName: 'S417 超长源' }),
  ]);
  const universe = buildBookSourceUniverse({ resourceIds: null });
  assert.equal(universe.sources.length, 0);
  assert.equal(universe.parseErrorCount, 1);
  assert.deepEqual(
    universe.collections.map((collection) => collection.parseError),
    [true],
  );
  // 条目级 no_probe_target 的超长分支由既有 analyzeBookSourceTarget 用例锁定（不经合集）。
});

test('D3 五跳重定向链端到端：redirects=5、httpStatusL1=200、attemptsL1=1', async () => {
  fetchStub.handler = async (url) => {
    const step = Number(/\/d3-(\d+)$/.exec(url)[1]);
    if (step < 5) return redirectResponse(`https://11.11.11.16/d3-${step + 1}`);
    return textResponse('ok');
  };
  const collection = addCollection([
    bookSource('https://11.11.11.16/d3-0', { bookSourceName: 'S417 D3 链源' }),
  ]);
  const started = await startBookSourceCheckRun({
    scope: { mode: 'selected', resourceIds: [collection.id] },
  });
  const run = await waitRun(started.runId);
  assert.equal(run.checked, 1);
  assert.equal(run.passed, 1);
  assert.equal(fetchStub.log.length, 6);
  assert.deepEqual(runRowShape(started.runId), {
    source_name: 'S417 D3 链源',
    status: 'pass',
    reason_code: '',
    stage: 'l1',
    probe_level: 'site',
    host: '11.11.11.16',
    l2_host: '',
    http_status_l1: 200,
    http_status_l2: 0,
    attempts_l1: 1,
    attempts_l2: 0,
    redirects: 5,
    body_bytes: 2,
    truncated: 0,
    trigger: 'batch',
  });
});

test('E0 批次上限常量：单批 200 条、请求 800 次（行为边界由既有套件锁定）', () => {
  assert.equal(BOOK_SOURCE_CHECK_MAX_SOURCES, 200);
  assert.equal(BOOK_SOURCE_CHECK_MAX_REQUESTS, 800);
});

function trackedHandler(delayMs) {
  let active = 0;
  const tracker = { maxActive: 0 };
  fetchStub.handler = async (url, options) => {
    active += 1;
    tracker.maxActive = Math.max(tracker.maxActive, active);
    try {
      await delay(delayMs, options.signal);
      return textResponse('ok');
    } finally {
      active -= 1;
    }
  };
  return tracker;
}

test('E1 workers=min(4,n)：小队列并发上界随 n 收缩', async () => {
  for (const count of [1, 2, 3]) {
    const tracker = trackedHandler(40);
    const collection = addCollection(
      Array.from({ length: count }, (_, index) =>
        bookSource(`https://11.11.11.63/e1-${count}-${index}`, {
          bookSourceName: `S417 E1 ${count}-${index}`,
        }),
      ),
    );
    const started = await startBookSourceCheckRun({
      scope: { mode: 'selected', resourceIds: [collection.id] },
    });
    const run = await waitRun(started.runId);
    assert.equal(run.checked, count, `n=${count}`);
    assert.ok(tracker.maxActive <= count, `n=${count} maxActive=${tracker.maxActive}`);
    assert.ok(tracker.maxActive >= Math.min(2, count), `n=${count} maxActive=${tracker.maxActive}`);
  }
});

test('E1b n=8 时并发上界仍为 4', async () => {
  const tracker = trackedHandler(40);
  const collection = addCollection(
    Array.from({ length: 8 }, (_, index) =>
      bookSource(`https://11.11.11.64/e1b-${index}`, { bookSourceName: `S417 E1B ${index}` }),
    ),
  );
  const started = await startBookSourceCheckRun({
    scope: { mode: 'selected', resourceIds: [collection.id] },
  });
  const run = await waitRun(started.runId);
  assert.equal(run.checked, 8);
  assert.ok(tracker.maxActive <= 4, `maxActive=${tracker.maxActive}`);
  assert.ok(tracker.maxActive >= 2, `maxActive=${tracker.maxActive}`);
});

test('E2 单条落库失败隔离：仅该条转 incomplete，其余继续，异常只 warn 一次且去 URL', async () => {
  const lines = [];
  const logger = createLogger({ sink: (line) => lines.push(line) });
  const collection = addCollection(
    Array.from({ length: 6 }, (_, index) =>
      bookSource(`https://11.11.11.65/e2-${index}`, { bookSourceName: `S417 隔离源 ${index + 1}` }),
    ),
  );
  db.exec(`CREATE TEMP TRIGGER s417_e2_block BEFORE INSERT ON book_source_checks
    WHEN NEW.source_name = 'S417 隔离源 2' AND NEW.status = 'pass'
    BEGIN SELECT RAISE(ABORT, 's417 blocked https://s417-evil.example.test/p/tok-e2?token=tok-q-e2'); END;`);
  let started;
  try {
    started = await startBookSourceCheckRun({
      scope: { mode: 'selected', resourceIds: [collection.id] },
      logger,
    });
    await waitRun(started.runId);
  } finally {
    db.exec('DROP TRIGGER IF EXISTS s417_e2_block;');
  }
  const run = getBookSourceCheckRun(started.runId);
  assert.deepEqual(
    {
      finished: run.finished,
      checked: run.checked,
      passed: run.passed,
      suspect: run.suspect,
      unknown: run.unknown,
      notStarted: run.notStarted,
    },
    { finished: true, checked: 6, passed: 5, suspect: 0, unknown: 1, notStarted: 0 },
  );
  const row = db
    .prepare(
      "SELECT status, reason_code FROM book_source_checks WHERE source_name = 'S417 隔离源 2'",
    )
    .get();
  assert.deepEqual({ ...row }, { status: 'unknown', reason_code: 'incomplete' });
  const warns = recordsOf(lines, '书源体检单条探测异常');
  assert.equal(warns.length, 1);
  assert.equal(warns[0].level, 'warn');
  assert.equal(warns[0].module, 'book-source-check');
  assert.equal(warns[0].context.runId, started.runId);
  assert.match(warns[0].context.error, /\[url\]/);
  assert.equal(lines.join('\n').includes('tok-e2'), false);
});

test('E3a 通知阈值：达阈值派发一次且 payload 全等，低于条数/占比阈值零派发', () => {
  const sent = [];
  const dispatch = (payload) => sent.push(payload);
  const state = {
    runId: 's417-e3',
    checked: 10,
    passed: 6,
    suspect: 4,
    suspectCollections: ['S417 合集甲', 'S417 合集乙'],
  };
  __test.notifyCompletedRun(state, { dispatch });
  assert.deepEqual(sent, [
    buildBookSourceNotification({
      checked: 10,
      passed: 6,
      suspect: 4,
      collectionNames: ['S417 合集甲', 'S417 合集乙'],
    }),
  ]);
  // 阈值判定在 notifyCompletedRun 内；cancelled/timedOut/capReached/notStarted 的抑制在
  // executeRun 尾部，由 E3b/E3c/E3d 的真实批次覆盖。
  const belowThreshold = [
    { ...state, passed: 9, suspect: 1, suspectCollections: [] },
    { ...state, passed: 2, suspect: 1, suspectCollections: [] },
    { ...state, passed: 0, suspect: 0, suspectCollections: [] },
  ];
  for (const variant of belowThreshold) {
    sent.length = 0;
    __test.notifyCompletedRun(variant, { dispatch });
    assert.equal(sent.length, 0, JSON.stringify(variant));
  }
});

test('E3b 真实批次通知：达标完成经 webhook 派发一次且合集名去重，取消批次零派发', async () => {
  createChannel({
    name: 'S417 通知渠道',
    type: 'webhook',
    enabled: true,
    allowPrivate: false,
    url: 'https://12.12.12.12/hook',
    events: ['book_source_check_failed'],
  });
  const good = (id) =>
    bookSource(`https://11.11.11.66/ok-${id}`, { bookSourceName: `S417 通知通过 ${id}` });
  const bad = (id) =>
    bookSource(`https://11.11.11.66/bad-${id}`, { bookSourceName: `S417 通知失效 ${id}` });
  const first = addCollection([good('a1'), good('a2'), bad('a1'), bad('a2')], {
    name: 'S417 通知合集甲',
  });
  const second = addCollection(
    [bad('b1'), bad('b2'), good('b1'), good('b2'), good('b3'), good('b4')],
    { name: 'S417 通知合集乙' },
  );
  fetchStub.handler = async (url) =>
    url.includes('/bad-') ? textResponse('missing', { status: 404 }) : textResponse('ok');
  const started = await startBookSourceCheckRun({
    scope: { mode: 'selected', resourceIds: [first.id, second.id] },
  });
  const run = await waitRun(started.runId);
  assert.deepEqual(
    { checked: run.checked, passed: run.passed, suspect: run.suspect },
    { checked: 10, passed: 6, suspect: 4 },
  );
  await waitForNotificationsIdle(5000);
  const deliveries = listDeliveries({ limit: 10 });
  assert.equal(deliveries.items.length, 1);
  assert.equal(deliveries.items[0].eventType, 'book_source_check_failed');
  assert.equal(deliveries.items[0].result, 'success');
  assert.equal(fetchStub.webhookBodies.length, 1);
  const hookBody = fetchStub.webhookBodies[0];
  assert.ok(hookBody.includes('book_source_check_failed'));
  for (const name of ['S417 通知合集甲', 'S417 通知合集乙']) {
    assert.equal(hookBody.split(name).length - 1, 1, name);
  }

  db.exec('DELETE FROM notification_deliveries');
  db.exec('DELETE FROM notification_event_state');
  fetchStub.reset();
  fetchStub.handler = async (url, options) => {
    await delay(150, options.signal);
    return textResponse('ok');
  };
  const cancelledRun = await startBookSourceCheckRun({
    scope: { mode: 'selected', resourceIds: [first.id, second.id] },
  });
  cancelBookSourceCheckRun(cancelledRun.runId);
  await waitRun(cancelledRun.runId);
  await waitForNotificationsIdle(5000);
  assert.equal(listDeliveries({ limit: 10 }).items.length, 0);
});

test('E3c 请求上限批次（capReached）零派发', async () => {
  createChannel({
    name: 'S417 上限通知渠道',
    type: 'webhook',
    enabled: true,
    allowPrivate: false,
    url: 'https://12.12.12.12/hook',
    events: ['book_source_check_failed'],
  });
  const collection = addCollection(
    Array.from({ length: 140 }, (_, index) =>
      bookSource(`https://11.11.11.67/cap-${index}`, { bookSourceName: `S417 上限源 ${index}` }),
    ),
  );
  fetchStub.handler = async () => redirectResponse('/cap-loop');
  const started = await startBookSourceCheckRun({
    scope: { mode: 'selected', resourceIds: [collection.id] },
  });
  const run = await waitRun(started.runId, 20_000);
  assert.equal(run.requestCount, 800);
  assert.ok(run.notStarted > 0);
  assert.equal(run.checked + run.notStarted, 140);
  await waitForNotificationsIdle(5000);
  assert.equal(listDeliveries({ limit: 10 }).items.length, 0);
});

test('E3d 批次超时（timedOut）零派发', async () => {
  createChannel({
    name: 'S417 超时通知渠道',
    type: 'webhook',
    enabled: true,
    allowPrivate: false,
    url: 'https://12.12.12.12/hook',
    events: ['book_source_check_failed'],
  });
  const collection = addCollection(
    Array.from({ length: 6 }, (_, index) =>
      bookSource(`https://11.11.11.73/td-${index}`, { bookSourceName: `S417 超时源 ${index}` }),
    ),
  );
  bsc.setBookSourceCheckTimingForTest({ runBudgetMs: 70, sourceBudgetMs: 2000 });
  fetchStub.handler = async (url, options) => {
    await delay(300, options.signal);
    return textResponse('ok');
  };
  const started = await startBookSourceCheckRun({
    scope: { mode: 'selected', resourceIds: [collection.id] },
  });
  const run = await waitRun(started.runId);
  assert.equal(run.timedOut, true);
  assert.ok(run.checked < 6);
  await waitForNotificationsIdle(5000);
  assert.equal(listDeliveries({ limit: 10 }).items.length, 0);
});

test('E4a 取消语义：首次取消生效并落库，在飞条目转 cancelled，重复取消幂等', async () => {
  fetchStub.handler = async (url, options) => {
    await delay(150, options.signal);
    return textResponse('ok');
  };
  const collection = addCollection(
    Array.from({ length: 6 }, (_, index) =>
      bookSource(`https://11.11.11.68/e4-${index}`, { bookSourceName: `S417 取消源 ${index}` }),
    ),
  );
  const started = await startBookSourceCheckRun({
    scope: { mode: 'selected', resourceIds: [collection.id] },
  });
  const first = cancelBookSourceCheckRun(started.runId);
  assert.deepEqual(first, { runId: started.runId, cancelled: true });
  assert.equal(
    db.prepare('SELECT cancelled FROM book_source_check_runs WHERE run_id = ?').get(started.runId)
      .cancelled,
    1,
  );
  const repeat = cancelBookSourceCheckRun(started.runId);
  assert.deepEqual(repeat, { runId: started.runId, cancelled: true });
  const run = await waitRun(started.runId);
  assert.equal(run.cancelled, true);
  assert.ok(run.checked < 6);
  assert.equal(run.checked + run.notStarted, 6);
  const rows = db
    .prepare('SELECT status, reason_code FROM book_source_checks WHERE run_id = ?')
    .all(started.runId);
  assert.equal(rows.length, run.checked);
  for (const row of rows) assert.deepEqual([row.status, row.reason_code], ['unknown', 'cancelled']);
});

test('E4b 取消分支：已结束 409、不存在 404、仅余库表行 409 已中断', async () => {
  fetchStub.handler = async () => textResponse('ok');
  const collection = addCollection([
    bookSource('https://11.11.11.69/e4b', { bookSourceName: 'S417 E4B 源' }),
  ]);
  const started = await startBookSourceCheckRun({
    scope: { mode: 'selected', resourceIds: [collection.id] },
  });
  await waitRun(started.runId);
  // cancelBookSourceCheckRun 为同步函数：三个拒绝分支都同步抛 HttpError。
  assert.throws(
    () => cancelBookSourceCheckRun(started.runId),
    (err) => err instanceof HttpError && err.status === 409 && err.message === '体检批次已结束',
  );
  assert.throws(
    () => cancelBookSourceCheckRun('s417-not-exist'),
    (err) =>
      err instanceof HttpError && err.status === 404 && err.message === '体检批次不存在或已过期',
  );
  db.prepare(
    `INSERT INTO book_source_check_runs
      (run_id, trigger, scope_mode, scope_resource_ids, scope_names, started_at,
       total, checked, passed, suspect, unknown, not_started, cancelled, timed_out,
       interrupted, request_count, duration_ms, skipped_resources, created_at)
     VALUES ('s417-e4b-raw', 'manual', 'all', '[]', '[]', ?, 3, 1, 1, 0, 0, 2, 0, 0, 0, 1, 10, '[]', ?)`,
  ).run(new Date().toISOString(), new Date().toISOString());
  assert.throws(
    () => cancelBookSourceCheckRun('s417-e4b-raw'),
    (err) =>
      err instanceof HttpError &&
      err.status === 409 &&
      err.message === '体检批次已中断，请重新发起',
  );
});

test('E5 运行中 409：activeRuns 不被覆盖，原批次可查询，结束后可再发起', async () => {
  fetchStub.handler = async (url, options) => {
    await delay(150, options.signal);
    return textResponse('ok');
  };
  const collection = addCollection(
    Array.from({ length: 6 }, (_, index) =>
      bookSource(`https://11.11.11.70/e5-${index}`, { bookSourceName: `S417 E5 源 ${index}` }),
    ),
  );
  const first = await startBookSourceCheckRun({
    scope: { mode: 'selected', resourceIds: [collection.id] },
  });
  await assert.rejects(
    startBookSourceCheckRun({ scope: { mode: 'selected', resourceIds: [collection.id] } }),
    (err) => err instanceof HttpError && err.status === 409,
  );
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM book_source_check_runs').get().count, 1);
  const estimate = estimateBookSourceCheckScope({
    mode: 'selected',
    resourceIds: [collection.id],
  });
  assert.equal(estimate.activeRun.runId, first.runId);
  assert.equal(getBookSourceCheckRun(first.runId).finished, false);
  cancelBookSourceCheckRun(first.runId);
  await waitRun(first.runId);
  fetchStub.handler = async () => textResponse('ok');
  const second = await startBookSourceCheckRun({
    scope: { mode: 'selected', resourceIds: [collection.id] },
  });
  assert.notEqual(second.runId, first.runId);
  await waitRun(second.runId);
});

test('E6 自动体检 tick：并发重入 skipped busy，运行中 skipped active 且不新建批次', async () => {
  setSetting('book_source_check_auto', '1');
  const collection = addCollection([
    bookSource('https://11.11.11.71/e6-a', { bookSourceName: 'S417 E6 A 源' }),
    bookSource('https://11.11.11.71/e6-b', { bookSourceName: 'S417 E6 B 源' }),
  ]);
  const firstTick = runBookSourceAutoTickForTest({ now: Date.now() });
  const secondTick = runBookSourceAutoTickForTest({ now: Date.now() });
  assert.deepEqual(await secondTick, { skipped: 'busy' });
  const started = await firstTick;
  assert.equal(started.started, true);
  await waitRun(started.run.runId);
  assert.equal(
    db.prepare("SELECT COUNT(*) AS count FROM book_source_check_runs WHERE trigger = 'auto'").get()
      .count,
    1,
  );

  db.exec('DELETE FROM book_source_check_runs');
  fetchStub.handler = async (url, options) => {
    await delay(150, options.signal);
    return textResponse('ok');
  };
  const manual = await startBookSourceCheckRun({
    scope: { mode: 'selected', resourceIds: [collection.id] },
  });
  assert.deepEqual(await runBookSourceAutoTickForTest({ now: Date.now() }), {
    skipped: 'active',
  });
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM book_source_check_runs').get().count, 1);
  cancelBookSourceCheckRun(manual.runId);
  await waitRun(manual.runId);
});

test('E7 stopBookSourceChecks：在飞批次转 cancelled，关停后可正常发起新批次', async () => {
  fetchStub.handler = async (url, options) => {
    await delay(150, options.signal);
    return textResponse('ok');
  };
  const collection = addCollection(
    Array.from({ length: 6 }, (_, index) =>
      bookSource(`https://11.11.11.72/e7-${index}`, { bookSourceName: `S417 E7 源 ${index}` }),
    ),
  );
  const started = await startBookSourceCheckRun({
    scope: { mode: 'selected', resourceIds: [collection.id] },
  });
  stopBookSourceChecks();
  const run = await waitRun(started.runId);
  assert.equal(run.cancelled, true);
  assert.ok(run.checked < 6);
  const rows = db
    .prepare('SELECT status, reason_code FROM book_source_checks WHERE run_id = ?')
    .all(started.runId);
  assert.ok(rows.length > 0);
  for (const row of rows) assert.deepEqual([row.status, row.reason_code], ['unknown', 'cancelled']);
  fetchStub.handler = async () => textResponse('ok');
  const next = await startBookSourceCheckRun({
    scope: { mode: 'selected', resourceIds: [collection.id] },
  });
  await waitRun(next.runId);
  assert.equal(getBookSourceCheckRun(next.runId).cancelled, false);
});
