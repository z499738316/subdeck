/* S4-22 C1（AC-03）：频道抽检 probeChannel / runChannelSampling 特征矩阵。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addTvbox,
  checkRows,
  checks,
  db,
  freshState,
  hangingHandler,
  jsonResponse,
  resetWorld,
  restoreWorld,
  setTiming,
  streamResponse,
  textResponse,
  waitRun,
  world,
} from './helpers/s422-tvbox-world.js';

test.after(restoreWorld);
test.beforeEach(() => {
  resetWorld();
  setTiming();
});

function m3u(count, { ftp = 0, host = '11.11.63' } = {}) {
  const lines = ['#EXTM3U'];
  for (let index = 1; index <= count; index += 1) {
    const scheme = ftp && index <= ftp ? 'ftp' : 'http';
    lines.push(`#EXTINF:-1 tvg-id="c${index}" group-title="G",CCTV${index}`);
    lines.push(`${scheme}://${host}.${index % 250}/ch/${index}.m3u8`);
  }
  return lines.join('\n');
}

function liveResource(lists, { channelHandler = null } = {}) {
  const content = {
    lives: lists.map((list, index) => ({
      name: `直播 ${index + 1}`,
      url: `http://11.11.64.1/l${index}.m3u`,
    })),
  };
  addTvbox(content);
  world.probeHandler = async (url, options = {}) => {
    const listMatch = /\/l(\d+)\.m3u$/.exec(url);
    if (listMatch) {
      return textResponse(lists[Number(listMatch[1])], {
        headers: { 'content-type': 'text/plain' },
      });
    }
    if (url.includes('/ch/')) {
      if (channelHandler) return channelHandler(url, options);
      return textResponse('seg', { status: 200 });
    }
    return jsonResponse({ sites: [{ key: 'a' }] });
  };
}

async function startSampledRun(lists, overrides = {}) {
  liveResource(lists, overrides);
  const started = await checks.startTvboxCheckRun({
    scope: { mode: 'all' },
    sampleChannels: true,
  });
  return started;
}

function channelFetchCount() {
  return world.fetchLog.filter((entry) => entry.url.includes('/ch/')).length;
}

function reachableCounts(runId) {
  const grouped = {};
  for (const row of db
    .prepare('SELECT reachable FROM tvbox_live_channels WHERE run_id = ?')
    .all(String(runId))) {
    grouped[row.reachable] = (grouped[row.reachable] || 0) + 1;
  }
  return grouped;
}

async function waitForChannelFetch(count) {
  for (let index = 0; index < 500; index += 1) {
    if (channelFetchCount() >= count) return;
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  throw new Error('S4-22 频道抽检未发起');
}

test('C01 probeChannel 状态分类全矩阵', async () => {
  const cases = [
    [200, 'pass'],
    [404, 'suspect'],
    [410, 'suspect'],
    [500, 'suspect'],
    [502, 'suspect'],
    [401, 'unknown'],
    [403, 'unknown'],
    [429, 'unknown'],
    [418, 'unknown'],
  ];
  for (const [status, expected] of cases) {
    resetWorld();
    setTiming();
    world.probeHandler = async () => textResponse('seg', { status });
    const result = await checks.__test.probeChannel(
      'http://11.11.65.1/a.m3u8',
      freshState(),
      null,
      Date.now() + 1000,
    );
    assert.equal(result, expected, String(status));
  }
});

test('C01b location 缺失 / 非法 / 异常 / SSRF 拒绝', async () => {
  for (const [label, handler] of [
    ['missing-location', async () => new Response('r', { status: 302 })],
    [
      'invalid-location',
      async () => textResponse('r', { status: 302, headers: { location: 'http://[' } }),
    ],
    ['fetch-error', async () => Promise.reject(new Error('s422 channel failure'))],
  ]) {
    resetWorld();
    setTiming();
    world.probeHandler = handler;
    assert.equal(
      await checks.__test.probeChannel(
        'http://11.11.65.4/a.m3u8',
        freshState(),
        null,
        Date.now() + 1000,
      ),
      'unknown',
      label,
    );
  }

  resetWorld();
  setTiming();
  assert.equal(
    await checks.__test.probeChannel(
      'http://192.168.9.9/a.m3u8',
      freshState(),
      null,
      Date.now() + 1000,
    ),
    'unknown',
    'SSRF 拒绝一律 unknown，不细分原因',
  );
  assert.equal(
    await checks.__test.probeChannel(
      'http://u:p@11.11.65.5/a.m3u8',
      freshState(),
      null,
      Date.now() + 1000,
    ),
    'unknown',
    'userinfo 拒绝',
  );
  assert.equal(world.fetchLog.length, 0);
});

test('C01c 跟随一次 302 后成功，逐跳取消 body', async () => {
  const state = freshState();
  world.probeHandler = async (url) =>
    url.endsWith('/start.m3u8')
      ? streamResponse([new TextEncoder().encode('redirect')], {
          status: 302,
          headers: { location: 'http://11.11.65.2/final.m3u8' },
          url,
        }).response
      : streamResponse([new TextEncoder().encode('seg')], { status: 200, url }).response;
  const result = await checks.__test.probeChannel(
    'http://11.11.65.1/start.m3u8',
    state,
    null,
    Date.now() + 1000,
  );
  assert.equal(result, 'pass');
  assert.equal(world.fetchLog.length, 2);
  assert.equal(state.requestCount, 2);
  assert.deepEqual(
    world.fetchLog.map((entry) => entry.url),
    ['http://11.11.65.1/start.m3u8', 'http://11.11.65.2/final.m3u8'],
  );
  assert.equal(world.events.filter((event) => event.kind === 'body-cancel').length, 2);
});

test('C01d 满 5 次重定向共 6 请求后 unknown，不再取第七跳', async () => {
  const state = freshState();
  world.probeHandler = async (url) => {
    const hop = Number(url.match(/\/(\d+)\.m3u8$/)[1]);
    return streamResponse([new TextEncoder().encode('redirect')], {
      status: 302,
      headers: { location: `http://11.11.65.3/${hop + 1}.m3u8` },
      url,
    }).response;
  };
  const result = await checks.__test.probeChannel(
    'http://11.11.65.3/0.m3u8',
    state,
    null,
    Date.now() + 1000,
  );
  assert.equal(result, 'unknown');
  assert.equal(world.fetchLog.length, 6);
  assert.equal(state.requestCount, 6);
  assert.equal(state.capReached, undefined, '重定向上限不是请求预算耗尽');
  assert.equal(world.events.filter((event) => event.kind === 'body-cancel').length, 6);
});

test('C02 请求形状：range 头 / manual / 不下载正文', async () => {
  let observed = null;
  world.probeHandler = async (url) => {
    observed = streamResponse([new TextEncoder().encode('seg')], { status: 200, url });
    return observed.response;
  };
  const result = await checks.__test.probeChannel(
    'http://11.11.66.1/a.m3u8',
    freshState(),
    null,
    Date.now() + 1000,
  );
  assert.equal(result, 'pass');
  assert.equal(world.fetchLog.length, 1);
  const options = world.fetchLog[0].options;
  assert.equal(options.method, 'GET');
  assert.equal(options.redirect, 'manual');
  assert.deepEqual(options.headers, {
    'user-agent': checks.DEFAULT_TVBOX_UA,
    range: 'bytes=0-0',
  });
  assert.ok(options.signal instanceof AbortSignal);
  assert.equal(observed.observed.reads, 0, '不读取正文');
  assert.equal(observed.observed.cancelled, true, '收到响应即取消 body');
});

test('C03 频道超时与 deadline 取小', async () => {
  setTiming({ channelTimeoutMs: 40 });
  world.probeHandler = hangingHandler();
  const startedAt = Date.now();
  const result = await checks.__test.probeChannel(
    'http://11.11.67.1/a.m3u8',
    freshState(),
    null,
    Date.now() + 5000,
  );
  assert.equal(result, 'unknown');
  assert.ok(Date.now() - startedAt < 500, '按 channelTimeoutMs 及时返回');
  const count = world.fetchLog.length;
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(world.fetchLog.length, count, 'timer 已清理');

  const past = await checks.__test.probeChannel(
    'http://11.11.67.2/a.m3u8',
    freshState(),
    null,
    Date.now() - 1,
  );
  assert.equal(past, 'unknown');
  assert.equal(world.fetchLog.length, count, 'deadline 已过不再发请求');
});

test('C04 单列表 20 / 非 http(s) 跳过', async () => {
  const started = await startSampledRun([m3u(30, { ftp: 5 })]);
  const run = await waitRun(started.runId);
  assert.equal(run.sampleChannels, true);
  assert.equal(channelFetchCount(), 20, '单列表最多抽 20');
  const grouped = reachableCounts(started.runId);
  assert.equal(grouped.pass, 20);
  assert.equal(grouped.untested, 10, '5 个 ftp + 5 个超出名单的保持未抽检');
});

test('C04b 多列表总量 100 封顶', async () => {
  const started = await startSampledRun([m3u(30), m3u(30), m3u(30), m3u(30), m3u(30), m3u(30)]);
  const run = await waitRun(started.runId);
  assert.equal(run.sampleChannels, true);
  assert.equal(channelFetchCount(), 100, '总量最多 100');
  const grouped = reachableCounts(started.runId);
  assert.equal(grouped.pass, 100);
  assert.equal(grouped.untested, 80, '180 - 100 保持未抽检');
});

test('C04c 全部无效 URL 零请求', async () => {
  const started = await startSampledRun([m3u(12, { ftp: 12 })]);
  await waitRun(started.runId);
  assert.equal(channelFetchCount(), 0, '非 http(s) 频道不抽检');
  assert.deepEqual(reachableCounts(started.runId), { untested: 12 });
});

test('C05 抽检并发峰值 <= 4', async () => {
  setTiming({ channelTimeoutMs: 60 });
  const started = await startSampledRun([m3u(24)], {
    channelHandler: (url, options) => hangingHandler()(url, options),
  });
  const run = await waitRun(started.runId);
  assert.ok(world.peakInFlight <= 4, `峰值 ${world.peakInFlight} 超过 4`);
  assert.equal(run.finished, true);
});

test('C06 取消后抽检即停', async () => {
  setTiming({ channelTimeoutMs: 5000, runBudgetMs: 20000 });
  const started = await startSampledRun([m3u(60)], {
    channelHandler: (url, options) => hangingHandler()(url, options),
  });
  await waitForChannelFetch(1);
  checks.cancelTvboxCheckRun(started.runId);
  const run = await waitRun(started.runId);
  assert.equal(run.cancelled, true);
  const grouped = reachableCounts(started.runId);
  assert.ok((grouped.untested || 0) > 40, '取消后剩余频道不再抽检');
  assert.ok(channelFetchCount() < 20, '取消后不再取新频道');
});

test('C07 抽检回写失败不影响批次', async () => {
  const started = await startSampledRun([m3u(8)]);
  db.exec(`CREATE TEMP TRIGGER s422_block_reachable_update
    BEFORE UPDATE ON tvbox_live_channels BEGIN SELECT RAISE(ABORT, 's422 synthetic'); END;`);
  let run;
  try {
    run = await waitRun(started.runId);
  } finally {
    db.exec('DROP TRIGGER IF EXISTS s422_block_reachable_update;');
  }
  assert.equal(run.finished, true);
  assert.equal(run.checked, 1);
  assert.equal(run.unknown, 0);
  assert.equal(channelFetchCount(), 8, '抽检照常执行');
  assert.deepEqual(reachableCounts(started.runId), { untested: 8 }, '写失败被吞掉');
});

test('C08 抽检请求计入批次同一 requestCount', async () => {
  const started = await startSampledRun([m3u(6)]);
  const run = await waitRun(started.runId);
  assert.equal(run.requestCount, world.fetchLog.length, 'run 行 request_count 与实际 fetch 数一致');
  assert.equal(run.checked, 1);
  assert.equal(channelFetchCount(), 6);
});

test('C08b requestLimit = max(1200, 目标数*2)', async () => {
  setTiming({ retryDelayMs: 1, runBudgetMs: 30000, hostIntervalMs: 0 });
  const sites = [];
  for (let index = 1; index <= 605; index += 1) {
    sites.push({ name: `S${index}`, api: `http://11.11.68.${index % 250}/s${index}.json` });
  }
  addTvbox({ sites });
  world.probeHandler = async () => textResponse('x', { status: 500 });
  const started = await checks.startTvboxCheckRun({ scope: { mode: 'all' } });
  const run = await waitRun(started.runId, 30000);
  assert.equal(run.total, 605);
  assert.equal(run.notStarted, 0);
  assert.equal(run.requestCount, 1210, '605 目标 × 2 次尝试全部放行（上限 2×目标数 > 1200）');
  const rows = checkRows(started.runId);
  assert.equal(rows.length, 605);
  for (const row of rows) {
    assert.equal(row.status, 'suspect');
    assert.equal(row.reason_code, 'http_5xx');
    assert.equal(row.attempts, 2);
  }
});
