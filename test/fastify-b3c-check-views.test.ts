/* B3c-AC-05：订阅/书源/TVBox 只读查询、预览与单条复检。 */
import assert from 'node:assert/strict';
import type { Database } from 'node:sqlite';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { assertNoStore, closeB3c, createB3cApp, json, tableCount } from './helpers/b3c-app.ts';
import {
  createFetchStub,
  createSubstoreStub,
  dnsStub,
  responseText,
  throwingFetch,
} from './helpers/b3c-stubs.ts';
import {
  bookSource,
  seedBookSourceResource,
  seedSubscriptionState,
  seedTvboxResource,
} from './helpers/b3c-seed.ts';
import { sha1Hex } from '../src/modules/b3c/hash.js';
import { insertCheckRow } from '../src/modules/b3c/book-source/rows.js';
import { signatureOf } from '../src/modules/b3c/subscription/helpers.js';

const SUBS = [
  {
    name: '远程一',
    displayName: '远程一',
    remark: '备注一',
    source: 'remote',
    url: 'https://a.example.test/sub',
    ua: 'UA/1',
    noFlow: false,
  },
  {
    name: '停用二',
    displayName: '停用二',
    source: 'remote',
    url: 'https://b.example.test/sub',
    ua: '',
    noFlow: false,
  },
  { name: '本地', displayName: '本地', source: 'local', url: '' },
];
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
type SubstoreStub = ReturnType<typeof createSubstoreStub>;
type B3cContext = Omit<Awaited<ReturnType<typeof createB3cApp>>, 'request'> & {
  request: (method: string, url: string, options?: RequestOptions) => Promise<HttpResult>;
  substore?: SubstoreStub;
};
type NamedItem = { name?: string; [key: string]: unknown };
type BookSourceItem = {
  name?: string;
  hash?: string;
  status?: string;
  host?: string;
  disabled?: boolean;
  [key: string]: unknown;
};

function seedSubscriptionHistory(db: Database) {
  const now = new Date().toISOString();
  const sub = SUBS[0];
  const signature = signatureOf(sub);
  db.prepare(
    `INSERT INTO subscription_checks
      (subscription_name, display_name, trigger, status, http_status, ttfb_ms, error_kind,
       error_code, host, content_type, upload, download, total, expire, userinfo_present,
       no_flow, config_signature, checked_at, created_at)
     VALUES (?, ?, 'manual', 'ok', 200, 88, '', '', 'a.example.test', 'text/plain',
             100, 200, 10000, 0, 1, 0, ?, ?, ?)`,
  ).run(sub.name, sub.displayName, signature, now, now);
}

function seedViews(db: Database) {
  seedSubscriptionState(db, '停用二', false);
  seedSubscriptionHistory(db);
  seedBookSourceResource(db, {
    name: '合集一',
    sources: [
      bookSource('书源 A', 'https://bs.example.test/a'),
      bookSource('停用书源', 'https://bs.example.test/off', { enabled: false }),
    ],
  });
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO book_source_checks
      (run_id, source_hash, source_name, source_group, host, status, reason_code, stage,
       probe_level, http_status_l1, attempts_l1, trigger, checked_at, created_at)
     VALUES ('old', ?, '书源 A', '组', 'bs.example.test', 'pass', '', 'l1', 'site', 200, 1,
             'manual', ?, ?)`,
  ).run(sha1Hex('https://bs.example.test/a'), now, now);
  seedTvboxResource(db, {
    name: '电视一',
    config: {
      sites: [{ name: '站点', api: 'https://tv.example.test/api' }],
      lives: [{ name: '直播', url: 'https://tv.example.test/live.m3u' }],
    },
  });
  db.prepare(
    `INSERT INTO tvbox_checks
      (run_id, resource_id, resource_name, target_hash, target_type, target_name, host, status,
       reason_code, http_status, redirects, elapsed_ms, body_bytes, attempts, trigger, checked_at, created_at)
     VALUES ('old-tv', 1, '电视一', 'h1', 'site', '站点', 'tv.example.test', 'pass', '', 200, 0,
             5, 10, 1, 'manual', ?, ?)`,
  ).run(now, now);
}

async function makeApp(t: TestContext, options: Record<string, unknown> = {}): Promise<B3cContext> {
  const substore = createSubstoreStub(SUBS);
  const ctx: B3cContext = await createB3cApp({
    substoreClient: substore,
    fetchImpl: createFetchStub(() => responseText('ok')).fetchImpl,
    dnsLookup: dnsStub({
      'a.example.test': ['93.184.216.34'],
      'bs.example.test': ['93.184.216.34'],
    }).lookup,
    ...options,
  });
  ctx.substore = substore;
  t.after(() => closeB3c(ctx));
  seedViews(ctx.db);
  return ctx;
}

test('订阅概览/详情：形状、分页、引擎不可用回退、404/422', async (t) => {
  const ctx = await makeApp(t);
  const overview = await ctx.request('GET', '/api/v1/subscription-checks/overview');
  assert.equal(overview.statusCode, 200, overview.payload);
  assertNoStore(assert, overview);
  const body = json(overview);
  assert.deepEqual(Object.keys(body.meta).sort(), [
    'activeRun',
    'auto',
    'engineReady',
    'generatedAt',
    'lastCheckedAt',
    'settings',
    'summary',
  ]);
  assert.equal(body.meta.engineReady, true);
  assert.equal(body.data.length, 3);
  const item = body.data.find((entry: NamedItem) => entry.name === '远程一');
  for (const key of [
    'subscriptionId',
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
  ]) {
    assert.ok(Object.hasOwn(item, key), `item 缺少 ${key}`);
  }
  assert.equal(Object.hasOwn(item, 'rateLimit'), false);
  assert.equal(Object.hasOwn(body.meta, 'runAllLimit'), false);
  assert.equal(item.status, 'ok');
  assert.equal(item.latest.host, 'a.example.test');
  assert.equal(body.meta.summary.total, 3);
  assert.equal(body.meta.summary.enabled, 2);
  assert.equal(body.meta.summary.ok, 1);
  assert.equal(body.meta.summary.local, 1);
});

test('订阅详情/引擎不可用回退/严格参数：404 与 422', async (t) => {
  const ctx = await makeApp(t);
  const overview = await ctx.request('GET', '/api/v1/subscription-checks/overview');
  const item = json(overview).data.find((entry: NamedItem) => entry.name === '远程一');
  const detail = await ctx.request('GET', `/api/v1/subscription-checks/${item.subscriptionId}`);
  assert.equal(detail.statusCode, 200, detail.payload);
  const detailBody = json(detail);
  assert.deepEqual(Object.keys(detailBody.data).sort(), [
    'engineReady',
    'hint',
    'history',
    'item',
    'settings',
  ]);
  assert.equal(detailBody.data.hint, '正常只代表可拉取，不代表节点可用。');
  assert.ok(detailBody.data.history.length >= 1);
  assert.ok(Object.hasOwn(detailBody.data.history[0], 'configChanged'));
  assert.equal((await ctx.request('GET', '/api/v1/subscription-checks/sub_short')).statusCode, 404);
  assert.equal(
    (
      await ctx.request(
        'GET',
        '/api/v1/subscription-checks/sub_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      )
    ).statusCode,
    404,
  );

  assert.ok(ctx.substore);
  ctx.substore.subscriptions = [];
  ctx.substore.listSubscriptions = async () => {
    throw new Error('down');
  };
  const fallback = await ctx.request('GET', '/api/v1/subscription-checks/overview');
  assert.equal(fallback.statusCode, 200, fallback.payload);
  assert.equal(json(fallback).meta.engineReady, false);
  assert.equal(json(fallback).meta.summary.enabled, 1);
  assert.equal(json(fallback).data.length, 1);
  const fallbackDetail = await ctx.request(
    'GET',
    `/api/v1/subscription-checks/${item.subscriptionId}`,
  );
  assert.equal(fallbackDetail.statusCode, 200, fallbackDetail.payload);
  assert.equal(json(fallbackDetail).data.engineReady, false);

  for (const url of [
    '/api/v1/subscription-checks/overview?status=nope',
    '/api/v1/subscription-checks/overview?q=' + 'x'.repeat(101),
    '/api/v1/subscription-checks/overview?limit=10',
  ]) {
    const res = await ctx.request('GET', url);
    assert.equal(res.statusCode, 422, `${url} → ${res.payload}`);
  }
});

function assertBookSourceItemKeys(item: BookSourceItem) {
  for (const key of [
    'hash',
    'name',
    'group',
    'host',
    'collections',
    'disabled',
    'status',
    'statusLabel',
    'reasonCode',
    'reasonLabel',
    'stage',
    'probeLevel',
    'httpStatusL1',
    'httpStatusL2',
    'attemptsL1',
    'attemptsL2',
    'redirects',
    'elapsedMs',
    'bodyBytes',
    'truncated',
    'checkedAt',
    'trigger',
    'expired',
    'probeable',
    'singleLimited',
    'singleCheckNextAllowedAt',
  ]) {
    assert.ok(Object.hasOwn(item, key), `item 缺少 ${key}`);
  }
}

test('书源概览/详情/预估/聚合预览：计数、分页、停用、404/422', async (t) => {
  const ctx = await makeApp(t);
  const list = await ctx.request('GET', '/api/v1/book-source-checks');
  assert.equal(list.statusCode, 200, list.payload);
  const body = json(list);
  assert.deepEqual(Object.keys(body.meta).sort(), [
    'activeRun',
    'collections',
    'limits',
    'rateLimit',
    'summary',
  ]);
  for (const key of [
    'collections',
    'enabledCollections',
    'sourceTotal',
    'probeableTotal',
    'disabledSources',
    'passed',
    'suspect',
    'unknown',
    'unchecked',
    'expired',
    'lastCheckedAt',
    'parseErrorCount',
    'parseErrors',
    'scope',
    'autoEnabled',
    'autoIntervalHours',
    'lastRun',
    'lastFinishedRun',
  ]) {
    assert.ok(Object.hasOwn(body.meta.summary, key), `summary 缺少 ${key}`);
  }
  assert.equal(body.data.length, 2);
  const passed = body.data.find((item: BookSourceItem) => item.name === '书源 A');
  assert.equal(passed.status, 'pass');
  assert.equal(passed.host, 'bs.example.test');
  assertBookSourceItemKeys(passed);
  const disabled = body.data.find((item: BookSourceItem) => item.name === '停用书源');
  assert.equal(disabled.disabled, true);
  assert.equal(disabled.status, 'disabled');

  const detail = await ctx.request('GET', `/api/v1/book-source-checks/${passed.hash}`);
  assert.equal(detail.statusCode, 200, detail.payload);
  assert.deepEqual(Object.keys(json(detail).data).sort(), ['history', 'item', 'singleRateLimit']);
  assert.equal(json(detail).data.item.disabled, false);
  assert.equal(json(detail).data.history.length, 1);
  assert.equal(
    (await ctx.request('GET', `/api/v1/book-source-checks/${'z'.repeat(40)}`)).statusCode,
    404,
  );
  assert.equal((await ctx.request('GET', '/api/v1/book-source-checks/not-a-hash')).statusCode, 404);
});

test('书源预估/聚合预览/collectionId 宽容：limitedTo 与 warnings', async (t) => {
  const ctx = await makeApp(t);
  assert.equal(
    (await ctx.request('GET', '/api/v1/book-source-checks/estimate?mode=nope')).statusCode,
    422,
  );
  assert.equal(
    (await ctx.request('GET', '/api/v1/book-source-checks?collectionId=999')).statusCode,
    200,
  );
  assert.equal(
    json(await ctx.request('GET', '/api/v1/book-source-checks?collectionId=999')).data.length,
    0,
  );

  const estimate = await ctx.request('GET', '/api/v1/book-source-checks/estimate?mode=selected');
  assert.equal(estimate.statusCode, 200, estimate.payload);
  const estimateData = json(estimate).data;
  assert.equal(estimateData.total, 0);
  assert.equal(estimateData.remaining, 0);
  assert.equal(estimateData.limitedTo, 200);
  assert.equal(Object.hasOwn(estimateData, 'limit'), false);

  const preview = await ctx.request(
    'GET',
    '/api/v1/book-source-checks/aggregate-preview?mode=all&healthFilter=reachable',
  );
  assert.equal(preview.statusCode, 200, preview.payload);
  assert.deepEqual(Object.keys(json(preview).data.stats).sort(), [
    'excluded',
    'expired',
    'merged',
    'resources',
    'retained',
    'unchecked',
    'unknown',
  ]);
  assert.equal(
    (await ctx.request('GET', '/api/v1/book-source-checks/aggregate-preview?healthFilter=nope'))
      .statusCode,
    422,
  );
});

function seedHealthPreviewResource(db: Database) {
  const now = Date.now();
  const day = 24 * 3600 * 1000;
  const check = (url: string, status: string, days: number) =>
    insertCheckRow(
      db,
      { runId: 'preview', hash: sha1Hex(url), name: '体检', host: 'bs.example.test', status },
      { now: now - days * day },
    );
  const suspect = 'https://bs.example.test/suspect';
  const unknown = 'https://bs.example.test/unknown';
  const unchecked = 'https://bs.example.test/unchecked';
  const expired = 'https://bs.example.test/expired';
  const disabled = 'https://bs.example.test/disabled';
  seedBookSourceResource(db, {
    name: '健康过滤合集',
    sources: [
      bookSource('可疑源', suspect),
      bookSource('未知源', unknown),
      bookSource('未检源', unchecked),
      bookSource('过期源', expired),
      bookSource('停用源', disabled, { enabled: false }),
    ],
  });
  check(suspect, 'suspect', 10);
  check(unknown, 'unknown', 10);
  check(expired, 'suspect', 40);
  check(disabled, 'suspect', 10);
}

test('书源聚合预览健康过滤：reachable stats 与公开输出对照', async (t) => {
  const ctx = await makeApp(t);
  seedHealthPreviewResource(ctx.db);
  const preview = await ctx.request(
    'GET',
    '/api/v1/book-source-checks/aggregate-preview?mode=all&healthFilter=reachable',
  );
  assert.equal(preview.statusCode, 200, preview.payload);
  const stats = json(preview).data.stats;
  assert.deepEqual(Object.keys(stats).sort(), [
    'excluded',
    'expired',
    'merged',
    'resources',
    'retained',
    'unchecked',
    'unknown',
  ]);
  assert.deepEqual(stats, {
    merged: 7,
    excluded: 1,
    retained: 6,
    unknown: 2,
    unchecked: 2,
    expired: 1,
    resources: 2,
  });
  const created = await ctx.request('POST', '/api/v1/aggregates', {
    body: {
      name: '预览对照聚合',
      slug: 'b3c-health-preview',
      kind: 'book_source',
      config: { mode: 'all', healthFilter: 'reachable' },
    },
  });
  assert.equal(created.statusCode, 201, created.payload);
  const pub = await ctx.app.inject({ method: 'GET', url: '/booksource/b3c-health-preview' });
  assert.equal(pub.statusCode, 200, pub.payload);
  assert.equal(Number(pub.headers['x-subdeck-book-sources']), stats.retained);
  const items = JSON.parse(pub.payload) as Array<{ bookSourceName: string }>;
  assert.equal(items.length, stats.retained);
  assert.ok(!pub.payload.includes('可疑源'));
  assert.ok(pub.payload.includes('未知源'));
  assert.ok(pub.payload.includes('过期源'));
  assert.ok(pub.payload.includes('停用源'));
});

test('书源单条复检：成功写行+审计、停用 409、冷却 429、未知 404', async (t) => {
  const ctx = await makeApp(t, {
    timing: {
      bookSource: {
        requestTimeoutMs: 50,
        sourceBudgetMs: 100,
        runBudgetMs: 1000,
        retryDelayMs: 0,
        hostIntervalMs: 0,
        manualCooldownMs: 0,
        singleCooldownMs: 300_000,
      },
    },
    fetchImpl: createFetchStub(() =>
      responseText('<html>ok</html>', 200, { 'content-type': 'text/html' }),
    ).fetchImpl,
  });
  const list = json(await ctx.request('GET', '/api/v1/book-source-checks'));
  const enabled = list.data.find((item: BookSourceItem) => item.name === '书源 A');
  const disabled = list.data.find((item: BookSourceItem) => item.name === '停用书源');
  const ok = await ctx.request('POST', `/api/v1/book-source-checks/${enabled.hash}/actions/check`);
  assert.equal(ok.statusCode, 200, ok.payload);
  assert.equal(json(ok).data.statusLabel, '通过');
  assert.equal(tableCount(ctx.db, 'book_source_checks'), 2);
  const auditRow = ctx.db
    .prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'book_source.check_single'")
    .get();
  assert.ok(auditRow);
  assert.equal(auditRow.n, 1);
  const again = await ctx.request(
    'POST',
    `/api/v1/book-source-checks/${enabled.hash}/actions/check`,
  );
  assert.equal(again.statusCode, 429, again.payload);
  assert.equal(json(again).error.code, 'rate_limited');
  assert.ok(json(again).error.details.nextAllowedAt);
  const off = await ctx.request(
    'POST',
    `/api/v1/book-source-checks/${disabled.hash}/actions/check`,
  );
  assert.equal(off.statusCode, 409, off.payload);
  assert.equal(json(off).error.code, 'conflict');
  assert.equal(json(off).error.details.reason, 'source_disabled');
  assert.equal(
    (await ctx.request('POST', `/api/v1/book-source-checks/${'f'.repeat(40)}/actions/check`))
      .statusCode,
    404,
  );
});

test('TVBox 汇总/预览：passed 字段、无 URL、URL 掩码、无外呼、无效规格 422', async (t) => {
  const throwing = throwingFetch();
  const ctx = await makeApp(t, { fetchImpl: throwing.fetchImpl });
  const summary = await ctx.request('GET', '/api/v1/tvbox-checks/summary');
  assert.equal(summary.statusCode, 200, summary.payload);
  const data = json(summary).data;
  assert.equal(Object.hasOwn(data, 'pass'), false);
  assert.equal(typeof data.passed, 'number');
  assert.ok(data.targets >= 2);
  assert.equal(data.parseErrors.length, 0);
  assert.equal(JSON.stringify(data).includes('http'), false);

  const preview = await ctx.request('POST', '/api/v1/tvbox/preview', {
    body: {
      config: {
        sources: [
          {
            name: '外部源',
            url: 'https://cdn.example.test/list.m3u?token=secret&x=1',
            enabled: true,
          },
        ],
      },
    },
  });
  assert.equal(preview.statusCode, 200, preview.payload);
  const previewData = json(preview).data.preview;
  assert.ok(previewData.urls.length >= 1);
  assert.ok(previewData.urls[0].url.includes('?****'));
  assert.equal(JSON.stringify(previewData).includes('token='), false);
  assert.equal(JSON.stringify(previewData).includes('secret'), false);
  assert.equal(throwing.calls.length, 0, '预览不得外呼');

  const fromString = await ctx.request('POST', '/api/v1/tvbox/preview', {
    body: {
      content: JSON.stringify({ sources: [{ name: 's', url: 'https://x.example.test/a?t=1' }] }),
    },
  });
  assert.equal(fromString.statusCode, 200, fromString.payload);
  const invalid = await ctx.request('POST', '/api/v1/tvbox/preview', {
    body: { config: { urls: [] } },
  });
  assert.equal(invalid.statusCode, 422, invalid.payload);
  assert.equal(json(invalid).error.code, 'validation_failed');
  assert.ok(Array.isArray(json(invalid).error.details.reasons));
  assert.equal(JSON.stringify(json(invalid).error.details).includes('http'), false);
  assert.equal((await ctx.request('GET', '/api/v1/tvbox-checks/summary?x=1')).statusCode, 422);
});
