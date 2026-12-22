/*
 * B3 聚合可靠性（AC-04 / AC-09 / AC-11 聚合 / AC-12 / AC-16）：
 * - 预览按请求隔离临时集合并清理，并发不串味，不触碰真实聚合集合/DB；
 * - 聚合更新先 CAS 后同步 Sub-Store，412 零引擎写，同步失败保留本地并告警/自愈；
 * - 聚合 slug 创建后固定；旧对象成员统一解析；rules/tvbox/AI 局部 PUT 沿用 existing。
 * 临时 DATA_DIR + 注入内存 Sub-Store 夹具；不访问外网/生产。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { auditRows, closeB3b, createB3bApp, json, tableCount } from './helpers/b3b-app.ts';
import { seedAggregate, seedResource } from './helpers/b3b-seed.ts';

type BaseContext = Awaited<ReturnType<typeof createB3bApp>>;
type HttpResult = {
  statusCode: number;
  payload: string;
  headers: Record<string, string | string[] | undefined>;
};
type RequestOptions = {
  body?: unknown;
  headers?: Record<string, string>;
  ifMatch?: string | string[];
};
type Context = Omit<BaseContext, 'request'> & {
  request: (method: string, url: string, options?: RequestOptions) => Promise<HttpResult>;
};

interface FakeCollection {
  name: string;
  displayName?: string;
  subscriptions: string[];
}
interface FakeRequest {
  method: string;
  path: string;
  search: string;
  body: Record<string, unknown> | null;
}
interface Deferred {
  promise: Promise<void>;
  release: () => void;
}
interface FakeResponse {
  status: number;
  ok: boolean;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
  body: { cancel(): Promise<void> };
}
interface FakeSubstore {
  requests: FakeRequest[];
  subscriptions: Array<Record<string, unknown>>;
  collections: FakeCollection[];
  failCollections: boolean;
  failDownloads: boolean;
  failDeleteCollections: boolean;
  downloadGate: Deferred | null;
  mutationGate: Deferred | null;
  downloadsStarted: number;
  onCollectionMutation: ((request: FakeRequest) => void) | null;
  fetchImpl: (input: unknown, init?: Record<string, unknown>) => Promise<FakeResponse>;
}

function deferred(): Deferred {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

function response(status: number, text: string): FakeResponse {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: () => null },
    text: async () => text,
    body: { cancel: async () => {} },
  };
}

function envelope(data: unknown) {
  return response(200, JSON.stringify({ status: 'success', data }));
}

function fakeRequestOf(input: unknown, init: Record<string, unknown>) {
  const url = new URL(String(input));
  const method = String(init.method || 'GET').toUpperCase();
  const rawBody = init.body;
  const body =
    typeof rawBody === 'string' && rawBody
      ? (JSON.parse(rawBody) as Record<string, unknown>)
      : null;
  const request: FakeRequest = {
    method,
    path: decodeURIComponent(url.pathname),
    search: url.search,
    body,
  };
  return { url, method, body, request };
}

function handleFakeSubs(
  state: FakeSubstore,
  url: URL,
  method: string,
  body: Record<string, unknown> | null,
): FakeResponse | null {
  if (url.pathname === '/api/subs' && method === 'GET') return envelope(state.subscriptions);
  if (url.pathname === '/api/subs' && method === 'POST') {
    state.subscriptions.push({ ...(body || {}) });
    return envelope(body || {});
  }
  if (url.pathname.startsWith('/api/sub/') && method === 'PATCH') {
    const name = decodeURIComponent(url.pathname.slice('/api/sub/'.length));
    const item = state.subscriptions.find((entry) => entry.name === name);
    if (!item) return response(404, 'not found');
    Object.assign(item, body || {});
    return envelope(item);
  }
  if (url.pathname.startsWith('/api/sub/') && method === 'DELETE') {
    const name = decodeURIComponent(url.pathname.slice('/api/sub/'.length));
    const before = state.subscriptions.length;
    state.subscriptions = state.subscriptions.filter((entry) => entry.name !== name);
    if (before === state.subscriptions.length) return response(404, 'not found');
    return envelope({});
  }
  return null;
}

async function handleFakeCollections(
  state: FakeSubstore,
  request: FakeRequest,
  url: URL,
  method: string,
  body: Record<string, unknown> | null,
): Promise<FakeResponse | null> {
  if (url.pathname === '/api/collections' && method === 'GET') return envelope(state.collections);
  if (url.pathname === '/api/collections' && method === 'POST') {
    if (state.failCollections) return response(500, 'upstream-secret-body');
    state.onCollectionMutation?.(request);
    await state.mutationGate?.promise;
    const name = String(body?.name || '');
    if (state.collections.some((entry) => entry.name === name)) return response(409, 'exists');
    state.collections.push({
      name,
      displayName: String(body?.displayName || ''),
      subscriptions: Array.isArray(body?.subscriptions)
        ? (body?.subscriptions as unknown[]).map(String)
        : [],
    });
    return envelope(body || {});
  }
  if (!url.pathname.startsWith('/api/collection/')) return null;
  const name = decodeURIComponent(url.pathname.slice('/api/collection/'.length));
  if (method === 'PATCH') {
    if (state.failCollections) return response(500, 'upstream-secret-body');
    state.onCollectionMutation?.(request);
    await state.mutationGate?.promise;
    const item = state.collections.find((entry) => entry.name === name);
    if (!item) return response(404, 'not found');
    if (Array.isArray(body?.subscriptions)) {
      item.subscriptions = (body?.subscriptions as unknown[]).map(String);
    }
    if (typeof body?.displayName === 'string' && body.displayName) {
      item.displayName = body.displayName;
    }
    return envelope(item);
  }
  if (method === 'DELETE') {
    if (state.failDeleteCollections) return response(500, 'delete failed');
    const before = state.collections.length;
    state.collections = state.collections.filter((entry) => entry.name !== name);
    if (before === state.collections.length) return response(404, 'not found');
    return envelope({});
  }
  return null;
}

async function handleFakeDownload(
  state: FakeSubstore,
  url: URL,
  method: string,
): Promise<FakeResponse | null> {
  if (!url.pathname.startsWith('/download/collection/') || method !== 'GET') return null;
  state.downloadsStarted += 1;
  await state.downloadGate?.promise;
  if (state.failDownloads) return response(500, 'upstream-secret-body');
  const name = decodeURIComponent(url.pathname.slice('/download/collection/'.length));
  const collection = state.collections.find((entry) => entry.name === name);
  const members = collection?.subscriptions || [];
  const lines = members.map(
    (member) =>
      `- {"name":"node-${member}","type":"ss","server":"1.2.3.4","port":443,"cipher":"aes-128-gcm"}`,
  );
  return response(200, `proxies:\n${lines.length ? `${lines.join('\n')}\n` : ''}`);
}

async function fakeFetch(
  state: FakeSubstore,
  input: unknown,
  init: Record<string, unknown> = {},
): Promise<FakeResponse> {
  const { url, method, body, request } = fakeRequestOf(input, init);
  state.requests.push(request);
  return (
    handleFakeSubs(state, url, method, body) ||
    (await handleFakeCollections(state, request, url, method, body)) ||
    (await handleFakeDownload(state, url, method)) ||
    response(404, 'not found')
  );
}

function fakeSubstore(): FakeSubstore {
  const state: FakeSubstore = {
    requests: [],
    subscriptions: [],
    collections: [],
    failCollections: false,
    failDownloads: false,
    failDeleteCollections: false,
    downloadGate: null,
    mutationGate: null,
    downloadsStarted: 0,
    onCollectionMutation: null,
    fetchImpl: (input, init = {}) => fakeFetch(state, input, init),
  };
  return state;
}

async function setup(t: TestContext, fake: FakeSubstore): Promise<Context> {
  const ctx = (await createB3bApp({
    substoreBaseUrl: 'http://stub.local',
    fetchImpl: fake.fetchImpl,
  })) as Context;
  t.after(() => closeB3b(ctx));
  return ctx;
}

async function waitFor(check: () => boolean, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('waitFor 超时');
}

function createAggregate(
  ctx: Context,
  body: Record<string, unknown>,
  options: RequestOptions = {},
) {
  return ctx.request('POST', '/api/v1/aggregates', { body, ...options });
}

function subscriptionsOf(ctx: Context, id: number) {
  const row = ctx.db.prepare('SELECT config FROM aggregates WHERE id = ?').get(id) as {
    config: string;
  };
  return (JSON.parse(row.config) as { subscriptions?: string[] }).subscriptions || [];
}

test('AC-04 并发预览按请求随机临时集合隔离并清理，失败/清理失败不掩盖且不写本地库', async (t) => {
  const fake = fakeSubstore();
  const ctx = await setup(t, fake);
  const aggregatesBefore = tableCount(ctx.db, 'aggregates');
  const hiddenBefore = tableCount(ctx.db, 'aggregates WHERE hidden = 1');
  const gate = deferred();
  fake.downloadGate = gate;
  const p1 = ctx.request('POST', '/api/v1/aggregates/preview', {
    body: { name: 'P1', kind: 'substore', config: { subscriptions: ['sub-a'] } },
  });
  const p2 = ctx.request('POST', '/api/v1/aggregates/preview', {
    body: { name: 'P2', kind: 'substore', config: { subscriptions: ['sub-b'] } },
  });
  await waitFor(() => fake.downloadsStarted >= 2);
  const tempNames = fake.requests
    .filter((item) => item.path === '/api/collections' && item.method === 'POST')
    .map((item) => String(item.body?.name || ''));
  assert.equal(tempNames.length, 2, '每次预览创建独立临时集合');
  assert.equal(new Set(tempNames).size, 2);
  for (const name of tempNames) {
    assert.match(name, /^__subdeck_preview_[0-9a-f]{32}$/);
    assert.notEqual(name, '__subdeck_preview');
  }
  assert.equal(fake.collections.length, 2);
  gate.release();
  fake.downloadGate = null;
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1.statusCode, 200, r1.payload);
  assert.equal(r2.statusCode, 200, r2.payload);
  const c1 = String(json(r1).data.content);
  const c2 = String(json(r2).data.content);
  assert.ok(c1.includes('node-sub-a'));
  assert.ok(!c1.includes('node-sub-b'));
  assert.ok(c2.includes('node-sub-b'));
  assert.ok(!c2.includes('node-sub-a'));
  assert.equal(fake.collections.length, 0, '预览结束无临时集合残留，且未创建真实聚合集合');
  const deletes = fake.requests.filter(
    (item) => item.method === 'DELETE' && item.path.startsWith('/api/collection/'),
  );
  assert.deepEqual(
    deletes.map((item) => item.path).sort(),
    tempNames.map((name) => `/api/collection/${name}`).sort(),
  );
  assert.equal(
    fake.collections.some((item) => item.name.startsWith('__subdeck_agg_')),
    false,
  );
  assert.equal(tableCount(ctx.db, 'aggregates'), aggregatesBefore);
  assert.equal(tableCount(ctx.db, 'aggregates WHERE hidden = 1'), hiddenBefore);
});

test('AC-04 预览失败/清理失败与既有聚合隔离，不掩盖结果且不写本地行', async (t) => {
  const fake = fakeSubstore();
  const ctx = await setup(t, fake);
  // 引擎失败：固定 502 安全文案，临时集合仍清理。
  fake.requests.length = 0;
  fake.failDownloads = true;
  const failed = await ctx.request('POST', '/api/v1/aggregates/preview', {
    body: { name: 'Fail', kind: 'substore', config: { subscriptions: ['sub-a'] } },
  });
  assert.equal(failed.statusCode, 502, failed.payload);
  assert.ok(!failed.payload.includes('upstream-secret-body'));
  assert.equal(
    fake.collections.some((item) => item.name.startsWith('__subdeck_preview_')),
    false,
  );
  fake.failDownloads = false;

  // 清理失败只记日志，不掩盖预览结果。
  fake.failDeleteCollections = true;
  const cleanupFailed = await ctx.request('POST', '/api/v1/aggregates/preview', {
    body: { name: 'CleanupFail', kind: 'substore', config: { subscriptions: ['sub-a'] } },
  });
  assert.equal(cleanupFailed.statusCode, 200, cleanupFailed.payload);
  assert.ok(String(json(cleanupFailed).data.content).includes('node-sub-a'));
  fake.failDeleteCollections = false;
  fake.collections = [];

  // 预览已保存聚合的变更不触碰真实集合/本地行。
  const created = await createAggregate(ctx, {
    name: 'Real Agg',
    slug: 'real-agg-preview',
    kind: 'substore',
    config: { subscriptions: ['sub-a'] },
  });
  assert.equal(created.statusCode, 201, created.payload);
  const id = json(created).data.aggregate.id;
  const realCollection = fake.collections.find((item) => item.name === `__subdeck_agg_${id}`);
  assert.ok(realCollection);
  const rowBefore = ctx.db.prepare('SELECT * FROM aggregates WHERE id = ?').get(id);
  fake.requests.length = 0;
  const pv = await ctx.request('POST', '/api/v1/aggregates/preview', {
    body: { name: 'Changed', kind: 'substore', config: { subscriptions: ['sub-b'] } },
  });
  assert.equal(pv.statusCode, 200, pv.payload);
  assert.ok(String(json(pv).data.content).includes('node-sub-b'));
  assert.deepEqual(realCollection.subscriptions, ['sub-a']);
  assert.ok(
    !fake.requests.some(
      (item) =>
        item.path === `/api/collection/__subdeck_agg_${id}` &&
        (item.method === 'PATCH' || item.method === 'DELETE'),
    ),
  );
  assert.deepEqual(ctx.db.prepare('SELECT * FROM aggregates WHERE id = ?').get(id), rowBefore);
});

async function createR20Aggregate(ctx: Context, fake: FakeSubstore): Promise<number> {
  const created = await createAggregate(ctx, {
    name: 'Agg R20',
    slug: 'agg-r20',
    kind: 'substore',
    config: { subscriptions: ['sub-a'] },
  });
  assert.equal(created.statusCode, 201, created.payload);
  assert.equal(fake.collections.length, 1);
  return json(created).data.aggregate.id as number;
}

async function runR20CasOrdering(
  ctx: Context,
  fake: FakeSubstore,
  id: number,
  auditsBefore: number,
  rowBefore: unknown,
): Promise<number> {
  fake.requests.length = 0;
  const stale = await ctx.request('PUT', `/api/v1/aggregates/${id}`, {
    ifMatch: '"rev-99"',
    body: { name: 'Stale', config: { subscriptions: ['sub-a', 'sub-b'] } },
  });
  assert.equal(stale.statusCode, 412, stale.payload);
  assert.equal(
    fake.requests.some((item) => item.method !== 'GET'),
    false,
    '412 不得写入引擎',
  );
  assert.deepEqual(ctx.db.prepare('SELECT * FROM aggregates WHERE id = ?').get(id), rowBefore);
  assert.equal(auditRows(ctx.db, 'aggregate.update').length, auditsBefore);

  const seenDuringSync: Array<{ revision: number; subscriptions: string[] }> = [];
  fake.onCollectionMutation = () => {
    const current = ctx.db
      .prepare('SELECT revision, config FROM aggregates WHERE id = ?')
      .get(id) as {
      revision: number;
      config: string;
    };
    seenDuringSync.push({
      revision: Number(current.revision),
      subscriptions:
        (JSON.parse(current.config) as { subscriptions?: string[] }).subscriptions || [],
    });
  };
  fake.requests.length = 0;
  const updated = await ctx.request('PUT', `/api/v1/aggregates/${id}`, {
    ifMatch: '"rev-1"',
    body: { name: 'Agg R20 Renamed', config: { subscriptions: ['sub-a', 'sub-b'] } },
  });
  assert.equal(updated.statusCode, 200, updated.payload);
  assert.deepEqual(json(updated).data.warnings, []);
  assert.equal(json(updated).data.aggregate.revision, 2);
  assert.equal(seenDuringSync.length, 1, '更新只同步一次集合');
  assert.equal(seenDuringSync[0].revision, 2);
  assert.deepEqual(seenDuringSync[0].subscriptions, ['sub-a', 'sub-b']);
  const collection = fake.collections.find((item) => item.name === `__subdeck_agg_${id}`);
  assert.ok(collection);
  assert.deepEqual(collection.subscriptions, ['sub-a', 'sub-b']);
  assert.equal(collection.displayName, 'Agg R20 Renamed');
  assert.deepEqual(subscriptionsOf(ctx, id), ['sub-a', 'sub-b']);
  fake.onCollectionMutation = null;
  return json(updated).data.aggregate.revision as number;
}

async function runR20Concurrent(
  ctx: Context,
  fake: FakeSubstore,
  id: number,
  rev2: number,
): Promise<{ revision: number; etag: string }> {
  fake.requests.length = 0;
  const [a, b] = await Promise.all([
    ctx.request('PUT', `/api/v1/aggregates/${id}`, {
      ifMatch: `"rev-${rev2}"`,
      body: { name: 'Winner A', config: { subscriptions: ['sub-a'] } },
    }),
    ctx.request('PUT', `/api/v1/aggregates/${id}`, {
      ifMatch: `"rev-${rev2}"`,
      body: { name: 'Winner B', config: { subscriptions: ['sub-b'] } },
    }),
  ]);
  assert.deepEqual(
    [a.statusCode, b.statusCode].sort((x, y) => x - y),
    [200, 412],
  );
  const winner = a.statusCode === 200 ? a : b;
  const winnerBody =
    a.statusCode === 200
      ? { name: 'Winner A', subscriptions: ['sub-a'] }
      : { name: 'Winner B', subscriptions: ['sub-b'] };
  assert.equal(json(winner).data.aggregate.name, winnerBody.name);
  assert.deepEqual(subscriptionsOf(ctx, id), winnerBody.subscriptions);
  const finalCollection = fake.collections.find((item) => item.name === `__subdeck_agg_${id}`);
  assert.ok(finalCollection);
  assert.deepEqual(finalCollection.subscriptions, winnerBody.subscriptions);
  assert.equal(
    fake.requests.filter((item) => item.method === 'PATCH' || item.method === 'POST').length,
    1,
    '并发更新仅成功者同步一次',
  );
  const revision = json(winner).data.aggregate.revision as number;
  return { revision, etag: `"rev-${revision}"` };
}

async function runR20SlowSync(
  ctx: Context,
  fake: FakeSubstore,
  id: number,
  currentEtag: string,
  nextRev: number,
) {
  const gate = deferred();
  fake.mutationGate = gate;
  let entered = 0;
  fake.onCollectionMutation = () => {
    entered += 1;
  };
  const slow = ctx.request('PUT', `/api/v1/aggregates/${id}`, {
    ifMatch: currentEtag,
    body: { name: 'First Slow', config: { subscriptions: ['sub-a', 'sub-b'] } },
  });
  await waitFor(() => entered === 1);
  const newer = ctx.request('PUT', `/api/v1/aggregates/${id}`, {
    ifMatch: `"rev-${nextRev}"`,
    body: { name: 'Second Fast', config: { subscriptions: ['sub-b'] } },
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  gate.release();
  fake.mutationGate = null;
  const [slowRes, newerRes] = await Promise.all([slow, newer]);
  assert.equal(slowRes.statusCode, 200, slowRes.payload);
  assert.equal(newerRes.statusCode, 200, newerRes.payload);
  fake.onCollectionMutation = null;
  const final2 = fake.collections.find((item) => item.name === `__subdeck_agg_${id}`);
  assert.ok(final2);
  assert.deepEqual(final2.subscriptions, ['sub-b']);
  assert.equal(final2.displayName, 'Second Fast');
  return newerRes;
}

async function runR20SyncFailureHeal(
  ctx: Context,
  fake: FakeSubstore,
  id: number,
  revNow: number,
): Promise<void> {
  fake.failCollections = true;
  const syncFail = await ctx.request('PUT', `/api/v1/aggregates/${id}`, {
    ifMatch: `"rev-${revNow}"`,
    body: { name: 'Sync Fail', config: { subscriptions: ['sub-a'] } },
  });
  assert.equal(syncFail.statusCode, 200, syncFail.payload);
  assert.ok(json(syncFail).data.warnings.includes('substore_sync_failed'));
  assert.deepEqual(subscriptionsOf(ctx, id), ['sub-a']);
  assert.equal(json(syncFail).data.aggregate.name, 'Sync Fail');
  assert.ok(json(syncFail).data.aggregate.revision > revNow);
  fake.failCollections = false;

  const publicRes = await ctx.request('GET', '/sub/agg-r20');
  assert.equal(publicRes.statusCode, 200, publicRes.payload);
  assert.ok(publicRes.payload.includes('node-sub-a'));
  const healed = fake.collections.find((item) => item.name === `__subdeck_agg_${id}`);
  assert.ok(healed);
  assert.deepEqual(healed.subscriptions, ['sub-a']);
}

async function runR20CreateRollback(ctx: Context, fake: FakeSubstore): Promise<void> {
  fake.failCollections = true;
  const aggregatesBefore = tableCount(ctx.db, 'aggregates');
  const failedCreate = await createAggregate(ctx, {
    name: 'Create Fail',
    slug: 'create-fail-r20',
    kind: 'substore',
    config: { subscriptions: ['sub-a'] },
  });
  assert.equal(failedCreate.statusCode, 502, failedCreate.payload);
  assert.equal(tableCount(ctx.db, 'aggregates'), aggregatesBefore);
  fake.failCollections = false;
}

test('AC-12 聚合更新先 CAS 后同步：412 零引擎写，CAS 后同步失败保留本地并告警自愈', async (t) => {
  const fake = fakeSubstore();
  const ctx = await setup(t, fake);
  const id = await createR20Aggregate(ctx, fake);
  const auditsBefore = auditRows(ctx.db, 'aggregate.update').length;
  const rowBefore = ctx.db.prepare('SELECT * FROM aggregates WHERE id = ?').get(id);
  const rev2 = await runR20CasOrdering(ctx, fake, id, auditsBefore, rowBefore);
  const { etag: currentEtag, revision } = await runR20Concurrent(ctx, fake, id, rev2);
  const newerRes = await runR20SlowSync(ctx, fake, id, currentEtag, revision + 1);
  const revNow = json(newerRes).data.aggregate.revision as number;
  await runR20SyncFailureHeal(ctx, fake, id, revNow);
  await runR20CreateRollback(ctx, fake);
});

async function assertSlugCreationRules(ctx: Context): Promise<void> {
  const createdExplicit = await createAggregate(ctx, {
    name: 'New Explicit',
    slug: 'explicit-agg-slug',
    kind: 'substore',
    config: { subscriptions: ['sub-a'] },
  });
  assert.equal(createdExplicit.statusCode, 201, createdExplicit.payload);
  assert.equal(json(createdExplicit).data.aggregate.slug, 'explicit-agg-slug');
  const conflict = await createAggregate(ctx, {
    name: 'Conflict',
    slug: 'explicit-agg-slug',
    kind: 'substore',
    config: { subscriptions: ['sub-a'] },
  });
  assert.equal(conflict.statusCode, 409, conflict.payload);
}

test('AC-11 聚合 slug 创建后固定：不同 slug 422 原子失败，相同/省略/创建正常', async (t) => {
  const fake = fakeSubstore();
  const ctx = await setup(t, fake);
  const ruleId = seedResource(ctx.db, {
    name: 'Slug Rule',
    slug: 'slug-rule',
    kind: 'rules',
    content: 'DOMAIN,slug.example.test,PROXY\n',
  });
  const created = await createAggregate(ctx, {
    name: 'Slug Agg',
    slug: 'fixed-agg-slug',
    kind: 'rules',
    config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
    ruleIds: [ruleId],
  });
  assert.equal(created.statusCode, 201, created.payload);
  const id = json(created).data.aggregate.id as number;
  const auditBefore = auditRows(ctx.db, 'aggregate.update').length;
  const rowBefore = ctx.db.prepare('SELECT * FROM aggregates WHERE id = ?').get(id);
  const changed = await ctx.request('PUT', `/api/v1/aggregates/${id}`, {
    ifMatch: '"rev-1"',
    body: {
      name: 'Changed',
      slug: 'other-agg-slug',
      config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
      ruleIds: [ruleId],
    },
  });
  assert.equal(changed.statusCode, 422, changed.payload);
  assert.equal(json(changed).error.code, 'validation_failed');
  assert.ok(
    json(changed).error.fieldErrors.some(
      (item: { path: string; message: string }) =>
        item.path === 'body.slug' && item.message.includes('不可修改'),
    ),
    changed.payload,
  );
  assert.deepEqual(ctx.db.prepare('SELECT * FROM aggregates WHERE id = ?').get(id), rowBefore);
  assert.equal(auditRows(ctx.db, 'aggregate.update').length, auditBefore);
  const publicOld = await ctx.request('GET', '/rules/proxy/fixed-agg-slug');
  assert.equal(publicOld.statusCode, 200, publicOld.payload);

  const omitted = await ctx.request('PUT', `/api/v1/aggregates/${id}`, {
    ifMatch: '"rev-1"',
    body: { name: 'Omitted Slug' },
  });
  assert.equal(omitted.statusCode, 200, omitted.payload);
  assert.equal(json(omitted).data.aggregate.slug, 'fixed-agg-slug');
  const same = await ctx.request('PUT', `/api/v1/aggregates/${id}`, {
    ifMatch: '"rev-2"',
    body: { name: 'Same Slug', slug: 'fixed-agg-slug' },
  });
  assert.equal(same.statusCode, 200, same.payload);

  await assertSlugCreationRules(ctx);
});

async function assertLegacyProfileInterval(ctx: Context): Promise<void> {
  const profileId = seedAggregate(ctx.db, {
    slug: 'legacy-profile-interval',
    name: 'Legacy Profile',
    kind: 'profile',
    access_token: 'profile-token-legacy',
    config: JSON.stringify({
      subscriptions: [{ name: 'P-A', interval: 120 }],
      rules: [],
      groups: [],
      settings: {},
      final: 'DIRECT',
    }),
  });
  const profile = await ctx.request('GET', `/api/v1/aggregates/${profileId}`);
  assert.equal(profile.statusCode, 200, profile.payload);
  assert.deepEqual(json(profile).data.config.subscriptions, [{ name: 'P-A', interval: 120 }]);
}

test('AC-09 旧对象成员 {name} 统一解析并保存为字符串数组；profile 旧条目保留 interval', async (t) => {
  const fake = fakeSubstore();
  const ctx = await setup(t, fake);
  const mixed = [
    { name: 'A' },
    { name: ' B ' },
    { name: '   ' },
    {},
    { name: 123 },
    ['arrid'],
    'A',
    { name: 'A' },
    { name: 'B' },
  ];
  const viaConfig = await createAggregate(ctx, {
    name: 'Legacy Config Members',
    slug: 'legacy-config-members',
    kind: 'substore',
    config: { subscriptions: mixed },
  });
  assert.equal(viaConfig.statusCode, 201, viaConfig.payload);
  assert.deepEqual(json(viaConfig).data.aggregate.subscriptions, ['A', 'B']);
  assert.deepEqual(json(viaConfig).data.aggregate.config.subscriptions, ['A', 'B']);
  assert.ok(!viaConfig.payload.includes('[object Object]'));

  const viaTop = await createAggregate(ctx, {
    name: 'Legacy Top Members',
    slug: 'legacy-top-members',
    kind: 'substore',
    subscriptions: mixed,
  });
  assert.equal(viaTop.statusCode, 201, viaTop.payload);
  assert.deepEqual(json(viaTop).data.aggregate.subscriptions, ['A', 'B']);
  assert.ok(!viaTop.payload.includes('[object Object]'));

  const legacyId = seedAggregate(ctx.db, {
    slug: 'legacy-db-members',
    name: 'Legacy DB Members',
    kind: 'substore',
    config: JSON.stringify({ subscriptions: [{ name: 'Legacy A' }, { name: ' Legacy B ' }] }),
  });
  const detail = await ctx.request('GET', `/api/v1/aggregates/${legacyId}`);
  assert.equal(detail.statusCode, 200, detail.payload);
  assert.deepEqual(json(detail).data.subscriptions, ['Legacy A', 'Legacy B']);
  assert.deepEqual(json(detail).data.config.subscriptions, ['Legacy A', 'Legacy B']);
  assert.ok(!detail.payload.includes('[object Object]'));
  const list = await ctx.request('GET', '/api/v1/aggregates');
  assert.ok(!list.payload.includes('[object Object]'));
  const updated = await ctx.request('PUT', `/api/v1/aggregates/${legacyId}`, {
    ifMatch: detail.headers.etag,
    body: { name: 'Legacy DB Renamed' },
  });
  assert.equal(updated.statusCode, 200, updated.payload);
  assert.deepEqual(json(updated).data.aggregate.config.subscriptions, ['Legacy A', 'Legacy B']);

  await assertLegacyProfileInterval(ctx);
});

async function createRulesPartialAggregate(ctx: Context) {
  const ruleId = seedResource(ctx.db, {
    name: 'Partial Rule',
    slug: 'partial-rule',
    kind: 'rules',
    content: 'DOMAIN,partial.example.test,PROXY\n',
  });
  const rules = await createAggregate(ctx, {
    name: 'Rules Partial',
    slug: 'rules-partial',
    kind: 'rules',
    config: { ruleType: 'proxy', behavior: 'domain', format: 'yaml' },
    ruleIds: [ruleId],
  });
  assert.equal(rules.statusCode, 201, rules.payload);
  return { rulesId: json(rules).data.aggregate.id as number, ruleId };
}

async function assertRulesPartialFlow(ctx: Context, rulesId: number, ruleId: number) {
  const omitted = await ctx.request('PUT', `/api/v1/aggregates/${rulesId}`, {
    ifMatch: '"rev-1"',
    body: { name: 'Rules Renamed' },
  });
  assert.equal(omitted.statusCode, 200, omitted.payload);
  assert.deepEqual(json(omitted).data.aggregate.config, {
    ruleType: 'proxy',
    behavior: 'domain',
    format: 'yaml',
  });
  assert.deepEqual(json(omitted).data.aggregate.ruleIds, [ruleId]);
  const behavior = await ctx.request('PUT', `/api/v1/aggregates/${rulesId}`, {
    ifMatch: '"rev-2"',
    body: { name: 'Rules Renamed', config: { behavior: 'classical' } },
  });
  assert.equal(behavior.statusCode, 200, behavior.payload);
  assert.deepEqual(json(behavior).data.aggregate.config, {
    ruleType: 'proxy',
    behavior: 'classical',
    format: 'yaml',
  });
  const format = await ctx.request('PUT', `/api/v1/aggregates/${rulesId}`, {
    ifMatch: '"rev-3"',
    body: { name: 'Rules Renamed', config: { format: 'yaml' } },
  });
  assert.equal(format.statusCode, 200, format.payload);
  const invalid = await ctx.request('PUT', `/api/v1/aggregates/${rulesId}`, {
    ifMatch: '"rev-4"',
    body: { name: 'Rules Renamed', config: { behavior: 'bogus' } },
  });
  assert.equal(invalid.statusCode, 200, invalid.payload);
  assert.equal(json(invalid).data.aggregate.config.behavior, 'classical');
  assert.equal(json(invalid).data.aggregate.config.format, 'yaml');
  assert.ok(json(invalid).data.warnings.some((item: string) => item.includes('behavior')));
}

async function assertRulesBadConfigs(ctx: Context, rulesId: number) {
  const before = ctx.db.prepare('SELECT * FROM aggregates WHERE id = ?').get(rulesId);
  for (const config of [null, [], 'bad', { unknownKey: 1 }]) {
    const res = await ctx.request('PUT', `/api/v1/aggregates/${rulesId}`, {
      ifMatch: '"rev-5"',
      body: { name: 'Rules Renamed', config },
    });
    assert.equal(res.statusCode, 422, `${JSON.stringify(config)}: ${res.payload}`);
    assert.equal(json(res).error.code, 'validation_failed');
    assert.ok(
      json(res).error.fieldErrors.some((item: { path: string }) => item.path.includes('config')),
      res.payload,
    );
    assert.deepEqual(ctx.db.prepare('SELECT * FROM aggregates WHERE id = ?').get(rulesId), before);
  }
}

test('AC-16 rules 局部 PUT 省略/部分 config 沿用 existing，显式非法失败', async (t) => {
  const fake = fakeSubstore();
  const ctx = await setup(t, fake);
  const { rulesId, ruleId } = await createRulesPartialAggregate(ctx);
  await assertRulesPartialFlow(ctx, rulesId, ruleId);
  await assertRulesBadConfigs(ctx, rulesId);
});

async function createTvboxPartialAggregate(ctx: Context) {
  const tvboxRes = seedResource(ctx.db, {
    name: 'Partial TVBox',
    slug: 'partial-tvbox',
    kind: 'tvbox_json',
    content: JSON.stringify({
      sites: [{ key: 's', name: 'S', api: 'https://tv.example.test/api' }],
    }),
  });
  const tvboxAgg = await createAggregate(ctx, {
    name: 'TVBox Partial',
    slug: 'tvbox-partial',
    kind: 'tvbox',
    config: {
      sources: [{ name: 'Remote', url: 'https://remote-tv.example.test/index.json' }],
      customResourceIds: [tvboxRes],
      custom: {
        sites: [{ key: 'inline', name: 'Inline', api: 'https://inline.example.test/api' }],
      },
      options: { cacheTtl: 600, dedupe: 'keep', tagNames: true },
    },
  });
  assert.equal(tvboxAgg.statusCode, 201, tvboxAgg.payload);
  return { tvboxId: json(tvboxAgg).data.aggregate.id as number, tvboxRes };
}

async function assertTvboxOmittedAndOptions(ctx: Context, tvboxId: number, tvboxRes: number) {
  const omitted = await ctx.request('PUT', `/api/v1/aggregates/${tvboxId}`, {
    ifMatch: '"rev-1"',
    body: { name: 'TVBox Renamed' },
  });
  assert.equal(omitted.statusCode, 200, omitted.payload);
  assert.deepEqual(json(omitted).data.aggregate.config.options, {
    cacheTtl: 600,
    dedupe: 'keep',
    tagNames: true,
  });
  assert.equal(json(omitted).data.aggregate.config.sources.length, 1);
  assert.deepEqual(json(omitted).data.aggregate.config.customResourceIds, [tvboxRes]);
  assert.ok(json(omitted).data.aggregate.config.custom.sites.length === 1);
  const options = await ctx.request('PUT', `/api/v1/aggregates/${tvboxId}`, {
    ifMatch: '"rev-2"',
    body: { name: 'TVBox Renamed', config: { options: { cacheTtl: 900 } } },
  });
  assert.equal(options.statusCode, 200, options.payload);
  assert.deepEqual(json(options).data.aggregate.config.options, {
    cacheTtl: 900,
    dedupe: 'keep',
    tagNames: true,
  });
  assert.equal(json(options).data.aggregate.config.sources.length, 1);
  const emptyOptions = await ctx.request('PUT', `/api/v1/aggregates/${tvboxId}`, {
    ifMatch: '"rev-3"',
    body: { name: 'TVBox Renamed', config: { options: {} } },
  });
  assert.equal(emptyOptions.statusCode, 200, emptyOptions.payload);
  assert.deepEqual(json(emptyOptions).data.aggregate.config.options, {
    cacheTtl: 900,
    dedupe: 'keep',
    tagNames: true,
  });
}

async function assertTvboxCustomAndEmpty(ctx: Context, tvboxId: number) {
  const customIds = await ctx.request('PUT', `/api/v1/aggregates/${tvboxId}`, {
    ifMatch: '"rev-4"',
    body: { name: 'TVBox Renamed', config: { customResourceIds: [] } },
  });
  assert.equal(customIds.statusCode, 200, customIds.payload);
  assert.deepEqual(json(customIds).data.aggregate.config.customResourceIds, []);
  assert.equal(json(customIds).data.aggregate.config.sources.length, 1);
  assert.ok(json(customIds).data.aggregate.config.custom);
  const empty = await ctx.request('PUT', `/api/v1/aggregates/${tvboxId}`, {
    ifMatch: '"rev-5"',
    body: {
      name: 'TVBox Renamed',
      config: { sources: [], customResourceIds: [], custom: null },
    },
  });
  assert.equal(empty.statusCode, 422, empty.payload);
}

test('AC-16 TVBox 局部 PUT 沿用 sources/customResourceIds/custom/options，空来源失败', async (t) => {
  const fake = fakeSubstore();
  const ctx = await setup(t, fake);
  const { tvboxId, tvboxRes } = await createTvboxPartialAggregate(ctx);
  await assertTvboxOmittedAndOptions(ctx, tvboxId, tvboxRes);
  await assertTvboxCustomAndEmpty(ctx, tvboxId);
});

async function createAiPartialAggregate(ctx: Context) {
  const aiResource = await ctx.request('POST', '/api/v1/resources', {
    body: {
      name: 'AI Partial Target',
      kind: 'ai_model',
      ai: {
        baseUrl: 'https://api.example.test/v1',
        auth: 'none',
        models: [{ model: 'm1', mappings: ['m1'], type: 'chat' }],
      },
    },
  });
  assert.equal(aiResource.statusCode, 201, aiResource.payload);
  const aiResourceId = json(aiResource).data.resource.id as number;
  const targets = [
    {
      resourceId: aiResourceId,
      model: 'm1',
      type: 'chat',
      mapping: 'm1',
      priority: 10,
      weight: 10,
    },
  ];
  const aiAgg = await createAggregate(ctx, {
    name: 'AI Partial',
    slug: 'ai-partial',
    kind: 'ai',
    config: {
      mode: 'primary_backup',
      targets,
      budget: { enabled: true, dailyTokens: 1000 },
    },
  });
  assert.equal(aiAgg.statusCode, 201, aiAgg.payload);
  return { aiId: json(aiAgg).data.aggregate.id as number, targets };
}

async function assertAiPartialFlow(
  ctx: Context,
  aiId: number,
  targets: Array<Record<string, unknown>>,
): Promise<number> {
  const omitted = await ctx.request('PUT', `/api/v1/aggregates/${aiId}`, {
    ifMatch: '"rev-1"',
    body: { name: 'AI Renamed' },
  });
  assert.equal(omitted.statusCode, 200, omitted.payload);
  assert.equal(json(omitted).data.aggregate.config.mode, 'primary_backup');
  assert.deepEqual(json(omitted).data.aggregate.config.targets, targets);
  assert.equal(json(omitted).data.aggregate.config.budget.dailyTokens, 1000);
  const mode = await ctx.request('PUT', `/api/v1/aggregates/${aiId}`, {
    ifMatch: '"rev-2"',
    body: { name: 'AI Renamed', config: { mode: 'regular' } },
  });
  assert.equal(mode.statusCode, 200, mode.payload);
  assert.equal(json(mode).data.aggregate.config.mode, 'regular');
  assert.deepEqual(json(mode).data.aggregate.config.targets, targets);
  assert.equal(json(mode).data.aggregate.config.budget.dailyTokens, 1000);
  const aiTargets = await ctx.request('PUT', `/api/v1/aggregates/${aiId}`, {
    ifMatch: '"rev-3"',
    body: { name: 'AI Renamed', config: { targets } },
  });
  assert.equal(aiTargets.statusCode, 200, aiTargets.payload);
  let revision = 4;
  for (const budget of [null, {}, '']) {
    const clear = await ctx.request('PUT', `/api/v1/aggregates/${aiId}`, {
      ifMatch: `"rev-${revision}"`,
      body: { name: 'AI Renamed', config: { budget } },
    });
    assert.equal(clear.statusCode, 200, `${JSON.stringify(budget)}: ${clear.payload}`);
    assert.equal(Object.hasOwn(json(clear).data.aggregate.config, 'budget'), false);
    revision += 1;
  }
  return revision;
}

async function assertAiInvalidConfigs(ctx: Context, aiId: number, revision: number) {
  const emptyTargets = await ctx.request('PUT', `/api/v1/aggregates/${aiId}`, {
    ifMatch: `"rev-${revision}"`,
    body: { name: 'AI Renamed', config: { targets: [] } },
  });
  assert.equal(emptyTargets.statusCode, 422, emptyTargets.payload);
  const badMode = await ctx.request('PUT', `/api/v1/aggregates/${aiId}`, {
    ifMatch: `"rev-${revision}"`,
    body: { name: 'AI Renamed', config: { mode: 'bogus' } },
  });
  assert.equal(badMode.statusCode, 422, badMode.payload);
  const badBudget = await ctx.request('PUT', `/api/v1/aggregates/${aiId}`, {
    ifMatch: `"rev-${revision}"`,
    body: { name: 'AI Renamed', config: { budget: 'bad' } },
  });
  assert.equal(badBudget.statusCode, 422, badBudget.payload);
}

test('AC-16 AI 局部 PUT 沿用 mode/targets/budget，budget 显式清空与非法值校验', async (t) => {
  const fake = fakeSubstore();
  const ctx = await setup(t, fake);
  const { aiId, targets } = await createAiPartialAggregate(ctx);
  const revision = await assertAiPartialFlow(ctx, aiId, targets);
  await assertAiInvalidConfigs(ctx, aiId, revision);
});

interface R20RaceControl {
  ctx: Context | null;
  aggregateId: number;
  updateResponse: HttpResult | null;
  marker: number;
  armed: boolean;
  downloadAttempts: number;
}

function createR20RaceFetch(fake: FakeSubstore, control: R20RaceControl) {
  const baseFetch = fake.fetchImpl;
  return async (input: unknown, init: Record<string, unknown> = {}) => {
    const url = new URL(String(input));
    const method = String(init.method || 'GET').toUpperCase();
    if (control.armed && url.pathname.startsWith('/download/collection/') && method === 'GET') {
      control.downloadAttempts += 1;
      if (control.downloadAttempts === 1) {
        const ctx = control.ctx;
        if (!ctx) throw new Error('ctx 尚未初始化');
        const path = `/api/v1/aggregates/${control.aggregateId}`;
        control.updateResponse = await ctx.request('PUT', path, {
          ifMatch: '"rev-1"',
          body: { name: 'Agg Race', config: { subscriptions: ['sub-b'] } },
        });
        control.marker = fake.requests.length;
        return response(500, 'strict-failed');
      }
    }
    return baseFetch(input, init);
  };
}

async function assertR20RaceResult(
  ctx: Context,
  fake: FakeSubstore,
  aggregateId: number,
  control: R20RaceControl,
  oldRes: HttpResult,
): Promise<void> {
  const updated = control.updateResponse;
  assert.ok(updated, '旧公开快照请求期间应完成新保存');
  assert.equal(updated.statusCode, 200, updated.payload);
  assert.equal(oldRes.statusCode, 200, oldRes.payload);
  assert.ok(oldRes.payload.includes('node-sub-b'), oldRes.payload);
  assert.ok(!oldRes.payload.includes('node-sub-a'), oldRes.payload);
  const collection = fake.collections.find((item) => item.name === `__subdeck_agg_${aggregateId}`);
  assert.ok(collection);
  assert.deepEqual(collection.subscriptions, ['sub-b']);
  const afterUpdate = fake.requests.slice(control.marker);
  const mutated = afterUpdate.some(
    (item) =>
      item.path === '/api/collections' ||
      item.path.startsWith('/api/collection/') ||
      item.method === 'PATCH' ||
      item.method === 'POST',
  );
  assert.equal(
    mutated,
    false,
    `旧公开快照部分重试不得再同步/覆盖集合：${JSON.stringify(afterUpdate)}`,
  );
  assert.equal(JSON.stringify(afterUpdate).includes('sub-a'), false, '旧快照成员不得写回引擎请求');
}

test('AC-12/R20 并发：旧公开快照部分重试不得覆盖新保存集合并写回旧 synced 签名', async (t) => {
  const fake = fakeSubstore();
  const control: R20RaceControl = {
    ctx: null,
    aggregateId: 0,
    updateResponse: null,
    marker: 0,
    armed: false,
    downloadAttempts: 0,
  };
  fake.fetchImpl = createR20RaceFetch(fake, control);
  const ctx = await setup(t, fake);
  control.ctx = ctx;
  const created = await createAggregate(ctx, {
    name: 'Agg Race',
    slug: 'agg-race-r20',
    kind: 'substore',
    config: { subscriptions: ['sub-a'] },
  });
  assert.equal(created.statusCode, 201, created.payload);
  control.aggregateId = json(created).data.aggregate.id as number;
  control.armed = true;
  const oldRes = await ctx.request('GET', '/sub/agg-race-r20');
  await assertR20RaceResult(ctx, fake, control.aggregateId, control, oldRes);
});

async function assertR29TvboxCases(ctx: Context): Promise<void> {
  const { tvboxId } = await createTvboxPartialAggregate(ctx);
  const before = ctx.db.prepare('SELECT * FROM aggregates WHERE id = ?').get(tvboxId);
  const cases: Array<[string, Record<string, unknown>, string]> = [
    ['options string', { options: 'bad' }, 'body.config.options'],
    ['options null', { options: null }, 'body.config.options'],
    [
      'options unknown',
      { options: { cacheTtl: 300, unknownOpt: 1 } },
      'body.config.options.unknownOpt',
    ],
    [
      'custom unknown',
      { custom: { sites: [], unknownCustom: 1 } },
      'body.config.custom.unknownCustom',
    ],
  ];
  for (const [label, config, pathPart] of cases) {
    const res = await ctx.request('PUT', `/api/v1/aggregates/${tvboxId}`, {
      ifMatch: '"rev-1"',
      body: { name: 'TVBox Partial', config },
    });
    assert.equal(res.statusCode, 422, `${label}: ${res.payload}`);
    const paths = json(res).error.fieldErrors.map((item: { path?: unknown }) =>
      String(item.path || ''),
    ) as string[];
    assert.ok(
      paths.some((path) => path === pathPart || path.startsWith(`${pathPart}.`)),
      `${label}: ${paths.join(',')}`,
    );
    assert.deepEqual(ctx.db.prepare('SELECT * FROM aggregates WHERE id = ?').get(tvboxId), before);
  }
  const kept = await ctx.request('PUT', `/api/v1/aggregates/${tvboxId}`, {
    ifMatch: '"rev-1"',
    body: { name: 'TVBox Partial' },
  });
  assert.equal(kept.statusCode, 200, kept.payload);
  assert.deepEqual(json(kept).data.aggregate.config.options, {
    cacheTtl: 600,
    dedupe: 'keep',
    tagNames: true,
  });
  assert.equal(json(kept).data.aggregate.config.custom.sites.length, 1);
}

async function assertR29AiCases(ctx: Context): Promise<void> {
  const { aiId, targets } = await createAiPartialAggregate(ctx);
  const before = ctx.db.prepare('SELECT * FROM aggregates WHERE id = ?').get(aiId);
  const cases: Array<[string, Record<string, unknown>, string]> = [
    ['targets string', { targets: 'bad' }, 'body.config.targets'],
    ['targets object', { targets: {} }, 'body.config.targets'],
    [
      'target unknown',
      { targets: [{ ...targets[0], extraKey: 1 }] },
      'body.config.targets.0.extraKey',
    ],
  ];
  for (const [label, config, pathPart] of cases) {
    const res = await ctx.request('PUT', `/api/v1/aggregates/${aiId}`, {
      ifMatch: '"rev-1"',
      body: { name: 'AI Partial', config },
    });
    assert.equal(res.statusCode, 422, `${label}: ${res.payload}`);
    const paths = json(res).error.fieldErrors.map((item: { path?: unknown }) =>
      String(item.path || ''),
    ) as string[];
    assert.ok(
      paths.some((path) => path === pathPart || path.startsWith(`${pathPart}.`)),
      `${label}: ${paths.join(',')}`,
    );
    assert.deepEqual(ctx.db.prepare('SELECT * FROM aggregates WHERE id = ?').get(aiId), before);
  }
  const kept = await ctx.request('PUT', `/api/v1/aggregates/${aiId}`, {
    ifMatch: '"rev-1"',
    body: { name: 'AI Partial' },
  });
  assert.equal(kept.statusCode, 200, kept.payload);
  assert.deepEqual(json(kept).data.aggregate.config.targets, targets);
  assert.equal(json(kept).data.aggregate.config.budget.dailyTokens, 1000);
}

test('AC-16/R29 非法 options/custom 未知键与 AI targets 非数组/未知键 422 且不写库', async (t) => {
  const fake = fakeSubstore();
  const ctx = await setup(t, fake);
  await assertR29TvboxCases(ctx);
  await assertR29AiCases(ctx);
});
