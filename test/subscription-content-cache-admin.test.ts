// 内容快照管理端：详情元数据白名单、列表省略、清除接口矩阵与审计（AC-10/AC-11）。
import assert from 'node:assert/strict';
import test from 'node:test';
import { startSyntheticInstance } from './helpers/p2cd-instance.ts';
import { startSubstoreStub } from './helpers/substore-stub-engine.ts';
import {
  ageCache,
  createAggregateViaApi,
  deleteAggregateQuietly,
  findAuditLog,
  insertLegacyAggregateRow,
  listCacheRows,
  readCacheRow,
} from './helpers/subscription-content-cache.ts';

const SOURCE = 'scf-sub-a';
const C0 = 'proxies:\n- name: scf-c0\n  type: ss\n';
const SHADOW = 'c2Mtc2hhZG93Cg==';

type RequestOptions = {
  method?: string;
  body?: unknown;
  rawBody?: unknown;
  headers?: Record<string, string>;
  auth?: boolean;
};

type CacheEntry = {
  formatId: string;
  bytes: number;
  lastError: string;
  lastFailedAt: string | null;
  cachedAt: string;
};

type AggregateRef = { id: number };

type HttpBody = {
  data: AggregateRef[] & { contentCache?: CacheEntry[] };
  error?: { message: string };
};

type HttpResult = {
  status: number;
  headers: Record<string, string>;
  buffer: Buffer;
  text: string;
  body: HttpBody;
};

type Instance = Omit<Awaited<ReturnType<typeof startSyntheticInstance>>, 'request'> & {
  request: (pathname: string, options?: RequestOptions) => Promise<HttpResult>;
};

type StubState = {
  subscriptions: Array<Record<string, unknown>>;
  collections: Array<Record<string, unknown>>;
  requests: Array<{ method: string; pathname: string; search: string; body: unknown }>;
  behavior: unknown;
  downloadBody?: string;
  downloadBodies?: Record<string, string>;
};

type Stub = Omit<Awaited<ReturnType<typeof startSubstoreStub>>, 'state'> & { state: StubState };

let stub: Stub | null = null;
let instance: Instance | null = null;
let sequence = 0;

function nextSlug(label: string) {
  sequence += 1;
  return `scf-admin-${label}-${sequence}`;
}

async function publicGet(pathname: string) {
  return instance.request(pathname, { auth: false });
}

async function createAggregate(slug: string) {
  return createAggregateViaApi(instance, {
    slug,
    name: slug,
    kind: 'substore',
    subscriptions: [SOURCE],
  });
}

test.before(async () => {
  stub = await startSubstoreStub({
    subscriptions: [{ name: SOURCE, source: 'remote', url: 'https://upstream.example/scf' }],
  });
  instance = await startSyntheticInstance({
    preload: false,
    env: { SUBSTORE_API_URL: stub.origin },
  });
  await instance.login();
});

test.after(async () => {
  if (instance) await instance.dispose();
  if (stub) await stub.close();
});

test.afterEach(() => {
  stub.setBehavior(null);
  stub.resetRequests();
});

async function seedDetailSnapshots(slug: string) {
  stub.state.downloadBodies = { ClashMeta: C0, V2Ray: SHADOW };
  await publicGet(`/sub/${slug}`);
  await publicGet(`/sub/${slug}?target=shadowrocket`);
  stub.setBehavior({ kind: 'http-error', status: 404 });
  const aggregate = instance.query.get('SELECT id FROM aggregates WHERE slug = ?', [slug]);
  if (aggregate) ageCache(instance, aggregate.id, 'mihomo');
  await publicGet(`/sub/${slug}`);
}

function assertDetailEntries(detail: HttpResult) {
  assert.equal(detail.status, 200, detail.text);
  const entries = detail.body.data.contentCache;
  assert.equal(entries.length, 2);
  for (const entry of entries) {
    assert.deepEqual(Object.keys(entry).sort(), [
      'bytes',
      'cachedAt',
      'formatId',
      'lastError',
      'lastFailedAt',
    ]);
  }
  const mihomo = entries.find((entry) => entry.formatId === 'mihomo');
  assert.equal(mihomo.bytes, Buffer.byteLength(C0, 'utf8'));
  assert.equal(mihomo.lastError, '订阅引擎返回 404');
  assert.ok(Date.parse(mihomo.lastFailedAt) > 0);
  assert.ok(Date.parse(mihomo.cachedAt) > 0);
  const shadow = entries.find((entry) => entry.formatId === 'shadowrocket');
  assert.equal(shadow.bytes, Buffer.byteLength(SHADOW, 'utf8'));
  assert.equal(shadow.lastError, '');
  assert.equal(shadow.lastFailedAt, null);
  const serialized = JSON.stringify(detail.body);
  assert.ok(!serialized.includes('"content"'));
  assert.ok(!serialized.includes('"signature"'));
  assert.ok(!serialized.includes(C0));
}

async function assertOtherDetailsUnchanged(
  aggA: AggregateRef,
  aggB: AggregateRef,
  tvboxId: number,
) {
  const empty = await instance.request(`/api/v1/aggregates/${aggB.id}`);
  assert.deepEqual(empty.body.data.contentCache, []);
  const list = await instance.request('/api/v1/aggregates');
  assert.equal(list.status, 200);
  const listed = list.body.data.find((item) => item.id === aggA.id);
  assert.equal('contentCache' in listed, false, '列表省略 contentCache');
  const tvbox = await instance.request(`/api/v1/aggregates/${tvboxId}`);
  assert.equal(tvbox.status, 200);
  assert.equal('contentCache' in tvbox.body.data, false, 'TVBox 不加 contentCache');
  assert.ok('cache' in tvbox.body.data, 'TVBox 既有 cache 字段不变');
}

test('AC-10：订阅详情返回 contentCache（白名单/UTF-8 字节），无快照为空，列表与 TVBox 不变', async () => {
  const slugA = nextSlug('detail-a');
  const slugB = nextSlug('detail-b');
  const aggA = await createAggregate(slugA);
  const aggB = await createAggregate(slugB);
  const tvboxId = insertLegacyAggregateRow(instance, {
    slug: nextSlug('tvbox'),
    name: 'scf-admin-tvbox',
    kind: 'tvbox',
    config: {},
  });
  try {
    await seedDetailSnapshots(slugA);
    assertDetailEntries(await instance.request(`/api/v1/aggregates/${aggA.id}`));
    await assertOtherDetailsUnchanged(aggA, aggB, tvboxId);
  } finally {
    deleteAggregateQuietly(instance, aggA.id);
    deleteAggregateQuietly(instance, aggB.id);
    deleteAggregateQuietly(instance, tvboxId);
    delete stub.state.downloadBodies;
  }
});

async function assertClearRequestGuards(path: string, aggregateId: number, rulesId: number) {
  const unauth = await instance.request(path, { method: 'DELETE', auth: false });
  assert.equal(unauth.status, 401, unauth.text);
  assert.equal(listCacheRows(instance, aggregateId).length, 2);
  const wrongKind = await instance.request(`/api/v1/aggregates/${rulesId}/content-cache`, {
    method: 'DELETE',
  });
  assert.equal(wrongKind.status, 409, wrongKind.text);
  assert.equal(wrongKind.body.error.message, '只有订阅聚合支持内容快照');
  const missing = await instance.request('/api/v1/aggregates/999999/content-cache', {
    method: 'DELETE',
  });
  assert.equal(missing.status, 404, missing.text);
}

async function assertClearAudit(slug: string, aggregateId: number, expectedCleared: number) {
  const audit = await findAuditLog(instance, slug);
  assert.ok(audit, '存在清除审计');
  assert.equal(audit.action, 'aggregate.content_cache_clear');
  assert.equal(audit.targetType, 'aggregate');
  assert.equal(audit.targetId, aggregateId);
  assert.deepEqual(Object.keys(audit.detail).sort(), ['cleared']);
  assert.equal(audit.detail.cleared, expectedCleared);
  assert.ok(!JSON.stringify(audit.detail).includes('signature'));
  assert.ok(!JSON.stringify(audit.detail).includes('last_error'));
}

test('AC-11：清除接口鉴权/类型/不存在/幂等，审计只含 cleared；清除后无回退', async () => {
  const slug = nextSlug('clear');
  const aggregate = await createAggregate(slug);
  const rulesId = insertLegacyAggregateRow(instance, {
    slug: nextSlug('rules'),
    name: 'scf-admin-rules',
    kind: 'rules',
    config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
  });
  try {
    stub.state.downloadBody = C0;
    await publicGet(`/sub/${slug}`);
    await publicGet(`/sub/${slug}?target=shadowrocket`);
    assert.equal(listCacheRows(instance, aggregate.id).length, 2);
    const path = `/api/v1/aggregates/${aggregate.id}/content-cache`;
    await assertClearRequestGuards(path, aggregate.id, rulesId);

    const removed = await instance.request(path, { method: 'DELETE' });
    assert.equal(removed.status, 204, removed.text);
    assert.equal(removed.text, '');
    assert.equal(listCacheRows(instance, aggregate.id).length, 0);
    await assertClearAudit(slug, aggregate.id, 2);

    const repeat = await instance.request(path, { method: 'DELETE' });
    assert.equal(repeat.status, 204);
    await assertClearAudit(slug, aggregate.id, 0);

    stub.setBehavior({ kind: 'http-error', status: 404 });
    const noFallback = await publicGet(`/sub/${slug}`);
    assert.equal(noFallback.status, 502, '清除后源故障无回退');
    assert.equal(noFallback.headers['x-subdeck-cache'], undefined);
    stub.setBehavior(null);
    const rewritten = await publicGet(`/sub/${slug}`);
    assert.equal(rewritten.status, 200);
    assert.equal(rewritten.headers['x-subdeck-cache'], 'fresh');
    assert.equal(readCacheRow(instance, aggregate.id, 'mihomo').content, C0);
  } finally {
    deleteAggregateQuietly(instance, aggregate.id);
    deleteAggregateQuietly(instance, rulesId);
    delete stub.state.downloadBody;
  }
});
