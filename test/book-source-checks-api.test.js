import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Database } from 'node:sqlite';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-book-checks-api-test-'));
let child = null;
let base = '';
let cookie = '';
let serverLog = '';
let db = null;
let resourceCounter = 0;

function sha1(value) {
  return createHash('sha1').update(String(value).trim()).digest('hex');
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function waitForServer(timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`临时服务提前退出（${child.exitCode}）：\n${serverLog}`);
    }
    try {
      const response = await fetch(`${base}/api/auth/me`);
      if (response.ok) return;
    } catch {
      /* 服务尚未就绪 */
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`临时服务未就绪：\n${serverLog}`);
}

async function api(pathname, { method = 'GET', body, auth = true } = {}) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (auth && cookie) headers.cookie = cookie;
  const response = await fetch(`${base}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { response, text, json };
}

async function apiRaw(pathname) {
  const response = await fetch(`${base}${pathname}`, { headers: { cookie } });
  const buffer = Buffer.from(await response.arrayBuffer());
  return { response, text: buffer.toString('utf8'), buffer };
}

function insertExportRun(runId) {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO book_source_check_runs (run_id, started_at, created_at)
     VALUES (?, ?, ?)`
  ).run(runId, now, now);
}

function insertBookCollection(sources, { name = 'API 书源合集' } = {}) {
  resourceCounter += 1;
  const now = new Date().toISOString();
  const slug = `api-books-${resourceCounter}`;
  const info = db
    .prepare(
      `INSERT INTO resources
        (slug, name, kind, behavior, format, interval, description, content,
         access_token, enabled, revision, created_at, updated_at)
       VALUES (?, ?, 'legado_book_source', 'classical', 'text', 86400, '', ?, '', 1, 1, ?, ?)`
    )
    .run(slug, name, `${JSON.stringify(sources, null, 2)}\n`, now, now);
  return { id: Number(info.lastInsertRowid), slug, name };
}

function insertCheck(
  url,
  {
    name = '书源',
    status = 'pass',
    reasonCode = '',
    checkedAt = new Date().toISOString(),
    host = new URL(url).hostname,
  } = {}
) {
  const hash = sha1(url);
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO book_source_checks
      (run_id, source_hash, source_name, source_group, host, l2_host, status,
       reason_code, stage, probe_level, http_status_l1, http_status_l2,
       attempts_l1, attempts_l2, redirects, elapsed_ms, body_bytes, truncated,
       trigger, checked_at, created_at)
     VALUES ('', ?, ?, '', ?, '', ?, ?, 'l1', 'site', 200, 0, 1, 0, 0, 20, 10, 0,
             'batch', ?, ?)`
  ).run(hash, name, host, status, reasonCode, checkedAt, now);
  return hash;
}

async function waitForRun(runId, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await api(`/api/book-source-checks/runs/${encodeURIComponent(runId)}`);
    assert.equal(result.response.status, 200, result.text);
    if (result.json.run.finished) return result.json.run;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`批次 ${runId} 未完成`);
}

test.before(async () => {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ['--no-warnings', 'server.js'], {
    cwd: root,
    env: {
      ...process.env,
      DATA_DIR: dataDir,
      PORT: String(port),
      HOST: '127.0.0.1',
      SUBSTORE_EMBEDDED: 'false',
      ADMIN_PASSWORD: '',
      PROXY_SECRET: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  child.stdout.on('data', (chunk) => {
    serverLog += chunk;
  });
  child.stderr.on('data', (chunk) => {
    serverLog += chunk;
  });
  await waitForServer();

  const setup = await api('/api/auth/setup', {
    method: 'POST',
    auth: false,
    body: { username: 'bookchecktest', password: 'book-check-test-password-123' },
  });
  assert.equal(setup.response.status, 201, setup.text);
  cookie = setup.response.headers.getSetCookie().map((item) => item.split(';')[0]).join('; ');
  assert.ok(cookie);

  db = new Database(path.join(dataDir, 'subdeck.db'));
  db.exec('PRAGMA journal_mode = WAL;');
});

test.after(async () => {
  try {
    db?.close();
  } catch {
    /* ignore */
  }
  if (child && child.exitCode === null) {
    child.kill('SIGTERM');
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 3000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
    if (child.exitCode === null) child.kill('SIGKILL');
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

async function createBookAggregate({
  slug,
  name,
  resourceIds,
  healthFilter,
  accessToken = '',
}) {
  const result = await api('/api/aggregates', {
    method: 'POST',
    body: {
      slug,
      name,
      kind: 'book_source',
      config: { mode: 'selected', resourceIds, healthFilter },
      accessToken,
    },
  });
  assert.equal(result.response.status, 201, result.text);
  return result.json.aggregate;
}

test('体检 API 需要登录，总览筛选/分页、详情与估算可用', async () => {
  await runBookSourceChecksAccessTest();
});

async function runBookSourceChecksAccessTest() {
  await assertBookSourceChecksRequiresAuth();

  const collection = insertBookCollection([
    { bookSourceUrl: 'https://11.11.11.201/a', bookSourceName: '通过 API 书源', enabled: true },
    { bookSourceUrl: 'https://11.11.11.201/b', bookSourceName: '疑似 API 书源', enabled: true },
    { bookSourceUrl: 'https://11.11.11.201/c', bookSourceName: '未检 API 书源', enabled: true },
  ]);
  const passHash = insertCheck('https://11.11.11.201/a', {
    name: '通过 API 书源',
    status: 'pass',
  });
  const suspectHash = insertCheck('https://11.11.11.201/b', {
    name: '疑似 API 书源',
    status: 'suspect',
    reasonCode: 'dns_error',
  });

  await assertBookSourceChecksOverviewAndDetail(passHash, suspectHash);
  await assertBookSourceChecksEstimateAndPreview(collection);
}

async function assertBookSourceChecksRequiresAuth() {
  for (const [pathname, init] of [
    ['/api/book-source-checks', {}],
    ['/api/book-source-checks/estimate?mode=all', {}],
    ['/api/book-source-checks/runs?limit=10', {}],
    ['/api/book-source-checks/aggregate-preview?mode=all', {}],
    ['/api/book-source-checks/runs', { method: 'POST', body: { mode: 'all' } }],
  ]) {
    const result = await api(pathname, { ...init, auth: false });
    assert.equal(result.response.status, 401, pathname);
  }
}

async function assertBookSourceChecksOverviewAndDetail(passHash, suspectHash) {
  const overview = await api('/api/book-source-checks');
  assert.equal(overview.response.status, 200, overview.text);
  assert.equal(overview.json.summary.sourceTotal, 3);
  assert.equal(overview.json.summary.passed, 1);
  assert.equal(overview.json.summary.suspect, 1);
  assert.equal(overview.json.summary.unchecked, 1);
  assert.equal(overview.json.total, 3);

  const filtered = await api('/api/book-source-checks?status=suspect&q=疑似');
  assert.equal(filtered.response.status, 200, filtered.text);
  assert.equal(filtered.json.total, 1);
  assert.equal(filtered.json.items[0].hash, suspectHash);
  assert.equal(filtered.json.items[0].reasonLabel, 'DNS 解析失败');

  const paged = await api('/api/book-source-checks?page=2&pageSize=2');
  assert.equal(paged.response.status, 200, paged.text);
  assert.equal(paged.json.page, 2);
  assert.equal(paged.json.pageSize, 2);
  assert.equal(paged.json.items.length, 1);

  const detail = await api(`/api/book-source-checks/${passHash}`);
  assert.equal(detail.response.status, 200, detail.text);
  assert.equal(detail.json.hash, passHash);
  assert.equal(detail.json.status, 'pass');
  assert.equal(detail.json.history.length, 1);
  assert.ok(!JSON.stringify(detail.json).includes('https://11.11.11.201/a'));

  const missing = await api(`/api/book-source-checks/${'0'.repeat(40)}`);
  assert.equal(missing.response.status, 404, missing.text);
  assert.equal(missing.json.error.message, '书源不存在或已从合集移除');
}

async function assertBookSourceChecksEstimateAndPreview(collection) {
  const estimate = await api(
    `/api/book-source-checks/estimate?mode=selected&resourceIds=${collection.id}`
  );
  assert.equal(estimate.response.status, 200, estimate.text);
  assert.equal(estimate.json.total, 3);
  assert.equal(estimate.json.remaining, 0);
  assert.equal(estimate.json.limitedTo, 200);
  assert.equal(estimate.json.rateLimit.limited, false);

  const preview = await api(
    `/api/book-source-checks/aggregate-preview?mode=selected&resourceIds=${collection.id}&healthFilter=reachable`
  );
  assert.equal(preview.response.status, 200, preview.text);
  assert.equal(preview.json.stats.merged, 3);
  assert.equal(preview.json.stats.excluded, 1);
  assert.equal(preview.json.stats.retained, 2);
  assert.equal(preview.json.stats.unchecked, 1);
}

test('批次启动/轮询/历史/取消与单条复检限频走 HTTP', async () => {
  const collection = insertBookCollection([
    { bookSourceUrl: 'ftp://11.11.11.202/a', bookSourceName: '不可探测 A', enabled: true },
    { bookSourceUrl: 'ftp://11.11.11.202/b', bookSourceName: '不可探测 B', enabled: true },
  ]);

  const started = await api('/api/book-source-checks/runs', {
    method: 'POST',
    body: { scope: { mode: 'selected', resourceIds: [collection.id] } },
  });
  assert.equal(started.response.status, 202, started.text);
  assert.equal(started.json.run.total, 2);
  const run = await waitForRun(started.json.run.runId);
  assert.equal(run.finished, true);
  assert.equal(run.checked, 2);
  assert.equal(run.unknown, 2);
  assert.equal(run.notStarted, 0);
  assert.equal(run.trigger, 'manual');

  const history = await api('/api/book-source-checks/runs?limit=10');
  assert.equal(history.response.status, 200, history.text);
  assert.ok(history.json.items.some((item) => item.runId === run.runId));
  assert.equal(history.json.items[0].statusLabel, '已完成');

  const overview = await api('/api/book-source-checks');
  assert.equal(overview.response.status, 200, overview.text);
  const first = overview.json.items.find((item) => item.name === '不可探测 A');
  assert.ok(first);
  assert.equal(first.hash, sha1('ftp://11.11.11.202/a'));

  const recheck = await api(`/api/book-source-checks/${first.hash}/check`, {
    method: 'POST',
  });
  assert.equal(recheck.response.status, 200, recheck.text);
  assert.equal(recheck.json.check.status, 'unknown');
  assert.equal(recheck.json.check.reasonCode, 'no_probe_target');
  assert.equal(recheck.json.check.trigger, 'single');

  const limited = await api(`/api/book-source-checks/${first.hash}/check`, {
    method: 'POST',
  });
  assert.equal(limited.response.status, 429, limited.text);

  const secondRun = await api('/api/book-source-checks/runs', {
    method: 'POST',
    body: { scope: { mode: 'selected', resourceIds: [collection.id] } },
  });
  assert.equal(secondRun.response.status, 429, secondRun.text);
  assert.ok(secondRun.json.error.retryAfterSeconds > 0);

  const missingCancel = await api('/api/book-source-checks/runs/not-exist/cancel', {
    method: 'POST',
  });
  assert.equal(missingCancel.response.status, 404, missingCancel.text);
});

test('CSV 导出：登录态、筛选一致、BOM/公式注入防护、host-only 与审计脱敏', async () => {
  await runBookSourceChecksExportTest();
});

async function runBookSourceChecksExportTest() {
  const runId = 'export-run-1';
  insertExportRun(runId);
  insertBookCollection([
    {
      bookSourceUrl: 'https://11.11.11.204/a',
      bookSourceName: '=SUM(A1)',
      bookSourceGroup: '导出分组',
      enabled: true,
    },
    {
      bookSourceUrl: 'https://11.11.11.204/b',
      bookSourceName: '导出唯一B',
      bookSourceGroup: '导出分组',
      enabled: true,
    },
  ]);
  insertCheck('https://11.11.11.204/a', { name: '=SUM(A1)', status: 'pass' });
  insertCheck('https://11.11.11.204/b', {
    name: '导出唯一B',
    status: 'suspect',
    reasonCode: 'dns_error',
  });

  await assertBookSourceChecksExportRequiresAuth(runId);
  await assertBookSourceChecksExportAll(runId);
  await assertBookSourceChecksExportFilters(runId);
  assertBookSourceChecksExportAudit(runId);
}

async function assertBookSourceChecksExportRequiresAuth(runId) {
  const unauth = await fetch(
    `${base}/api/book-source-checks/runs/${encodeURIComponent(runId)}/export`
  );
  assert.equal(unauth.status, 401);
}

async function assertBookSourceChecksExportAll(runId) {
  const all = await apiRaw(
    `/api/book-source-checks/runs/${encodeURIComponent(runId)}/export?status=all&q=11.11.11.204`
  );
  assert.equal(all.response.status, 200, all.text);
  assert.match(all.response.headers.get('content-type'), /^text\/csv; charset=utf-8$/);
  assert.equal(all.response.headers.get('cache-control'), 'no-store');
  assert.match(
    all.response.headers.get('content-disposition'),
    /^attachment; filename="book-source-checks-export-run-1-\d{8}-\d{4}\.csv"$/
  );
  assert.equal(all.response.headers.get('x-export-rows'), '2');
  assert.deepEqual([...all.buffer.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'CSV 必须带 UTF-8 BOM');
  assert.match(all.text, /"合集","书源名称","host","状态"/);
  assert.ok(all.text.includes('"\'=SUM(A1)"'), '公式触发字符必须前置单引号');
  assert.equal(all.text.includes('https://'), false, '导出不得包含完整 URL');
  assert.equal(all.text.includes('token='), false);
}

async function assertBookSourceChecksExportFilters(runId) {
  const filtered = await apiRaw(
    `/api/book-source-checks/runs/${encodeURIComponent(runId)}/export?status=suspect&q=${encodeURIComponent('导出唯一B')}`
  );
  assert.equal(filtered.response.status, 200, filtered.text);
  assert.equal(filtered.response.headers.get('x-export-rows'), '1');
  assert.ok(filtered.text.includes('"导出唯一B"'));
  assert.equal(filtered.text.includes('=SUM(A1)'), false);

  const empty = await api(
    `/api/book-source-checks/runs/${encodeURIComponent(runId)}/export?q=${encodeURIComponent('不存在的书源 xyz')}`
  );
  assert.equal(empty.response.status, 409, empty.text);
  assert.equal(empty.json.error.code, 'export_empty');

  const missing = await api('/api/book-source-checks/runs/not-exist/export');
  assert.equal(missing.response.status, 404, missing.text);
  assert.equal(missing.json.error.code, 'run_not_found');
}

function assertBookSourceChecksExportAudit(runId) {
  const auditRow = db
    .prepare("SELECT detail, target_name FROM audit_logs WHERE action = 'book_source.export' ORDER BY id DESC LIMIT 1")
    .get();
  assert.ok(auditRow);
  assert.equal(auditRow.target_name, '书源体检导出');
  assert.ok(auditRow.detail.includes(runId));
  assert.ok(auditRow.detail.includes('"rows"'));
  assert.equal(auditRow.detail.includes('https://'), false, '审计不得写入导出内容或完整 URL');
  assert.equal(auditRow.detail.includes('书源名称'), false);
}

test('旧书源聚合公开链接保持原样，reachable 仅排除疑似且 ETag/304 正常', async () => {
  await runBookSourceAggregatePublicLinkTest();
});

async function runBookSourceAggregatePublicLinkTest() {
  const collection = insertBookCollection([
    { bookSourceUrl: 'https://11.11.11.203/a', bookSourceName: '可达 A', enabled: true },
    { bookSourceUrl: 'https://11.11.11.203/b', bookSourceName: '疑似 B', enabled: true },
    { bookSourceUrl: 'https://11.11.11.203/c', bookSourceName: '未检 C', enabled: true },
    { bookSourceUrl: 'https://11.11.11.203/d', bookSourceName: '停用疑似 D', enabled: false },
  ]);
  insertCheck('https://11.11.11.203/b', {
    name: '疑似 B',
    status: 'suspect',
    reasonCode: 'connect_error',
  });
  insertCheck('https://11.11.11.203/d', {
    name: '停用疑似 D',
    status: 'suspect',
    reasonCode: 'http_404',
  });

  await createBookSourceAggregateFixtures(collection);

  await assertBookSourceAggregateAllLink();
  await assertBookSourceAggregateReachableLink(collection);
  await assertBookSourceAggregateTokenLink();
}

async function createBookSourceAggregateFixtures(collection) {
  await createBookAggregate({
    slug: 'api-book-all',
    name: '旧书源聚合',
    resourceIds: [collection.id],
    healthFilter: 'all',
  });
  await createBookAggregate({
    slug: 'api-book-reachable',
    name: '可达书源聚合',
    resourceIds: [collection.id],
    healthFilter: 'reachable',
  });
  await createBookAggregate({
    slug: 'api-book-token',
    name: '带密钥书源聚合',
    resourceIds: [collection.id],
    healthFilter: 'reachable',
    accessToken: 'api-secret-token-123',
  });
}

async function assertBookSourceAggregateAllLink() {
  const old = await fetch(`${base}/booksource/api-book-all.json`);
  assert.equal(old.status, 200);
  assert.equal(old.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.equal(old.headers.get('access-control-allow-origin'), '*');
  assert.equal(old.headers.get('x-subdeck-mode'), 'book-source-aggregate');
  const oldBody = await old.text();
  assert.equal(JSON.parse(oldBody).length, 4);
  assert.match(oldBody, /可达 A/);
  assert.match(oldBody, /疑似 B/);
  assert.match(oldBody, /停用疑似 D/);
  assert.ok(!oldBody.includes('healthFilter'));
  assert.ok(!oldBody.includes('"status"'));
  const etag = old.headers.get('etag');
  assert.ok(etag);

  const cached = await fetch(`${base}/booksource/api-book-all.json`, {
    headers: { 'if-none-match': etag },
  });
  assert.equal(cached.status, 304);
  assert.equal(await cached.text(), '');
}

async function assertBookSourceAggregateReachableLink(collection) {
  const reachable = await fetch(`${base}/booksource/api-book-reachable.json`);
  assert.equal(reachable.status, 200);
  assert.equal(reachable.headers.get('x-subdeck-book-sources'), '3');
  const reachableBody = await reachable.text();
  const urls = JSON.parse(reachableBody).map((item) => item.bookSourceUrl).sort();
  assert.deepEqual(urls, [
    'https://11.11.11.203/a',
    'https://11.11.11.203/c',
    'https://11.11.11.203/d',
  ]);
  assert.ok(!reachableBody.includes('11.11.11.203/b'));
  assert.match(reachableBody, /停用疑似 D/);

  const preview = await api(
    `/api/book-source-checks/aggregate-preview?mode=selected&resourceIds=${collection.id}&healthFilter=reachable`
  );
  assert.equal(preview.response.status, 200, preview.text);
  assert.equal(preview.json.stats.merged, 4);
  assert.equal(preview.json.stats.excluded, 1);
  assert.equal(preview.json.stats.retained, 3);
}

async function assertBookSourceAggregateTokenLink() {
  const noToken = await fetch(`${base}/booksource/api-book-token.json`);
  assert.equal(noToken.status, 404);
  const tokenOk = await fetch(
    `${base}/booksource/api-book-token.json?token=api-secret-token-123`
  );
  assert.equal(tokenOk.status, 200);
  assert.equal(JSON.parse(await tokenOk.text()).length, 3);

  const missing = await fetch(`${base}/booksource/api-book-missing.json`);
  assert.equal(missing.status, 404);
}

test('reachable 过滤后为空时公开链接返回 502，旧聚合仍正常', async () => {
  const collection = insertBookCollection([
    { bookSourceUrl: 'https://11.11.11.204/only', bookSourceName: '唯一疑似', enabled: true },
  ]);
  insertCheck('https://11.11.11.204/only', {
    name: '唯一疑似',
    status: 'suspect',
    reasonCode: 'http_5xx',
  });
  await createBookAggregate({
    slug: 'api-book-empty-all',
    name: '旧空聚合',
    resourceIds: [collection.id],
    healthFilter: 'all',
  });
  await createBookAggregate({
    slug: 'api-book-empty-reachable',
    name: '过滤空聚合',
    resourceIds: [collection.id],
    healthFilter: 'reachable',
  });

  const all = await fetch(`${base}/booksource/api-book-empty-all.json`);
  assert.equal(all.status, 200);
  assert.equal(JSON.parse(await all.text()).length, 1);

  const empty = await fetch(`${base}/booksource/api-book-empty-reachable.json`);
  assert.equal(empty.status, 502);
  assert.equal(await empty.text(), 'Book Source Aggregate Unavailable');
});

test('空 selected 范围返回 400，不创建批次也不消耗手动限频', async () => {
  const collection = insertBookCollection([
    { bookSourceUrl: 'ftp://11.11.11.205/a', bookSourceName: '空范围后备', enabled: true },
  ]);
  db.exec('DELETE FROM book_source_check_runs');
  const before = db.prepare('SELECT COUNT(*) AS count FROM book_source_check_runs').get().count;

  const emptyRun = await api('/api/book-source-checks/runs', {
    method: 'POST',
    body: { scope: { mode: 'selected', resourceIds: [] } },
  });
  assert.equal(emptyRun.response.status, 400, emptyRun.text);
  assert.match(emptyRun.json.error.message, /没有可体检的书源/);
  assert.equal(
    db.prepare('SELECT COUNT(*) AS count FROM book_source_check_runs').get().count,
    before
  );

  const estimate = await api('/api/book-source-checks/estimate?mode=selected&resourceIds=');
  assert.equal(estimate.response.status, 200, estimate.text);
  assert.equal(estimate.json.total, 0);
  assert.equal(estimate.json.rateLimit.limited, false);

  // 空范围没有占用 5 分钟限频，紧接着的合法批次仍可启动。
  const started = await api('/api/book-source-checks/runs', {
    method: 'POST',
    body: { scope: { mode: 'selected', resourceIds: [collection.id] } },
  });
  assert.equal(started.response.status, 202, started.text);
  const run = await waitForRun(started.json.run.runId);
  assert.equal(run.finished, true);
});
