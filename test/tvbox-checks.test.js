import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-tvbox-checks-test-'));
process.env.DATA_DIR = dataDir;

const {
  applyResourceSync,
  db,
  insertResource,
  updateResourceTvboxTemplates,
} = await import('../src/db.js');
const {
  TVBOX_CHECK_MAX_RESOURCES,
  TVBOX_SAMPLE_MAX,
  buildTvboxNotification,
  buildTvboxUniverse,
  cancelTvboxCheckRun,
  extractTvboxTargets,
  getTvboxCheckDetail,
  getTvboxCheckRun,
  getTvboxCheckSummary,
  invalidateTvboxLiveChannels,
  listTvboxCheckRuns,
  markInterruptedTvboxRuns,
  parseTvboxLiveList,
  previewTvboxTemplates,
  purgeTvboxCheckData,
  resetTvboxCheckTimingForTest,
  setTvboxCheckTimingForTest,
  startTvboxCheckRun,
  __test,
} = await import('../src/tvbox-checks.js');
const { HttpError } = await import('../src/errors.js');
const loggerModule = await import('../src/infra/logger.js');

const originalFetch = globalThis.fetch;
let handler = async () => textResponse('ok');
let fetchLog = [];

globalThis.fetch = async (input, options = {}) => {
  const url = String(input);
  fetchLog.push({ url, options, at: Date.now() });
  return handler(url, options, fetchLog.length);
};

let resourceCounter = 0;

test.after(() => {
  globalThis.fetch = originalFetch;
  resetTvboxCheckTimingForTest();
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test.beforeEach(() => {
  db.exec('DELETE FROM tvbox_checks');
  db.exec('DELETE FROM tvbox_check_runs');
  db.exec('DELETE FROM tvbox_live_channels');
  db.exec('DELETE FROM resources');
  resetTvboxCheckTimingForTest();
  setTvboxCheckTimingForTest({
    requestTimeoutMs: 300,
    targetBudgetMs: 2000,
    runBudgetMs: 5000,
    retryDelayMs: 5,
    hostIntervalMs: 0,
    channelTimeoutMs: 200,
  });
  handler = async () => textResponse('ok');
  fetchLog = [];
});

function textResponse(body = 'ok', { status = 200, headers = {} } = {}) {
  return new Response(body, {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8', ...headers },
  });
}

function jsonResponse(body = '{}', status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function addTvbox(content, overrides = {}) {
  resourceCounter += 1;
  return insertResource({
    slug: `tvbox-${resourceCounter}`,
    name: overrides.name || `TVBox ${resourceCounter}`,
    kind: 'tvbox_json',
    behavior: 'classical',
    format: 'json',
    interval: 86400,
    description: '',
    content: typeof content === 'string' ? content : JSON.stringify(content),
    sourceUrl: '',
    accessToken: '',
    enabled: true,
    ...overrides,
  });
}

function targetsResource() {
  return addTvbox({
    sites: [
      { name: '站点 A', api: 'http://11.11.12.11/a.json' },
      { name: '站点 B', api: 'http://11.11.12.12/b.json' },
    ],
    lives: [
      { name: '直播 M3U', url: 'http://11.11.12.13/live.m3u' },
      { name: '直播 TXT', url: 'http://11.11.12.14/live.txt' },
    ],
  });
}

async function waitForRun(runId, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const run = getTvboxCheckRun(runId);
    if (run.finished) return run;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`批次 ${runId} 未在 ${timeoutMs}ms 内完成`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const M3U = [
  '#EXTM3U',
  '#EXTINF:-1 tvg-id="c1" group-title="央视",CCTV1',
  'http://11.11.12.90/1.m3u8',
  '#EXTINF:-1 tvg-id="c2" group-title="央视",CCTV2',
  'http://11.11.12.90/2.m3u8',
  '#EXTINF:-1 tvg-id="c3" group-title="央视",CCTV3',
  'http://11.11.12.90/3.m3u8',
  '#EXTINF:-1 tvg-id="c4" group-title="卫视",CCTV4',
  'http://11.11.12.90/4.m3u8',
  '#EXTINF:-1 tvg-id="c5" group-title="卫视",CCTV5',
  'http://11.11.12.90/5.m3u8',
  '#EXTINF:-1 tvg-id="c6" group-title="卫视",CCTV6',
  'http://11.11.12.90/6.m3u8',
  '#EXTINF:-1 tvg-id="c7" group-title="地方",CCTV7',
  'http://11.11.12.90/7.m3u8',
  '#EXTINF:-1 tvg-id="c8" group-title="地方",CCTV8',
  'http://11.11.12.90/8.m3u8',
  '#EXTINF:-1 tvg-id="c9" group-title="地方",CCTV9',
  'http://11.11.12.90/9.m3u8',
  '#EXTINF:-1 tvg-id="c10" group-title="地方",CCTV10',
  'http://11.11.12.90/10.m3u8',
  'oops-not-a-url',
  '#EXTINF:-1 group-title="地方",悬空频道',
].join('\n');

const TXT = [
  '央视,#genre#',
  'CCTV1,http://11.11.12.91/1.m3u8',
  'CCTV2,http://11.11.12.91/2.m3u8',
  'CCTV3,http://11.11.12.91/3.m3u8',
  '卫视,#genre#',
  '卫视1,http://11.11.12.91/4.m3u8',
  '卫视2,http://11.11.12.91/5.m3u8',
].join('\n');

function serveTargets() {
  handler = async (url) => {
    if (url.endsWith('/a.json')) return jsonResponse({ sites: [{ key: 'a', api: 'x' }] });
    if (url.endsWith('/b.json')) return textResponse('missing', { status: 404 });
    if (url.endsWith('/live.m3u')) return textResponse(M3U);
    if (url.endsWith('/live.txt')) return textResponse(TXT);
    return textResponse('unknown', { status: 404 });
  };
}

test('M3U / TXT 解析：频道、分组、坏行计数', () => {
  const m3u = parseTvboxLiveList(M3U);
  assert.equal(m3u.format, 'm3u');
  assert.equal(m3u.channels.length, 10);
  assert.equal(m3u.groupCount, 3);
  assert.equal(m3u.badLines, 2);
  assert.equal(m3u.parseStatus, 'ok');
  assert.equal(m3u.channels[0].name, 'CCTV1');
  assert.equal(m3u.channels[0].tvgId, 'c1');
  assert.equal(m3u.channels[0].group, '央视');

  const txt = parseTvboxLiveList(TXT);
  assert.equal(txt.format, 'txt');
  assert.equal(txt.channels.length, 5);
  assert.equal(txt.groupCount, 2);
  assert.equal(txt.badLines, 0);
  assert.equal(txt.channels[0].group, '央视');

  const empty = parseTvboxLiveList('#EXTM3U\n#EXTINF:-1,A\n');
  assert.equal(empty.channels.length, 0);
  assert.equal(empty.parseStatus, 'no_channels');
});

test('目标提取：站点/直播/多仓，跳过 @js 和非 http', () => {
  const single = addTvbox({
    sites: [
      { name: 'A', api: 'http://11.11.12.21/a.json' },
      { name: 'JS', api: '@js:dynamic' },
      { name: 'Jar', api: 'http://11.11.12.22/jar.js', jar: 'http://11.11.12.22/spider.jar' },
      { name: 'FTP', api: 'ftp://11.11.12.22/a.json' },
    ],
    lives: [
      { name: 'M3U', url: 'http://11.11.12.23/live.m3u' },
      { name: 'TXT', url: 'http://11.11.12.24/live.txt' },
    ],
  });
  const extracted = extractTvboxTargets(single);
  assert.equal(extracted.parseError, '');
  assert.equal(extracted.multiRepo, false);
  assert.deepEqual(
    extracted.targets.map((target) => target.type),
    ['site', 'site', 'live', 'live']
  );
  assert.ok(extracted.targets.every((target) => !target.url.includes('spider.jar')));

  const multi = addTvbox({
    urls: [
      { name: '子源 A', url: 'http://11.11.12.25/a.json' },
      { name: '相对', url: './child.json' },
    ],
  }, { sourceUrl: 'http://11.11.12.26/root.json' });
  const multiExtracted = extractTvboxTargets(multi);
  assert.equal(multiExtracted.multiRepo, true);
  assert.equal(multiExtracted.targets.length, 2);
  assert.equal(multiExtracted.targets[1].url, 'http://11.11.12.26/child.json');

  const broken = addTvbox('not-json');
  const brokenExtracted = extractTvboxTargets(broken);
  assert.equal(brokenExtracted.parseError, 'resource_parse_error');
});

test('批次体检：逐目标三态、解析计数与详情脱敏', async () => {
  const resource = targetsResource();
  updateResourceTvboxTemplates(resource.id, {
    epgTemplate: 'https://epg.example/{name}.xml',
    logoTemplate: 'https://logo.example/{name}.png?token=secret',
  });
  serveTargets();
  const started = await startTvboxCheckRun({ scope: { mode: 'all' } });
  const run = await waitForRun(started.runId);
  assert.equal(run.total, 4);
  assert.equal(run.checked, 4);
  assert.equal(run.passed, 3);
  assert.equal(run.suspect, 1);
  assert.equal(run.unknown, 0);
  assert.equal(run.liveLists, 2);
  assert.equal(run.channels, 15);
  assert.equal(run.badLines, 2);
  assert.equal(run.finished, true);

  const detail = getTvboxCheckDetail(started.runId);
  assert.equal(detail.checks.length, 4);
  assert.equal(detail.liveLists.length, 2);
  const m3uList = detail.liveLists.find((item) => item.targetName === '直播 M3U');
  assert.equal(m3uList.channelCount, 10);
  assert.equal(m3uList.channels.length, 10);
  assert.equal(m3uList.channels[0].reachable, 'untested');
  assert.ok(!JSON.stringify(detail).includes('11.11.12.90/1.m3u8'));
  assert.ok(!JSON.stringify({ checks: detail.checks, liveLists: detail.liveLists }).includes('token=secret'));

  const templates = detail.templates[0];
  assert.equal(templates.epgTemplate, 'https://epg.example/{name}.xml');
  assert.equal(templates.preview.length, 15);
  const cctv1 = templates.preview.find((row) => row.name === 'CCTV1');
  assert.equal(cctv1.epg, 'https://epg.example/CCTV1.xml');
  assert.equal(cctv1.logo, 'https://logo.example/CCTV1.png?****');

  const summary = getTvboxCheckSummary();
  assert.equal(summary.resources, 1);
  assert.equal(summary.targets, 4);
  assert.equal(summary.pass, 3);
  assert.equal(summary.suspect, 1);
  assert.equal(summary.templateResources, 1);
  assert.equal(summary.lastRun.runId, started.runId);
  assert.equal(getTvboxCheckRun(started.runId).finished, true);
  assert.equal(listTvboxCheckRuns().length, 1);
});

test('单个目标超时不影响其他目标', async () => {
  const resource = targetsResource();
  handler = async (url, options) => {
    if (url.endsWith('/live.m3u')) {
      return new Promise((resolve, reject) => {
        const onAbort = () => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        };
        if (options.signal?.aborted) onAbort();
        else options.signal?.addEventListener('abort', onAbort, { once: true });
        setTimeout(() => resolve(textResponse(M3U)), 10_000).unref?.();
      });
    }
    if (url.endsWith('/a.json')) return jsonResponse({ sites: [] });
    if (url.endsWith('/b.json')) return jsonResponse({ lives: [] });
    if (url.endsWith('/live.txt')) return textResponse(TXT);
    return textResponse('unknown', { status: 404 });
  };
  setTvboxCheckTimingForTest({ requestTimeoutMs: 40, targetBudgetMs: 150, retryDelayMs: 5 });
  const started = await startTvboxCheckRun({ scope: { mode: 'all' } });
  const run = await waitForRun(started.runId);
  assert.equal(run.total, 4);
  assert.equal(run.passed, 3);
  assert.ok(run.unknown + run.suspect === 1);
  const detail = getTvboxCheckDetail(started.runId);
  const timedOut = detail.checks.find((check) => check.targetName === '直播 M3U');
  assert.notEqual(timedOut.status, 'pass');
  assert.ok(['connect_timeout', 'incomplete', 'cancelled'].includes(timedOut.reasonCode));
  assert.ok(detail.checks.filter((check) => check.status === 'pass').length === 3);
  assert.equal(resource.id, detail.checks[0].resourceId);
});

test('取消批次保留已完成结果并标记未完成目标', async () => {
  addTvbox({
    sites: [
      { name: '慢 1', api: 'http://11.11.13.11/slow-1.json' },
      { name: '慢 2', api: 'http://11.11.13.12/slow-2.json' },
    ],
  });
  handler = async (url, options) => new Promise((resolve, reject) => {
    const onAbort = () => {
      const err = new Error('aborted');
      err.name = 'AbortError';
      reject(err);
    };
    if (options.signal?.aborted) onAbort();
    else options.signal?.addEventListener('abort', onAbort, { once: true });
    setTimeout(() => resolve(jsonResponse({ sites: [] })), 10_000).unref?.();
  });
  const started = await startTvboxCheckRun({ scope: { mode: 'all' } });
  await sleep(30);
  const cancelled = cancelTvboxCheckRun(started.runId);
  assert.equal(cancelled.cancelled, true);
  const run = await waitForRun(started.runId);
  assert.equal(run.cancelled, true);
  assert.equal(run.finished, true);
  const detail = getTvboxCheckDetail(started.runId);
  assert.ok(detail.checks.some((check) => check.reasonCode === 'cancelled'));
});

test('5xx 重试一次；401 不重试', async () => {
  addTvbox({ sites: [{ name: '5xx', api: 'http://11.11.14.11/fail.json' }] });
  handler = async () => textResponse('boom', { status: 502 });
  let started = await startTvboxCheckRun({ scope: { mode: 'all' } });
  let run = await waitForRun(started.runId);
  assert.equal(run.suspect, 1);
  assert.equal(fetchLog.length, 2);
  let detail = getTvboxCheckDetail(started.runId);
  assert.equal(detail.checks[0].attempts, 2);
  assert.equal(detail.checks[0].reasonCode, 'http_5xx');

  db.exec('DELETE FROM tvbox_checks');
  db.exec('DELETE FROM tvbox_check_runs');
  fetchLog = [];
  addTvbox({ sites: [{ name: '401', api: 'http://11.11.14.12/auth.json' }] });
  handler = async () => textResponse('no', { status: 401 });
  started = await startTvboxCheckRun({
    scope: { mode: 'selected', resourceIds: [db.prepare('SELECT MAX(id) AS id FROM resources').get().id] },
  });
  run = await waitForRun(started.runId);
  assert.equal(run.unknown, 1);
  assert.equal(fetchLog.length, 1);
  detail = getTvboxCheckDetail(started.runId);
  assert.equal(detail.checks[0].attempts, 1);
  assert.equal(detail.checks[0].reasonCode, 'http_401');
});

test('内网地址默认阻断，不发请求', async () => {
  addTvbox({ sites: [{ name: '内网', api: 'http://127.0.0.1/private.json' }] });
  const started = await startTvboxCheckRun({ scope: { mode: 'all' } });
  const run = await waitForRun(started.runId);
  assert.equal(run.unknown, 1);
  assert.equal(fetchLog.length, 0);
  const detail = getTvboxCheckDetail(started.runId);
  assert.equal(detail.checks[0].reasonCode, 'blocked_private');
});

test('频道抽检默认关闭；开启后只标记可达性且不超过 100', async () => {
  targetsResource();
  serveTargets();
  const targetHandler = handler;
  handler = async (url, options) => {
    if (url.includes('11.11.12.90') || url.includes('11.11.12.91')) {
      return textResponse('', { status: 200, headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
    }
    return targetHandler(url, options);
  };
  let started = await startTvboxCheckRun({ scope: { mode: 'all' } });
  let run = await waitForRun(started.runId);
  assert.equal(run.sampleChannels, false);
  let detail = getTvboxCheckDetail(started.runId);
  assert.ok(detail.liveLists.every((list) => list.channels.every((ch) => ch.reachable === 'untested')));

  db.exec('DELETE FROM tvbox_checks');
  db.exec('DELETE FROM tvbox_check_runs');
  db.exec('DELETE FROM tvbox_live_channels');
  fetchLog = [];
  started = await startTvboxCheckRun({ scope: { mode: 'all' }, sampleChannels: true });
  run = await waitForRun(started.runId);
  assert.equal(run.sampleChannels, true);
  detail = getTvboxCheckDetail(started.runId);
  const sampled = detail.liveLists.flatMap((list) => list.channels).filter((ch) => ch.reachable !== 'untested');
  assert.ok(sampled.length <= TVBOX_SAMPLE_MAX);
  assert.ok(sampled.length > 0);
  assert.ok(sampled.every((ch) => ['pass', 'suspect', 'unknown'].includes(ch.reachable)));
});

test('模板预览使用 24h 频道缓存，最多 20 行且 query 掩码', async () => {
  const resource = targetsResource();
  const now = new Date().toISOString();
  const stmt = db.prepare(
    `INSERT INTO tvbox_live_channels
      (resource_id, target_hash, run_id, channel_index, channel_name, group_name,
       tvg_id, host, reachable, checked_at, created_at)
     VALUES (?, ?, 'cache-run', ?, ?, '测试', ?, '11.11.12.13', 'pass', ?, ?)`
  );
  for (let index = 0; index < 25; index += 1) {
    stmt.run(resource.id, 'cache-hash', index, `频道${index + 1}`, `c${index + 1}`, now, now);
  }
  let fetchCount = 0;
  globalThis.fetch = async () => {
    fetchCount += 1;
    return jsonResponse({ sites: [] });
  };
  const result = await previewTvboxTemplates(resource, {
    epgTemplate: 'https://epg.example/{name}.xml?key=secret',
    logoTemplate: 'https://logo.example/{name}.png',
  });
  assert.equal(fetchCount, 0);
  assert.equal(result.source, 'cache');
  assert.equal(result.channelCount, 25);
  assert.equal(result.channels.length, 20);
  assert.equal(result.truncated, true);
  assert.equal(result.channels[0].epg, 'https://epg.example/%E9%A2%91%E9%81%931.xml?****');
  assert.equal(result.channels[0].logo, 'https://logo.example/%E9%A2%91%E9%81%931.png');

  const invalid = await previewTvboxTemplates(resource, {
    epgTemplate: 'ftp://epg.example/{name}.xml',
  }).catch((err) => err);
  assert.ok(invalid instanceof HttpError);
  assert.equal(invalid.status, 400);

  assert.ok(invalidateTvboxLiveChannels(resource.id) > 0);
  assert.equal(__test.getResourceChannels(resource.id).length, 0);
});

test('来源同步内容变化会失效频道缓存', () => {
  const resource = targetsResource();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO tvbox_live_channels
      (resource_id, target_hash, run_id, channel_index, channel_name, group_name,
       tvg_id, host, reachable, checked_at, created_at)
     VALUES (?, 'sync-hash', 'sync-run', 0, '频道', '测试', 'c1', '11.11.12.13', 'pass', ?, ?)`
  ).run(resource.id, now, now);
  assert.equal(__test.getResourceChannels(resource.id).length, 1);

  const nextContent = JSON.stringify({
    lives: [{ name: '新直播', url: 'http://11.11.12.13/new.m3u' }],
  });
  const applied = applyResourceSync(resource.id, resource.revision, nextContent);
  assert.equal(applied.changed, true);
  assert.equal(__test.getResourceChannels(resource.id).length, 0);

  const unchanged = applyResourceSync(resource.id, resource.revision + 1, nextContent);
  assert.equal(unchanged.changed, false);
});

test('通知阈值与文案：疑似 ≥30% 且参与目标 ≥5', () => {
  assert.equal(__test.shouldNotifyTvboxRun({ passed: 4, suspect: 2 }), true);
  assert.equal(__test.shouldNotifyTvboxRun({ passed: 5, suspect: 3 }), true);
  assert.equal(__test.shouldNotifyTvboxRun({ passed: 4, suspect: 1 }), false);
  assert.equal(__test.shouldNotifyTvboxRun({ passed: 3, suspect: 1 }), false);
  const payload = buildTvboxNotification({
    checked: 8,
    passed: 4,
    suspect: 2,
    resourceNames: ['资源 A', '资源 B'],
  });
  assert.equal(payload.eventType, 'tvbox_check_failed');
  assert.match(payload.message, /疑似失效 2 个（33%）/);
  assert.ok(!payload.message.includes('http://'));
});

test('保留策略 90 天 / 200 次与中断标记', () => {
  const old = new Date(Date.now() - 100 * 24 * 3600 * 1000).toISOString();
  db.prepare(
    `INSERT INTO tvbox_check_runs (run_id, started_at, created_at, finished_at)
     VALUES ('old-run', ?, ?, ?)`
  ).run(old, old, old);
  db.prepare(
    `INSERT INTO tvbox_checks (run_id, resource_id, target_hash, status, checked_at, created_at)
     VALUES ('old-run', 1, 'h', 'pass', ?, ?)`
  ).run(old, old);
  db.prepare(
    `INSERT INTO tvbox_live_channels (resource_id, target_hash, run_id, checked_at, created_at)
     VALUES (1, 'h', 'old-run', ?, ?)`
  ).run(old, old);
  const purged = purgeTvboxCheckData();
  assert.ok(purged.runs >= 1);
  assert.ok(purged.checks >= 1);
  assert.ok(purged.channels >= 1);

  db.prepare(
    `INSERT INTO tvbox_check_runs (run_id, started_at, created_at)
     VALUES ('live-run', ?, ?)`
  ).run(new Date().toISOString(), new Date().toISOString());
  assert.equal(markInterruptedTvboxRuns(), 1);
  const row = db.prepare("SELECT * FROM tvbox_check_runs WHERE run_id = 'live-run'").get();
  assert.equal(row.interrupted, 1);
  assert.ok(row.finished_at);
});

test('资源上限 50 与空范围', async () => {
  for (let index = 0; index < TVBOX_CHECK_MAX_RESOURCES + 2; index += 1) {
    addTvbox({ sites: [{ name: `S${index}`, api: `http://11.11.15.${index + 1}/s.json` }] });
  }
  const universe = buildTvboxUniverse({ scope: { mode: 'all' } });
  assert.equal(universe.resources.length, TVBOX_CHECK_MAX_RESOURCES);
  assert.equal(universe.totalResources, TVBOX_CHECK_MAX_RESOURCES + 2);
  assert.equal(universe.truncatedResources, 2);

  db.exec('DELETE FROM resources');
  await assert.rejects(
    startTvboxCheckRun({ scope: { mode: 'all' } }),
    (err) => err instanceof HttpError && err.status === 400
  );
});

// S3-1a：正则由字面字符改为 \u 转义或单行 disable，旧/新写法匹配结果必须一致。
test('lint 清理改写的正则与旧字面写法逐字符等价', () => {
  const bom = String.fromCharCode(0xfeff);
  const oldBom = new RegExp(`^${bom}`);
  const newBom = /^\uFEFF/;
  for (const sample of [`${bom}#EXTM3U`, '#EXTM3U', `a${bom}`, '', `${bom}`]) {
    assert.equal(sample.replace(newBom, ''), sample.replace(oldBom, ''));
  }
  assert.equal(__test.parseM3u(`${bom}#EXTM3U\n#EXTINF:-1,CCTV1\nhttp://a.test/1.m3u8`).channels.length, 1);
  assert.equal(__test.parseTxt(`${bom}央视,#genre#\nCCTV1,http://a.test/1.m3u8`).channels.length, 1);
  assert.equal(parseTvboxLiveList(`${bom}#EXTM3U\n#EXTINF:-1,X\nhttp://a.test/x`).format, 'm3u');

  const controls = new RegExp(`[${String.fromCharCode(0)}-${String.fromCharCode(0x1f)}${String.fromCharCode(0x7f)}]`);
  for (const code of [0, 9, 10, 31, 127, 32, 128, 0x3000]) {
    const url = `http://a.test/${String.fromCharCode(code)}x`;
    const expectBad = controls.test(url);
    assert.equal(__test.analyzeTvboxTargetUrl(url).ok, !expectBad, `code ${code}`);
  }
  const payload = buildTvboxNotification({
    checked: 5,
    passed: 3,
    suspect: 2,
    resourceNames: [`源${String.fromCharCode(1)}${String.fromCharCode(127)}名`, '普通\u3000名'],
  });
  assert.match(payload.message, /源 名/);
  assert.match(payload.message, /普通\u3000名/);
});

test('通知派发失败走 logger：只带 runId/计数/错误信息，不含 URL 与 token', () => {
  const lines = [];
  const { createLogger } = loggerModule;
  const logger = createLogger({ sink: (line) => lines.push(line), base: { module: 'tvbox-check' } });
  const state = { runId: 'tvbox-s3-1a-run', checked: 8, passed: 4, suspect: 2, suspectNames: ['资源 A'] };
  const dispatch = () => {
    throw new Error('POST https://hook.example.test/send/FAKE_PATH_TOKEN_123?access_token=FAKE_QUERY_TOKEN_456 失败');
  };
  const result = __test.notifyCompletedRun(state, { dispatch, logger });
  assert.equal(result, undefined);
  assert.equal(lines.length, 1);
  const record = JSON.parse(lines[0]);
  assert.equal(record.level, 'warn');
  assert.equal(record.message, 'TVBox 体检通知派发失败');
  assert.equal(record.module, 'tvbox-check');
  assert.equal(record.context.runId, 'tvbox-s3-1a-run');
  assert.equal(record.context.checked, 8);
  assert.equal(record.context.suspect, 2);
  assert.match(record.context.error, /POST \[url\] 失败/);
  for (const secret of ['FAKE_PATH_TOKEN_123', 'FAKE_QUERY_TOKEN_456', 'hook.example.test', '资源 A']) {
    assert.equal(lines[0].includes(secret), false, secret);
  }
  // 未达阈值时不派发也不记日志
  __test.notifyCompletedRun({ ...state, passed: 3, suspect: 1 }, { dispatch, logger });
  assert.equal(lines.length, 1);
});

test('S3-6a 批次探测异常/执行失败走注入 logger：级别对应、带 runId，错误信息去 URL', async () => {
  const { createLogger } = loggerModule;
  const lines = [];
  const logger = createLogger({ sink: (line) => lines.push(line) }).child({ module: 'tvbox-check' });
  const raise = 'blocked https://evil.example/p/tok-path-s36a?token=tok-query-s36a';
  targetsResource();
  serveTargets();
  // 只拦截 pass 行：单目标进入异常分支，兜底写入的 unknown 行放行，批次照常完成。
  db.exec(`CREATE TEMP TRIGGER s36a_block_pass BEFORE INSERT ON tvbox_checks
    WHEN NEW.status = 'pass' BEGIN SELECT RAISE(ABORT, '${raise}'); END;`);
  let run;
  let started;
  try {
    started = await startTvboxCheckRun({ scope: { mode: 'all' }, logger });
    run = await waitForRun(started.runId);
  } finally {
    db.exec('DROP TRIGGER IF EXISTS s36a_block_pass;');
  }
  assert.equal(run.checked, 4);
  assert.ok(run.unknown >= 1);
  const warns = lines.map((line) => JSON.parse(line)).filter((r) => r.message === 'TVBox 体检单目标探测异常');
  assert.equal(warns.length, 1, '同批次只记首个异常');
  assert.equal(warns[0].level, 'warn');
  assert.equal(warns[0].module, 'tvbox-check');
  assert.equal(warns[0].context.runId, started.runId);
  assert.match(warns[0].context.error, /\[url\]/);

  db.exec(`CREATE TEMP TRIGGER s36a_block_all BEFORE INSERT ON tvbox_checks
    BEGIN SELECT RAISE(ABORT, '${raise}'); END;`);
  try {
    started = await startTvboxCheckRun({ scope: { mode: 'all' }, logger });
    await waitForRun(started.runId);
  } finally {
    db.exec('DROP TRIGGER IF EXISTS s36a_block_all;');
  }
  const failed = lines.map((line) => JSON.parse(line)).find((r) => r.message === 'TVBox 体检批次执行失败');
  assert.equal(failed.level, 'error');
  assert.equal(failed.module, 'tvbox-check');
  assert.equal(failed.context.runId, started.runId);
  assert.match(failed.context.error, /\[url\]/);
  const joined = lines.join('\n');
  for (const leaked of ['tok-path-s36a', 'tok-query-s36a', 'evil.example/p']) {
    assert.ok(!joined.includes(leaked), `日志不应包含 ${leaked}`);
  }
});
