/* B3b-AC-01 resources 列表/详情/CRUD/复制/可用性/并发/旧路径。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import {
  assertNoStore,
  auditRows,
  closeB3b,
  createB3bApp,
  etagOf,
  findForbiddenKeys,
  json,
  tableCount,
} from './helpers/b3b-app.ts';
import { SENTINELS, seedAiResource, seedResource } from './helpers/b3b-seed.ts';

type B3bContext = Awaited<ReturnType<typeof createB3bApp>>;
type Db = B3bContext['db'];
type HttpResult = {
  statusCode: number;
  payload: string;
  headers: Record<string, string | string[] | undefined>;
};
type RequestOptions = {
  body?: unknown;
  headers?: Record<string, string>;
  ifMatch?: string | string[];
  contentType?: string;
};
type Request = (method: string, url: string, options?: RequestOptions) => Promise<HttpResult>;
type InjectOptions = {
  method: string;
  url: string;
  headers?: Record<string, string>;
  payload?: string;
};
type SeedUpstreamKey = (
  db: Db,
  key: Buffer,
  resourceId: number,
  plain?: string,
  overrides?: Record<string, unknown>,
) => { id: number; cipher: string; prefix: string };
type Context = Omit<B3bContext, 'request' | 'app'> & {
  request: Request;
  app: B3bContext['app'] & { inject: (options: InjectOptions) => Promise<HttpResult> };
};

function requireKey(context: Context): Buffer {
  const key = context.key;
  if (key === null) throw new Error('B3b 临时实例缺少 secret.key');
  return key;
}

function seedW3ListFixture(context: Context) {
  const proxyId = seedResource(context.db, {
    slug: 'rules-proxy',
    name: 'Proxy Rules',
    kind: 'rules',
    rule_type: 'proxy',
    enabled: 1,
    description: 'Needle Description',
  });
  seedResource(context.db, {
    slug: 'rules-replace',
    name: 'Replace Rules',
    kind: 'rules',
    rule_type: 'replace',
    enabled: 0,
  });
  seedAiResource(context.db, {
    slug: 'ai-chat',
    name: 'Chat Cluster',
    ai_model_type: 'chat',
    ai_models: JSON.stringify([{ model: 'm-chat', enabled: true, type: 'chat' }]),
    enabled: 1,
  });
  seedAiResource(context.db, {
    slug: 'ai-embed',
    name: 'Embed Cluster',
    ai_model_type: 'embedding',
    ai_models: JSON.stringify([{ model: 'm-embed', enabled: true, type: 'embedding' }]),
    enabled: 1,
  });
  seedResource(context.db, {
    slug: 'raw-doc',
    name: 'Raw Doc',
    kind: 'raw',
    enabled: 0,
    source_url: 'https://upstream.example.test/raw.txt',
  });
  return proxyId;
}

const FORBIDDEN = [
  'accessToken',
  'accessTokenMask',
  'apiKey',
  'keyCipher',
  'key_cipher',
  'mergedInto',
  'merged_into',
];

test('空库列表与分页边界', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const res = await context.request('GET', '/api/v1/resources');
  assert.equal(res.statusCode, 200, res.payload);
  const body = json(res);
  assert.deepEqual(body.data, []);
  assert.deepEqual(body.pagination, {
    page: 1,
    pageSize: 50,
    total: 0,
    totalPages: 1,
    hasMore: false,
  });
  assertNoStore(assert, res);
  assert.equal((await context.request('GET', '/api/v1/resources?pageSize=0')).statusCode, 422);
  assert.equal((await context.request('GET', '/api/v1/resources?pageSize=201')).statusCode, 422);
  assert.equal((await context.request('GET', '/api/v1/resources?resource_id=1')).statusCode, 422);
});

test('创建/列表/详情/ETag 与字段白名单', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const created = await context.request('POST', '/api/v1/resources', {
    body: {
      name: 'Create A',
      kind: 'rules',
      content: SENTINELS.content,
      description: 'fixture',
    },
  });
  assert.equal(created.statusCode, 201, created.payload);
  const payload = json(created).data;
  assert.ok(payload.resource.id > 0);
  assert.equal(payload.resource.name, 'Create A');
  assert.equal(payload.resource.kind, 'rules');
  assert.equal(payload.resource.ruleType, 'proxy');
  assert.deepEqual(payload.warnings, []);
  assert.equal(created.headers.location, `/api/v1/resources/${payload.resource.id}`);
  assertNoStore(assert, created);
  assert.deepEqual(findForbiddenKeys(payload, FORBIDDEN), []);
  assert.equal(tableCount(context.db, 'resources'), 1);
  assert.equal(tableCount(context.db, 'resource_versions'), 1);
  const audits = auditRows(context.db, 'resource.create');
  assert.equal(audits.length, 1);
  assert.equal(audits[0].request_id, created.headers['x-request-id']);
  assert.ok(!audits[0].detail.includes(SENTINELS.content));
  assert.match(audits[0].detail, /"kind":"rules"/);

  seedResource(context.db, { slug: 'fixture-second', name: 'Second' });
  const list = await context.request('GET', '/api/v1/resources?page=1&pageSize=1');
  const listBody = json(list);
  assert.equal(listBody.data.length, 1);
  assert.equal(listBody.pagination.total, 2);
  assert.equal(listBody.pagination.totalPages, 2);
  assert.equal('content' in listBody.data[0], false);
  assert.deepEqual(findForbiddenKeys(listBody, FORBIDDEN), []);

  const filtered = await context.request('GET', '/api/v1/resources?q=fixture-second&kind=rules');
  assert.equal(json(filtered).data.length, 1);
  assert.equal(json(filtered).data[0].slug, 'fixture-second');
  const inject = await context.request(
    'GET',
    `/api/v1/resources?q=${encodeURIComponent("' OR 1=1")}`,
  );
  assert.equal(json(inject).data.length, 0);

  const detail = await context.request('GET', `/api/v1/resources/${payload.resource.id}`);
  assert.equal(detail.statusCode, 200);
  assert.match(detail.headers.etag as string, /^"rev-\d+"$/);
  assert.equal(json(detail).data.content, SENTINELS.content);
  assert.equal(String(detail.headers['cache-control']), 'no-store');
  assert.ok(detail.headers['x-request-id']);
  assert.deepEqual(findForbiddenKeys(json(detail).data, FORBIDDEN), []);

  const missing = await context.request('GET', '/api/v1/resources/9999');
  assert.equal(missing.statusCode, 404);
  assert.equal(json(missing).error.code, 'not_found');
});

async function setupCas(t: TestContext) {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const id = seedResource(context.db, { name: 'CAS', slug: 'cas-fixture' });
  const detail = await context.request('GET', `/api/v1/resources/${id}`);
  return { context, id, etag: detail.headers.etag };
}

test('更新 If-Match 缺失/*/弱/多值一律 412，不写库不写审计', async (t) => {
  const { context, id, etag } = await setupCas(t);
  const auditsBefore = tableCount(context.db, 'audit_logs');
  const variants = [undefined, '*', `W/${etag}`, `${etag}, "rev-99"`];
  for (const ifMatch of variants) {
    const res = await context.request('PUT', `/api/v1/resources/${id}`, {
      body: { name: 'No Match', content: 'DOMAIN,c.example,PROXY' },
      ifMatch,
    });
    assert.equal(res.statusCode, 412, String(ifMatch));
    assert.equal(res.headers.etag, etag);
    assert.equal(json(res).error.code, 'precondition_failed');
  }
  assert.equal(tableCount(context.db, 'audit_logs'), auditsBefore);
  const casRow = context.db.prepare('SELECT name FROM resources WHERE id = ?').get(id);
  assert.ok(casRow);
  assert.equal(casRow.name, 'CAS');
});

test('更新成功后 ETag 变化；旧 ETag/正文 revision 被拒绝', async (t) => {
  const { context, id, etag } = await setupCas(t);
  const updated = await context.request('PUT', `/api/v1/resources/${id}`, {
    body: { name: 'CAS updated', content: 'DOMAIN,c.example,PROXY' },
    ifMatch: etag,
  });
  assert.equal(updated.statusCode, 200, updated.payload);
  assert.notEqual(updated.headers.etag, etag);
  assert.equal(json(updated).data.resource.name, 'CAS updated');
  const stale = await context.request('PUT', `/api/v1/resources/${id}`, {
    body: { name: 'Stale', content: 'DOMAIN,d.example,PROXY' },
    ifMatch: etag,
  });
  assert.equal(stale.statusCode, 412);
  const bodyRevision = await context.request('PUT', `/api/v1/resources/${id}`, {
    body: { name: 'Body Revision', content: 'x', revision: 1 },
    ifMatch: updated.headers.etag,
  });
  assert.equal(bodyRevision.statusCode, 422);
});

test('真并发：同 ETag 两个 PUT 只成功一个，另一个 412，DB 为成功者', async (t) => {
  const { context, id, etag } = await setupCas(t);
  const auditsBefore = auditRows(context.db, 'resource.update').length;
  const [first, second] = await Promise.all([
    context.request('PUT', `/api/v1/resources/${id}`, {
      body: { name: 'Concurrent A', content: 'DOMAIN,a.example,PROXY' },
      ifMatch: etag,
    }),
    context.request('PUT', `/api/v1/resources/${id}`, {
      body: { name: 'Concurrent B', content: 'DOMAIN,b.example,PROXY' },
      ifMatch: etag,
    }),
  ]);
  assert.deepEqual([first.statusCode, second.statusCode].sort(), [200, 412]);
  const winner = first.statusCode === 200 ? first : second;
  const loser = first.statusCode === 412 ? first : second;
  assert.equal(json(loser).error.code, 'precondition_failed');
  assert.equal(winner.headers.etag, '"rev-2"');
  assert.equal(etagOf(loser), '"rev-2"');
  const row = context.db.prepare('SELECT name, revision FROM resources WHERE id = ?').get(id);
  assert.ok(row);
  assert.equal(row.name, json(winner).data.resource.name);
  assert.equal(Number(row.revision), 2);
  assert.equal(auditRows(context.db, 'resource.update').length, auditsBefore + 1);
});

test('删除：缺失 If-Match 412、成功 204、重复 404', async (t) => {
  const { context, id, etag } = await setupCas(t);
  assert.equal((await context.request('DELETE', `/api/v1/resources/${id}`)).statusCode, 412);
  const deleted = await context.request('DELETE', `/api/v1/resources/${id}`, { ifMatch: etag });
  assert.equal(deleted.statusCode, 204);
  assert.equal(deleted.payload, '');
  assert.equal(tableCount(context.db, 'resources'), 0);
  assert.equal(auditRows(context.db, 'resource.delete').length, 1);
  const repeat = await context.request('DELETE', `/api/v1/resources/${id}`, { ifMatch: etag });
  assert.equal(repeat.statusCode, 404);
});

test('复制资源、AI 密钥密文复制与可用性', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  seedAiResource(context.db, { name: 'AI Source', slug: 'ai-source' });
  const id = 1;
  const { seedUpstreamKey } = await import('./helpers/b3b-seed.ts');
  (seedUpstreamKey as SeedUpstreamKey)(
    context.db,
    requireKey(context),
    id,
    'fixture-ai-key-sentinel',
  );
  const duplicated = await context.request('POST', `/api/v1/resources/${id}/duplicate`);
  assert.equal(duplicated.statusCode, 201, duplicated.payload);
  const copy = json(duplicated).data.resource;
  assert.notEqual(copy.id, id);
  assert.match(copy.name, /副本$/);
  assert.notEqual(copy.slug, 'ai-source');
  assert.equal(copy.ai.hasKey, true);
  const copiedKeys = context.db
    .prepare('SELECT * FROM ai_upstream_keys WHERE resource_id = ?')
    .all(copy.id) as Array<{ key_cipher: string }>;
  assert.equal(copiedKeys.length, 1);
  assert.equal(copiedKeys[0].key_cipher.includes('fixture-ai-key-sentinel'), false);
  assert.deepEqual(findForbiddenKeys(json(duplicated), FORBIDDEN), []);

  const availability = await context.request(
    'GET',
    `/api/v1/resources/${id}/availability?range=24h&tzMinutes=480`,
  );
  assert.equal(availability.statusCode, 200, availability.payload);
  const data = json(availability).data;
  assert.equal(data.resourceId, id);
  assert.equal(data.range, '24h');
  assert.ok(Array.isArray(data.buckets));
  assert.ok(data.totals);

  const rulesId = seedResource(context.db, { name: 'Rules For Availability', slug: 'rules-avail' });
  const notAi = await context.request('GET', `/api/v1/resources/${rulesId}/availability`);
  assert.equal(notAi.statusCode, 404);
  const badRange = await context.request('GET', `/api/v1/resources/${id}/availability?range=1y`);
  assert.equal(badRange.statusCode, 422);
});

test('严格布尔、未知字段、旧 /deck 前缀与旧路径 404', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const strict = await context.request('POST', '/api/v1/resources', {
    body: { name: 'Strict', kind: 'rules', content: 'x', enabled: 'true' },
  });
  assert.equal(strict.statusCode, 422);
  const unknown = await context.request('POST', '/api/v1/resources', {
    body: { name: 'Unknown', kind: 'rules', content: 'x', accessToken: 'legacy' },
  });
  assert.equal(unknown.statusCode, 422);

  const deck = await context.request('POST', '/deck/api/v1/resources', {
    body: { name: 'Deck', kind: 'rules', content: 'DOMAIN,deck.example,PROXY' },
  });
  assert.equal(deck.statusCode, 404, deck.payload);
  assert.equal(deck.headers.location, undefined);

  for (const pathname of [
    '/api/resources',
    '/api/resources/validation',
    '/api/rule-formats/preview',
    '/deck/api/resources',
    '/api/substore/overview',
  ]) {
    const res = await context.request('GET', pathname);
    assert.equal(res.statusCode, 404, pathname);
  }

  const id = seedResource(context.db, { slug: 'legacy-guard', name: 'Legacy Guard' });
  const putBudget = await context.request('PUT', `/api/v1/resources/${id}/ai-budget`, {
    body: { budget: {} },
  });
  assert.equal(putBudget.statusCode, 404);
  assert.equal(json(putBudget).error.code, 'not_found');
  assert.equal((await context.request('GET', `/api/v1/resources/${id}/ai-budget`)).statusCode, 404);
});

test('列表 51 条默认 pageSize=50 且排序 updatedAt desc,id desc', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  for (let i = 0; i < 51; i += 1) {
    seedResource(context.db, {
      slug: `bulk-${i}`,
      name: `Bulk ${i}`,
      updated_at: `2026-01-01T00:00:${String(i % 60).padStart(2, '0')}.000Z`,
    });
  }
  const res = await context.request('GET', '/api/v1/resources');
  const body = json(res);
  assert.equal(body.data.length, 50);
  assert.equal(body.pagination.total, 51);
  assert.equal(body.pagination.totalPages, 2);
  assert.equal(body.pagination.hasMore, true);
});

test('W3-1 列表：服务端 q/kind/ruleType/enabled/model 过滤', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const proxyId = seedW3ListFixture(context);

  const byQ = json(await context.request('GET', '/api/v1/resources?q=needle'));
  assert.deepEqual(
    byQ.data.map((item: { id: number }) => item.id),
    [proxyId],
  );
  assert.equal(byQ.pagination.total, 1);

  const byRuleType = json(
    await context.request('GET', '/api/v1/resources?kind=rules&ruleType=replace'),
  );
  assert.deepEqual(
    byRuleType.data.map((item: { slug: string }) => item.slug),
    ['rules-replace'],
  );

  const off = json(await context.request('GET', '/api/v1/resources?enabled=off'));
  assert.equal(off.pagination.total, 2);
  assert.ok(off.data.every((item: { enabled: boolean }) => item.enabled === false));

  const embed = json(
    await context.request('GET', '/api/v1/resources?kind=ai_model&model=embedding'),
  );
  assert.deepEqual(
    embed.data.map((item: { slug: string }) => item.slug),
    ['ai-embed'],
  );
  const embedAll = json(await context.request('GET', '/api/v1/resources?model=embedding'));
  assert.deepEqual(
    embedAll.data.map((item: { slug: string }) => item.slug),
    ['ai-embed'],
  );
});

test('W3-1 列表：meta.stats 与严格参数', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  seedW3ListFixture(context);

  const stats = json(await context.request('GET', '/api/v1/resources?page=2&pageSize=2')).meta
    .stats;
  assert.equal(stats.total, 5);
  assert.equal(stats.enabled, 3);
  assert.equal(stats.disabled, 2);
  assert.equal(stats.thirdParty, 1);
  assert.equal(stats.kinds.rules, 2);
  assert.equal(stats.kinds.ai_model, 2);
  assert.equal(stats.kinds.raw, 1);
  assert.equal(stats.ruleTypes.proxy, 1);
  assert.equal(stats.ruleTypes.replace, 1);
  assert.equal(stats.aiTypes.chat, 1);
  assert.equal(stats.aiTypes.embedding, 1);
  assert.equal(stats.aiEnabled.all, 2);
  assert.equal(stats.aiEnabled.on, 2);
  assert.equal(stats.aiEnabled.off, 0);
  assert.equal(stats.aiModels, 2);
  assert.equal(stats.aiEndpoints, 2);
  assert.deepEqual(stats.byKind, {
    rules: { total: 2, enabled: 1, disabled: 1, thirdParty: 0 },
    tvbox_json: { total: 0, enabled: 0, disabled: 0, thirdParty: 0 },
    legado_book_source: { total: 0, enabled: 0, disabled: 0, thirdParty: 0 },
    opml: { total: 0, enabled: 0, disabled: 0, thirdParty: 0 },
    raw: { total: 1, enabled: 0, disabled: 1, thirdParty: 1 },
    ai_model: { total: 2, enabled: 2, disabled: 0, thirdParty: 0 },
  });
  assert.deepEqual(stats.byRuleType, {
    proxy: { total: 1, enabled: 1, disabled: 0, thirdParty: 0 },
    replace: { total: 1, enabled: 0, disabled: 1, thirdParty: 0 },
    toc: { total: 0, enabled: 0, disabled: 0, thirdParty: 0 },
  });

  // 全量统计不随搜索/筛选/分页变化。
  for (const query of [
    'kind=rules&page=1&pageSize=1',
    'kind=rules&ruleType=replace&enabled=off&q=replace&page=1&pageSize=1',
    'q=needle&page=1&pageSize=1',
  ]) {
    const filtered = json(await context.request('GET', `/api/v1/resources?${query}`));
    assert.deepEqual(filtered.meta.stats, stats, query);
  }

  for (const query of ['enabled=yes', 'ruleType=bad', 'model=bad']) {
    const res = await context.request('GET', `/api/v1/resources?${query}`);
    assert.equal(res.statusCode, 422, query);
    assert.equal(json(res).error.code, 'validation_failed');
  }
  assert.equal((await context.request('GET', '/api/v1/resources?unknown=1')).statusCode, 422);
});

test('W3-1 校验列表：服务端 q/分页/meta.summary 与非法参数', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  seedResource(context.db, { slug: 'bad-empty', name: 'Empty Content', content: '' });
  seedResource(context.db, { slug: 'bad-source', name: 'Bad Source', source_url: 'not-a-url' });
  seedResource(context.db, { slug: 'ok-resource', name: 'Healthy Resource' });
  const page1 = json(await context.request('GET', '/api/v1/resources/validation?pageSize=1'));
  assert.equal(page1.data.length, 1);
  assert.equal(page1.pagination.total, 2);
  assert.equal(page1.meta.summary.resources, 3);
  assert.equal(page1.meta.summary.withIssues, 2);
  const page2 = json(
    await context.request('GET', '/api/v1/resources/validation?pageSize=1&page=2'),
  );
  assert.equal(page2.data.length, 1);
  assert.notEqual(page2.data[0].id, page1.data[0].id);
  const filtered = json(await context.request('GET', '/api/v1/resources/validation?q=source'));
  assert.deepEqual(
    filtered.data.map((item: { slug: string }) => item.slug),
    ['bad-source'],
  );
  assert.equal(filtered.meta.summary.withIssues, 1);
  const invalid = await context.request('GET', '/api/v1/resources/validation?foo=1');
  assert.equal(invalid.statusCode, 422);
});

type SeedOptions = NonNullable<Parameters<typeof seedResource>[1]>;
type ValidationIssueView = { level: string; message: string };
type ValidationItemView = {
  id: number;
  name: string;
  slug: string;
  kind: string;
  ruleType: string;
  enabled: boolean;
  errors: number;
  warnings: number;
  issues: ValidationIssueView[];
};
type ValidationView = {
  data: ValidationItemView[];
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
    hasMore: boolean;
  };
  meta: {
    summary: {
      resources: number;
      clean: number;
      withIssues: number;
      errors: number;
      warnings: number;
    };
  };
};

async function validationOf(context: Context, query = '') {
  const suffix = query ? `?${query}` : '';
  const res = await context.request('GET', `/api/v1/resources/validation${suffix}`);
  return { res, body: json(res) as ValidationView };
}

function itemBySlug(body: ValidationView, slug: string): ValidationItemView {
  const item = body.data.find((entry) => entry.slug === slug);
  if (!item) throw new Error(`缺少校验项 ${slug}`);
  return item;
}

function hasIssue(item: ValidationItemView, level: string, pattern: RegExp | string): boolean {
  return item.issues.some(
    (entry) =>
      entry.level === level &&
      (typeof pattern === 'string' ? entry.message === pattern : pattern.test(entry.message)),
  );
}

const COMPLETE_BOOK_SOURCE = {
  bookSourceName: 'One',
  bookSourceUrl: 'https://book.example.test',
  searchUrl: '/search?q={{key}}',
  ruleSearch: { bookList: 'x' },
  ruleToc: { chapterList: 'x' },
  ruleContent: { content: 'x' },
};

const LEGAL_FIXTURES: Array<[string, SeedOptions]> = [
  ['legal-opml-empty', { kind: 'opml', content: '' }],
  ['legal-opml-empty-feeds', { kind: 'opml', content: '{"version":1,"title":"","feeds":[]}' }],
  [
    'legal-opml-dedupe',
    {
      kind: 'opml',
      content: JSON.stringify({
        version: 1,
        title: 'List',
        feeds: [
          { title: 'A', xmlUrl: 'https://a.example.test/rss' },
          { title: 'B', xmlUrl: 'https://a.example.test/rss' },
        ],
      }),
    },
  ],
  ['legal-ai-zero', { kind: 'ai_model', content: '', ai_models: '[]', ai_model: '' }],
  [
    'legal-ai-chat',
    {
      kind: 'ai_model',
      content: '',
      ai_protocol: 'openai',
      ai_base_url: 'https://api.example.test/v1',
      ai_model: 'm-chat',
      ai_models: JSON.stringify([{ model: 'm-chat', enabled: true, type: 'chat' }]),
      ai_type_config: '{"legacy":"SENTINEL-LEGACY-CONFIG"}',
    },
  ],
  [
    'legal-tvbox-loose',
    {
      kind: 'tvbox_json',
      content:
        '{\n // user comment\n "sites": [{"key": "a", "name": "A\tB", "api": "https://a.example.test/api"}]\n}',
    },
  ],
  [
    'legal-tvbox-relative',
    {
      kind: 'tvbox_json',
      content: JSON.stringify({ sites: [{ key: 'a', name: 'A', api: './api.js' }] }),
      source_url: 'https://src.example.test/config.json',
    },
  ],
  [
    'legal-tvbox-multirepo',
    {
      kind: 'tvbox_json',
      content: JSON.stringify({
        urls: [{ name: 'Child', url: 'https://child.example.test/a.json' }],
      }),
    },
  ],
  [
    'legal-book-single',
    { kind: 'legado_book_source', content: JSON.stringify(COMPLETE_BOOK_SOURCE) },
  ],
  [
    'legal-book-dedupe',
    {
      kind: 'legado_book_source',
      content: JSON.stringify([COMPLETE_BOOK_SOURCE, COMPLETE_BOOK_SOURCE]),
    },
  ],
  [
    'legal-rules-replace-noid',
    {
      kind: 'rules',
      rule_type: 'replace',
      content: JSON.stringify([{ pattern: 'foo', replacement: 'bar', name: 'Replace' }]),
    },
  ],
  [
    'legal-rules-replace-dedupe',
    {
      kind: 'rules',
      rule_type: 'replace',
      content: JSON.stringify([
        { pattern: 'foo', replacement: 'bar', name: 'Replace' },
        { pattern: 'foo', replacement: 'bar', name: 'Replace' },
      ]),
    },
  ],
  [
    'legal-rules-toc-disabled',
    {
      kind: 'rules',
      rule_type: 'toc',
      content: JSON.stringify([{ rule: 'chapter', name: 'Toc' }, { enable: false }]),
    },
  ],
  [
    'legal-rules-yaml',
    {
      kind: 'rules',
      rule_type: 'proxy',
      content: 'payload:\n  - DOMAIN-SUFFIX,a.example.test,PROXY\n',
    },
  ],
  ['legal-raw-text', { kind: 'raw', content: 'plain text, not json or xml <tag>' }],
];

function seedSortingFixture(context: Context) {
  const specs: Array<[string, SeedOptions]> = [
    ['sort-s1', { kind: 'raw', content: '' }],
    [
      'sort-s2',
      { kind: 'rules', rule_type: 'replace', content: JSON.stringify([{ replacement: 'y' }, 123]) },
    ],
    ['sort-s3', { kind: 'tvbox_json', content: JSON.stringify({ sites: 'bad', lives: [{}] }) }],
    [
      'sort-s4',
      {
        kind: 'rules',
        rule_type: 'replace',
        content: JSON.stringify([{ pattern: 'x' }, { replacement: 'y' }]),
      },
    ],
    [
      'sort-s5',
      {
        kind: 'tvbox_json',
        content: JSON.stringify({ sites: 'bad', lives: 'bad2', spider: 123 }),
      },
    ],
    ['sort-s6', { kind: 'raw', content: '' }],
    ['sort-clean', { kind: 'raw', content: 'plain text' }],
  ];
  for (const [slug, overrides] of specs) {
    seedResource(context.db, { slug, name: `Sort ${slug}`, ...overrides });
  }
  return {
    order: ['sort-s5', 'sort-s2', 'sort-s3', 'sort-s4', 'sort-s1', 'sort-s6'],
    counts: [
      ['sort-s5', 2, 1],
      ['sort-s2', 2, 0],
      ['sort-s3', 1, 2],
      ['sort-s4', 1, 1],
      ['sort-s1', 1, 0],
      ['sort-s6', 1, 0],
    ],
    summary: { resources: 7, clean: 1, withIssues: 6, errors: 8, warnings: 4 },
  };
}

function seedSanitizationBasics(context: Context): string[] {
  seedResource(context.db, {
    slug: 'san-rules',
    name: 'San Rules',
    kind: 'rules',
    rule_type: 'replace',
    content: '{"bad":"SENTINEL-CONTENT-901"',
  });
  seedResource(context.db, {
    slug: 'san-book',
    name: 'San Book',
    kind: 'legado_book_source',
    content: JSON.stringify([
      {
        bookSourceName: 'B',
        bookSourceUrl: 'https://b.example.test',
        header: 'SENTINEL-HEADER-904',
      },
    ]),
  });
  seedResource(context.db, {
    slug: 'san-source',
    name: 'San Source',
    kind: 'raw',
    content: 'plain',
    source_url: 'https://user:SENTINEL-URL-PASS-903@example.test/x?token=SENTINEL-URL-QUERY-902',
  });
  seedResource(context.db, {
    slug: 'san-tvbox',
    name: 'San Tvbox',
    kind: 'tvbox_json',
    content: JSON.stringify({
      sites: [
        { key: 'SENTINEL-KEY-907', name: 'A', api: 'https://a.test/api' },
        { key: 'SENTINEL-KEY-907', name: 'B', api: 'https://b.test/api' },
      ],
    }),
  });
  seedResource(context.db, {
    slug: 'san-tvbox-json',
    name: 'San Tvbox Json',
    kind: 'tvbox_json',
    content: '{"sites":"SENTINEL-TVBOX-910"',
  });
  return [
    'SENTINEL-CONTENT-901',
    'SENTINEL-URL-PASS-903',
    'SENTINEL-URL-QUERY-902',
    'SENTINEL-HEADER-904',
    'SENTINEL-KEY-907',
    'SENTINEL-TVBOX-910',
  ];
}

async function seedSanitizationAi(context: Context): Promise<string[]> {
  const aiId = seedAiResource(context.db, {
    slug: 'san-ai',
    name: 'San AI',
    ai_model: 'm1',
    ai_models: JSON.stringify([
      {
        model: 'm1',
        mappings: ['SENTINEL-ALIAS-905'],
        endpoints: [{ name: 'SENTINEL-ENDPOINT-906', type: 'bogus-type', path: '/v1/unknown' }],
        pricing: { enabled: true, mode: 'expression', expression: 'SENTINEL_EXPR_908' },
      },
      { model: 'm2', mappings: ['SENTINEL-ALIAS-905'] },
    ]),
  });
  seedAiResource(context.db, {
    slug: 'san-tts',
    name: 'San TTS',
    ai_model_type: 'tts',
    ai_model: 'tts-1',
    ai_models: JSON.stringify([{ model: 'tts-1', enabled: true, type: 'tts' }]),
    ai_type_config: JSON.stringify({
      provider: 'volcengine-v3',
      defaultVoice: 'zh_female_xiaohe_uranus_bigtts',
      resourceId: 'seed-tts-2.0',
      protocol: 'SENTINEL-TTS-909',
    }),
  });
  const { seedUpstreamKey } = await import('./helpers/b3b-seed.ts');
  const key = (seedUpstreamKey as SeedUpstreamKey)(
    context.db,
    requireKey(context),
    aiId,
    'SENTINEL-AI-KEY-911',
  );
  return [
    'SENTINEL-ALIAS-905',
    'SENTINEL-ENDPOINT-906',
    'SENTINEL_EXPR_908',
    'SENTINEL-TTS-909',
    'SENTINEL-AI-KEY-911',
    key.cipher,
  ];
}

test('R5 校验：合法空态与旧数据不误报', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const total = LEGAL_FIXTURES.length;
  for (const [slug, overrides] of LEGAL_FIXTURES) {
    seedResource(context.db, { slug, name: `Legal ${slug}`, ...overrides });
  }
  const { res, body } = await validationOf(context);
  assert.equal(res.statusCode, 200, res.payload);
  assertNoStore(assert, res);
  assert.deepEqual(body.data, []);
  assert.deepEqual(body.meta.summary, {
    resources: total,
    clean: total,
    withIssues: 0,
    errors: 0,
    warnings: 0,
  });
});

test('R5 校验：排序稳定（errors desc、warnings desc、id asc）、分页与全量 summary', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const expected = seedSortingFixture(context);
  const full = await validationOf(context, 'pageSize=50');
  assert.equal(full.res.statusCode, 200, full.res.payload);
  assert.deepEqual(
    full.body.data.map((item) => item.slug),
    expected.order,
  );
  assert.deepEqual(
    full.body.data.map((item) => [item.slug, item.errors, item.warnings]),
    expected.counts,
  );
  assert.deepEqual(full.body.meta.summary, expected.summary);
  const pages = [];
  for (const page of [1, 2, 3]) {
    pages.push(await validationOf(context, `pageSize=2&page=${page}`));
  }
  assert.deepEqual(
    pages.flatMap((page) => page.body.data.map((item) => item.slug)),
    expected.order,
  );
  assert.deepEqual(pages[0].body.meta.summary, expected.summary);
  assert.equal(pages[0].body.pagination.total, 6);
  assert.equal(pages[0].body.pagination.totalPages, 3);
  const first = await validationOf(context, 'pageSize=1&page=1');
  const second = await validationOf(context, 'pageSize=1&page=2');
  assert.deepEqual(
    [first.body.data[0].slug, second.body.data[0].slug],
    [expected.order[0], expected.order[1]],
  );
});

test('R5 校验：响应形状、问题文案脱敏与禁止字段', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const sentinels = [...seedSanitizationBasics(context), ...(await seedSanitizationAi(context))];
  const { res, body } = await validationOf(context, 'pageSize=50');
  assert.equal(res.statusCode, 200, res.payload);
  assertNoStore(assert, res);
  assert.deepEqual(Object.keys(body).sort(), ['data', 'meta', 'pagination']);
  assert.deepEqual(Object.keys(body.meta), ['summary']);
  assert.deepEqual(Object.keys(body.pagination).sort(), [
    'hasMore',
    'page',
    'pageSize',
    'total',
    'totalPages',
  ]);
  assert.ok(body.data.length >= 7);
  for (const item of body.data) {
    assert.deepEqual(Object.keys(item).sort(), [
      'enabled',
      'errors',
      'id',
      'issues',
      'kind',
      'name',
      'ruleType',
      'slug',
      'warnings',
    ]);
    assert.equal(item.errors, item.issues.filter((entry) => entry.level === 'error').length);
    assert.equal(item.warnings, item.issues.filter((entry) => entry.level === 'warning').length);
    for (const entry of item.issues) {
      assert.deepEqual(Object.keys(entry).sort(), ['level', 'message']);
    }
  }
  assert.deepEqual(findForbiddenKeys(body, FORBIDDEN), []);
  assert.deepEqual(findForbiddenKeys(body, ['content', 'sourceUrl', 'source_url', 'ai']), []);
  for (const sentinel of sentinels) {
    assert.equal(res.payload.includes(sentinel), false, sentinel);
  }
});

test('R5 校验：只读且不触发外呼', async (t) => {
  let fetchCalls = 0;
  const context = (await createB3bApp({
    fetchImpl: async () => {
      fetchCalls += 1;
      throw new Error('不应触发外呼');
    },
  })) as Context;
  t.after(() => closeB3b(context));
  seedResource(context.db, {
    slug: 'ro-warn',
    name: 'RO Warn',
    kind: 'rules',
    rule_type: 'proxy',
    content: 'domain,ro.example.test,PROXY',
  });
  seedResource(context.db, { slug: 'ro-err', name: 'RO Err', kind: 'raw', content: '' });
  seedResource(context.db, {
    slug: 'ro-ai',
    name: 'RO AI',
    kind: 'ai_model',
    content: '',
    ai_protocol: 'openai',
    ai_base_url: 'https://api.example.test/v1',
    ai_model: 'm',
    ai_models: JSON.stringify([{ model: 'm', enabled: true, type: 'chat' }]),
  });
  const rowsBefore = context.db
    .prepare('SELECT id, content, revision, updated_at FROM resources ORDER BY id')
    .all();
  const versionsBefore = tableCount(context.db, 'resource_versions');
  const auditsBefore = tableCount(context.db, 'audit_logs');
  const { res, body } = await validationOf(context, 'page=2&pageSize=1&q=ro');
  assert.equal(res.statusCode, 200, res.payload);
  assert.equal(body.data.length, 1);
  assert.deepEqual(body.meta.summary, {
    resources: 3,
    clean: 1,
    withIssues: 2,
    errors: 1,
    warnings: 1,
  });
  assert.equal(fetchCalls, 0);
  const rowsAfter = context.db
    .prepare('SELECT id, content, revision, updated_at FROM resources ORDER BY id')
    .all();
  assert.deepEqual(rowsAfter, rowsBefore);
  assert.equal(tableCount(context.db, 'resource_versions'), versionsBefore);
  assert.equal(tableCount(context.db, 'audit_logs'), auditsBefore);
});

test('R5 校验：>200 问题资源分页稳定且 summary 全量', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  for (let i = 0; i < 205; i += 1) {
    seedResource(context.db, {
      slug: `many-${i}`,
      name: `Many ${i}`,
      kind: 'rules',
      rule_type: 'proxy',
      content: `domain,host${i}.example.test,PROXY`,
    });
  }
  const def = await validationOf(context);
  assert.equal(def.body.data.length, 50);
  assert.equal(def.body.pagination.pageSize, 50);
  const page1 = await validationOf(context, 'pageSize=200&page=1');
  assert.equal(page1.body.data.length, 200);
  assert.equal(page1.body.pagination.total, 205);
  assert.equal(page1.body.pagination.totalPages, 2);
  assert.equal(page1.body.data[0].slug, 'many-0');
  assert.equal(page1.body.data[199].slug, 'many-199');
  const page2 = await validationOf(context, 'pageSize=200&page=2');
  assert.deepEqual(
    page2.body.data.map((item) => item.slug),
    ['many-200', 'many-201', 'many-202', 'many-203', 'many-204'],
  );
  assert.deepEqual(page2.body.meta.summary, {
    resources: 205,
    clean: 0,
    withIssues: 205,
    errors: 0,
    warnings: 205,
  });
  const last = await validationOf(context, 'pageSize=50&page=5');
  assert.equal(last.body.pagination.totalPages, 5);
  assert.equal(last.body.data.length, 5);
  assert.equal(last.body.data[0].slug, 'many-200');
});

function seedSearchFixture(context: Context) {
  seedResource(context.db, {
    slug: 'needle-name',
    name: 'Needle Name',
    kind: 'raw',
    content: 'text',
  });
  seedResource(context.db, {
    slug: 'needle-slug',
    name: 'Slug Target',
    kind: 'raw',
    content: '',
  });
  seedResource(context.db, {
    slug: 'desc-target',
    name: 'Desc Target',
    kind: 'raw',
    content: '',
    description: 'Needle Description',
  });
  seedResource(context.db, {
    slug: 'ai-target',
    name: 'AI Target',
    kind: 'ai_model',
    content: '',
    ai_protocol: 'openai',
    ai_base_url: 'https://api.example.test/v1',
    ai_model: 'needle-ai-model',
    ai_models: JSON.stringify([{ model: 'needle-ai-model', enabled: true, type: 'chat' }]),
  });
  seedResource(context.db, {
    slug: 'esc-pct',
    name: 'Pct Target',
    kind: 'raw',
    content: '',
    description: '100% complete',
  });
  seedResource(context.db, {
    slug: 'esc-under',
    name: 'Under Target',
    kind: 'raw',
    content: '',
    description: 'under_score literal',
  });
  seedResource(context.db, {
    slug: 'esc-plain',
    name: 'Plain Target',
    kind: 'raw',
    content: '',
    description: 'no specials',
  });
}

test('R5 校验：q 搜索沿用列表口径、LIKE 转义与非法参数 422', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  seedSearchFixture(context);
  const byName = await validationOf(context, 'q=needle');
  assert.deepEqual(byName.body.data.map((item) => item.slug).sort(), [
    'desc-target',
    'needle-slug',
  ]);
  assert.deepEqual(byName.body.meta.summary, {
    resources: 4,
    clean: 2,
    withIssues: 2,
    errors: 2,
    warnings: 0,
  });
  const bySlug = await validationOf(context, 'q=needle-slug');
  assert.deepEqual(
    bySlug.body.data.map((item) => item.slug),
    ['needle-slug'],
  );
  const byAi = await validationOf(context, 'q=needle-ai-model');
  assert.deepEqual(byAi.body.data, []);
  assert.deepEqual(byAi.body.meta.summary, {
    resources: 1,
    clean: 1,
    withIssues: 0,
    errors: 0,
    warnings: 0,
  });
  const byBase = await validationOf(context, 'q=api.example.test');
  assert.equal(byBase.body.meta.summary.resources, 1);
  const byPercent = await validationOf(context, `q=${encodeURIComponent('100%')}`);
  assert.deepEqual(
    byPercent.body.data.map((item) => item.slug),
    ['esc-pct'],
  );
  assert.equal(byPercent.body.meta.summary.resources, 1);
  const byUnderscore = await validationOf(context, `q=${encodeURIComponent('_')}`);
  assert.deepEqual(
    byUnderscore.body.data.map((item) => item.slug),
    ['esc-under'],
  );
  assert.equal(byUnderscore.body.meta.summary.resources, 1);
  for (const query of ['page=0', 'pageSize=0', 'pageSize=201', 'foo=1', `q=${'a'.repeat(101)}`]) {
    const res = await context.request('GET', `/api/v1/resources/validation?${query}`);
    assert.equal(res.statusCode, 422, query);
  }
});

test('R5 校验：单资源问题数上限 50 且计数一致', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const broken = Array.from({ length: 60 }, () => null);
  seedResource(context.db, {
    slug: 'cap-issues',
    name: 'Cap Issues',
    kind: 'rules',
    rule_type: 'replace',
    content: JSON.stringify(broken),
  });
  const { body } = await validationOf(context);
  const item = itemBySlug(body, 'cap-issues');
  assert.equal(item.issues.length, 50);
  assert.equal(item.errors, 50);
  assert.equal(item.warnings, 0);
  assert.ok(item.issues.every((entry) => entry.level === 'error'));
  assert.deepEqual(body.meta.summary, {
    resources: 1,
    clean: 0,
    withIssues: 1,
    errors: 50,
    warnings: 0,
  });
});

test('R5 校验：4 MB 内容边界按 UTF-8 字节判断且超限不深度解析', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const mib = 4 * 1024 * 1024;
  seedResource(context.db, {
    slug: 'size-ok',
    name: 'Size Ok',
    kind: 'raw',
    content: 'a'.repeat(mib),
  });
  seedResource(context.db, {
    slug: 'size-over',
    name: 'Size Over',
    kind: 'raw',
    content: 'a'.repeat(mib + 1),
  });
  seedResource(context.db, {
    slug: 'size-utf8-ok',
    name: 'Size Utf8 Ok',
    kind: 'raw',
    content: `${'a'.repeat(mib - 3)}汉`,
  });
  seedResource(context.db, {
    slug: 'size-utf8-over',
    name: 'Size Utf8 Over',
    kind: 'raw',
    content: `${'a'.repeat(mib - 1)}汉`,
  });
  seedResource(context.db, {
    slug: 'size-rules-over',
    name: 'Size Rules Over',
    kind: 'rules',
    rule_type: 'proxy',
    content: 'x'.repeat(mib + 1),
  });
  const { body } = await validationOf(context, 'pageSize=50');
  assert.deepEqual(
    body.data.map((item) => item.slug),
    ['size-over', 'size-utf8-over', 'size-rules-over'],
  );
  for (const item of body.data) {
    assert.equal(item.errors, 1);
    assert.deepEqual(
      item.issues.map((entry) => entry.message),
      ['内容不能超过 4 MB'],
    );
  }
  assert.deepEqual(body.meta.summary, {
    resources: 5,
    clean: 2,
    withIssues: 3,
    errors: 3,
    warnings: 0,
  });
});

test('R5 校验：来源链接边界与不回显 URL', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const base = 'https://example.test/';
  const longOk = `${base}${'a'.repeat(2048 - base.length)}`;
  const cases: Array<[string, string]> = [
    ['url-ok-http', 'http://example.test/feed'],
    ['url-ok-https', 'https://example.test/feed?token=SENTINEL-URL-TOKEN'],
    ['url-bad-format', 'not-a-url'],
    ['url-bad-proto', 'ftp://example.test/feed'],
    ['url-bad-creds', 'https://user:SENTINEL-URL-PASS@example.test/feed'],
    ['url-ok-2048', longOk],
    ['url-bad-2049', `${longOk}a`],
  ];
  for (const [slug, sourceUrl] of cases) {
    seedResource(context.db, {
      slug,
      name: slug,
      kind: 'raw',
      content: 'ok',
      source_url: sourceUrl,
    });
  }
  const { res, body } = await validationOf(context, 'pageSize=50');
  assert.equal(res.statusCode, 200, res.payload);
  assert.deepEqual(body.data.map((item) => item.slug).sort(), [
    'url-bad-2049',
    'url-bad-creds',
    'url-bad-format',
    'url-bad-proto',
  ]);
  assert.equal(res.payload.includes('SENTINEL-URL-TOKEN'), false);
  assert.equal(res.payload.includes('SENTINEL-URL-PASS'), false);
  assert.equal(res.payload.includes('not-a-url'), false);
  assert.deepEqual(
    itemBySlug(body, 'url-bad-format').issues.map((entry) => entry.message),
    ['来源链接不是合法的 URL'],
  );
  assert.deepEqual(
    itemBySlug(body, 'url-bad-proto').issues.map((entry) => entry.message),
    ['来源链接只支持 http/https 地址'],
  );
  assert.deepEqual(
    itemBySlug(body, 'url-bad-creds').issues.map((entry) => entry.message),
    ['来源链接不能包含账号密码'],
  );
  assert.deepEqual(
    itemBySlug(body, 'url-bad-2049').issues.map((entry) => entry.message),
    ['来源链接不能超过 2048 个字符'],
  );
  assert.deepEqual(body.meta.summary, {
    resources: 7,
    clean: 3,
    withIssues: 4,
    errors: 4,
    warnings: 0,
  });
});

function seedRuleFixtures(context: Context) {
  const rows: Array<[string, string, string]> = [
    [
      'proxy-warnings',
      'proxy',
      'domain,a.example.test,PROXY\nUNKNOWN-TYPE,x.example.test,PROXY\nDOMAIN,b.example.test\nDOMAIN,c.example.test,PROXY,\nDOMAIN,d.example.test,,\n// legacy\ndomain,a.example.test,PROXY\n',
    ],
    ['proxy-bad-yaml', 'proxy', 'payload:\n  foo: bar\n'],
    ['replace-json', 'replace', '{bad "SENTINEL-RULE-JSON": '],
    ['replace-missing', 'replace', JSON.stringify([{ name: 'No Pattern' }])],
    [
      'replace-regex',
      'replace',
      JSON.stringify([{ pattern: 'abc|', name: 'Bad Regex', isRegex: true }]),
    ],
    ['replace-noname', 'replace', JSON.stringify([{ pattern: 'x', replacement: 'y' }])],
    ['toc-missing', 'toc', JSON.stringify([{ name: 'No Rule' }])],
    ['toc-noname', 'toc', JSON.stringify([{ rule: 'chapter' }])],
  ];
  for (const [slug, ruleType, content] of rows) {
    seedResource(context.db, {
      slug,
      name: `Rule ${slug}`,
      kind: 'rules',
      rule_type: ruleType,
      content,
    });
  }
}

test('R5 校验：代理规则与 Legado 规则错误/警告', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  seedRuleFixtures(context);
  const { res, body } = await validationOf(context, 'pageSize=50');
  assert.equal(body.meta.summary.withIssues, 8);
  const proxy = itemBySlug(body, 'proxy-warnings');
  assert.equal(proxy.errors, 0);
  assert.ok(hasIssue(proxy, 'warning', /不是大写/));
  assert.ok(hasIssue(proxy, 'warning', /未识别的规则类型/));
  assert.ok(hasIssue(proxy, 'warning', /缺少策略名/));
  assert.ok(hasIssue(proxy, 'warning', /附加参数为空/));
  assert.ok(hasIssue(proxy, 'warning', /\/\/ 或 ; 注释/));
  assert.ok(hasIssue(proxy, 'warning', /完全重复的规则行/));
  const badYaml = itemBySlug(body, 'proxy-bad-yaml');
  assert.equal(badYaml.errors, 0);
  assert.ok(hasIssue(badYaml, 'warning', /没有解析出规则/));
  assert.deepEqual(
    itemBySlug(body, 'replace-json').issues.map((entry) => entry.message),
    ['JSON 解析失败'],
  );
  assert.ok(hasIssue(itemBySlug(body, 'replace-missing'), 'error', /缺少 pattern/));
  assert.ok(hasIssue(itemBySlug(body, 'replace-regex'), 'error', /未转义的 \| 结尾/));
  assert.ok(hasIssue(itemBySlug(body, 'replace-noname'), 'warning', /缺少名称/));
  assert.ok(hasIssue(itemBySlug(body, 'toc-missing'), 'error', /缺少 rule \/ chapterRule/));
  assert.ok(hasIssue(itemBySlug(body, 'toc-noname'), 'warning', /缺少名称/));
  assert.equal(res.payload.includes('SENTINEL-RULE-JSON'), false);
});

test('R5 校验：书源合集错误与警告', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const books = [
    {
      slug: 'book-json',
      content: '{"oops":"SENTINEL-BOOK-JSON"',
    },
    { slug: 'book-root', content: JSON.stringify(123) },
    { slug: 'book-missing-array', content: JSON.stringify({ foo: 'bar' }) },
    { slug: 'book-missing-url', content: JSON.stringify([{ bookSourceName: 'X' }]) },
    {
      slug: 'book-warn',
      content: JSON.stringify([
        {
          bookSourceUrl: 'ftp://book.example.test/x',
          header: 'SENTINEL-BOOK-HEADER',
          bookSourceType: 9,
          enabled: 'yes',
        },
      ]),
    },
  ];
  for (const entry of books) {
    seedResource(context.db, {
      slug: entry.slug,
      name: `Book ${entry.slug}`,
      kind: 'legado_book_source',
      content: entry.content,
    });
  }
  const { res, body } = await validationOf(context, 'pageSize=50');
  assert.equal(body.meta.summary.withIssues, 5);
  assert.deepEqual(
    itemBySlug(body, 'book-json').issues.map((entry) => entry.message),
    ['JSON 解析失败'],
  );
  assert.ok(hasIssue(itemBySlug(body, 'book-root'), 'error', '书源必须是书源数组或单个书源对象'));
  assert.ok(hasIssue(itemBySlug(body, 'book-missing-array'), 'error', '书源中找不到书源数组'));
  assert.ok(hasIssue(itemBySlug(body, 'book-missing-url'), 'error', /缺少 bookSourceUrl/));
  const warn = itemBySlug(body, 'book-warn');
  assert.equal(warn.errors, 0);
  assert.ok(hasIssue(warn, 'warning', /不是合法的 http\/https 地址/));
  assert.ok(hasIssue(warn, 'warning', /缺少 bookSourceName/));
  assert.ok(hasIssue(warn, 'warning', /bookSourceType 不是 0-3/));
  assert.ok(hasIssue(warn, 'warning', /字段类型不符合预期/));
  assert.ok(hasIssue(warn, 'warning', /header 不是标准 JSON/));
  assert.ok(hasIssue(warn, 'warning', /缺少 ruleSearch \/ ruleToc \/ ruleContent/));
  assert.ok(hasIssue(warn, 'warning', /缺少完整搜索配置/));
  assert.equal(res.payload.includes('SENTINEL-BOOK-JSON'), false);
  assert.equal(res.payload.includes('SENTINEL-BOOK-HEADER'), false);
});

test('R5 校验：TVBox 错误、警告与重复 key 脱敏', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const rows: Array<[string, string]> = [
    ['tv-json', '{"sites":"SENTINEL-TVB'],
    ['tv-root', '[]'],
    ['tv-urls', JSON.stringify({ urls: 'bad' })],
    ['tv-sites', JSON.stringify({ sites: 'bad' })],
    ['tv-lives', JSON.stringify({ lives: 'bad' })],
    ['tv-multi-empty', JSON.stringify({ urls: ['ftp://x.example.test/a.json'] })],
    ['tv-empty', JSON.stringify({})],
    [
      'tv-dup-key',
      JSON.stringify({
        sites: [
          { key: 'SENTINEL-TVBOX-KEY', name: 'A', api: 'https://a.example.test/api' },
          { key: 'SENTINEL-TVBOX-KEY', name: 'B', api: 'https://b.example.test/api' },
        ],
      }),
    ],
  ];
  for (const [slug, content] of rows) {
    seedResource(context.db, { slug, name: `Tvbox ${slug}`, kind: 'tvbox_json', content });
  }
  const { res, body } = await validationOf(context, 'pageSize=50');
  assert.equal(body.meta.summary.withIssues, 8);
  assert.deepEqual(
    itemBySlug(body, 'tv-json').issues.map((entry) => entry.message),
    ['JSON 解析失败'],
  );
  assert.ok(hasIssue(itemBySlug(body, 'tv-root'), 'error', 'TVBox 配置必须是一个 JSON 对象'));
  assert.ok(hasIssue(itemBySlug(body, 'tv-urls'), 'error', 'urls 字段必须是数组'));
  assert.ok(hasIssue(itemBySlug(body, 'tv-sites'), 'error', 'sites 字段必须是数组'));
  assert.ok(hasIssue(itemBySlug(body, 'tv-lives'), 'error', 'lives 字段必须是数组'));
  assert.ok(
    hasIssue(itemBySlug(body, 'tv-multi-empty'), 'error', 'TVBox 多仓中没有可用的单资源地址'),
  );
  assert.ok(hasIssue(itemBySlug(body, 'tv-empty'), 'warning', /既没有 sites 也没有 lives/));
  const dup = itemBySlug(body, 'tv-dup-key');
  assert.ok(hasIssue(dup, 'warning', '有 1 个站点 key 重复；TVBox 会以后出现的站点覆盖前者'));
  assert.equal(res.payload.includes('SENTINEL-TVB'), false);
  assert.equal(res.payload.includes('SENTINEL-TVBOX-KEY'), false);
});

function seedOpmlFixture(context: Context) {
  const seed = (slug: string, content: string, kind = 'opml') =>
    seedResource(context.db, { slug, name: `Opml ${slug}`, kind, content });
  seed('opml-json', '{"feeds": SENTINEL-OPML');
  seed('opml-root', '[]');
  seed('opml-feeds', JSON.stringify({ title: 'T', feeds: 'bad' }));
  seed(
    'opml-feed',
    JSON.stringify({
      title: 'T',
      feeds: [
        {
          title: '',
          xmlUrl: 'ftp://feed.example.test?token=SENTINEL-OPML-URL',
          htmlUrl: 'https://user:pass@h.example.test',
          category: 5,
        },
      ],
    }),
  );
  const manyFeeds = Array.from({ length: 501 }, (_, index) => ({
    title: `F${index}`,
    xmlUrl: `https://f${index}.example.test/rss`,
  }));
  seed('opml-many', JSON.stringify({ title: 'T', feeds: manyFeeds }));
  seed('raw-empty', '', 'raw');
  seed('raw-text', 'not json or xml {{{', 'raw');
}

test('R5 校验：OPML 与通用文件错误/警告', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  seedOpmlFixture(context);
  const { res, body } = await validationOf(context, 'pageSize=50');
  assert.deepEqual(
    itemBySlug(body, 'opml-json').issues.map((entry) => entry.message),
    ['订阅清单内容不是合法 JSON'],
  );
  assert.ok(hasIssue(itemBySlug(body, 'opml-root'), 'error', '订阅清单必须是一个 JSON 对象'));
  assert.ok(hasIssue(itemBySlug(body, 'opml-feeds'), 'error', 'feeds 字段必须是数组'));
  const feed = itemBySlug(body, 'opml-feed');
  assert.ok(hasIssue(feed, 'error', '第 1 个 feed 标题不能为空'));
  assert.ok(hasIssue(feed, 'error', /xmlUrl只支持 http\/https 地址/));
  assert.ok(hasIssue(feed, 'error', /htmlUrl不能包含账号密码/));
  assert.ok(hasIssue(feed, 'error', '第 1 个 feed 的分类必须是字符串'));
  assert.ok(hasIssue(itemBySlug(body, 'opml-many'), 'error', '订阅清单最多支持 500 个 feed'));
  assert.deepEqual(
    itemBySlug(body, 'raw-empty').issues.map((entry) => entry.message),
    ['内容为空'],
  );
  assert.equal(
    body.data.some((item) => item.slug === 'raw-text'),
    false,
  );
  assert.equal(res.payload.includes('SENTINEL-OPML'), false);
});

function seedAiErrorFixtures(context: Context) {
  seedAiResource(context.db, {
    slug: 'ai-model-empty',
    name: 'AI ai-model-empty',
    ai_model: '',
    ai_models: JSON.stringify([{ model: '', enabled: true, type: 'chat' }]),
  });
  seedAiResource(context.db, {
    slug: 'ai-mapping',
    name: 'AI ai-mapping',
    ai_model: 'm',
    ai_models: JSON.stringify([
      { model: 'm1', mappings: ['SENTINEL-AI-ALIAS'] },
      { model: 'm2', mappings: ['SENTINEL-AI-ALIAS'] },
    ]),
  });
  seedAiResource(context.db, {
    slug: 'ai-endpoint',
    name: 'AI ai-endpoint',
    ai_model: 'm',
    ai_models: JSON.stringify([
      {
        model: 'm',
        endpoints: [{ name: 'SENTINEL-AI-EP', type: 'bogus-sentinel', path: '/v1/unknown' }],
      },
    ]),
  });
  seedAiResource(context.db, {
    slug: 'ai-expr',
    name: 'AI ai-expr',
    ai_model: 'm',
    ai_models: JSON.stringify([{ model: 'm' }]),
    ai_billing_mode: 'expression',
    ai_billing_expression: 'SENTINEL_EXPR_BAD +',
    ai_pricing_configured: 1,
  });
}

function seedAiConfigFixtures(context: Context) {
  seedAiResource(context.db, {
    slug: 'ai-malformed-models',
    name: 'AI ai-malformed-models',
    ai_models: '{"bad":"SENTINEL-AI-MODELS"',
  });
  seedAiResource(context.db, {
    slug: 'ai-malformed-limits',
    name: 'AI ai-malformed-limits',
    ai_limits: 'not-json-SENTINEL-AI-LIMITS',
  });
  seedAiResource(context.db, {
    slug: 'ai-malformed-endpoints',
    name: 'AI ai-malformed-endpoints',
    ai_endpoints: 'not-json-SENTINEL-AI-EPJSON',
  });
  seedAiResource(context.db, {
    slug: 'ai-warning',
    name: 'AI ai-warning',
    ai_model_type: 'image',
    ai_model: 'img',
    ai_models: JSON.stringify([{ model: 'img', enabled: true, type: 'image' }]),
    ai_endpoints: '[]',
    ai_billing_mode: 'per_unit',
    ai_billing_unit: 'images',
    ai_billing_unit_size: 1,
    ai_billing_unit_price: 0,
    ai_pricing_configured: 1,
  });
}

test('R5 校验：AI 模型错误、警告与脱敏', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  seedAiErrorFixtures(context);
  seedAiConfigFixtures(context);
  const { res, body } = await validationOf(context, 'pageSize=50');
  assert.equal(body.meta.summary.withIssues, 8);
  assert.ok(hasIssue(itemBySlug(body, 'ai-model-empty'), 'error', '模型名称不能为空'));
  assert.ok(hasIssue(itemBySlug(body, 'ai-mapping'), 'error', /对外名重复/));
  assert.ok(hasIssue(itemBySlug(body, 'ai-endpoint'), 'error', /未知端点类型/));
  assert.ok(hasIssue(itemBySlug(body, 'ai-expr'), 'error', /表达式|未知变量/));
  assert.ok(hasIssue(itemBySlug(body, 'ai-malformed-models'), 'error', '模型列表格式不正确'));
  assert.ok(hasIssue(itemBySlug(body, 'ai-malformed-limits'), 'error', '通用限制必须是 JSON 对象'));
  assert.ok(hasIssue(itemBySlug(body, 'ai-malformed-endpoints'), 'error', '端点配置必须是数组'));
  const warn = itemBySlug(body, 'ai-warning');
  assert.equal(warn.errors, 0);
  assert.ok(hasIssue(warn, 'warning', /单位价格为 0/));
  for (const sentinel of [
    'SENTINEL-AI-ALIAS',
    'SENTINEL-AI-EP',
    'SENTINEL-AI-MODELS',
    'SENTINEL-AI-LIMITS',
    'SENTINEL-AI-EPJSON',
    'SENTINEL_EXPR_BAD',
  ]) {
    assert.equal(res.payload.includes(sentinel), false, sentinel);
  }
});

function seedAiExploitFixtures(context: Context) {
  seedAiResource(context.db, {
    slug: 'ai-exploit',
    name: 'AI exploit',
    ai_model: 'm',
    ai_models: JSON.stringify([{ model: 'm', enabled: true, type: 'chat' }]),
    ai_limits: JSON.stringify({
      'x」SENTINEL-LEAK': 1,
      'a[b]SENTINEL-BRACKET': 1,
      'c\u0085SENTINEL-C1\u009f': 1,
      [`${'L'.repeat(3000)}SENTINEL-LONG`]: 1,
    }),
  });
  seedAiResource(context.db, {
    slug: 'ai-exploit-model',
    name: 'AI exploit model',
    ai_model: 'm',
    ai_models: JSON.stringify([
      { model: 'm1', mappings: ['SENTINEL-ALIAS」X'] },
      { model: 'm2', mappings: ['SENTINEL-ALIAS」X'] },
    ]),
    ai_model_type: 'chat',
  });
  seedAiResource(context.db, {
    slug: 'ai-exploit-endpoint',
    name: 'AI exploit endpoint',
    ai_model: 'm',
    ai_models: JSON.stringify([
      {
        model: 'm',
        endpoints: [{ name: 'SENTINEL-EP」X', type: 'bogus-SENTINEL-TYPE', path: '/v1/x' }],
      },
    ]),
  });
  seedAiResource(context.db, {
    slug: 'ai-exploit-expr',
    name: 'AI exploit expr',
    ai_model: 'm',
    ai_models: JSON.stringify([{ model: 'm' }]),
    ai_billing_mode: 'expression',
    ai_billing_expression: 'SENTINEL_X」Y +',
    ai_pricing_configured: 1,
  });
}

function seedTvboxExploitFixtures(context: Context) {
  seedResource(context.db, {
    slug: 'tv-exploit',
    name: 'TVBox Exploit',
    kind: 'tvbox_json',
    content: JSON.stringify({
      sites: [
        { key: 'K」SENTINEL-TV-KEY\u0085', name: 'A', api: 'https://a.example.test/api' },
        { key: 'K」SENTINEL-TV-KEY\u0085', name: 'B', api: 'https://b.example.test/api' },
      ],
    }),
  });
  seedResource(context.db, {
    slug: 'tv-exploit-multi',
    name: 'TVBox Exploit Multi',
    kind: 'tvbox_json',
    content: JSON.stringify({ urls: ['ftp://x.example.test/a.json', 'not a url'] }),
  });
  seedResource(context.db, {
    slug: 'tv-exploit-json',
    name: 'TVBox Exploit Json',
    kind: 'tvbox_json',
    content: '{"sites":"SENTINEL-JSON-RAW',
  });
}

function assertNoSentinels(body: ValidationView, payload: string) {
  for (const item of body.data) {
    for (const entry of item.issues) {
      // eslint-disable-next-line no-control-regex -- 断言消息不含控制字符
      assert.equal(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(entry.message), false);
      assert.ok(Array.from(entry.message).length <= 200);
      assert.equal(entry.message.includes('SENTINEL'), false, entry.message);
    }
  }
  assert.equal(payload.includes('SENTINEL'), false);
}

test('R5 校验：结构化脱敏覆盖 」/[]/控制字符/超长值（SEC-R5-02）', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  seedAiExploitFixtures(context);
  seedTvboxExploitFixtures(context);
  const { res, body } = await validationOf(context, 'pageSize=50');
  assert.equal(res.statusCode, 200, res.payload);
  assertNoSentinels(body, res.payload);
  assert.ok(hasIssue(itemBySlug(body, 'ai-exploit'), 'error', '通用限制的字段名不合法'));
  assert.ok(hasIssue(itemBySlug(body, 'ai-exploit-model'), 'error', '与模型 1 的对外名重复'));
  assert.ok(hasIssue(itemBySlug(body, 'ai-exploit-endpoint'), 'error', '未知端点类型'));
  assert.ok(hasIssue(itemBySlug(body, 'ai-exploit-expr'), 'error', '表达式校验失败'));
  assert.ok(
    hasIssue(
      itemBySlug(body, 'tv-exploit'),
      'warning',
      '有 1 个站点 key 重复；TVBox 会以后出现的站点覆盖前者',
    ),
  );
  const multi = itemBySlug(body, 'tv-exploit-multi');
  assert.ok(hasIssue(multi, 'warning', '多仓第 1 项只支持 http/https，已跳过'));
  assert.ok(hasIssue(multi, 'warning', '多仓第 2 项 URL 不合法，已跳过'));
  assert.deepEqual(
    itemBySlug(body, 'tv-exploit-json').issues.map((entry) => entry.message),
    ['JSON 解析失败'],
  );
});
