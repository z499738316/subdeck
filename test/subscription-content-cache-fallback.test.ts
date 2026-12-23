// 代理订阅内容快照 HTTP 矩阵：fresh/stale、Age、304/HEAD、错误不回退、隐私与访问日志。
// 真实 server.js + 本机桩引擎 + 临时 DATA_DIR；数据前缀 scf-，用后清理。
import assert from 'node:assert/strict';
import test from 'node:test';
import { startSyntheticInstance } from './helpers/p2cd-instance.ts';
import { startSubstoreStub } from './helpers/substore-stub-engine.ts';
import {
  ageCache,
  cacheHeaderValues,
  createAggregateViaApi,
  deleteAggregateQuietly,
  findAccessLog,
  insertLegacyAggregateRow,
  readCacheRow,
  setAggregateExpired,
  setSubscriptionEnabled,
  updateCacheFields,
  waitFor,
} from './helpers/subscription-content-cache.ts';
import type { AccessLogRow } from './helpers/subscription-content-cache.ts';

const SOURCE = 'scf-sub-a';
const C0 = 'proxies:\n- name: scf-c0\n  type: ss\n';
const C1 = 'proxies:\n- name: scf-c1\n  type: ss\n';
const C2 = 'proxies:\n- name: scf-c2\n  type: ss\n';

type RequestOptions = {
  method?: string;
  body?: unknown;
  rawBody?: string | Buffer;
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

type HttpResult = {
  status: number;
  headers: Record<string, string>;
  buffer: Buffer;
  text: string;
  body: { data: { contentCache?: CacheEntry[] } };
};

type Instance = Omit<Awaited<ReturnType<typeof startSyntheticInstance>>, 'request'> & {
  request: (pathname: string, options?: RequestOptions) => Promise<HttpResult>;
};

type StubState = {
  subscriptions: Array<Record<string, unknown>>;
  collections: Array<Record<string, unknown>>;
  requests: Array<{
    method: string | undefined;
    pathname: string;
    search: string;
    body: Record<string, unknown> | null;
  }>;
  behavior: { kind?: string; status?: number; body?: string; message?: string } | null;
  downloadBody?: string;
  downloadBodies?: Record<string, string>;
};

type Stub = Omit<Awaited<ReturnType<typeof startSubstoreStub>>, 'state'> & { state: StubState };

type AggregateRef = { id: number };

type FailureCase = [
  string,
  { kind: string; status?: number; body?: string; message?: string },
  string,
];

type PrecheckCases = {
  tokenSlug: string;
  disabledSlug: string;
  expiredSlug: string;
  noMembersSlug: string;
  kindSlug: string;
  noMembersId?: number;
  kindId?: number;
  tokenAggregate?: AggregateRef;
  disabledAggregate?: AggregateRef;
  expiredAggregate?: AggregateRef;
};

let stub: Stub | null = null;
let instance: Instance | null = null;
let sequence = 0;

// 批次 10j：模块级夹具在 before/after 装配；访问器给出非空视图（未启动即失败）。
function getStub(): Stub {
  assert.ok(stub, 'stub 未启动');
  return stub;
}

function getInstance(): Instance {
  assert.ok(instance, 'instance 未启动');
  return instance;
}

// 批次 10j：快照行在用例内必存在；缺失即失败（与直接解引用等价的显式守卫）。
function requireCacheRow(aggregateId: number, formatId: string) {
  const row = readCacheRow(getInstance(), aggregateId, formatId);
  assert.ok(row, `缺少快照行 ${aggregateId}/${formatId}`);
  return row;
}

function nextSlug(label: string) {
  sequence += 1;
  return `scf-${label}-${sequence}`;
}

// 批次 10j：详情 contentCache 白名单断言（行为不变，控制用例体长度）。
async function assertDetailContentCache(aggregateId: number, expectedBytes: number) {
  const detail = await getInstance().request(`/api/v1/aggregates/${aggregateId}`);
  assert.equal(detail.status, 200, detail.text);
  const entries = detail.body.data.contentCache;
  assert.ok(entries, '详情缺少 contentCache');
  assert.equal(Array.isArray(entries), true);
  assert.deepEqual(Object.keys(entries[0]).sort(), [
    'bytes',
    'cachedAt',
    'formatId',
    'lastError',
    'lastFailedAt',
  ]);
  assert.equal(entries[0].bytes, expectedBytes);
  assert.ok(!JSON.stringify(detail.body).includes('"content"'));
  assert.ok(!JSON.stringify(detail.body).includes('"signature"'));
}

// 批次 10j：聚合详情序列化后不得包含正文/签名/凭据（行为不变，控制用例体长度）。
async function assertDetailRedacted(aggregateId: number, secretBody: string) {
  const detail = await getInstance().request(`/api/v1/aggregates/${aggregateId}`);
  const serialized = JSON.stringify(detail.body);
  assert.ok(!serialized.includes(secretBody));
  assert.ok(!serialized.includes('scf-node-uuid'));
  assert.ok(!serialized.includes('scf-secret-token'));
  assert.ok(!serialized.includes('signature'));
}

// 批次 10j：访问日志 cache 标记断言（行为不变，控制用例体长度）。
// 访问日志走进程内有界队列（约 1 秒批量落库）：同型 fresh 行会先落库，
// findAccessLog 轮询可能先匹配到它，这里等待带 detail.cache='stale' 的行出现再断言。
async function assertLogCache(slug: string, status: number, method = 'GET') {
  const path = `/api/v1/logs/access?range=90d&pageSize=100&kind=subscription&q=${encodeURIComponent(slug)}`;
  const log = await waitFor(async (): Promise<AccessLogRow | null> => {
    const result = await getInstance().request(path);
    if (result.status !== 200) return null;
    const items = (result.body as { data?: AccessLogRow[] })?.data || [];
    return (
      items.find(
        (item) =>
          item.slug === slug &&
          (!status || item.status === status) &&
          (!method || item.method === method) &&
          item.detail?.cache === 'stale',
      ) || null
    );
  });
  assert.ok(log, `${status} 访问日志存在`);
  assert.equal(log.detail.cache, 'stale');
  return log;
}

async function publicGet(pathname: string, options: RequestOptions = {}) {
  return getInstance().request(pathname, { auth: false, ...options });
}

async function createAggregate(slug: string, extra: Record<string, unknown> = {}) {
  return createAggregateViaApi(getInstance(), {
    slug,
    name: slug,
    kind: 'substore',
    subscriptions: [SOURCE],
    ...extra,
  });
}

function expectNoCacheHeaders(res: HttpResult, label: string) {
  assert.equal(res.headers['x-subdeck-cache'], undefined, `${label} 不应有 X-SubDeck-Cache`);
  assert.equal(res.headers['x-subdeck-cache-age'], undefined, `${label} 不应有 Age`);
}

function assertFresh(res: HttpResult, content: string, label: string) {
  assert.equal(res.status, 200, `${label}: ${res.text}`);
  assert.equal(res.text, content, `${label} 正文`);
  assert.deepEqual(cacheHeaderValues(res), { cache: 'fresh', age: undefined }, `${label} 缓存头`);
  assert.equal(res.headers['x-subdeck-format'], 'mihomo', `${label} format`);
  assert.equal(res.headers['x-subdeck-mode'], 'passthrough', `${label} mode`);
}

function assertStale(res: HttpResult, content: string, label: string, { minAge = 0 } = {}) {
  assert.equal(res.status, 200, `${label}: ${res.text}`);
  assert.equal(res.text, content, `${label} 正文应逐字节等于快照`);
  const headers = cacheHeaderValues(res);
  assert.equal(headers.cache, 'stale', `${label} cache`);
  assert.match(String(headers.age), /^\d+$/, `${label} Age 必须为整数秒`);
  assert.ok(Number(headers.age) >= minAge, `${label} Age=${headers.age}`);
  assert.equal(res.headers['x-subdeck-format'], 'mihomo', `${label} format`);
  assert.equal(res.headers['x-subdeck-mode'], 'passthrough', `${label} mode`);
  return Number(headers.age);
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
  getStub().setBehavior(null);
  getStub().resetRequests();
});

test('AC-01：成功返回 fresh、逐字节正文、覆盖写入且详情不含正文/签名', async () => {
  const slug = nextSlug('fresh');
  const aggregate = await createAggregate(slug);
  try {
    getStub().state.downloadBody = C1;
    const first = await publicGet(`/sub/${slug}`);
    assertFresh(first, C1, '首次生成');
    assert.equal(first.headers['access-control-allow-origin'], '*');
    assert.match(String(first.headers.etag), /^"[0-9a-f]{40}"$/);
    assert.equal(Number(first.headers['content-length']), Buffer.byteLength(C1));

    const row = readCacheRow(getInstance(), aggregate.id, 'mihomo');
    assert.ok(row, '成功写入快照行');
    assert.equal(row.content, C1);
    assert.match(row.signature as string, /^[0-9a-f]{40}$/);
    assert.equal(row.last_error, null);
    assert.equal(row.last_failed_at, null);

    const notModified = await publicGet(`/sub/${slug}`, {
      headers: { 'if-none-match': first.headers.etag },
    });
    assert.equal(notModified.status, 304);
    assert.equal(notModified.text, '');
    assert.equal(notModified.headers['x-subdeck-cache'], 'fresh');

    const head = await publicGet(`/sub/${slug}`, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.buffer.length, 0);
    assert.equal(head.headers['x-subdeck-cache'], 'fresh');

    getStub().state.downloadBody = C2;
    ageCache(getInstance(), aggregate.id, 'mihomo');
    const second = await publicGet(`/sub/${slug}`);
    assertFresh(second, C2, '二次生成覆盖');
    const updated = requireCacheRow(aggregate.id, 'mihomo');
    assert.equal(updated.content, C2);
    assert.ok(
      Date.parse(updated.cached_at as string) > Date.parse(row.cached_at as string),
      'cached_at 更新',
    );

    await assertDetailContentCache(aggregate.id, Buffer.byteLength(C2, 'utf8'));
  } finally {
    deleteAggregateQuietly(getInstance(), aggregate.id);
    delete getStub().state.downloadBody;
  }
});

test('AC-02：上游 404/500/空正文/HTML/JSON 错误信封均回退 stale，无快照仍 502', async () => {
  const slug = nextSlug('fallback');
  const aggregate = await createAggregate(slug);
  const noSnapshotSlug = nextSlug('nosnap');
  const noSnapshot = await createAggregate(noSnapshotSlug);
  try {
    getStub().state.downloadBody = C0;
    assertFresh(await publicGet(`/sub/${slug}`), C0, '准备快照');
    const snapshot = requireCacheRow(aggregate.id, 'mihomo');

    const failures: FailureCase[] = [
      ['上游 404', { kind: 'http-error', status: 404 }, '订阅引擎返回 404'],
      ['上游 500', { kind: 'http-error', status: 500 }, '订阅引擎返回异常'],
      ['空正文', { kind: 'raw', body: '' }, '订阅引擎返回异常'],
      ['HTML 错误页', { kind: 'raw', body: '<!doctype html><html>err</html>' }, '订阅引擎返回异常'],
      ['JSON 错误信封', { kind: 'envelope-error', message: 'boom' }, '订阅引擎返回异常'],
    ];
    for (const [label, behavior, expectedError] of failures) {
      updateCacheFields(getInstance(), aggregate.id, 'mihomo', {
        last_failed_at: null,
        last_error: null,
      });
      getStub().setBehavior(behavior);
      const agedAt = ageCache(getInstance(), aggregate.id, 'mihomo');
      const res = await publicGet(`/sub/${slug}`);
      assertStale(res, C0, label);
      const row = requireCacheRow(aggregate.id, 'mihomo');
      assert.equal(row.content, snapshot.content, `${label} 不覆盖内容`);
      assert.equal(row.cached_at, agedAt, `${label} 不改 cached_at`);
      assert.equal(row.last_error, expectedError, `${label} 脱敏类别`);
      assert.ok(Date.parse(row.last_failed_at as string) > 0, `${label} 写入 last_failed_at`);
    }

    getStub().setBehavior({ kind: 'http-error', status: 404 });
    const missing = await publicGet(`/sub/${noSnapshotSlug}`);
    assert.equal(missing.status, 502, missing.text);
    assert.equal(missing.text, 'Format Unavailable');
    expectNoCacheHeaders(missing, '无快照失败');
    assert.equal(readCacheRow(getInstance(), noSnapshot.id, 'mihomo'), null);
  } finally {
    deleteAggregateQuietly(getInstance(), aggregate.id);
    deleteAggregateQuietly(getInstance(), noSnapshot.id);
    delete getStub().state.downloadBody;
  }
});

async function runAgeMatrix(slug: string, aggregateId: number) {
  getStub().state.downloadBody = C0;
  assertFresh(await publicGet(`/sub/${slug}`), C0, '准备快照');
  getStub().setBehavior({ kind: 'http-error', status: 404 });
  await publicGet(`/sub/${slug}`);

  const now = Date.now();
  updateCacheFields(getInstance(), aggregateId, 'mihomo', {
    cached_at: new Date(now - 90_000).toISOString(),
    last_failed_at: new Date(now).toISOString(),
  });
  const stale = await publicGet(`/sub/${slug}`);
  const age = assertStale(stale, C0, 'stale 90 秒', { minAge: 89 });
  assert.ok(age >= 89 && age <= 91, `Age=${age}`);

  updateCacheFields(getInstance(), aggregateId, 'mihomo', {
    cached_at: new Date(Date.now() - 31_000).toISOString(),
  });
  const freshAge = Number(cacheHeaderValues(await publicGet(`/sub/${slug}`)).age);
  assert.ok(freshAge >= 30 && freshAge <= 32, `Age=${freshAge}`);

  updateCacheFields(getInstance(), aggregateId, 'mihomo', {
    cached_at: new Date(Date.now() - 120_000).toISOString(),
    last_failed_at: new Date(Date.now()).toISOString(),
  });
  const fromCachedAt = await publicGet(`/sub/${slug}`);
  const ageFromCachedAt = Number(cacheHeaderValues(fromCachedAt).age);
  assert.ok(ageFromCachedAt >= 119 && ageFromCachedAt <= 121, `Age=${ageFromCachedAt}`);
  return fromCachedAt;
}

async function assertConditionalAndErrorHeads(slug: string, disabledSlug: string) {
  const fromCachedAt = await publicGet(`/sub/${slug}`);
  const notModified = await publicGet(`/sub/${slug}`, {
    headers: { 'if-none-match': fromCachedAt.headers.etag },
  });
  assert.equal(notModified.status, 304);
  assert.equal(notModified.text, '');
  assert.equal(notModified.headers['x-subdeck-cache'], 'stale');
  assert.match(String(notModified.headers['x-subdeck-cache-age']), /^\d+$/);
  assert.equal(notModified.headers['x-subdeck-format'], 'mihomo');
  assert.equal(notModified.headers['x-subdeck-mode'], 'passthrough');

  const head = await publicGet(`/sub/${slug}`, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.buffer.length, 0);
  assert.equal(head.headers['x-subdeck-cache'], 'stale');
  assert.match(String(head.headers['x-subdeck-cache-age']), /^\d+$/);

  const badFormat = await publicGet(`/sub/${slug}?target=bad`);
  assert.equal(badFormat.status, 400);
  assert.equal(badFormat.text, 'Unsupported Format');
  assert.equal(badFormat.headers['cache-control'], 'no-store');
  expectNoCacheHeaders(badFormat, '400');
  expectNoCacheHeaders(await publicGet('/sub/scf-missing'), '404');

  getStub().setBehavior({ kind: 'http-error', status: 404 });
  const noSnapshot = await publicGet(`/sub/${nextSlug('unknown2')}`);
  assert.equal(noSnapshot.status, 404, '未创建的 slug 仍 404');
  expectNoCacheHeaders(noSnapshot, '无快照 404');

  getStub().setBehavior(null);
  await setSubscriptionEnabled(getInstance(), SOURCE, false);
  const allDisabled = await publicGet(`/sub/${disabledSlug}`);
  assert.equal(allDisabled.status, 503);
  assert.equal(allDisabled.text, 'All Subscriptions Disabled');
  expectNoCacheHeaders(allDisabled, '全停用 503');
  await setSubscriptionEnabled(getInstance(), SOURCE, true);
}

test('AC-12：stale Age 来自 cached_at；304/HEAD 同头；错误无缓存头', async () => {
  const slug = nextSlug('headers');
  const aggregate = await createAggregate(slug);
  const disabledSlug = nextSlug('disabled503');
  const disabled = await createAggregate(disabledSlug);
  try {
    await runAgeMatrix(slug, aggregate.id);
    await assertConditionalAndErrorHeads(slug, disabledSlug);
  } finally {
    deleteAggregateQuietly(getInstance(), aggregate.id);
    deleteAggregateQuietly(getInstance(), disabled.id);
    delete getStub().state.downloadBody;
  }
});

function createPrecheckAggregates(): PrecheckCases {
  const cases: PrecheckCases = {
    tokenSlug: nextSlug('token'),
    disabledSlug: nextSlug('disabled'),
    expiredSlug: nextSlug('expired'),
    noMembersSlug: nextSlug('nomembers'),
    kindSlug: nextSlug('kind'),
  };
  cases.noMembersId = insertLegacyAggregateRow(getInstance(), {
    slug: cases.noMembersSlug,
    name: cases.noMembersSlug,
    config: {},
    collection: '',
  });
  cases.kindId = insertLegacyAggregateRow(getInstance(), {
    slug: cases.kindSlug,
    name: cases.kindSlug,
    kind: 'rules',
    config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
  });
  return cases;
}

async function runPrecheckCases(cases: PrecheckCases) {
  const tokenAggregate = await createAggregate(cases.tokenSlug, {
    accessToken: 'scf-public-token',
  });
  cases.disabledAggregate = await createAggregate(cases.disabledSlug);
  cases.expiredAggregate = await createAggregate(cases.expiredSlug);
  cases.tokenAggregate = tokenAggregate;
  getStub().state.downloadBody = C0;
  assertFresh(await publicGet(`/sub/${cases.tokenSlug}?token=scf-public-token`), C0, 'token 快照');
  await setSubscriptionEnabled(getInstance(), SOURCE, true);
  getStub().resetRequests();

  const wrongToken = await publicGet(`/sub/${cases.tokenSlug}?token=scf-wrong`);
  assert.equal(wrongToken.status, 404);
  assert.equal(wrongToken.text, 'Not Found');
  assert.notEqual(wrongToken.text, C0);
  expectNoCacheHeaders(wrongToken, '错 token');
  expectNoCacheHeaders(await publicGet(`/sub/${cases.tokenSlug}`), '缺 token');
  assertFresh(await publicGet(`/sub/${cases.disabledSlug}`), C0, '停用前快照');
  const disabledCurrent = await getInstance().request(
    `/api/v1/aggregates/${cases.disabledAggregate.id}`,
  );
  await getInstance().request(`/api/v1/aggregates/${cases.disabledAggregate.id}/enabled`, {
    method: 'PUT',
    headers: { 'if-match': disabledCurrent.headers.etag },
    body: { enabled: false },
  });
  getStub().resetRequests();
  expectNoCacheHeaders(await publicGet(`/sub/${cases.disabledSlug}`), '聚合停用');
  assertFresh(await publicGet(`/sub/${cases.expiredSlug}`), C0, '过期前快照');
  setAggregateExpired(getInstance(), cases.expiredAggregate.id);
  getStub().resetRequests();
  const expiredRes = await publicGet(`/sub/${cases.expiredSlug}`);
  assert.equal(expiredRes.status, 200, '聚合过期返回占位订阅');
  assert.match(expiredRes.text, /当前订阅已到期停止/);
  assert.equal(expiredRes.headers['x-subdeck-mode'], 'expired');
  assert.equal(expiredRes.headers['x-subdeck-expired'], '1');
  expectNoCacheHeaders(expiredRes, '聚合过期');
  assert.equal(getStub().requestsFor('/download/collection/').length, 0, '到期不触达引擎');
  expectNoCacheHeaders(await publicGet(`/sub/${cases.kindSlug}`), '类型不匹配');
  const noMembers = await publicGet(`/sub/${cases.noMembersSlug}`);
  assert.equal(noMembers.status, 502);
  assert.equal(noMembers.text, 'Format Unavailable');
  expectNoCacheHeaders(noMembers, '无成员无 collection');
  assert.equal(getStub().requestsFor('/download/collection/').length, 0, '不得触达引擎');
  assert.equal(requireCacheRow(cases.tokenAggregate.id, 'mihomo').content, C0);
}

test('AC-13：鉴权/路由/格式/配置错误不回退，也不触达引擎', async () => {
  const cases = createPrecheckAggregates();
  try {
    await runPrecheckCases(cases);
  } finally {
    deleteAggregateQuietly(getInstance(), cases.tokenAggregate?.id ?? 0);
    deleteAggregateQuietly(getInstance(), cases.disabledAggregate?.id ?? 0);
    deleteAggregateQuietly(getInstance(), cases.expiredAggregate?.id ?? 0);
    deleteAggregateQuietly(getInstance(), cases.noMembersId ?? 0);
    deleteAggregateQuietly(getInstance(), cases.kindId ?? 0);
    delete getStub().state.downloadBody;
  }
});

test('AC-09/AC-18：假凭据不进日志/错误体/头/元数据；stale 访问日志标记', async () => {
  const slug = nextSlug('privacy');
  const aggregate = await createAggregate(slug);
  const secretBody = 'proxies:\n- name: scf-node\n  uuid: scf-node-uuid\n  password: scf-pass\n';
  const fakeUrl = 'https://example.invalid/sub?token=scf-secret-token';
  try {
    getStub().state.downloadBody = secretBody;
    assertFresh(await publicGet(`/sub/${slug}`), secretBody, '成功（正文允许含凭据）');
    const freshLog = await findAccessLog(getInstance(), slug, { status: 200, method: 'GET' });
    assert.ok(freshLog, 'fresh 访问日志存在');
    assert.equal('cache' in freshLog.detail, false, 'fresh 不写 detail.cache');
    getStub().setBehavior({
      kind: 'http-error',
      status: 404,
      message: `${fakeUrl} uuid=scf-node-uuid`,
    });
    ageCache(getInstance(), aggregate.id, 'mihomo');
    const stale = await publicGet(`/sub/${slug}`);
    assertStale(stale, secretBody, 'stale');
    assert.ok(!stale.text.includes('scf-secret-token'));
    assert.ok(!JSON.stringify(stale.headers).includes('scf-secret-token'));
    assert.ok(!JSON.stringify(stale.headers).includes('scf-node-uuid'));

    const row = requireCacheRow(aggregate.id, 'mihomo');
    assert.equal(row.content, secretBody, '正文仅允许在快照内容中');
    assert.equal(row.last_error, '订阅引擎返回 404');
    assert.ok(!row.last_error.includes('scf-secret-token'));
    assert.ok(!row.last_error.includes('scf-node-uuid'));
    assert.ok(!row.last_error.includes('example.invalid'));

    const staleLog = await assertLogCache(slug, 200);
    assert.ok(!staleLog.path.includes('scf-secret-token'));
    assert.ok(!JSON.stringify(staleLog.detail).includes('scf-node-uuid'));

    const notModified = await publicGet(`/sub/${slug}`, {
      headers: { 'if-none-match': stale.headers.etag },
    });
    assert.equal(notModified.status, 304);
    await assertLogCache(slug, 304);

    const head = await publicGet(`/sub/${slug}`, { method: 'HEAD' });
    assert.equal(head.status, 200);
    await assertLogCache(slug, 200, 'HEAD');

    await assertDetailRedacted(aggregate.id, secretBody);

    const logText = getInstance().getLog();
    assert.ok(logText.includes(slug), '失败日志行存在（避免负断言假通过）');
    assert.ok(!logText.includes('scf-secret-token'));
    assert.ok(!logText.includes('scf-node-uuid'));
    assert.ok(!logText.includes('example.invalid'));
  } finally {
    deleteAggregateQuietly(getInstance(), aggregate.id);
    delete getStub().state.downloadBody;
  }
});

test('AC-18：错误响应不写 detail.cache', async () => {
  const missingSlug = nextSlug('error-log');
  assert.equal((await publicGet(`/sub/${missingSlug}`)).status, 404);
  const errorLog = await findAccessLog(getInstance(), missingSlug, { status: 404 });
  assert.ok(errorLog, '错误访问日志存在');
  assert.equal('cache' in errorLog.detail, false, '错误响应不写 detail.cache');
});
