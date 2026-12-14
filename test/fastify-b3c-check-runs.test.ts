/* B3c-AC-01/02/03：check-runs 创建、查询/列表/状态机、取消与审计。 */
import assert from 'node:assert/strict';
import type { Database } from 'node:sqlite';
import test from 'node:test';
import type { TestContext } from 'node:test';
import {
  assertNoStore,
  auditRows,
  closeB3c,
  createB3cApp,
  json,
  waitFor,
} from './helpers/b3c-app.ts';
import {
  createClock,
  createFetchStub,
  createSubstoreStub,
  dnsStub,
  hangingFetch,
  responseJson,
  responseText,
} from './helpers/b3c-stubs.ts';
import { bookSource, seedBookSourceResource, seedTvboxResource } from './helpers/b3c-seed.ts';

function subscriptions() {
  return [
    {
      name: '远程一',
      displayName: '远程一',
      source: 'remote',
      url: 'https://a.example.test/sub',
      ua: '',
      noFlow: false,
    },
    {
      name: '远程二',
      displayName: '远程二',
      source: 'remote',
      url: 'https://b.example.test/sub',
      ua: '',
      noFlow: false,
    },
    { name: '本地', displayName: '本地', source: 'local', url: '' },
  ];
}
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
type FetchStub = ReturnType<typeof createFetchStub>;
type DnsStub = ReturnType<typeof dnsStub>;
type MakeContextOptions = {
  fetch?: FetchStub;
  dns?: DnsStub;
  appOptions?: Record<string, unknown>;
};
type B3cContext = Omit<Awaited<ReturnType<typeof createB3cApp>>, 'request'> & {
  request: (method: string, url: string, options?: RequestOptions) => Promise<HttpResult>;
  fetch?: FetchStub;
  dns?: DnsStub;
};
type CreatedRun = { type: string; id: string };

async function makeContext(t: TestContext, options: MakeContextOptions = {}): Promise<B3cContext> {
  const fetch = options.fetch || createFetchStub(() => responseText('ok'));
  const dns =
    options.dns || dnsStub({ 'a.example.test': ['93.184.216.34'], 'b.example.test': ['1.2.3.4'] });
  const ctx: B3cContext = await createB3cApp({
    substoreClient: createSubstoreStub(subscriptions()),
    fetchImpl: fetch.fetchImpl,
    dnsLookup: dns.lookup,
    ...options.appOptions,
  });
  ctx.fetch = fetch;
  ctx.dns = dns;
  t.after(() => closeB3c(ctx));
  return ctx;
}

function seedAll(db: Database) {
  seedBookSourceResource(db, {
    name: '合集一',
    sources: [bookSource('书源 A', 'https://bs.example.test/a')],
  });
  seedTvboxResource(db, {
    name: '电视一',
    config: { sites: [{ name: '站点', api: 'https://tv.example.test/api' }], lives: [] },
  });
}

async function createAllTypes(ctx: B3cContext): Promise<CreatedRun[]> {
  const created: CreatedRun[] = [];
  for (const type of ['subscription', 'book-source', 'tvbox']) {
    const res = await ctx.request('POST', '/api/v1/check-runs', {
      body: { type, scope: { mode: 'all' } },
    });
    assert.equal(res.statusCode, 202, `${type} ${res.payload}`);
    assertNoStore(assert, res);
    const view = json(res).data;
    assert.equal(res.headers.location, `/api/v1/check-runs/${view.id}`);
    assert.equal(view.type, type);
    assert.ok(['queued', 'running'].includes(view.status));
    assert.ok(view.progress.total > 0);
    for (const key of [
      'id',
      'type',
      'status',
      'scope',
      'createdAt',
      'startedAt',
      'finishedAt',
      'cancelledAt',
      'progress',
      'partial',
      'summary',
      'error',
    ]) {
      assert.ok(Object.hasOwn(view, key), `${type} 缺少 ${key}`);
    }
    created.push({ type, id: view.id });
  }
  return created;
}

async function waitAllTerminal(ctx: B3cContext, created: CreatedRun[]) {
  for (const entry of created) {
    await waitFor(async () => {
      const body = json(await ctx.request('GET', `/api/v1/check-runs/${entry.id}`)).data;
      return body.status !== 'running' && body.status !== 'queued';
    });
  }
}

async function assertInvalidCreateBodies(ctx: B3cContext) {
  const cases = [
    [{ scope: { mode: 'all' } }, 'body.type'],
    [{ type: 'nope' }, 'body.type'],
    [{ type: 'book-source', scope: { mode: 'selected', resourceIds: [] } }, 'body.scope.mode'],
    [{ type: 'book-source', scope: { mode: 'all', resourceIds: [1] } }, 'body.scope.resourceIds'],
    [{ type: 'subscription', scope: { mode: 'all', resourceIds: [1] } }, 'body.scope.resourceIds'],
    [
      { type: 'tvbox', scope: { mode: 'all', sampleChannels: 'true' } },
      'body.scope.sampleChannels',
    ],
    [{ type: 'book-source', scope: { mode: 'all', surprise: 1 } }, 'body.scope.surprise'],
  ];
  for (const [body, path] of cases) {
    const res = await ctx.request('POST', '/api/v1/check-runs', { body });
    assert.equal(res.statusCode, 422, `${JSON.stringify(body)} → ${res.payload}`);
    assert.ok(
      json(res).error.fieldErrors.some((item: { path?: string }) => item.path === path),
      `${JSON.stringify(body)} fieldErrors=${JSON.stringify(json(res).error.fieldErrors)}`,
    );
  }
}

test('创建：三类型 202+Location、非法 body/空范围/活动作业错误码与审计', async (t) => {
  const ctx = await makeContext(t);
  seedAll(ctx.db);
  const created = await createAllTypes(ctx);
  await waitAllTerminal(ctx, created);
  await assertInvalidCreateBodies(ctx);
  assert.equal(auditRows(ctx.db, 'check_run.create').length, 3);
  const emptyCtx = await makeContext(t);
  const empty = await emptyCtx.request('POST', '/api/v1/check-runs', {
    body: { type: 'book-source', scope: { mode: 'all' } },
  });
  assert.equal(empty.statusCode, 409, empty.payload);
  assert.equal(json(empty).error.code, 'check_scope_empty');
});

test('并发创建同类型恰好一个 202、一个 409', async (t) => {
  const hanging = hangingFetch();
  const ctx = await makeContext(t, { fetch: hanging });
  const results = await Promise.all([
    ctx.request('POST', '/api/v1/check-runs', {
      body: { type: 'subscription', scope: { mode: 'all' } },
    }),
    ctx.request('POST', '/api/v1/check-runs', {
      body: { type: 'subscription', scope: { mode: 'all' } },
    }),
  ]);
  const statuses = results.map((res) => res.statusCode).sort();
  assert.deepEqual(statuses, [202, 409], results.map((res) => res.payload) as string & string[]);
  const accepted = results.find((res) => res.statusCode === 202);
  assert.ok(accepted);
  const cancelled = await ctx.request(
    'POST',
    `/api/v1/check-runs/${json(accepted).data.id}/actions/cancel`,
  );
  assert.equal(cancelled.statusCode, 200);
});

test('查询/列表：分页、过滤、404、GET 不写库、旧 /api 404、405+Allow', async (t) => {
  const ctx = await makeContext(t);
  seedAll(ctx.db);
  const create = await ctx.request('POST', '/api/v1/check-runs', {
    body: { type: 'book-source', scope: { mode: 'all' } },
  });
  const id = json(create).data.id;
  await waitFor(async () => {
    const res = await ctx.request('GET', `/api/v1/check-runs/${id}`);
    return json(res).data.status === 'finished';
  });
  assert.equal(auditRows(ctx.db, 'check_run.create').length, 1);
  const list = await ctx.request('GET', '/api/v1/check-runs?type=book-source&status=finished');
  assert.equal(list.statusCode, 200, list.payload);
  assertNoStore(assert, list);
  assert.equal(json(list).data.length, 1);
  assert.equal(json(list).pagination.totalPages, 1);
  const empty = await ctx.request('GET', '/api/v1/check-runs?type=tvbox');
  assert.deepEqual(json(empty).data, []);
  assert.equal(json(empty).pagination.totalPages, 1);
  assert.equal(json(empty).pagination.hasMore, false);
  for (const url of [
    '/api/v1/check-runs?type=nope',
    '/api/v1/check-runs?status=nope',
    '/api/v1/check-runs?limit=10',
    '/api/v1/check-runs?pageSize=201',
  ]) {
    const res = await ctx.request('GET', url);
    assert.equal(res.statusCode, 422, `${url} → ${res.payload}`);
  }
  assert.equal(auditRows(ctx.db, 'check_run.create').length, 1, 'GET 不得写库');
  assert.equal((await ctx.request('GET', '/api/v1/check-runs/unknown')).statusCode, 404);
  assert.equal((await ctx.request('POST', '/api/v1/check-runs', { body: {} })).statusCode, 422);
  const allow = await ctx.request('DELETE', `/api/v1/check-runs/${id}`);
  assert.equal(allow.statusCode, 405, allow.payload);
  assert.ok(String(allow.headers.allow).includes('GET'));
  const legacy = await ctx.request('GET', '/api/book-source-checks/runs');
  assert.equal(legacy.statusCode, 404, legacy.payload);
});

test('取消：running 取消冻结终态、重复取消 200 幂等、终态取消 409、审计一次', async (t) => {
  const hanging = hangingFetch();
  const ctx = await makeContext(t, { fetch: hanging });
  const create = await ctx.request('POST', '/api/v1/check-runs', {
    body: { type: 'subscription', scope: { mode: 'all' } },
  });
  const id = json(create).data.id;
  const first = await ctx.request('POST', `/api/v1/check-runs/${id}/actions/cancel`);
  assert.equal(first.statusCode, 200, first.payload);
  assert.equal(json(first).data.status, 'cancelled');
  assert.ok(json(first).data.cancelledAt);
  assert.ok(json(first).data.finishedAt);
  assert.equal(json(first).data.error, null);
  const snapshot = json(first).data;
  const second = await ctx.request('POST', `/api/v1/check-runs/${id}/actions/cancel`);
  assert.equal(second.statusCode, 200);
  assert.equal(json(second).data.cancelledAt, snapshot.cancelledAt);
  await new Promise((resolve) => setTimeout(resolve, 100));
  const after1 = json(await ctx.request('GET', `/api/v1/check-runs/${id}`)).data;
  const after2 = json(await ctx.request('GET', `/api/v1/check-runs/${id}`)).data;
  assert.equal(after1.status, 'cancelled');
  assert.equal(after1.progress.checked, after2.progress.checked);
  assert.equal(after1.finishedAt, after2.finishedAt);
  assert.equal(auditRows(ctx.db, 'check_run.cancel').length, 1);
});

function gatedSubstore() {
  let release: (value?: unknown) => void;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  return {
    release: () => release(),
    substore: {
      configured: true,
      subscriptions: subscriptions(),
      listSubscriptions: async () => {
        await gate;
        return subscriptions();
      },
    },
  };
}

async function fetchSubscriptionPlaceholder(ctx: B3cContext) {
  return waitFor(async () => {
    const body = json(await ctx.request('GET', '/api/v1/check-runs?type=subscription'));
    return body.data.length ? body.data[0] : null;
  });
}

async function assertCancelledStable(
  ctx: B3cContext,
  id: string,
  cancelledAt: string,
  probeFetch: FetchStub,
) {
  await new Promise((resolve) => setTimeout(resolve, 1000));
  const after1 = json(await ctx.request('GET', `/api/v1/check-runs/${id}`)).data;
  const after2 = json(await ctx.request('GET', `/api/v1/check-runs/${id}`)).data;
  assert.deepEqual(after1, after2);
  assert.equal(after1.status, 'cancelled');
  assert.equal(after1.cancelledAt, cancelledAt);
  assert.equal(after1.progress.checked, 0);
  assert.equal(after1.progress.total, 0);
  assert.equal(probeFetch.calls.length, 0, '取消后不得启动探测');
  const second = await ctx.request('POST', `/api/v1/check-runs/${id}/actions/cancel`);
  assert.equal(second.statusCode, 200, second.payload);
  assert.equal(json(second).data.status, 'cancelled');
  assert.equal(json(second).data.cancelledAt, cancelledAt);
  assert.equal(auditRows(ctx.db, 'check_run.cancel').length, 1);
  assert.equal(auditRows(ctx.db, 'check_run.create').length, 1);
}

test('取消竞态：创建等待引擎列表期间取消，终态不被复活且 1 秒稳定', async (t) => {
  // P0 回归：占位已存在但 directory.list() 尚未返回时取消；completeStart 不得把
  // cancelled 复活为 running，且取消响应后状态/计数不再变化。
  const { substore, release } = gatedSubstore();
  const probeFetch = createFetchStub(() => responseText('ok'));
  const ctx: B3cContext = await createB3cApp({
    substoreClient: substore,
    fetchImpl: probeFetch.fetchImpl,
    dnsLookup: dnsStub({ 'a.example.test': ['93.184.216.34'], 'b.example.test': ['1.2.3.4'] })
      .lookup,
  });
  t.after(() => closeB3c(ctx));

  const creating = ctx.request('POST', '/api/v1/check-runs', {
    body: { type: 'subscription', scope: { mode: 'all' } },
  });
  const placeholder = await fetchSubscriptionPlaceholder(ctx);
  assert.equal(placeholder.status, 'queued');
  assert.equal(placeholder.progress.total, 0);
  const id = placeholder.id;

  const first = await ctx.request('POST', `/api/v1/check-runs/${id}/actions/cancel`);
  assert.equal(first.statusCode, 200, first.payload);
  assert.equal(json(first).data.status, 'cancelled');
  const cancelledAt = json(first).data.cancelledAt;
  assert.ok(cancelledAt);

  release();
  const created = await creating;
  assert.equal(created.statusCode, 202, created.payload);
  assert.equal(json(created).data.status, 'cancelled', '创建完成不得把终态改回 running');
  assert.equal(json(created).data.cancelledAt, cancelledAt);
  await assertCancelledStable(ctx, id, cancelledAt, probeFetch);
});

test('终态取消 409 与取消后 TTL 404', async (t) => {
  const clock = createClock(Date.parse('2026-01-01T00:00:00.000Z'));
  const ctx = await makeContext(t, {
    fetch: createFetchStub(() => responseText('ok')),
    appOptions: { b3cClock: clock.now },
  });
  seedAll(ctx.db);
  const create = await ctx.request('POST', '/api/v1/check-runs', {
    body: { type: 'book-source', scope: { mode: 'all' } },
  });
  const id = json(create).data.id;
  await waitFor(async () => {
    const res = await ctx.request('GET', `/api/v1/check-runs/${id}`);
    return json(res).data.status === 'finished';
  });
  const conflict = await ctx.request('POST', `/api/v1/check-runs/${id}/actions/cancel`);
  assert.equal(conflict.statusCode, 409, conflict.payload);
  assert.equal(json(conflict).error.code, 'invalid_state_transition');
  assert.equal(json(conflict).error.details.status, 'finished');
  clock.advance(11 * 60 * 1000);
  const sub = await ctx.request('POST', '/api/v1/check-runs', {
    body: { type: 'subscription', scope: { mode: 'all' } },
  });
  const subId = json(sub).data.id;
  await waitFor(async () => {
    const res = await ctx.request('GET', `/api/v1/check-runs/${subId}`);
    return json(res).data.status === 'finished';
  });
  clock.advance(11 * 60 * 1000);
  assert.equal((await ctx.request('GET', `/api/v1/check-runs/${subId}`)).statusCode, 404);
});

test('真实端口：创建与查询头体一致', async (t) => {
  const ctx = await makeContext(t, { fetch: createFetchStub(() => responseJson({ sites: [] })) });
  seedAll(ctx.db);
  const base = await ctx.listen();
  const me = await fetch(`${base}/api/v1/auth/me`, { headers: { cookie: ctx.cookie } });
  const csrfToken = (await me.json()).data.csrfToken;
  const setCookie = me.headers.get('set-cookie') || '';
  const csrfMatch = /(?:^|,\s*)_csrf=([^;,]+)/.exec(setCookie);
  const cookie = `${ctx.cookie}${csrfMatch ? `; _csrf=${csrfMatch[1]}` : ''}`;
  const res = await fetch(`${base}/api/v1/check-runs`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      cookie,
      origin: base,
      'x-csrf-token': csrfToken,
    },
    body: JSON.stringify({ type: 'book-source', scope: { mode: 'all' } }),
  });
  assert.equal(res.status, 202);
  assert.ok(res.headers.get('location'));
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const body = await res.json();
  assert.ok(body.data.id);
});
