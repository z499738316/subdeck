/* B3c-AC-04：书源 CSV 按 run_id 导出、公式注入/文件名/截断/错误码/审计。 */
import assert from 'node:assert/strict';
import type { Database } from 'node:sqlite';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { auditRows, closeB3c, createB3cApp, json, waitFor } from './helpers/b3c-app.js';
import {
  createClock,
  createFetchStub,
  createSubstoreStub,
  dnsStub,
  hangingFetch,
  responseText,
} from './helpers/b3c-stubs.js';
import { bookSource, seedBookSourceResource } from './helpers/b3c-seed.js';
import { csvHeaderRows, parseCsv } from './helpers/b3c-csv.js';

const HASH_A = 'a'.repeat(40);
const HASH_B = 'b'.repeat(40);
type HttpResult = {
  statusCode: number;
  payload: string;
  headers: Record<string, string | string[] | undefined>;
};
type RequestOptions = {
  body?: unknown;
  headers?: Record<string, string>;
  contentType?: string;
};
type B3cContext = Omit<Awaited<ReturnType<typeof createB3cApp>>, 'request'> & {
  request: (method: string, url: string, options?: RequestOptions) => Promise<HttpResult>;
};
type FetchHandler = (
  url: string,
  init: RequestInit,
  calls: unknown[],
) => Response | Promise<Response>;
type FetchStub = (handler?: FetchHandler) => ReturnType<typeof createFetchStub>;
type RunOverrides = Partial<{
  run_id: string;
  trigger: string;
  scope_mode: string;
  scope_resource_ids: string;
  scope_names: string;
  started_at: string;
  finished_at: string;
  total: number;
  checked: number;
  passed: number;
  suspect: number;
  unknown: number;
  not_started: number;
  cancelled: number;
  timed_out: number;
  interrupted: number;
  request_count: number;
  duration_ms: number;
  skipped_resources: string;
  created_at: string;
}>;
type CheckOverrides = Partial<{
  run_id: string;
  source_hash: string;
  source_name: string;
  source_group: string;
  host: string;
  l2_host: string;
  status: string;
  reason_code: string;
  stage: string;
  probe_level: string;
  http_status_l1: number;
  http_status_l2: number;
  attempts_l1: number;
  attempts_l2: number;
  redirects: number;
  elapsed_ms: number;
  body_bytes: number;
  truncated: number;
  trigger: string;
  checked_at: string;
  created_at: string;
}>;

function insertRun(db: Database, overrides: RunOverrides = {}) {
  const now = new Date().toISOString();
  const value = {
    run_id: 'bs-export-1',
    trigger: 'manual',
    scope_mode: 'all',
    scope_resource_ids: '[]',
    scope_names: '["合集一"]',
    started_at: now,
    finished_at: now,
    total: 3,
    checked: 3,
    passed: 1,
    suspect: 1,
    unknown: 1,
    not_started: 0,
    cancelled: 0,
    timed_out: 0,
    interrupted: 0,
    request_count: 3,
    duration_ms: 12,
    skipped_resources: '[]',
    created_at: now,
    ...overrides,
  };
  db.prepare(
    `INSERT INTO book_source_check_runs
      (run_id, trigger, scope_mode, scope_resource_ids, scope_names, started_at, finished_at,
       total, checked, passed, suspect, unknown, not_started, cancelled, timed_out, interrupted,
       request_count, duration_ms, skipped_resources, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    value.run_id,
    value.trigger,
    value.scope_mode,
    value.scope_resource_ids,
    value.scope_names,
    value.started_at,
    value.finished_at,
    value.total,
    value.checked,
    value.passed,
    value.suspect,
    value.unknown,
    value.not_started,
    value.cancelled,
    value.timed_out,
    value.interrupted,
    value.request_count,
    value.duration_ms,
    value.skipped_resources,
    value.created_at,
  );
}

function insertCheck(db: Database, overrides: CheckOverrides = {}) {
  const now = new Date().toISOString();
  const value = {
    run_id: 'bs-export-1',
    source_hash: HASH_A,
    source_name: '正常书源',
    source_group: '',
    host: 'bs.example.test',
    l2_host: '',
    status: 'pass',
    reason_code: '',
    stage: 'l1',
    probe_level: 'site',
    http_status_l1: 200,
    http_status_l2: 0,
    attempts_l1: 1,
    attempts_l2: 0,
    redirects: 0,
    elapsed_ms: 10,
    body_bytes: 100,
    truncated: 0,
    trigger: 'batch',
    checked_at: now,
    created_at: now,
    ...overrides,
  };
  db.prepare(
    `INSERT INTO book_source_checks
      (run_id, source_hash, source_name, source_group, host, l2_host, status, reason_code, stage,
       probe_level, http_status_l1, http_status_l2, attempts_l1, attempts_l2, redirects,
       elapsed_ms, body_bytes, truncated, trigger, checked_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    value.run_id,
    value.source_hash,
    value.source_name,
    value.source_group,
    value.host,
    value.l2_host,
    value.status,
    value.reason_code,
    value.stage,
    value.probe_level,
    value.http_status_l1,
    value.http_status_l2,
    value.attempts_l1,
    value.attempts_l2,
    value.redirects,
    value.elapsed_ms,
    value.body_bytes,
    value.truncated,
    value.trigger,
    value.checked_at,
    value.created_at,
  );
}

async function makeApp(
  t: TestContext,
): Promise<{ ctx: B3cContext; clock: ReturnType<typeof createClock> }> {
  const clock = createClock(Date.parse('2026-03-04T03:04:00.000Z'));
  const ctx = await createB3cApp({
    substoreClient: createSubstoreStub([]),
    fetchImpl: (createFetchStub as FetchStub)(async () => new Response('ok', { status: 200 }))
      .fetchImpl,
    b3cClock: clock.now,
  });
  t.after(() => closeB3c(ctx));
  return { ctx, clock };
}

function assertCsvHeaders(res: HttpResult) {
  assert.equal(res.headers['content-type'], 'text/csv; charset=utf-8');
  assert.match(
    res.headers['content-disposition'] as string,
    /^attachment; filename="book-source-checks-bs-export-1-20260304-1104\.csv"$/,
  );
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
  assert.equal(res.headers['x-export-rows'], '3');
  assert.equal(res.headers['x-export-truncated'], undefined);
  assert.ok(res.payload.startsWith('\uFEFF'));
  assert.ok(res.payload.includes('\r\n'));
}

function assertCsvCells(rows: string[][]) {
  assert.equal(rows.length, 3);
  assert.equal(rows[0][1], '\'=cmd("x")');
  assert.equal(rows[0][2], 'example.test');
  assert.equal(rows[0][3], '通过');
  assert.equal(rows[0][7], '200');
  assert.equal(rows[1][1], '\'@SUM\t\r\n"引号"');
  assert.equal(rows[1][2], 'example.test');
  assert.equal(rows[1][3], '疑似失效');
  assert.equal(rows[1][4], 'http_404');
  assert.equal(rows[2][1], "'-1");
  assert.equal(rows[2][7], '');
}

function assertCsvAudit(db: Database) {
  assert.equal(auditRows(db, 'book_source.export').length, 1);
  const detail = JSON.parse(auditRows(db, 'book_source.export')[0].detail);
  assert.equal(detail.runId, 'bs-export-1');
  assert.equal(detail.rows, 3);
  assert.equal(detail.truncated, false);
}

const CSV_HEADER = [
  '合集',
  '书源名称',
  'host',
  '状态',
  '原因码',
  '原因说明',
  '探测级别',
  'L1 HTTP',
  'L2 HTTP',
  '耗时(ms)',
  '最近检查时间',
];

test('CSV：BOM+CRLF、固定列序、全引号、公式前置单引号、host 清洗、文件名与审计', async (t) => {
  const { ctx } = await makeApp(t);
  insertRun(ctx.db);
  insertCheck(ctx.db, {
    source_name: '=cmd("x")',
    source_group: '+1',
    status: 'pass',
    host: 'HTTPS://User:Pass@Example.Test:8443/path?token=abc',
  });
  insertCheck(ctx.db, {
    source_hash: HASH_B,
    source_name: '@SUM\t\r\n"引号"',
    status: 'suspect',
    reason_code: 'http_404',
    http_status_l1: 404,
    host: 'example.test:8080/a?x=1',
  });
  insertCheck(ctx.db, {
    source_hash: 'c'.repeat(40),
    source_name: '-1',
    status: 'unknown',
    reason_code: 'connect_error',
    http_status_l1: 0,
    host: '',
  });
  const res = await ctx.request('GET', '/api/v1/check-runs/bs-export-1/export?format=csv');
  assert.equal(res.statusCode, 200, res.payload);
  assertCsvHeaders(res);
  const { header, rows } = csvHeaderRows(res.payload);
  assert.deepEqual(header, CSV_HEADER);
  assertCsvCells(rows);
  assertCsvAudit(ctx.db);
});

async function assertExportErrors(ctx: B3cContext) {
  const empty = await ctx.request('GET', '/api/v1/check-runs/bs-empty/export?format=csv');
  assert.equal(empty.statusCode, 409, empty.payload);
  assert.equal(json(empty).error.code, 'export_empty');
  const unknown = await ctx.request('GET', '/api/v1/check-runs/bs-nope/export?format=csv');
  assert.equal(unknown.statusCode, 404);
  for (const [url, code] of [
    ['/api/v1/check-runs/bs-export-1/export', 'validation_failed'],
    ['/api/v1/check-runs/bs-export-1/export?format=json', 'validation_failed'],
    ['/api/v1/check-runs/bs-export-1/export?format=csv&status=unchecked', 'validation_failed'],
    ['/api/v1/check-runs/bs-export-1/export?format=csv&collectionId=1', 'unknown_query_parameter'],
    ['/api/v1/check-runs/bs-export-1/export?format=csv&q=x', 'unknown_query_parameter'],
  ]) {
    const res = await ctx.request('GET', url);
    assert.equal(res.statusCode, 422, `${url} → ${res.payload}`);
    assert.equal(json(res).error.code, code, url);
  }
  assert.equal(auditRows(ctx.db, 'book_source.export').length, 1, '失败导出不得写审计');
  const unknownSub = await ctx.request('GET', '/api/v1/check-runs/sub-x/export?format=csv');
  assert.equal(unknownSub.statusCode, 404, unknownSub.payload);
}

async function createNoNameSourceApp(t: TestContext, tokenUrl: string): Promise<B3cContext> {
  const fetch = createFetchStub(() => responseText('ok'));
  const ctx: B3cContext = await createB3cApp({
    substoreClient: createSubstoreStub([]),
    fetchImpl: fetch.fetchImpl,
    dnsLookup: dnsStub({ 'bs.example.test': ['93.184.216.34'] }).lookup,
    timing: {
      bookSource: {
        requestTimeoutMs: 50,
        sourceBudgetMs: 200,
        runBudgetMs: 1000,
        retryDelayMs: 0,
        hostIntervalMs: 0,
        manualCooldownMs: 0,
        singleCooldownMs: 0,
      },
    },
  });
  t.after(() => closeB3c(ctx));
  seedBookSourceResource(ctx.db, {
    name: '无名称合集',
    sources: [{ bookSourceUrl: tokenUrl }],
  });
  return ctx;
}

test('书源无名称：名称回退 host，API/CSV/审计/DB 不含完整 URL 或查询 token', async (t) => {
  const tokenUrl = 'https://user:pass@bs.example.test/path/to/source?token=SENTINEL_TOKEN';
  const ctx = await createNoNameSourceApp(t, tokenUrl);
  const create = await ctx.request('POST', '/api/v1/check-runs', {
    body: { type: 'book-source', scope: { mode: 'all' } },
  });
  assert.equal(create.statusCode, 202, create.payload);
  const id = json(create).data.id;
  await waitFor(async () => {
    const body = json(await ctx.request('GET', `/api/v1/check-runs/${id}`)).data;
    return body.status === 'finished' || body.status === 'failed';
  });

  const list = json(await ctx.request('GET', '/api/v1/book-source-checks'));
  assert.equal(list.data.length, 1, JSON.stringify(list));
  const item = list.data[0];
  assert.equal(item.name, 'bs.example.test');
  for (const leak of ['token=', 'SENTINEL_TOKEN', 'user:pass', tokenUrl]) {
    assert.equal(JSON.stringify(list).includes(leak), false, `列表泄漏 ${leak}`);
  }

  const exported = await ctx.request('GET', `/api/v1/check-runs/${id}/export?format=csv`);
  assert.equal(exported.statusCode, 200, exported.payload);
  const cell = csvHeaderRows(exported.payload).rows[0];
  assert.equal(cell[1], 'bs.example.test');
  for (const leak of ['token=', 'SENTINEL_TOKEN', 'user:pass']) {
    assert.equal(exported.payload.includes(leak), false, `CSV 泄漏 ${leak}`);
  }

  const stored = ctx.db.prepare('SELECT source_name FROM book_source_checks').all();
  assert.deepEqual(
    stored.map((row) => row.source_name),
    ['bs.example.test'],
  );

  // 单条复检审计 targetName 也必须走安全名称。
  const single = await ctx.request('POST', `/api/v1/book-source-checks/${item.hash}/actions/check`);
  assert.equal(single.statusCode, 200, single.payload);
  assert.equal(json(single).data.check.name, 'bs.example.test');
  const audits = ctx.db.prepare('SELECT target_name, detail FROM audit_logs').all();
  assert.ok(audits.length >= 2);
  for (const row of audits) {
    const text = `${row.target_name} ${row.detail}`;
    for (const leak of ['token=', 'SENTINEL_TOKEN', 'user:pass', tokenUrl]) {
      assert.equal(text.includes(leak), false, `审计泄漏 ${leak}`);
    }
  }
});

test('CSV：status 过滤、运行中 409、空结果 409、非书源 422、未知 404、非法参数 422', async (t) => {
  const hanging = hangingFetch();
  const ctx: B3cContext = await createB3cApp({
    substoreClient: createSubstoreStub([]),
    fetchImpl: hanging.fetchImpl,
    timing: {
      bookSource: {
        requestTimeoutMs: 5000,
        sourceBudgetMs: 5000,
        runBudgetMs: 10_000,
        retryDelayMs: 0,
        hostIntervalMs: 0,
        manualCooldownMs: 0,
        singleCooldownMs: 0,
      },
    },
  });
  t.after(() => closeB3c(ctx));
  seedBookSourceResource(ctx.db, {
    name: '合集一',
    sources: [bookSource('书源 A', 'https://bs.example.test/a')],
  });
  const runningRun = await ctx.request('POST', '/api/v1/check-runs', {
    body: { type: 'book-source', scope: { mode: 'all' } },
  });
  assert.equal(runningRun.statusCode, 202, runningRun.payload);
  const runningId = json(runningRun).data.id;
  insertRun(ctx.db, {
    run_id: 'bs-empty',
    total: 0,
    checked: 0,
    passed: 0,
    suspect: 0,
    unknown: 0,
  });
  insertRun(ctx.db);
  insertCheck(ctx.db, { status: 'pass' });
  insertCheck(ctx.db, { source_hash: HASH_B, status: 'suspect', reason_code: 'http_404' });
  const passOnly = await ctx.request(
    'GET',
    '/api/v1/check-runs/bs-export-1/export?format=csv&status=pass',
  );
  assert.equal(passOnly.statusCode, 200, passOnly.payload);
  assert.equal(passOnly.headers['x-export-rows'], '1');
  assert.equal(csvHeaderRows(passOnly.payload).rows.length, 1);
  const running = await ctx.request('GET', `/api/v1/check-runs/${runningId}/export?format=csv`);
  assert.equal(running.statusCode, 409, running.payload);
  assert.equal(json(running).error.code, 'check_run_not_finished');
  assert.ok(['queued', 'running'].includes(json(running).error.details.status));
  const cancelRunning = await ctx.request('POST', `/api/v1/check-runs/${runningId}/actions/cancel`);
  assert.equal(cancelRunning.statusCode, 200, cancelRunning.payload);
  await assertExportErrors(ctx);
});

test('CSV：已有订阅作业导出 422 unsupported_export_type', async (t) => {
  const ctx: B3cContext = await createB3cApp({
    substoreClient: createSubstoreStub([
      { name: '远程', source: 'remote', url: 'https://a.example.test/s' },
    ]),
    fetchImpl: hangingFetch().fetchImpl,
  });
  t.after(() => closeB3c(ctx));
  const create = await ctx.request('POST', '/api/v1/check-runs', {
    body: { type: 'subscription', scope: { mode: 'all' } },
  });
  assert.equal(create.statusCode, 202, create.payload);
  const id = json(create).data.id;
  const res = await ctx.request('GET', `/api/v1/check-runs/${id}/export?format=csv`);
  assert.equal(res.statusCode, 422, res.payload);
  assert.equal(json(res).error.code, 'unsupported_export_type');
  assert.equal(json(res).error.details.type, 'subscription');
  await ctx.request('POST', `/api/v1/check-runs/${id}/actions/cancel`);
});

test('CSV：按 run_id 取历史行（不是每源最新）、200 行截断', async (t) => {
  const { ctx } = await makeApp(t);
  insertRun(ctx.db, {
    run_id: 'bs-old',
    started_at: '2026-01-01T00:00:00.000Z',
    finished_at: '2026-01-01T00:00:01.000Z',
  });
  insertCheck(ctx.db, { run_id: 'bs-old', source_name: '旧批次' });
  insertRun(ctx.db, {
    run_id: 'bs-new',
    started_at: '2026-02-01T00:00:00.000Z',
    finished_at: '2026-02-01T00:00:01.000Z',
  });
  insertCheck(ctx.db, { run_id: 'bs-new', source_name: '新批次' });
  const old = await ctx.request('GET', '/api/v1/check-runs/bs-old/export?format=csv');
  assert.equal(old.statusCode, 200, old.payload);
  const cells = csvHeaderRows(old.payload).rows;
  assert.equal(cells.length, 1);
  assert.equal(cells[0][1], '旧批次');

  insertRun(ctx.db, { run_id: 'bs-many', total: 201, checked: 201 });
  for (let index = 0; index < 201; index += 1) {
    insertCheck(ctx.db, {
      run_id: 'bs-many',
      source_hash: `${String(index).padStart(4, '0')}${'f'.repeat(36)}`,
      source_name: `书源 ${index}`,
      checked_at: new Date(Date.UTC(2026, 2, 1, 0, 0, index)).toISOString(),
    });
  }
  const many = await ctx.request('GET', '/api/v1/check-runs/bs-many/export?format=csv');
  assert.equal(many.statusCode, 200, many.payload);
  assert.equal(many.headers['x-export-rows'], '200');
  assert.equal(many.headers['x-export-truncated'], 'true');
  assert.equal(parseCsv(many.payload).length, 201);
});

test('CSV：文件名 runId 白名单与固定 UTC+8 时间戳', async (t) => {
  const { ctx } = await makeApp(t);
  insertRun(ctx.db, { run_id: 'bs-safe_1.x' });
  insertCheck(ctx.db, { run_id: 'bs-safe_1.x' });
  const res = await ctx.request('GET', '/api/v1/check-runs/bs-safe_1.x/export?format=csv');
  assert.equal(res.statusCode, 200);
  assert.match(
    res.headers['content-disposition'] as string,
    /book-source-checks-bs-safe_1\.x-\d{8}-\d{4}\.csv/,
  );
  assert.equal(
    /[^\x20-\x7e]/.test(
      (res.headers['content-disposition'] as string)
        .replace('attachment; filename="', '')
        .replace('"', ''),
    ),
    false,
  );
});
