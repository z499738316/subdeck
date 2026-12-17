/* B3b-AC-02 resources 导入预览/校验/规则格式预览；0 真实外网。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { assertNoStore, auditRows, closeB3b, createB3bApp, json } from './helpers/b3b-app.ts';
import { seedAggregate, seedResource } from './helpers/b3b-seed.ts';
import { PUBLIC_TEST_URL, fetchFailing, fetchReturning } from './helpers/b3b-resources-fixtures.ts';
import { MAX_SKIPPED_ITEMS } from '../src/modules/rule-formats/service.js';

type B3bContext = Awaited<ReturnType<typeof createB3bApp>>;
type HttpResult = {
  statusCode: number;
  payload: string;
  headers: Record<string, string | string[] | undefined>;
};
type RequestOptions = {
  body?: unknown;
  headers?: Record<string, string>;
  ifMatch?: string;
  contentType?: string;
};
type Request = (method: string, url: string, options?: RequestOptions) => Promise<HttpResult>;
type InjectOptions = {
  method: string;
  url: string;
  headers?: Record<string, string>;
  payload?: string;
};
type Context = Omit<B3bContext, 'request' | 'app'> & {
  request: Request;
  app: B3bContext['app'] & { inject: (options: InjectOptions) => Promise<HttpResult> };
};
type FetchImpl = (url: string | URL) => Promise<unknown>;
type ImportBody = { url?: string; kind: string };

const RULES = 'DOMAIN-SUFFIX,import.example.test,PROXY\n';
const TVBOX = JSON.stringify({
  sites: [{ key: 'demo', name: '示例', api: 'http://example.test/api' }],
});
const BOOK = JSON.stringify([
  { bookSourceName: 'Fixture', bookSourceUrl: 'https://book.example.test' },
]);
const OPML =
  '<?xml version="1.0"?><opml version="2.0"><body><outline text="Feed" xmlUrl="https://feed.example.test/rss"/></body></opml>';

function previewOf(response: HttpResult) {
  return json(response).data;
}

test('导入五种合法 kind 返回 ImportPreview（不是 Resource）', async (t) => {
  const responses = {
    rules: RULES,
    tvbox_json: TVBOX,
    legado_book_source: BOOK,
    opml: OPML,
    raw: 'hello fixture\n',
  };
  const context = (await createB3bApp({
    fetchImpl: async (url: string | URL) =>
      fetchReturning(responses[String(url).endsWith('rules') ? 'rules' : 'raw'])(url),
  })) as Context;
  t.after(() => closeB3b(context));
  const cases = [
    ['rules', RULES],
    ['tvbox_json', TVBOX],
    ['legado_book_source', BOOK],
    ['opml', OPML],
    ['raw', 'hello fixture\n'],
  ];
  for (const [kind, text] of cases) {
    const fetchImpl = fetchReturning(text);
    const app = (await createB3bApp({ fetchImpl })) as Context;
    t.after(() => closeB3b(app));
    const res = await app.request('POST', '/api/v1/resources/import', {
      body: { url: PUBLIC_TEST_URL, kind },
    });
    assert.equal(res.statusCode, 200, `${kind}: ${res.payload}`);
    const preview = previewOf(res);
    assert.equal(preview.kind, kind);
    assert.ok(preview.bytes > 0);
    assert.equal('id' in preview, false);
    assert.equal('slug' in preview, false);
    assert.equal('revision' in preview, false);
    assert.ok(preview.content.length > 0);
    assertNoStore(assert, res);
  }
});

async function importOnce(t: TestContext, fetchImpl: FetchImpl, body: ImportBody) {
  const app = (await createB3bApp({ fetchImpl })) as Context;
  t.after(() => closeB3b(app));
  return app.request('POST', '/api/v1/resources/import', { body });
}

test('导入拒绝 ai_model 与缺 url', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const aiModel = await context.request('POST', '/api/v1/resources/import', {
    body: { url: PUBLIC_TEST_URL, kind: 'ai_model' },
  });
  assert.equal(aiModel.statusCode, 422);
  const missingUrl = await context.request('POST', '/api/v1/resources/import', {
    body: { kind: 'rules' },
  });
  assert.equal(missingUrl.statusCode, 422);
});

test('导入拒绝超 4 MiB/HTML/空内容', async (t) => {
  const big = await importOnce(t, fetchReturning('a'.repeat(4 * 1024 * 1024 + 1)), {
    url: PUBLIC_TEST_URL,
    kind: 'raw',
  });
  assert.equal(big.statusCode, 422, big.payload);
  // content-length 声明超 4 MiB+1 时 fetch 层会提前拒绝；统一收敛为 422。
  const declaredBig = await importOnce(
    t,
    fetchReturning('x', { headers: { 'content-length': String(5 * 1024 * 1024) } }),
    { url: PUBLIC_TEST_URL, kind: 'raw' },
  );
  assert.equal(declaredBig.statusCode, 422, declaredBig.payload);
  const html = await importOnce(
    t,
    fetchReturning('<!doctype html><html><body>nope</body></html>'),
    { url: PUBLIC_TEST_URL, kind: 'rules' },
  );
  assert.equal(html.statusCode, 502);
  const empty = await importOnce(t, fetchReturning(''), { url: PUBLIC_TEST_URL, kind: 'rules' });
  assert.equal(empty.statusCode, 502);
});

test('导入转换后内容 4 MiB 复检：TVBox pretty-print 膨胀超限 422', async (t) => {
  const config = {
    sites: Array.from({ length: 33_000 }, (_, index) => ({
      key: `k${index}`,
      name: `名称${index}`,
      api: 'http://1.1.1.1/api.php/provide/vod/',
      type: 3,
    })),
  };
  const compact = JSON.stringify(config);
  assert.ok(Buffer.byteLength(compact, 'utf8') < 4 * 1024 * 1024, '原始源必须小于 4 MiB');
  const res = await importOnce(t, fetchReturning(compact), {
    url: PUBLIC_TEST_URL,
    kind: 'tvbox_json',
  });
  assert.equal(res.statusCode, 422, res.payload);
  assert.equal(json(res).error.code, 'validation_failed');
  assert.match(JSON.stringify(json(res).error), /内容不能超过 4 MB/);
});

test('mihomo_rules 别名已删除：HTTP 导入 422，导入函数 400', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const res = await context.request('POST', '/api/v1/resources/import', {
    body: { url: PUBLIC_TEST_URL, kind: 'mihomo_rules' },
  });
  assert.equal(res.statusCode, 422, res.payload);
  const { importResourceFromUrl } = await import('../src/modules/b3b/resources/import.js');
  await assert.rejects(
    () =>
      importResourceFromUrl({
        url: PUBLIC_TEST_URL,
        kind: 'mihomo_rules',
        fetchImpl: fetchReturning('DOMAIN,alias.example.test,PROXY\n'),
      }),
    (err: { status?: number; message?: string }) =>
      err.status === 400 && typeof err.message === 'string' && /未知的资源类型/.test(err.message),
  );
});

test('导入上游 500→502、超时→504', async (t) => {
  const failing = await importOnce(t, fetchReturning('oops', { status: 500 }), {
    url: PUBLIC_TEST_URL,
    kind: 'raw',
  });
  assert.equal(failing.statusCode, 502);
  const timedOut = await importOnce(t, fetchFailing('timeout'), {
    url: PUBLIC_TEST_URL,
    kind: 'raw',
  });
  assert.equal(timedOut.statusCode, 504, timedOut.payload);
  assert.equal(json(timedOut).error.code, 'timeout');
});

test('导入审计只含 host/kind/bytes，不含 URL 全文/内容', async (t) => {
  const fetchImpl = fetchReturning(RULES);
  const context = (await createB3bApp({ fetchImpl })) as Context;
  t.after(() => closeB3b(context));
  const res = await context.request('POST', '/api/v1/resources/import', {
    body: { url: `${PUBLIC_TEST_URL}/secret-path/rules.list?token=fixture-token`, kind: 'rules' },
  });
  assert.equal(res.statusCode, 200, res.payload);
  const audits = auditRows(context.db, 'resource.import');
  assert.equal(audits.length, 1);
  assert.match(audits[0].detail, /"host":"1\.1\.1\.1"/);
  assert.ok(!audits[0].detail.includes('/secret-path'));
  assert.ok(!audits[0].detail.includes('fixture-token'));
  assert.ok(!audits[0].detail.includes('import.example.test'));
});

test('validation：空库全 0、问题资源 total/meta/issues 形状', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const empty = await context.request('GET', '/api/v1/resources/validation');
  assert.equal(empty.statusCode, 200, empty.payload);
  const emptyBody = json(empty);
  assert.deepEqual(emptyBody.data, []);
  assert.equal(emptyBody.pagination.total, 0);
  assert.equal(emptyBody.pagination.totalPages, 1);
  assert.deepEqual(emptyBody.meta.summary, {
    resources: 0,
    clean: 0,
    withIssues: 0,
    errors: 0,
    warnings: 0,
  });
  seedResource(context.db, { name: 'Clean', slug: 'clean-one' });
  seedResource(context.db, { name: 'Broken', slug: 'broken-one', content: '' });
  const res = await context.request('GET', '/api/v1/resources/validation');
  const body = json(res);
  assert.equal(body.pagination.total, 1);
  assert.equal(body.meta.summary.resources, 2);
  assert.equal(body.meta.summary.withIssues, 1);
  assert.equal(body.meta.summary.clean, 1);
  assert.deepEqual(Object.keys(body.data[0].issues[0]).sort(), ['level', 'message']);
  assert.equal('content' in body.data[0], false);
});

async function previewSetup(t: TestContext) {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const rulesId = seedResource(context.db, {
    name: 'Preview Rules',
    slug: 'preview-rules',
    content: 'DOMAIN-SUFFIX,a.example.test,PROXY\nDOMAIN,b.example.test,PROXY\n',
  });
  const aggregateId = seedAggregate(context.db, {
    name: 'Rules Aggregate',
    slug: 'rules-aggregate',
    kind: 'rules',
    config: JSON.stringify({ ruleType: 'proxy' }),
    rule_ids: JSON.stringify([rulesId]),
  });
  return { context, rulesId, aggregateId };
}

test('rule-formats preview 合法 resource/aggregate 输出', async (t) => {
  const { context, rulesId, aggregateId } = await previewSetup(t);
  const ok = await context.request(
    'GET',
    `/api/v1/rule-formats/preview?format=mihomo-text&resourceId=${rulesId}`,
  );
  assert.equal(ok.statusCode, 200, ok.payload);
  const data = json(ok).data;
  assert.equal(data.format, 'mihomo-text');
  assert.ok(data.content.includes('a.example.test'));
  assert.ok(data.stats.converted >= 2);
  assertNoStore(assert, ok);
  const singbox = await context.request(
    'GET',
    `/api/v1/rule-formats/preview?format=sing-box&resourceId=${rulesId}`,
  );
  assert.equal(singbox.statusCode, 200);
  assert.equal(json(singbox).data.contentType, 'application/json; charset=utf-8');
  const viaAggregate = await context.request(
    'GET',
    `/api/v1/rule-formats/preview?format=mihomo-yaml&aggregateId=${aggregateId}`,
  );
  assert.equal(viaAggregate.statusCode, 200, viaAggregate.payload);
});

test('rule-formats preview 错误边界 422', async (t) => {
  const { context, rulesId, aggregateId } = await previewSetup(t);
  const bad = [
    '/api/v1/rule-formats/preview?format=mihomo-text',
    `/api/v1/rule-formats/preview?format=mihomo-text&resourceId=${rulesId}&aggregateId=${aggregateId}`,
    '/api/v1/rule-formats/preview?format=nope&resourceId=1',
    `/api/v1/rule-formats/preview?format=mihomo-text&resource_id=${rulesId}`,
  ];
  for (const url of bad) assert.equal((await context.request('GET', url)).statusCode, 422, url);
  const nonProxy = seedResource(context.db, {
    name: 'Replace Rules',
    slug: 'replace-rules',
    rule_type: 'replace',
    content: '[]',
  });
  assert.equal(
    (
      await context.request(
        'GET',
        `/api/v1/rule-formats/preview?format=mihomo-text&resourceId=${nonProxy}`,
      )
    ).statusCode,
    422,
  );
});

const PREVIEW_TOKEN = 'synthetic-preview-token-0123456789';
const PREVIEW_SOURCE_A = [
  'DOMAIN-SUFFIX,reject.example.test,REJECT',
  'DOMAIN-SUFFIX,merge.example.test,MERGE',
  'DOMAIN-SUFFIX,dedupe.example.test,DEDUPE',
  'DOMAIN-KEYWORD,ads.example.test,REJECT',
  'DOMAIN-SUFFIX,nopolicy.example.test',
  'DOMAIN-SUFFIX,dup.example.test,REJECT',
].join('\n');
const PREVIEW_SOURCE_B = [
  'DOMAIN,exact.example.test,REJECT',
  'DOMAIN-SUFFIX,dup.example.test,REJECT',
  'DOMAIN-SUFFIX,direct.example.test,DIRECT',
  'DOMAIN-SUFFIX,custom.example.test,PROXY',
  'IP-CIDR,198.51.100.0/24,REJECT',
].join('\n');
const PREVIEW_SOURCE_C = [
  'AND,((DOMAIN,a.example.test),(DOMAIN,b.example.test)),REJECT',
  'DOMAIN-SUFFIX,third.example.test,REJECT',
].join('\n');

async function previewRulesAggregateSetup(t: TestContext) {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const sourceA = seedResource(context.db, {
    name: '预览来源甲',
    slug: 'preview-source-a',
    content: PREVIEW_SOURCE_A,
  });
  const sourceB = seedResource(context.db, {
    name: '预览来源乙',
    slug: 'preview-source-b',
    content: PREVIEW_SOURCE_B,
  });
  const sourceC = seedResource(context.db, {
    name: '预览来源丙',
    slug: 'preview-source-c',
    content: PREVIEW_SOURCE_C,
  });
  const aggregateId = seedAggregate(context.db, {
    name: 'AdGuard 预览聚合',
    slug: 'adguard-preview-agg',
    kind: 'rules',
    config: JSON.stringify({ ruleType: 'proxy', behavior: 'classical', format: 'text' }),
    rule_ids: JSON.stringify([sourceA, sourceB, sourceC]),
    access_token: PREVIEW_TOKEN,
  });
  return { context, sourceA, sourceB, sourceC, aggregateId };
}

async function previewData(context: Context, query: string) {
  const res = await context.request('GET', `/api/v1/rule-formats/preview?${query}`);
  return { res, data: res.statusCode === 200 ? json(res).data : null };
}

test('rule-formats preview AdGuard 聚合默认/旧哨兵回落/来源与计数', async (t) => {
  const { context, aggregateId } = await previewRulesAggregateSetup(t);
  const baseQuery = `format=adguard&aggregateId=${aggregateId}`;
  const baseline = await previewData(context, baseQuery);
  assert.equal(baseline.res.statusCode, 200, baseline.res.payload);
  assertNoStore(assert, baseline.res);
  const data = baseline.data;
  assert.equal(data.format, 'adguard');
  assert.equal(data.stats.strategy, 'REJECT');
  assert.match(data.content, /^! 策略：REJECT$/m);
  assert.match(data.content, /^\|\|reject\.example\.test\^$/m);
  assert.match(data.content, /^\|exact\.example\.test\^$/m);
  assert.match(data.content, /^\|\|dup\.example\.test\^$/m);
  assert.match(data.content, /^\|\|third\.example\.test\^$/m);
  assert.ok(!data.content.includes('merge.example.test'));
  assert.ok(!data.content.includes('dedupe.example.test'));
  assert.equal(data.stats.converted, 4);
  assert.equal(data.stats.skipped, data.skipped.length);
  assert.equal(data.stats.total, 12);
  for (const item of data.skipped) {
    assert.deepEqual(Object.keys(item).sort(), ['line', 'reason', 'source', 'type']);
  }
  const mergeItem = data.skipped.find((item: { reason: string }) => item.reason.includes('MERGE'));
  assert.equal(mergeItem.source, '预览来源甲');
  assert.equal(mergeItem.line, 2);
  const logic = data.skipped.find((item: { type: string }) => item.type === 'AND');
  assert.equal(logic.source, '预览来源丙');
  assert.equal(logic.line, 1);
  const direct = data.skipped.find((item: { reason: string }) => item.reason.includes('DIRECT'));
  assert.equal(direct.source, '预览来源乙');
  assert.ok(!baseline.res.payload.includes(PREVIEW_TOKEN));
  assert.ok(!JSON.stringify(baseline.res.headers).includes(PREVIEW_TOKEN));
  for (const legacy of ['merge', 'dedupe', 'MERGE', 'Dedupe', '']) {
    const query = `${baseQuery}&strategy=${encodeURIComponent(legacy)}`;
    const legacyRes = await context.request('GET', `/api/v1/rule-formats/preview?${query}`);
    assert.equal(legacyRes.statusCode, 200, `${legacy}: ${legacyRes.payload}`);
    const body = json(legacyRes).data;
    assert.equal(body.stats.strategy, 'REJECT');
    assert.equal(body.content, data.content);
    assert.deepEqual(body.stats, data.stats);
  }
});

test('rule-formats preview DIRECT、单资源无来源与非 AdGuard 忽略策略', async (t) => {
  const { context, aggregateId, sourceA } = await previewRulesAggregateSetup(t);
  const directRes = await context.request(
    'GET',
    `/api/v1/rule-formats/preview?format=adguard&aggregateId=${aggregateId}&strategy=DIRECT`,
  );
  assert.equal(directRes.statusCode, 200, directRes.payload);
  const direct = json(directRes).data;
  assert.equal(direct.stats.strategy, 'DIRECT');
  assert.match(direct.content, /^\|\|direct\.example\.test\^$/m);
  assert.ok(!direct.content.includes('reject.example.test'));
  assert.ok(!direct.content.includes('exact.example.test'));
  const rejectSkip = direct.skipped.find((item: { reason: string }) =>
    item.reason.includes('策略为 REJECT'),
  );
  assert.match(rejectSkip.reason, /未纳入所选策略 DIRECT/);
  const single = await previewData(context, `format=adguard&resourceId=${sourceA}`);
  assert.equal(single.res.statusCode, 200, single.res.payload);
  assert.equal(single.data.stats.strategy, 'REJECT');
  assert.match(single.data.content, /^\|\|reject\.example\.test\^$/m);
  assert.ok(!single.data.content.includes('merge.example.test'));
  assert.ok(
    single.data.skipped.every(
      (item: { source: string; reason: string }) => item.source === '' && item.reason.length > 0,
    ),
  );
  const textQuery = `format=mihomo-text&aggregateId=${aggregateId}`;
  const plainText = await previewData(context, textQuery);
  const strategyText = await previewData(context, `${textQuery}&strategy=merge`);
  assert.equal(plainText.data.content, strategyText.data.content);
  assert.deepEqual(plainText.data.stats, strategyText.data.stats);
  const text = plainText.data.content;
  assert.ok(text.indexOf('reject.example.test') < text.indexOf('exact.example.test'));
  assert.ok(text.indexOf('exact.example.test') < text.indexOf('third.example.test'));
  const yamlQuery = `format=mihomo-yaml&aggregateId=${aggregateId}`;
  const plainYaml = await previewData(context, yamlQuery);
  const strategyYaml = await previewData(context, `${yamlQuery}&strategy=dedupe`);
  assert.equal(plainYaml.data.content, strategyYaml.data.content);
  assert.deepEqual(plainYaml.data.stats, strategyYaml.data.stats);
  const singQuery = `format=sing-box&aggregateId=${aggregateId}`;
  const plainSing = await previewData(context, singQuery);
  const strategySing = await previewData(context, `${singQuery}&strategy=merge`);
  assert.equal(plainSing.data.content, strategySing.data.content);
  assert.deepEqual(plainSing.data.stats, strategySing.data.stats);
});

test('rule-formats preview strategy 超 80 保持 422 且 80 内可用', async (t) => {
  const { context, aggregateId } = await previewRulesAggregateSetup(t);
  const base = `/api/v1/rule-formats/preview?format=adguard&aggregateId=${aggregateId}&strategy=`;
  const tooLong = await context.request('GET', `${base}${'A'.repeat(81)}`);
  assert.equal(tooLong.statusCode, 422, tooLong.payload);
  const maxOk = await context.request('GET', `${base}${'A'.repeat(80)}`);
  assert.equal(maxOk.statusCode, 200, maxOk.payload);
  assert.equal(json(maxOk).data.stats.strategy, 'A'.repeat(80));
  assert.equal(json(maxOk).data.stats.converted, 0);
});

const BIG_SKIP_LINE = (index: number) =>
  `AND,((DOMAIN,a${index}.example.test),(DOMAIN,b${index}.example.test)),REJECT`;

function bigSkippedContent(skipTotal: number) {
  return Array.from({ length: skipTotal }, (_, index) => BIG_SKIP_LINE(index)).join('\n');
}

function seedBigSkippedRules(context: Context, skipTotal: number) {
  const rulesId = seedResource(context.db, {
    name: 'Big Skipped Rules',
    slug: 'big-skipped-rules',
    content: bigSkippedContent(skipTotal),
  });
  const aggregateId = seedAggregate(context.db, {
    name: 'Big Skipped Aggregate',
    slug: 'big-skipped-aggregate',
    kind: 'rules',
    config: JSON.stringify({ ruleType: 'proxy' }),
    rule_ids: JSON.stringify([rulesId]),
  });
  return { rulesId, aggregateId };
}

async function assertPreviewSkippedBounded(context: Context, rulesId: number, skipTotal: number) {
  for (const format of ['mihomo-text', 'mihomo-yaml']) {
    const res = await context.request(
      'GET',
      `/api/v1/rule-formats/preview?format=${format}&resourceId=${rulesId}`,
    );
    assert.equal(res.statusCode, 200, `${format}: ${res.payload.slice(0, 200)}`);
    assertNoStore(assert, res);
    const data = json(res).data;
    assert.equal(data.format, format);
    assert.equal(data.skipped.length, MAX_SKIPPED_ITEMS);
    assert.equal(data.stats.converted, 0);
    assert.equal(data.stats.skipped, skipTotal);
    assert.equal(data.stats.total, skipTotal);
    assert.equal(data.skipped[0].line, 1);
    assert.equal(data.skipped.at(-1).line, MAX_SKIPPED_ITEMS);
    const bytes = Buffer.byteLength(res.payload, 'utf8');
    assert.ok(bytes < 500_000, `${format} 响应体积 ${bytes} 超过上限`);
  }
  for (const format of ['sing-box', 'adguard']) {
    const res = await context.request(
      'GET',
      `/api/v1/rule-formats/preview?format=${format}&resourceId=${rulesId}`,
    );
    assert.equal(res.statusCode, 200, `${format}: ${res.payload.slice(0, 200)}`);
    const data = json(res).data;
    assert.equal(data.skipped.length, MAX_SKIPPED_ITEMS);
    assert.equal(data.stats.skipped, skipTotal);
    assert.equal(data.stats.total, skipTotal);
    if (format === 'adguard') assert.equal(data.stats.strategy, 'REJECT');
  }
}

async function assertAggregatePreviewBounded(
  context: Context,
  aggregateId: number,
  skipTotal: number,
) {
  for (const format of ['mihomo-text', 'mihomo-yaml']) {
    const res = await context.request(
      'GET',
      `/api/v1/rule-formats/preview?format=${format}&aggregateId=${aggregateId}`,
    );
    assert.equal(res.statusCode, 200, `${format} aggregate: ${res.payload.slice(0, 200)}`);
    const data = json(res).data;
    assert.equal(data.skipped.length, 0);
    assert.equal(data.stats.skipped, 0);
    assert.equal(data.stats.total, skipTotal);
  }
}

test('rule-formats preview 大量跳过项：明细 ≤500、总数精确、响应有界（单资源/聚合/多格式）', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const skipTotal = 4000;
  const { rulesId, aggregateId } = seedBigSkippedRules(context, skipTotal);
  await assertPreviewSkippedBounded(context, rulesId, skipTotal);
  await assertAggregatePreviewBounded(context, aggregateId, skipTotal);
});
