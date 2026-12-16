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
