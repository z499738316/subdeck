import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-book-checks-test-'));
process.env.DATA_DIR = dataDir;

const { db, insertResource, setSetting } = await import('../src/db.js');
const { stringifyBookSources } = await import('../src/legado.js');
const {
  DEFAULT_BOOK_SOURCE_UA,
  analyzeBookSourceTarget,
  buildBookSourceNotification,
  buildBookSourceUniverse,
  cancelBookSourceCheckRun,
  combineBookSourceProbes,
  detectBookSourceChallenge,
  estimateBookSourceCheckScope,
  getActiveSuspectHashes,
  getBookSourceCheckDetail,
  getBookSourceCheckOverview,
  getBookSourceCheckRun,
  listBookSourceCheckRuns,
  markInterruptedBookSourceRuns,
  parseBookSourceUserAgent,
  previewBookSourceHealthAggregate,
  probeBookSourceEntry,
  probeBookSourceUrl,
  purgeBookSourceCheckData,
  resetBookSourceCheckTimingForTest,
  runBookSourceAutoTickForTest,
  runSingleBookSourceCheck,
  setBookSourceCheckTimingForTest,
  startBookSourceCheckRun,
  __test,
} = await import('../src/book-source-checks.js');
const { normalizeAggregateInput, buildBookSourceAggregateContent } = await import(
  '../src/aggregates.js'
);
const { readBookSourceCheckSettings } = await import('../src/settings.js');
const {
  createChannel,
  dispatchEvent,
  listDeliveries,
  waitForNotificationsIdle,
} = await import('../src/notifications.js');
const { HttpError } = await import('../src/errors.js');

const originalFetch = globalThis.fetch;
let probeHandler = async () => textResponse('ok');
let fetchLog = [];

globalThis.fetch = async (input, options = {}) => {
  const url = String(input);
  fetchLog.push({ url, options, at: Date.now() });
  if (url === 'https://12.12.12.12/hook') {
    return new Response('{"ok":true}', {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }
  return probeHandler(url, options, fetchLog.length);
};

test.after(() => {
  globalThis.fetch = originalFetch;
  resetBookSourceCheckTimingForTest();
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test.beforeEach(() => {
  db.exec('DELETE FROM book_source_checks');
  db.exec('DELETE FROM book_source_check_runs');
  db.exec('DELETE FROM resources');
  db.exec('DELETE FROM notification_channels');
  db.exec('DELETE FROM notification_deliveries');
  db.exec('DELETE FROM notification_event_state');
  setSetting('book_source_check_auto', '0');
  setSetting('book_source_check_interval_hours', '24');
  resetBookSourceCheckTimingForTest();
  setBookSourceCheckTimingForTest({
    requestTimeoutMs: 500,
    sourceBudgetMs: 2000,
    runBudgetMs: 10_000,
    retryDelayMs: 5,
    hostIntervalMs: 0,
    manualCooldownMs: 0,
    singleCooldownMs: 0,
  });
  probeHandler = async () => textResponse('ok');
  fetchLog = [];
});

test.afterEach(async () => {
  await waitForNotificationsIdle(5000).catch(() => {});
});

function textResponse(body = 'ok', { status = 200, headers = {} } = {}) {
  return new Response(body, {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8', ...headers },
  });
}

function delay(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      return;
    }
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const onAbort = () => {
      cleanup();
      reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    };
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function largeResponse(total = 3 * 1024 * 1024, chunkSize = 64 * 1024) {
  const stream = new ReadableStream({
    start(controller) {
      let sent = 0;
      while (sent < total) {
        const size = Math.min(chunkSize, total - sent);
        controller.enqueue(new Uint8Array(size).fill(97));
        sent += size;
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'content-type': 'text/html' },
  });
}

let sourceCounter = 0;
function bookSource(url, overrides = {}) {
  sourceCounter += 1;
  return {
    bookSourceUrl: url,
    bookSourceName: `书源 ${sourceCounter}`,
    bookSourceGroup: '测试分组',
    enabled: true,
    searchUrl: '',
    ...overrides,
  };
}

function addCollection(sources, overrides = {}) {
  sourceCounter += 1;
  return insertResource({
    slug: `bs-collection-${sourceCounter}`,
    name: overrides.name || `书源合集 ${sourceCounter}`,
    kind: 'legado_book_source',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    description: '',
    content: stringifyBookSources(sources),
    accessToken: '',
    enabled: true,
    ...overrides,
  });
}

function insertCheck({
  url,
  name = '书源',
  status = 'pass',
  reasonCode = '',
  stage = 'l1',
  probeLevel = 'site',
  checkedAt = new Date().toISOString(),
  trigger = 'batch',
  host,
  httpStatusL1 = status === 'pass' ? 200 : 0,
  httpStatusL2 = 0,
}) {
  const hash = __test.hashOf(url);
  const id = __test.insertCheckRow({
    hash,
    name,
    status,
    reasonCode,
    stage,
    probeLevel,
    host: host || new URL(url).hostname,
    httpStatusL1,
    httpStatusL2,
    trigger,
  });
  db.prepare('UPDATE book_source_checks SET checked_at = ?, created_at = ? WHERE id = ?').run(
    checkedAt,
    checkedAt,
    id
  );
  return hash;
}

async function waitRun(runId, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const run = getBookSourceCheckRun(runId);
    if (run.finished) return run;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`批次 ${runId} 未在 ${timeoutMs}ms 内完成`);
}

function insertRunRow({
  runId,
  trigger = 'auto',
  startedAt = new Date().toISOString(),
  finishedAt = startedAt,
  total = 10,
  checked = 10,
  passed = 6,
  suspect = 4,
  unknown = 0,
  notStarted = 0,
  cancelled = 0,
  timedOut = 0,
  interrupted = 0,
}) {
  db.prepare(
    `INSERT INTO book_source_check_runs
      (run_id, trigger, scope_mode, scope_resource_ids, scope_names, started_at,
       finished_at, total, checked, passed, suspect, unknown, not_started,
       cancelled, timed_out, interrupted, request_count, duration_ms,
       skipped_resources, created_at)
     VALUES (?, ?, 'all', '[]', '[]', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 10, 100, '[]', ?)`
  ).run(
    runId,
    trigger,
    startedAt,
    finishedAt,
    total,
    checked,
    passed,
    suspect,
    unknown,
    notStarted,
    cancelled,
    timedOut,
    interrupted,
    startedAt
  );
}

test('UA 与 L1/L2 构造：只接受 http(s)，不执行模板与 JS', () => {
  runUserAgentAndTargetConstructionTest();
});

function runUserAgentAndTargetConstructionTest() {
  assertUserAgentParsing();
  assertBookSourceTargetProbeLevels();
  assertBookSourceTargetRejectsInvalidUrls();
  assertBookSourceTargetL2EdgeCases();
}

function assertUserAgentParsing() {
  assert.equal(parseBookSourceUserAgent({}), DEFAULT_BOOK_SOURCE_UA);
  assert.equal(
    parseBookSourceUserAgent({ header: JSON.stringify({ 'User-Agent': 'Legado/1.0' }) }),
    'Legado/1.0'
  );
  assert.equal(
    parseBookSourceUserAgent({ header: JSON.stringify({ 'user-agent': 'UA\r\nInjected: 1' }) }),
    'UAInjected: 1'
  );
  assert.equal(parseBookSourceUserAgent({ header: '@js:java.getUA()' }), DEFAULT_BOOK_SOURCE_UA);
  assert.equal(parseBookSourceUserAgent({ header: '<js>return 1</js>' }), DEFAULT_BOOK_SOURCE_UA);
  assert.equal(parseBookSourceUserAgent({ header: { 'X-Test': '1' } }), DEFAULT_BOOK_SOURCE_UA);
  assert.equal(
    parseBookSourceUserAgent({ header: JSON.stringify({ 'User-Agent': 'x'.repeat(800) }) }).length,
    512
  );
}

function assertBookSourceTargetProbeLevels() {
  const normal = analyzeBookSourceTarget(
    bookSource('https://www.example.com/site', {
      searchUrl: 'https://www.example.com/search?q={{key}}&page={{page}}',
    })
  );
  assert.equal(normal.probeable, true);
  assert.equal(normal.probeLevel, 'site_search');
  assert.equal(normal.l2.applicable, true);
  assert.match(normal.l2.url, /%E6%B5%8B%E8%AF%95/);
  assert.match(normal.l2.url, /page=1/);

  const siteOnly = analyzeBookSourceTarget(bookSource('https://www.example.com/site'));
  assert.equal(siteOnly.probeLevel, 'site');
  assert.equal(siteOnly.l2.applicable, false);
}

function assertBookSourceTargetRejectsInvalidUrls() {
  for (const [url, reasonCode] of [
    ['', 'no_probe_target'],
    ['ftp://www.example.com/site', 'no_probe_target'],
    ['javascript:alert(1)', 'no_probe_target'],
    ['https://user:pass@www.example.com/site', 'invalid_url'],
    ['https://www.example.com/{{key}}/site', 'no_probe_target'],
    ['https://www.example.com/@js:java.ajax()', 'no_probe_target'],
    ['https://www.example.com/' + 'x'.repeat(2100), 'no_probe_target'],
  ]) {
    const target = analyzeBookSourceTarget(bookSource(url));
    assert.equal(target.probeable, false, url);
    assert.equal(target.reasonCode, reasonCode, url);
  }
}

function assertBookSourceTargetL2EdgeCases() {
  const unsupportedPlaceholder = analyzeBookSourceTarget(
    bookSource('https://www.example.com/site', {
      searchUrl: 'https://www.example.com/search?q={{bookName}}',
    })
  );
  assert.equal(unsupportedPlaceholder.l2.applicable, false);
  assert.equal(unsupportedPlaceholder.probeLevel, 'site');

  const relativeSearch = analyzeBookSourceTarget(
    bookSource('https://www.example.com/site', { searchUrl: '/search?q={{key}}' })
  );
  assert.equal(relativeSearch.l2.applicable, false);

  const unbuildable = analyzeBookSourceTarget(
    bookSource('https://www.example.com/site', {
      searchUrl: 'https://www.example.com:99999/search?q={{key}}',
    })
  );
  assert.equal(unbuildable.l2.unbuildable, true);
  assert.equal(unbuildable.probeLevel, 'site_search');
}

test('三态组合判定表覆盖 L1 × L2 与挑战优先级', () => {
  runCombineProbeTableTest();
});

function runCombineProbeTableTest() {
  const probe = (kind, reasonCode = '', extra = {}) => ({
    kind,
    reasonCode,
    httpStatus: extra.httpStatus || 0,
    attempts: 1,
    redirects: 0,
    host: 'a.example',
    ...extra,
  });

  assertCombinePassCases(probe);
  assertCombineL2OverrideCases(probe);
  assertCombineL1SuspectCases(probe);
}

function assertCombinePassCases(probe) {
  const passNoL2 = combineBookSourceProbes({ l1: probe('pass') });
  assert.equal(passNoL2.status, 'pass');
  assert.equal(passNoL2.stage, 'l1');
  assert.equal(passNoL2.probeLevel, 'site');

  const bothPass = combineBookSourceProbes({
    l1: probe('pass', '', { httpStatus: 200 }),
    l2: probe('pass', '', { httpStatus: 200 }),
    l2Applicable: true,
  });
  assert.equal(bothPass.status, 'pass');
  assert.equal(bothPass.stage, 'l2');
  assert.equal(bothPass.httpStatusL2, 200);

  const l2Suspect = combineBookSourceProbes({
    l1: probe('pass'),
    l2: probe('suspect', 'http_404', { httpStatus: 404 }),
    l2Applicable: true,
  });
  assert.equal(l2Suspect.status, 'suspect');
  assert.equal(l2Suspect.reasonCode, 'http_404');

  const l2Unknown = combineBookSourceProbes({
    l1: probe('pass'),
    l2: probe('unknown', 'rate_limited', { httpStatus: 429 }),
    l2Applicable: true,
  });
  assert.equal(l2Unknown.status, 'unknown');
  assert.equal(l2Unknown.reasonCode, 'rate_limited');

  const unbuildable = combineBookSourceProbes({
    l1: probe('pass'),
    l1Applicable: true,
    l2Unbuildable: true,
  });
  assert.equal(unbuildable.status, 'unknown');
  assert.equal(unbuildable.reasonCode, 'l2_unbuildable');
}

function assertCombineL2OverrideCases(probe) {
  const l1HardL2Pass = combineBookSourceProbes({
    l1: probe('suspect', 'http_404', { httpStatus: 404 }),
    l2: probe('pass', '', { httpStatus: 200 }),
    l2Applicable: true,
  });
  assert.equal(l1HardL2Pass.status, 'unknown');
  assert.equal(l1HardL2Pass.reasonCode, 'l1_failed_l2_ok');
  assert.equal(l1HardL2Pass.stage, 'l2');

  const l1HardL2Suspect = combineBookSourceProbes({
    l1: probe('suspect', 'http_404', { httpStatus: 404 }),
    l2: probe('suspect', 'http_5xx', { httpStatus: 500 }),
    l2Applicable: true,
  });
  assert.equal(l1HardL2Suspect.status, 'suspect');
  assert.equal(l1HardL2Suspect.reasonCode, 'http_404');
  assert.equal(l1HardL2Suspect.stage, 'l1');

  const l1HardL2Unknown = combineBookSourceProbes({
    l1: probe('suspect', 'http_410', { httpStatus: 410 }),
    l2: probe('unknown', 'login_or_captcha', { httpStatus: 200 }),
    l2Applicable: true,
  });
  assert.equal(l1HardL2Unknown.status, 'unknown');
  assert.equal(l1HardL2Unknown.reasonCode, 'login_or_captcha');

  const l1HardUnbuildable = combineBookSourceProbes({
    l1: probe('suspect', 'http_5xx', { httpStatus: 500 }),
    l2Unbuildable: true,
  });
  assert.equal(l1HardUnbuildable.status, 'unknown');
  assert.equal(l1HardUnbuildable.reasonCode, 'l2_unbuildable');
}

function assertCombineL1SuspectCases(probe) {
  const l1Soft = combineBookSourceProbes({
    l1: probe('suspect', 'connect_timeout'),
    l2: probe('pass'),
    l2Applicable: true,
  });
  assert.equal(l1Soft.status, 'suspect');
  assert.equal(l1Soft.reasonCode, 'connect_timeout');

  const l1Unknown = combineBookSourceProbes({ l1: probe('unknown', 'http_403', { httpStatus: 403 }) });
  assert.equal(l1Unknown.status, 'unknown');
  assert.equal(l1Unknown.reasonCode, 'http_403');

  const noTarget = combineBookSourceProbes({});
  assert.equal(noTarget.status, 'unknown');
  assert.equal(noTarget.reasonCode, 'no_probe_target');
}

test('登录/验证码/JS 挑战识别，登录优先于 JS 挑战', () => {
  assert.equal(
    detectBookSourceChallenge('<html><body>请先登录后查看</body></html>', 'https://a.example', 'text/html'),
    'login_or_captcha'
  );
  assert.equal(
    detectBookSourceChallenge('<html>entrance</html>', 'https://a.example/login', 'text/html'),
    'login_or_captcha'
  );
  assert.equal(
    detectBookSourceChallenge('<html><body>请输入验证码</body></html>', 'https://a.example', 'text/html'),
    'login_or_captcha'
  );
  assert.equal(
    detectBookSourceChallenge(
      '<html><title>Just a moment...</title><script src="/cdn-cgi/challenge-platform/x.js"></script></html>',
      'https://a.example',
      'text/html'
    ),
    'js_challenge'
  );
  assert.equal(
    detectBookSourceChallenge(
      '<html><script>window.location="/x"</script></html>',
      'https://a.example',
      'text/html'
    ),
    'js_challenge'
  );
  assert.equal(
    detectBookSourceChallenge(
      '<html><title>正常页面</title><body>搜索 目录 正文</body></html>',
      'https://a.example',
      'text/html'
    ),
    ''
  );
  assert.equal(
    detectBookSourceChallenge('{"code":0}', 'https://a.example', 'application/json'),
    ''
  );
  assert.equal(
    detectBookSourceChallenge(
      '<html><title>Just a moment...</title>请先登录</html>',
      'https://a.example',
      'text/html'
    ),
    'login_or_captcha'
  );
});

test('单地址探测：重试白名单、404/429 不重试、空响应、截断与挑战', async () => {
  probeHandler = async () => textResponse('server error', { status: 500 });
  let result = await probeBookSourceUrl('https://11.11.11.10/a');
  assert.equal(result.kind, 'suspect');
  assert.equal(result.reasonCode, 'http_5xx');
  assert.equal(result.attempts, 2);
  assert.equal(fetchLog.length, 2);

  fetchLog = [];
  probeHandler = async () => textResponse('missing', { status: 404 });
  result = await probeBookSourceUrl('https://11.11.11.10/b');
  assert.equal(result.reasonCode, 'http_404');
  assert.equal(result.attempts, 1);
  assert.equal(fetchLog.length, 1);

  fetchLog = [];
  probeHandler = async () => textResponse('limited', { status: 429 });
  result = await probeBookSourceUrl('https://11.11.11.10/c');
  assert.equal(result.kind, 'unknown');
  assert.equal(result.reasonCode, 'rate_limited');
  assert.equal(fetchLog.length, 1);

  probeHandler = async () => textResponse('', { status: 200 });
  result = await probeBookSourceUrl('https://11.11.11.10/d');
  assert.equal(result.kind, 'unknown');
  assert.equal(result.reasonCode, 'empty_body');

  probeHandler = async () => {
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(`<html><body>${'a'.repeat(2048)}`));
        controller.enqueue(encoder.encode('请先登录后查看</body></html>'));
        controller.close();
      },
    });
    return new Response(stream, {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    });
  };
  result = await probeBookSourceUrl('https://11.11.11.10/e');
  assert.equal(result.kind, 'unknown');
  assert.equal(result.reasonCode, 'login_or_captcha');

  probeHandler = async () => largeResponse();
  result = await probeBookSourceUrl('https://11.11.11.10/f');
  assert.equal(result.kind, 'pass');
  assert.equal(result.truncated, true);
  assert.equal(result.bodyBytes, 2 * 1024 * 1024);
});

test('SSRF：字面量本机/内网/CGNAT 与逐跳重定向均阻止', async () => {
  const blocked = [
    'http://127.0.0.1/a',
    'http://10.1.2.3/a',
    'http://172.16.5.5/a',
    'http://192.168.1.1/a',
    'http://169.254.169.254/latest/meta-data',
    'http://100.64.0.1/a',
    'http://localhost/a',
    'http://[::1]/a',
  ];
  for (const url of blocked) {
    fetchLog = [];
    const result = await probeBookSourceUrl(url);
    assert.equal(result.kind, 'unknown', url);
    assert.equal(result.reasonCode, 'blocked_private', url);
    assert.equal(fetchLog.length, 0, url);
    assert.ok(!JSON.stringify(result).includes('/latest/meta-data'), '结果不回显完整路径');
  }

  fetchLog = [];
  probeHandler = async () =>
    new Response(null, { status: 302, headers: { location: 'http://192.168.1.1/secret' } });
  const redirectResult = await probeBookSourceUrl('https://11.11.11.11/redirect');
  assert.equal(redirectResult.kind, 'unknown');
  assert.equal(redirectResult.reasonCode, 'blocked_private');
  assert.equal(fetchLog.length, 1);
  assert.ok(!JSON.stringify(redirectResult).includes('192.168.1.1'));
});

test('探测只发送 UA，不发送 Cookie/Authorization，数据库不落完整 URL', async () => {
  const url = 'https://11.11.11.12/private/path?token=secret-token-0001';
  const header = JSON.stringify({
    'User-Agent': 'UA-Test/1.0',
    Cookie: 'session=secret-cookie',
    Authorization: 'Bearer secret-auth',
    Referer: 'https://referrer.example',
  });
  addCollection([bookSource(url, { bookSourceName: '脱敏书源', header })]);
  const universe = buildBookSourceUniverse({ resourceIds: null, includeDisabledResources: false });
  assert.equal(universe.sources.length, 1);

  probeHandler = async () => textResponse('<html><title>正常</title><body>ok</body></html>');
  const result = await probeBookSourceEntry(universe.sources[0], { trigger: 'single' });
  assert.equal(result.status, 'pass');
  assert.equal(fetchLog.length, 1);
  assert.deepEqual(fetchLog[0].options.headers, { 'user-agent': 'UA-Test/1.0' });

  __test.insertCheckRow({ ...result, trigger: 'single' });
  const dump = JSON.stringify(db.prepare('SELECT * FROM book_source_checks').all());
  for (const secret of ['secret-token-0001', 'secret-cookie', 'secret-auth', 'referrer.example']) {
    assert.ok(!dump.includes(secret), `数据库不应包含 ${secret}`);
  }
  assert.ok(dump.includes('11.11.11.12'), '只保留 host');

  const detail = getBookSourceCheckDetail(result.hash);
  const detailText = JSON.stringify(detail);
  assert.ok(!detailText.includes('secret-token-0001'));
  assert.ok(!detailText.includes('secret-cookie'));
  assert.ok(!detailText.includes('secret-auth'));
  assert.equal(detail.history.length, 1);
});

test('L1 失败 + L2 可达判未知；L1/L2 都失败判疑似', async () => {
  addCollection([
    bookSource('https://11.11.11.13/site', {
      bookSourceName: '组合书源',
      searchUrl: 'https://11.11.11.13/search?q={{key}}',
    }),
  ]);
  const universe = buildBookSourceUniverse({ resourceIds: null });
  probeHandler = async (url) => {
    if (String(url).includes('/search')) return textResponse('<html>ok</html>');
    return textResponse('missing', { status: 404 });
  };
  let result = await probeBookSourceEntry(universe.sources[0], { trigger: 'single' });
  assert.equal(result.status, 'unknown');
  assert.equal(result.reasonCode, 'l1_failed_l2_ok');
  assert.equal(result.httpStatusL1, 404);
  assert.equal(result.httpStatusL2, 200);
  assert.ok(fetchLog.some((call) => call.url.includes('%E6%B5%8B%E8%AF%95')));

  fetchLog = [];
  probeHandler = async (url) => {
    if (String(url).includes('/search')) return textResponse('search error', { status: 500 });
    return textResponse('missing', { status: 404 });
  };
  result = await probeBookSourceEntry(universe.sources[0], { trigger: 'single' });
  assert.equal(result.status, 'suspect');
  assert.equal(result.reasonCode, 'http_404');
  assert.equal(result.stage, 'l1');
  assert.equal(fetchLog.length, 3); // L1 404（不重试）+ L2 500 两次
});

test('并发上限 4，同域请求按注入间隔串行', async () => {
  let active = 0;
  let maxActive = 0;
  const starts = [];
  setBookSourceCheckTimingForTest({ hostIntervalMs: 0, manualCooldownMs: 0 });
  const collection = addCollection(
    Array.from({ length: 8 }, (_, index) =>
      bookSource(`https://11.11.11.20/c${index}`, { bookSourceName: `并发 ${index}` })
    )
  );
  probeHandler = async (url, options) => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    starts.push(Date.now());
    try {
      await delay(25, options.signal);
      return textResponse('ok');
    } finally {
      active -= 1;
    }
  };
  let started = await startBookSourceCheckRun({
    scope: { mode: 'selected', resourceIds: [collection.id] },
  });
  let run = await waitRun(started.runId);
  assert.equal(run.checked, 8);
  assert.ok(maxActive <= 4, `maxActive=${maxActive}`);
  assert.ok(maxActive >= 2, `maxActive=${maxActive}`);

  db.exec('DELETE FROM book_source_checks');
  db.exec('DELETE FROM book_source_check_runs');
  setBookSourceCheckTimingForTest({ hostIntervalMs: 40 });
  starts.length = 0;
  const paced = addCollection(
    Array.from({ length: 3 }, (_, index) =>
      bookSource(`https://11.11.11.21/p${index}`, { bookSourceName: `限速 ${index}` })
    )
  );
  probeHandler = async () => {
    starts.push(Date.now());
    return textResponse('ok');
  };
  started = await startBookSourceCheckRun({
    scope: { mode: 'selected', resourceIds: [paced.id] },
  });
  run = await waitRun(started.runId);
  assert.equal(run.checked, 3);
  const times = starts.sort((a, b) => a - b);
  assert.equal(times.length, 3);
  assert.ok(times[1] - times[0] >= 30, `gap1=${times[1] - times[0]}`);
  assert.ok(times[2] - times[1] >= 30, `gap2=${times[2] - times[1]}`);
});

test('单批 200 条与 800 请求上限，未开始条目不覆盖旧结果', async () => {
  setBookSourceCheckTimingForTest({ hostIntervalMs: 0, manualCooldownMs: 0 });
  const many = addCollection(
    Array.from({ length: 205 }, (_, index) =>
      bookSource(`https://11.11.11.30/m${index}`, { bookSourceName: `上限 ${String(index).padStart(3, '0')}` })
    )
  );
  probeHandler = async () => textResponse('ok');
  let started = await startBookSourceCheckRun({
    scope: { mode: 'selected', resourceIds: [many.id] },
  });
  assert.equal(started.total, 200);
  assert.equal(started.remaining, 5);
  let run = await waitRun(started.runId);
  assert.equal(run.checked, 200);
  assert.equal(run.passed, 200);
  assert.equal(getBookSourceCheckRun(started.runId).notStarted, 0);
  const estimate = estimateBookSourceCheckScope({ mode: 'selected', resourceIds: [many.id] });
  assert.equal(estimate.total, 205);
  assert.equal(estimate.remaining, 5);

  db.exec('DELETE FROM book_source_checks');
  db.exec('DELETE FROM book_source_check_runs');
  const chained = addCollection(
    Array.from({ length: 170 }, (_, index) =>
      bookSource(`https://11.11.11.31/r${index}`, { bookSourceName: `请求上限 ${index}` })
    )
  );
  probeHandler = async (url) => {
    const parsed = new URL(url);
    return new Response(null, { status: 302, headers: { location: `/loop${parsed.pathname}` } });
  };
  started = await startBookSourceCheckRun({
    scope: { mode: 'selected', resourceIds: [chained.id] },
  });
  run = await waitRun(started.runId, 20_000);
  assert.equal(run.requestCount, 800);
  assert.ok(run.checked < 170);
  assert.ok(run.notStarted > 0);
  assert.equal(run.checked + run.notStarted, 170);
  const rows = db.prepare('SELECT COUNT(*) AS count FROM book_source_checks').get();
  assert.equal(Number(rows.count), run.checked);
});

test('取消、批次超时与单书源超时都只写已开始条目', async () => {
  await runBookSourceCheckCancelAndTimeoutTest();
});

async function runBookSourceCheckCancelAndTimeoutTest() {
  await runBookSourceCheckCancelScenario();
  await runBookSourceCheckRunBudgetScenario();
  await runBookSourceCheckSingleSourceTimeoutScenario();
}

async function runBookSourceCheckCancelScenario() {
  setBookSourceCheckTimingForTest({ hostIntervalMs: 0, manualCooldownMs: 0 });
  const collection = addCollection(
    Array.from({ length: 6 }, (_, index) =>
      bookSource(`https://11.11.11.40/k${index}`, { bookSourceName: `取消 ${index}` })
    )
  );
  probeHandler = async (url, options) => {
    await delay(200, options.signal);
    return textResponse('ok');
  };
  const started = await startBookSourceCheckRun({
    scope: { mode: 'selected', resourceIds: [collection.id] },
  });
  const cancelled = cancelBookSourceCheckRun(started.runId);
  assert.equal(cancelled.cancelled, true);
  const run = await waitRun(started.runId);
  assert.equal(run.cancelled, true);
  assert.ok(run.checked < 6);
  assert.ok(run.notStarted > 0);
  assert.equal(run.checked + run.notStarted, 6);
  const count = db.prepare('SELECT COUNT(*) AS count FROM book_source_checks').get();
  assert.equal(Number(count.count), run.checked);
}

async function runBookSourceCheckRunBudgetScenario() {
  db.exec('DELETE FROM book_source_checks');
  db.exec('DELETE FROM book_source_check_runs');
  setBookSourceCheckTimingForTest({ runBudgetMs: 70, sourceBudgetMs: 2000 });
  const slow = addCollection(
    Array.from({ length: 6 }, (_, index) =>
      bookSource(`https://11.11.11.41/t${index}`, { bookSourceName: `超时 ${index}` })
    )
  );
  probeHandler = async (url, options) => {
    await delay(300, options.signal);
    return textResponse('ok');
  };
  const started = await startBookSourceCheckRun({
    scope: { mode: 'selected', resourceIds: [slow.id] },
  });
  const run = await waitRun(started.runId);
  assert.equal(run.timedOut, true);
  assert.ok(run.checked < 6);
  assert.equal(run.checked + run.notStarted, 6);
  const incomplete = db
    .prepare("SELECT COUNT(*) AS count FROM book_source_checks WHERE status = 'unknown'")
    .get();
  assert.ok(Number(incomplete.count) > 0);
}

async function runBookSourceCheckSingleSourceTimeoutScenario() {
  db.exec('DELETE FROM book_source_checks');
  db.exec('DELETE FROM book_source_check_runs');
  setBookSourceCheckTimingForTest({
    runBudgetMs: 5000,
    sourceBudgetMs: 80,
    requestTimeoutMs: 1000,
  });
  const singleCollection = addCollection([
    bookSource('https://11.11.11.42/slow', { bookSourceName: '单条超时' }),
  ]);
  const started = await startBookSourceCheckRun({
    scope: { mode: 'selected', resourceIds: [singleCollection.id] },
  });
  const run = await waitRun(started.runId);
  assert.equal(run.timedOut, false);
  assert.equal(run.checked, 1);
  assert.equal(run.unknown, 1);
  const row = db.prepare('SELECT status, reason_code FROM book_source_checks').get();
  assert.equal(row.status, 'unknown');
  assert.equal(row.reason_code, 'incomplete');
}

test('单请求超时按白名单重试一次；非重试错误只请求一次', async () => {
  setBookSourceCheckTimingForTest({
    requestTimeoutMs: 30,
    sourceBudgetMs: 1000,
    retryDelayMs: 5,
  });
  fetchLog = [];
  probeHandler = async (url, options) => {
    await delay(100, options.signal);
    return textResponse('ok');
  };
  const result = await probeBookSourceUrl('https://11.11.11.50/timeout');
  assert.equal(result.kind, 'suspect');
  assert.equal(result.reasonCode, 'connect_timeout');
  assert.equal(result.attempts, 2);
  assert.equal(fetchLog.length, 2);
});

test('手动批次/单条复检限频、空范围 400、运行中 409', async () => {
  setBookSourceCheckTimingForTest({ manualCooldownMs: 60_000, singleCooldownMs: 60_000 });
  const collection = addCollection([
    bookSource('ftp://11.11.11.60/not-probeable', { bookSourceName: '不可探测' }),
  ]);
  let started = await startBookSourceCheckRun({
    scope: { mode: 'selected', resourceIds: [collection.id] },
  });
  await waitRun(started.runId);
  await assert.rejects(
    startBookSourceCheckRun({ scope: { mode: 'selected', resourceIds: [collection.id] } }),
    (err) => err instanceof HttpError && err.status === 429 && err.extra?.retryAfterSeconds > 0
  );
  const estimate = estimateBookSourceCheckScope({
    mode: 'selected',
    resourceIds: [collection.id],
  });
  assert.equal(estimate.rateLimit.limited, true);
  assert.ok(estimate.rateLimit.nextAllowedAt);

  const empty = estimateBookSourceCheckScope({ mode: 'selected', resourceIds: [999999] });
  assert.equal(empty.total, 0);
  setBookSourceCheckTimingForTest({ manualCooldownMs: 0 });
  await assert.rejects(
    startBookSourceCheckRun({ scope: { mode: 'selected', resourceIds: [999999] } }),
    (err) => err instanceof HttpError && err.status === 400
  );

  probeHandler = async () => textResponse('ok');
  const hash = buildBookSourceUniverse({ resourceIds: [collection.id] }).sources[0].hash;
  const single = await runSingleBookSourceCheck(hash);
  assert.equal(single.check.status, 'unknown');
  assert.equal(single.check.reasonCode, 'no_probe_target');
  await assert.rejects(
    runSingleBookSourceCheck(hash),
    (err) => err instanceof HttpError && err.status === 429
  );

  db.exec('DELETE FROM book_source_check_runs');
  db.exec('DELETE FROM book_source_checks');
  setBookSourceCheckTimingForTest({ manualCooldownMs: 0 });
  const busyCollection = addCollection([
    bookSource('https://11.11.11.61/busy', { bookSourceName: '运行中' }),
  ]);
  probeHandler = async (url, options) => {
    await delay(150, options.signal);
    return textResponse('ok');
  };
  started = await startBookSourceCheckRun({
    scope: { mode: 'selected', resourceIds: [busyCollection.id] },
  });
  await assert.rejects(
    startBookSourceCheckRun({
      scope: { mode: 'selected', resourceIds: [busyCollection.id] },
    }),
    (err) => err instanceof HttpError && err.status === 409
  );
  cancelBookSourceCheckRun(started.runId);
  await waitRun(started.runId);
});

test('停用书源单条复检返回 400：该书源停用，不参与体检', async () => {
  const collection = addCollection([
    bookSource('https://11.11.11.83/disabled-single', { enabled: false }),
  ]);
  const entry = buildBookSourceUniverse({ resourceIds: [collection.id] }).sources[0];
  assert.equal(entry.disabled, true);
  await assert.rejects(
    runSingleBookSourceCheck(entry.hash),
    (err) =>
      err instanceof HttpError && err.status === 400 && err.message === '该书源停用，不参与体检'
  );
});

test('看板三态、筛选、分页、详情与 30 天过期语义', () => {
  runBookSourceCheckBoardTest();
});

function runBookSourceCheckBoardTest() {
  const now = Date.now();
  const collection = addCollection([
    bookSource('https://11.11.11.70/a', { bookSourceName: '通过书源' }),
    bookSource('https://11.11.11.70/b', { bookSourceName: '疑似书源' }),
    bookSource('https://11.11.11.70/c', { bookSourceName: '过期书源' }),
    bookSource('https://11.11.11.70/d', {
      bookSourceName: '停用书源',
      enabled: false,
    }),
  ]);
  const passHash = insertCheck({
    url: 'https://11.11.11.70/a',
    name: '通过书源',
    status: 'pass',
    checkedAt: new Date(now - 60_000).toISOString(),
  });
  const suspectHash = insertCheck({
    url: 'https://11.11.11.70/b',
    name: '疑似书源',
    status: 'suspect',
    reasonCode: 'dns_error',
    checkedAt: new Date(now - 120_000).toISOString(),
  });
  const expiredHash = insertCheck({
    url: 'https://11.11.11.70/c',
    name: '过期书源',
    status: 'unknown',
    reasonCode: 'http_403',
    checkedAt: new Date(now - 40 * 24 * 3600 * 1000).toISOString(),
  });

  assertBookSourceCheckOverviewSummary(now);
  assertBookSourceCheckFilters(now, collection, passHash, suspectHash);
  assertBookSourceCheckPagingAndDetail(now, expiredHash);
}

function assertBookSourceCheckOverviewSummary(now) {
  const overview = getBookSourceCheckOverview({ now });
  assert.equal(overview.summary.sourceTotal, 3);
  assert.equal(overview.summary.disabledSources, 1);
  assert.equal(overview.summary.passed, 1);
  assert.equal(overview.summary.suspect, 1);
  assert.equal(overview.summary.unknown, 1);
  assert.equal(overview.summary.expired, 1);
  assert.equal(overview.items.length, 4);
  const disabled = overview.items.find((item) => item.hash === __test.hashOf('https://11.11.11.70/d'));
  assert.equal(disabled.status, 'disabled');
  assert.equal(disabled.statusLabel, '不参与');
}

function assertBookSourceCheckFilters(now, collection, passHash, suspectHash) {
  const suspectOnly = getBookSourceCheckOverview({ status: 'suspect', now });
  assert.equal(suspectOnly.total, 1);
  assert.equal(suspectOnly.items[0].hash, suspectHash);
  assert.equal(suspectOnly.items[0].reasonLabel, 'DNS 解析失败');

  const byHost = getBookSourceCheckOverview({ q: '11.11.11.70', now });
  assert.equal(byHost.total, 4);
  const byName = getBookSourceCheckOverview({ q: '通过书源', now });
  assert.equal(byName.total, 1);
  assert.equal(byName.items[0].hash, passHash);
  const byCollection = getBookSourceCheckOverview({ q: collection.name, now });
  assert.equal(byCollection.total, 4);
}

function assertBookSourceCheckPagingAndDetail(now, expiredHash) {
  const paged = getBookSourceCheckOverview({ page: 2, pageSize: 2, now });
  assert.equal(paged.total, 4);
  assert.equal(paged.pageCount, 2);
  assert.equal(paged.items.length, 2);
  const capped = getBookSourceCheckOverview({ pageSize: 999, now });
  assert.equal(capped.pageSize, 50);

  const detail = getBookSourceCheckDetail(expiredHash, { now });
  assert.equal(detail.status, 'unknown');
  assert.equal(detail.expired, true);
  assert.equal(detail.history.length, 1);
  assert.equal(detail.history[0].reasonLabel, '拒绝访问（403）');

  assert.throws(
    () => getBookSourceCheckDetail('not-a-hash', { now }),
    (err) => err instanceof HttpError && err.status === 404
  );
}

test('3xx 原因码：不可跟随的 3xx 归 http_3xx，可跟随的 3xx 缺 Location 归 redirect_error', async () => {
  probeHandler = async () =>
    new Response('', { status: 300, headers: { location: 'https://11.11.11.14/next' } });
  let result = await probeBookSourceUrl('https://11.11.11.14/300');
  assert.equal(result.kind, 'unknown');
  assert.equal(result.reasonCode, 'http_3xx');
  assert.equal(result.httpStatus, 300);
  assert.equal(fetchLog.length, 1);

  probeHandler = async () => new Response(null, { status: 304 });
  result = await probeBookSourceUrl('https://11.11.11.14/304');
  assert.equal(result.kind, 'unknown');
  assert.equal(result.reasonCode, 'http_3xx');
  assert.equal(result.httpStatus, 304);

  probeHandler = async () => new Response(null, { status: 301 });
  result = await probeBookSourceUrl('https://11.11.11.14/301');
  assert.equal(result.kind, 'unknown');
  assert.equal(result.reasonCode, 'redirect_error');
  assert.equal(result.httpStatus, 301);
});

test('过期疑似不计入排除；最新结果覆盖旧结论', () => {
  const now = Date.now();
  addCollection([
    bookSource('https://11.11.11.71/old-suspect'),
    bookSource('https://11.11.11.71/new-pass'),
    bookSource('https://11.11.11.71/recent-suspect'),
  ]);
  const oldSuspect = insertCheck({
    url: 'https://11.11.11.71/old-suspect',
    status: 'suspect',
    reasonCode: 'http_404',
    checkedAt: new Date(now - 40 * 24 * 3600 * 1000).toISOString(),
  });
  insertCheck({
    url: 'https://11.11.11.71/new-pass',
    status: 'suspect',
    reasonCode: 'connect_error',
    checkedAt: new Date(now - 60_000).toISOString(),
  });
  insertCheck({
    url: 'https://11.11.11.71/new-pass',
    status: 'pass',
    checkedAt: new Date(now - 30_000).toISOString(),
  });
  const recentSuspect = insertCheck({
    url: 'https://11.11.11.71/recent-suspect',
    status: 'suspect',
    reasonCode: 'tls_error',
    checkedAt: new Date(now - 10_000).toISOString(),
  });
  const active = getActiveSuspectHashes(now);
  assert.ok(!active.has(oldSuspect));
  assert.ok(active.has(recentSuspect));
  assert.ok(!active.has(__test.hashOf('https://11.11.11.71/new-pass')));
  assert.equal(previewBookSourceHealthAggregate({ mode: 'all', healthFilter: 'reachable' }).stats.excluded, 1);
});

test('保留策略：单书源 10 条/90 天且保底 1 条，批次 50 条/180 天，清理 ≤500', () => {
  runBookSourceCheckRetentionTest();
});

function runBookSourceCheckRetentionTest() {
  const now = Date.now();
  assertBookSourceChecksPerSourceRetention(now);
  assertBookSourceRunsRetention(now);
  assertBookSourceRunsInterrupted(now);
}

function assertBookSourceChecksPerSourceRetention(now) {
  const url = 'https://11.11.11.80/retain';
  for (let index = 0; index < 12; index += 1) {
    insertCheck({ url, status: 'pass', checkedAt: new Date(now - index * 1000).toISOString() });
  }
  let removed = purgeBookSourceCheckData(now);
  assert.equal(removed.checks, 2);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM book_source_checks').get().count, 10);

  const oldUrl = 'https://11.11.11.80/old';
  insertCheck({
    url: oldUrl,
    status: 'pass',
    checkedAt: new Date(now - 181 * 24 * 3600 * 1000).toISOString(),
  });
  removed = purgeBookSourceCheckData(now);
  assert.equal(removed.checks, 1);
  assert.equal(
    db.prepare('SELECT COUNT(*) AS count FROM book_source_checks WHERE source_hash = ?').get(
      __test.hashOf(oldUrl)
    ).count,
    0
  );

  const keepLatestUrl = 'https://11.11.11.80/keep-latest';
  insertCheck({
    url: keepLatestUrl,
    status: 'pass',
    checkedAt: new Date(now - 150 * 24 * 3600 * 1000).toISOString(),
  });
  insertCheck({
    url: keepLatestUrl,
    status: 'pass',
    checkedAt: new Date(now - 100 * 24 * 3600 * 1000).toISOString(),
  });
  purgeBookSourceCheckData(now);
  assert.equal(
    db
      .prepare('SELECT COUNT(*) AS count FROM book_source_checks WHERE source_hash = ?')
      .get(__test.hashOf(keepLatestUrl)).count,
    1
  );
}

function assertBookSourceRunsRetention(now) {
  for (let index = 0; index < 55; index += 1) {
    insertRunRow({
      runId: `run-${String(index).padStart(3, '0')}`,
      startedAt: new Date(now - index * 1000).toISOString(),
    });
  }
  const batchRemoved = purgeBookSourceCheckData(now);
  assert.ok(batchRemoved.runs >= 5);
  assert.ok(listBookSourceCheckRuns(100).length <= 50);

  const oldRunAt = new Date(now - 181 * 24 * 3600 * 1000).toISOString();
  insertRunRow({ runId: 'old-run', startedAt: oldRunAt });
  purgeBookSourceCheckData(now);
  const oldRun = db
    .prepare('SELECT COUNT(*) AS count FROM book_source_check_runs WHERE run_id = ?')
    .get('old-run');
  assert.equal(oldRun.count, 0);
}

function assertBookSourceRunsInterrupted(now) {
  db.exec('DELETE FROM book_source_check_runs');
  const interruptedAt = new Date(now + 5000).toISOString();
  insertRunRow({
    runId: 'interrupted-run',
    startedAt: interruptedAt,
    finishedAt: null,
    total: 10,
    checked: 4,
    passed: 2,
    suspect: 1,
    unknown: 1,
    notStarted: 6,
  });
  assert.equal(markInterruptedBookSourceRuns(now), 1);
  const interrupted = listBookSourceCheckRuns(50).find((run) => run.runId === 'interrupted-run');
  assert.equal(interrupted.interrupted, true);
  assert.equal(interrupted.statusLabel, '中断');
  assert.equal(interrupted.notStarted, 6);
}

test('聚合 healthFilter：默认 all，reachable 只排除最近 30 天最新疑似，空结果 502', () => {
  runBookSourceAggregateHealthFilterTest();
});

function runBookSourceAggregateHealthFilterTest() {
  const now = Date.now();
  const collection = addCollection([
    bookSource('https://11.11.11.90/unchecked'),
    bookSource('https://11.11.11.90/suspect'),
    bookSource('https://11.11.11.90/unknown'),
    bookSource('https://11.11.11.90/old-suspect'),
  ]);
  insertCheck({
    url: 'https://11.11.11.90/suspect',
    status: 'suspect',
    reasonCode: 'dns_error',
    checkedAt: new Date(now - 1000).toISOString(),
  });
  insertCheck({
    url: 'https://11.11.11.90/unknown',
    status: 'unknown',
    reasonCode: 'http_403',
    checkedAt: new Date(now - 1000).toISOString(),
  });
  insertCheck({
    url: 'https://11.11.11.90/old-suspect',
    status: 'suspect',
    reasonCode: 'http_404',
    checkedAt: new Date(now - 40 * 24 * 3600 * 1000).toISOString(),
  });

  assertLegacyAggregateHealthFilterDefault(collection);
  assertInvalidHealthFilterFallsBack(collection);
  assertReachableAggregateHealthFilter(collection);
  assertReachableOnlySuspectsThrows();
}

function assertLegacyAggregateHealthFilterDefault(collection) {
  const legacy = normalizeAggregateInput({
    name: '旧书源聚合',
    slug: 'book-legacy',
    kind: 'book_source',
    config: { resourceIds: [collection.id] },
  });
  assert.deepEqual(legacy.errors, []);
  assert.equal(legacy.value.config.healthFilter, 'all');
  const legacyBuilt = buildBookSourceAggregateContent({
    ...legacy.value,
    id: 0,
    updatedAt: new Date().toISOString(),
  });
  assert.equal(legacyBuilt.stats.bookSources, 4);
  assert.equal(JSON.parse(legacyBuilt.content).length, 4);
  assert.ok(!('healthFilter' in JSON.parse(legacyBuilt.content)[0]));
}

function assertInvalidHealthFilterFallsBack(collection) {
  const invalid = normalizeAggregateInput({
    name: '非法过滤',
    slug: 'book-invalid',
    kind: 'book_source',
    config: { resourceIds: [collection.id], healthFilter: 'pass' },
  });
  assert.match(invalid.warnings.join('\n'), /健康过滤参数不合法/);
  assert.equal(invalid.value.config.healthFilter, 'all');
}

function assertReachableAggregateHealthFilter(collection) {
  const reachable = normalizeAggregateInput({
    name: '网络可达',
    slug: 'book-reachable',
    kind: 'book_source',
    config: { resourceIds: [collection.id], healthFilter: 'reachable' },
  });
  const built = buildBookSourceAggregateContent({
    ...reachable.value,
    id: 0,
    updatedAt: new Date().toISOString(),
  });
  const urls = JSON.parse(built.content).map((item) => item.bookSourceUrl);
  assert.deepEqual(urls.sort(), [
    'https://11.11.11.90/old-suspect',
    'https://11.11.11.90/unknown',
    'https://11.11.11.90/unchecked',
  ].sort());
  assert.equal(built.stats.bookSources, 3);
  assert.equal(built.stats.excluded, 1);
  assert.equal(built.stats.healthFilter, 'reachable');
  assert.ok(!built.content.includes('"healthFilter"'));
  assert.ok(!built.content.includes('"status"'));

  const preview = previewBookSourceHealthAggregate({
    mode: 'selected',
    resourceIds: [collection.id],
    healthFilter: 'reachable',
  });
  assert.equal(preview.stats.merged, 4);
  assert.equal(preview.stats.excluded, 1);
  assert.equal(preview.stats.retained, 3);
  assert.equal(preview.stats.unknown, 2);
  assert.equal(preview.stats.unchecked, 1);
  assert.equal(preview.stats.expired, 1);

  const emptyPreview = previewBookSourceHealthAggregate({
    mode: 'selected',
    resourceIds: [],
    healthFilter: 'reachable',
  });
  assert.equal(emptyPreview.stats.merged, 0);
  assert.ok(emptyPreview.warnings.some((item) => item.includes('没有可体检')));
}

function assertReachableOnlySuspectsThrows() {
  db.exec('DELETE FROM resources');
  db.exec('DELETE FROM book_source_checks');
  const onlySuspect = addCollection([bookSource('https://11.11.11.91/only')]);
  insertCheck({
    url: 'https://11.11.11.91/only',
    status: 'suspect',
    reasonCode: 'connect_error',
    checkedAt: new Date().toISOString(),
  });
  const allSuspect = normalizeAggregateInput({
    name: '全部疑似',
    slug: 'book-all-suspect',
    kind: 'book_source',
    config: { resourceIds: [onlySuspect.id], healthFilter: 'reachable' },
  });
  assert.throws(
    () =>
      buildBookSourceAggregateContent({
        ...allSuspect.value,
        id: 0,
        updatedAt: new Date().toISOString(),
      }),
    (err) => err instanceof HttpError && err.status === 502
  );
}

test('reachable 保留停用书源条目（30 天内 suspected 与过期均保留），预览统计一致', () => {
  const now = Date.now();
  const collection = addCollection([
    bookSource('https://11.11.11.93/disabled-fresh', { enabled: false }),
    bookSource('https://11.11.11.93/disabled-old', { enabled: false }),
    bookSource('https://11.11.11.93/enabled-fresh'),
    bookSource('https://11.11.11.93/unchecked'),
  ]);
  insertCheck({
    url: 'https://11.11.11.93/disabled-fresh',
    status: 'suspect',
    reasonCode: 'connect_error',
    checkedAt: new Date(now - 1000).toISOString(),
  });
  insertCheck({
    url: 'https://11.11.11.93/disabled-old',
    status: 'suspect',
    reasonCode: 'http_404',
    checkedAt: new Date(now - 40 * 24 * 3600 * 1000).toISOString(),
  });
  insertCheck({
    url: 'https://11.11.11.93/enabled-fresh',
    status: 'suspect',
    reasonCode: 'tls_error',
    checkedAt: new Date(now - 1000).toISOString(),
  });

  const reachable = normalizeAggregateInput({
    name: '停用保留',
    slug: 'book-reachable-disabled',
    kind: 'book_source',
    config: { resourceIds: [collection.id], healthFilter: 'reachable' },
  });
  const built = buildBookSourceAggregateContent({
    ...reachable.value,
    id: 0,
    updatedAt: new Date().toISOString(),
  });
  const urls = JSON.parse(built.content).map((item) => item.bookSourceUrl).sort();
  assert.deepEqual(urls, [
    'https://11.11.11.93/disabled-fresh',
    'https://11.11.11.93/disabled-old',
    'https://11.11.11.93/unchecked',
  ]);
  assert.equal(built.stats.bookSources, 3);
  assert.equal(built.stats.excluded, 1);

  const preview = previewBookSourceHealthAggregate({
    mode: 'selected',
    resourceIds: [collection.id],
    healthFilter: 'reachable',
  });
  assert.equal(preview.stats.merged, 4);
  assert.equal(preview.stats.excluded, 1);
  assert.equal(preview.stats.retained, 3);
  assert.equal(preview.stats.expired, 1);
});

test('通知阈值、脱敏与事件级/渠道级去重', async () => {
  assert.equal(__test.shouldNotifyBookSourceRun({ passed: 7, suspect: 3 }), true);
  assert.equal(__test.shouldNotifyBookSourceRun({ passed: 4, suspect: 0 }), false);
  assert.equal(__test.shouldNotifyBookSourceRun({ passed: 7, suspect: 2 }), false);
  assert.equal(__test.shouldNotifyBookSourceRun({ passed: 0, suspect: 0 }), false);
  assert.equal(__test.shouldNotifyBookSourceRun({ passed: 1, suspect: 1 }), false);

  const payload = buildBookSourceNotification({
    checked: 10,
    passed: 6,
    suspect: 4,
    collectionNames: ['合集 A\n伪造标题', '合集 B'],
  });
  assert.equal(payload.eventType, 'book_source_check_failed');
  assert.equal(payload.title, '书源大面积失效');
  assert.match(payload.message, /10 条/);
  assert.match(payload.message, /40%/);
  assert.ok(!payload.message.includes('\n'));
  assert.ok(!payload.message.includes('http'));

  createChannel({
    name: '书源通知渠道',
    type: 'webhook',
    enabled: true,
    allowPrivate: false,
    url: 'https://12.12.12.12/hook',
    events: ['book_source_check_failed'],
  });
  const first = dispatchEvent({
    ...payload,
    eventKey: 'book_source_check',
  });
  assert.equal(first.queued, 1);
  const second = dispatchEvent({
    ...payload,
    eventKey: 'book_source_check',
  });
  assert.equal(second.deduped, true);
  await waitForNotificationsIdle();
  const deliveries = listDeliveries({ limit: 10 });
  assert.equal(deliveries.items.length, 1);
  assert.equal(deliveries.items[0].eventType, 'book_source_check_failed');
  assert.equal(deliveries.items[0].result, 'success');
});

test('自动体检默认关闭，间隔 24/72/168，自动批次不占用手动限频', async () => {
  assert.deepEqual(readBookSourceCheckSettings(), {
    bookSourceCheckAutoEnabled: false,
    bookSourceCheckIntervalHours: 24,
  });
  setSetting('book_source_check_interval_hours', '168');
  assert.equal(readBookSourceCheckSettings().bookSourceCheckIntervalHours, 168);
  setSetting('book_source_check_interval_hours', '999');
  assert.equal(readBookSourceCheckSettings().bookSourceCheckIntervalHours, 24);

  const collection = addCollection([
    bookSource('ftp://11.11.11.100/disabled-probe', { bookSourceName: '自动不可探测' }),
  ]);
  assert.deepEqual(await runBookSourceAutoTickForTest({ now: Date.now() }), {
    skipped: 'disabled',
  });

  setSetting('book_source_check_auto', '1');
  setBookSourceCheckTimingForTest({ manualCooldownMs: 60_000 });
  const now = Date.now();
  const first = await runBookSourceAutoTickForTest({ now });
  assert.equal(first.started, true);
  let run = await waitRun(first.run.runId);
  assert.equal(run.checked, 1);
  assert.equal(run.trigger, 'auto');

  const second = await runBookSourceAutoTickForTest({ now: now + 60_000 });
  assert.equal(second.skipped, 'interval');

  const third = await runBookSourceAutoTickForTest({ now: now + 25 * 3600 * 1000 });
  assert.equal(third.started, true);
  run = await waitRun(third.run.runId);
  assert.equal(run.checked, 1);

  // 自动批次不受手动 5 分钟冷却影响；估算是手动口径，仍应限频。
  const estimate = estimateBookSourceCheckScope({
    mode: 'selected',
    resourceIds: [collection.id],
  });
  assert.equal(estimate.total, 1);
});

test('迁移幂等：重复启动保留既有数据且新表存在', () => {
  const migrationDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-book-checks-migrate-'));
  const firstCode = `
    import { db, insertResource } from './src/db.js';
    insertResource({
      slug: 'migrate-1', name: '迁移书源', kind: 'legado_book_source',
      behavior: 'classical', format: 'text', interval: 86400, description: '',
      content: '[]\\n', accessToken: '', enabled: true,
    });
    db.close();
    console.log('MIGRATE_OK');
  `;
  const secondCode = `
    import { db } from './src/db.js';
    const count = db.prepare('SELECT COUNT(*) AS count FROM resources').get().count;
    const checks = db.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type='table' AND name='book_source_checks'").get().count;
    const runs = db.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type='table' AND name='book_source_check_runs'").get().count;
    console.log(JSON.stringify({ count, checks, runs }));
    db.close();
  `;
  try {
    const env = { ...process.env, DATA_DIR: migrationDir };
    execFileSync(process.execPath, ['--no-warnings', '--input-type=module', '-e', firstCode], {
      cwd: root,
      env,
      encoding: 'utf8',
    });
    const output = execFileSync(
      process.execPath,
      ['--no-warnings', '--input-type=module', '-e', secondCode],
      { cwd: root, env, encoding: 'utf8' }
    ).trim();
    assert.equal(output.slice(output.lastIndexOf('\n') + 1), '{"count":1,"checks":1,"runs":1}');
  } finally {
    fs.rmSync(migrationDir, { recursive: true, force: true });
  }
});

/*
 * P1 计时竞态回归：单请求 hop 定时器与单条/批次预算定时器可能相差 1–2ms 到期。
 * 结果必须由“哪个预算在约束”决定，而不是“哪个定时器先触发”。
 */

test('source 先到期：单书源预算固定 unknown/incomplete，不随定时器漂移', async () => {
  setBookSourceCheckTimingForTest({
    runBudgetMs: 5000,
    sourceBudgetMs: 80,
    requestTimeoutMs: 1000,
  });
  probeHandler = async (url, options) => {
    await delay(300, options.signal);
    return textResponse('ok');
  };

  for (let round = 0; round < 3; round += 1) {
    const collection = addCollection([
      bookSource(`https://11.11.11.70/source-first-${round}`, {
        bookSourceName: `预算优先 ${round}`,
      }),
    ]);
    const started = await startBookSourceCheckRun({
      scope: { mode: 'selected', resourceIds: [collection.id] },
    });
    const run = await waitRun(started.runId);
    assert.equal(run.timedOut, false);
    assert.equal(run.checked, 1);
    assert.equal(run.unknown, 1);
    const rows = db
      .prepare('SELECT status, reason_code FROM book_source_checks WHERE run_id = ?')
      .all(started.runId);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, 'unknown');
    assert.equal(rows[0].reason_code, 'incomplete');
  }
});

test('hop 先到期：单请求超时固定 suspect/connect_timeout 并重试一次', async () => {
  setBookSourceCheckTimingForTest({
    requestTimeoutMs: 30,
    sourceBudgetMs: 1000,
    runBudgetMs: 5000,
    retryDelayMs: 5,
  });
  probeHandler = async (url, options) => {
    await delay(100, options.signal);
    return textResponse('ok');
  };

  for (let round = 0; round < 3; round += 1) {
    fetchLog = [];
    const result = await probeBookSourceUrl(`https://11.11.11.71/hop-first-${round}`);
    assert.equal(result.kind, 'suspect');
    assert.equal(result.reasonCode, 'connect_timeout');
    assert.equal(result.attempts, 2);
    assert.equal(fetchLog.length, 2);
  }
});

test('run 预算先到期：在飞记录固定 unknown/incomplete 且批次 timedOut', async () => {
  setBookSourceCheckTimingForTest({
    runBudgetMs: 70,
    sourceBudgetMs: 2000,
    requestTimeoutMs: 1000,
  });
  probeHandler = async (url, options) => {
    await delay(300, options.signal);
    return textResponse('ok');
  };
  const collection = addCollection(
    Array.from({ length: 6 }, (_, index) =>
      bookSource(`https://11.11.11.72/run-first-${index}`, {
        bookSourceName: `批次预算 ${index}`,
      })
    )
  );
  const started = await startBookSourceCheckRun({
    scope: { mode: 'selected', resourceIds: [collection.id] },
  });
  const run = await waitRun(started.runId);
  assert.equal(run.timedOut, true);
  assert.ok(run.checked < 6);
  assert.equal(run.checked + run.notStarted, 6);
  const rows = db
    .prepare('SELECT status, reason_code FROM book_source_checks WHERE run_id = ?')
    .all(started.runId);
  assert.ok(rows.length > 0);
  for (const row of rows) {
    assert.equal(row.status, 'unknown');
    assert.equal(row.reason_code, 'incomplete');
  }
});

test('同毫秒平局：单书源预算优先，重复运行结果一致', async () => {
  setBookSourceCheckTimingForTest({
    runBudgetMs: 5000,
    sourceBudgetMs: 80,
    requestTimeoutMs: 80,
  });
  probeHandler = async (url, options) => {
    await delay(300, options.signal);
    return textResponse('ok');
  };

  for (let round = 0; round < 3; round += 1) {
    const collection = addCollection([
      bookSource(`https://11.11.11.73/tie-${round}`, { bookSourceName: `平局 ${round}` }),
    ]);
    const started = await startBookSourceCheckRun({
      scope: { mode: 'selected', resourceIds: [collection.id] },
    });
    const run = await waitRun(started.runId);
    assert.equal(run.timedOut, false);
    assert.equal(run.checked, 1);
    assert.equal(run.unknown, 1);
    const rows = db
      .prepare('SELECT status, reason_code FROM book_source_checks WHERE run_id = ?')
      .all(started.runId);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, 'unknown');
    assert.equal(rows[0].reason_code, 'incomplete');
  }
});

// S3-2：控制字符正则仅加行尾 disable 注释，正则文本未改；用逐码点参照正则校验新旧语义一致。
test('lint 清理后的控制字符正则与参照写法逐码点等价', () => {
  const ch = (code) => String.fromCharCode(code);
  const reference = new RegExp(`[${ch(0)}-${ch(0x1f)}${ch(0x7f)}]`);
  for (const code of [0, 1, 9, 31, 127, 32, 65, 128, 0x3000]) {
    const bad = reference.test(ch(code));
    const l1 = __test.analyzeL1(`https://a.test/p${ch(code)}x`);
    assert.equal(l1.ok, !bad, `L1 code ${code}`);
    const l2 = __test.analyzeL2(`https://a.test/s${ch(code)}x?q={{key}}`);
    assert.equal(l2.unbuildable, bad, `L2 code ${code}`);
    if (bad) assert.equal(__test.exportHost(`a${ch(code)}b.test`), 'ab.test', `host code ${code}`);
  }
  assert.equal(__test.exportHost('https://user:pw@Example.TEST:8080/p?q=1'), 'example.test');
  const payload = buildBookSourceNotification({
    checked: 5,
    passed: 3,
    suspect: 2,
    collectionNames: [`合${ch(1)}${ch(127)}集`, '普通\u3000名'],
  });
  assert.match(payload.message, /合 集/);
  assert.match(payload.message, /普通\u3000名/);
});

test('书源体检通知派发失败走 logger：只带 runId/计数/错误信息，不含 URL 与 token', async () => {
  const { createLogger } = await import('../src/infra/logger.js');
  const lines = [];
  const logger = createLogger({ sink: (line) => lines.push(line) });
  const state = { runId: 'bsc-s3-2-run', checked: 8, passed: 4, suspect: 2, suspectCollections: ['合集 A'] };
  const dispatch = () => {
    throw new Error('POST https://hook.example.test/send/FAKE_PATH_TOKEN_123?access_token=FAKE_QUERY_TOKEN_456 失败');
  };
  assert.equal(__test.notifyCompletedRun(state, { dispatch, logger }), undefined);
  assert.equal(lines.length, 1);
  const record = JSON.parse(lines[0]);
  assert.equal(record.level, 'warn');
  assert.equal(record.message, '书源体检通知派发失败');
  assert.equal(record.module, 'book-source-check');
  assert.deepEqual(
    { runId: record.context.runId, checked: record.context.checked, suspect: record.context.suspect },
    { runId: 'bsc-s3-2-run', checked: 8, suspect: 2 }
  );
  assert.match(record.context.error, /POST \[url\] 失败/);
  for (const secret of ['FAKE_PATH_TOKEN_123', 'FAKE_QUERY_TOKEN_456', 'hook.example.test', '合集 A']) {
    assert.equal(lines[0].includes(secret), false, secret);
  }
  // 达阈值时派发 payload 与改写前字段一致；未达阈值不派发也不记日志
  const sent = [];
  __test.notifyCompletedRun(state, { dispatch: (payload) => sent.push(payload), logger });
  assert.deepEqual(sent, [buildBookSourceNotification({ checked: 8, passed: 4, suspect: 2, collectionNames: ['合集 A'] })]);
  __test.notifyCompletedRun({ ...state, passed: 3, suspect: 1 }, { dispatch, logger });
  assert.equal(lines.length, 1);
});

test('S3-6a 自动体检跳过/批次执行失败走注入 logger：级别对应、带 runId，错误信息去 URL', async () => {
  const { createLogger } = await import('../src/infra/logger.js');
  const lines = [];
  const logger = createLogger({ sink: (line) => lines.push(line) });
  const records = () => lines.map((line) => JSON.parse(line));
  const raise = 'blocked https://evil.example/p/tok-path-s36a?token=tok-query-s36a';
  addCollection([bookSource('https://11.11.11.36/s36a', { bookSourceName: 'S36A 书源' })]);
  setSetting('book_source_check_auto', '1');

  db.exec(`CREATE TEMP TRIGGER s36a_block_run BEFORE INSERT ON book_source_check_runs
    BEGIN SELECT RAISE(ABORT, '${raise}'); END;`);
  let skipped;
  try {
    skipped = await runBookSourceAutoTickForTest({ now: Date.now(), logger });
  } finally {
    db.exec('DROP TRIGGER IF EXISTS s36a_block_run;');
  }
  assert.deepEqual(skipped, { skipped: 'error' });
  const warn = records().find((record) => record.message === '书源自动体检跳过');
  assert.equal(warn.level, 'warn');
  assert.equal(warn.module, 'book-source-check');
  assert.match(warn.context.error, /\[url\]/);

  db.exec(`CREATE TEMP TRIGGER s36a_block_check BEFORE INSERT ON book_source_checks
    BEGIN SELECT RAISE(ABORT, '${raise}'); END;`);
  let started;
  try {
    started = await runBookSourceAutoTickForTest({ now: Date.now(), logger });
    assert.equal(started.started, true);
    await waitRun(started.run.runId);
  } finally {
    db.exec('DROP TRIGGER IF EXISTS s36a_block_check;');
  }
  const failed = records().find((record) => record.message === '书源体检批次执行失败');
  assert.equal(failed.level, 'error');
  assert.equal(failed.module, 'book-source-check');
  assert.equal(failed.context.runId, started.run.runId);
  assert.match(failed.context.error, /\[url\]/);
  const joined = lines.join('\n');
  for (const leaked of ['tok-path-s36a', 'tok-query-s36a', 'evil.example/p']) {
    assert.ok(!joined.includes(leaked), `日志不应包含 ${leaked}`);
  }
});
