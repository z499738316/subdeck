/*
 * B3 公开输出/缓存可靠性（AC-05 / AC-07 / AC-08 / AC-14）：
 * - TVBox 停用成员 partial 与 fresh/memory/sqlite/stale 摘要保留；
 * - 订阅/TVBox 缓存字节按 UTF-8；
 * - 同内容成功续期清失败元数据；
 * - 全停用 503 与引擎不可用 502 区分，有快照 stale。
 * 临时 DATA_DIR + 注入本机内存 Sub-Store 夹具；不访问外网/生产。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { closeB3b, createB3bApp, json } from './helpers/b3b-app.ts';
import { seedResource, seedSubscriptionState } from './helpers/b3b-seed.ts';
import { createTvboxBuilder } from '../src/modules/b6a/public/tvbox-builder.js';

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

interface FakeResponse {
  status: number;
  ok: boolean;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
  body: { cancel(): Promise<void> };
}
interface FakeSubstore {
  collections: Array<{ name: string; displayName?: string; subscriptions: string[] }>;
  downloadBody: string;
  failDownload: '' | 'http500' | 'network' | 'timeout';
  downloadCalls: number;
  mutationCalls: number;
  fetchImpl: (input: unknown, init?: Record<string, unknown>) => Promise<FakeResponse>;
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

function fakeSubstore(downloadBody: string): FakeSubstore {
  const fake: FakeSubstore = {
    collections: [],
    downloadBody,
    failDownload: '',
    downloadCalls: 0,
    mutationCalls: 0,
    fetchImpl: async (input, init = {}) => {
      const url = new URL(String(input));
      const method = String(init.method || 'GET').toUpperCase();
      const body =
        typeof init.body === 'string' && init.body
          ? (JSON.parse(init.body) as Record<string, unknown>)
          : null;
      if (url.pathname === '/api/subs' && method === 'GET') return envelope([]);
      if (url.pathname === '/api/collections' && method === 'GET') {
        return envelope(fake.collections);
      }
      if (url.pathname === '/api/collections' && method === 'POST') {
        fake.mutationCalls += 1;
        const record = {
          name: String(body?.name || ''),
          displayName: String(body?.displayName || ''),
          subscriptions: Array.isArray(body?.subscriptions)
            ? (body?.subscriptions as unknown[]).map(String)
            : [],
        };
        fake.collections.push(record);
        return envelope(record);
      }
      if (url.pathname.startsWith('/api/collection/') && method === 'PATCH') {
        fake.mutationCalls += 1;
        const name = decodeURIComponent(url.pathname.slice('/api/collection/'.length));
        const item = fake.collections.find((entry) => entry.name === name);
        if (!item) return response(404, 'not found');
        if (Array.isArray(body?.subscriptions)) {
          item.subscriptions = (body?.subscriptions as unknown[]).map(String);
        }
        return envelope(item);
      }
      if (url.pathname.startsWith('/download/collection/') && method === 'GET') {
        fake.downloadCalls += 1;
        if (fake.failDownload === 'network') throw new Error('connect ECONNREFUSED');
        if (fake.failDownload === 'timeout') {
          const error = new Error('aborted');
          error.name = 'AbortError';
          throw error;
        }
        if (fake.failDownload === 'http500') {
          return response(500, 'upstream-secret-body');
        }
        return response(200, fake.downloadBody);
      }
      return response(404, 'not found');
    },
  };
  return fake;
}

async function setup(t: TestContext, downloads = 'proxies: []\n') {
  const fake = fakeSubstore(downloads);
  const ctx = (await createB3bApp({
    substoreBaseUrl: 'http://stub.local',
    fetchImpl: fake.fetchImpl,
  })) as Context;
  t.after(() => closeB3b(ctx));
  return { ctx, fake };
}

function contentCacheOf(result: HttpResult) {
  return json(result).data.contentCache as Array<{
    bytes: number;
    lastError: string;
    lastFailedAt: string | null;
  }>;
}

const SUB_BYTES_CONTENT = 'proxies:\n- name: 中文节点🚀\n  type: ss\n';

async function setupSubBytes(t: TestContext) {
  const { ctx, fake } = await setup(t, SUB_BYTES_CONTENT);
  const created = await ctx.request('POST', '/api/v1/aggregates', {
    body: {
      name: 'Sub Bytes',
      slug: 'sub-bytes',
      kind: 'substore',
      config: { subscriptions: ['sub-a'] },
    },
  });
  assert.equal(created.statusCode, 201, created.payload);
  const id = json(created).data.aggregate.id as number;
  seedSubscriptionState(ctx.db, 'sub-a', 1);
  return { ctx, fake, id, C0: SUB_BYTES_CONTENT };
}

function cacheRow(ctx: Context, id: number) {
  return ctx.db
    .prepare(
      "SELECT content, cached_at, last_error, last_failed_at FROM subscription_content_cache WHERE aggregate_id = ? AND format_id = 'mihomo'",
    )
    .get(id) as {
    content: string;
    cached_at: string;
    last_error: string | null;
    last_failed_at: string | null;
  };
}

async function makeSubBytesStale(ctx: Context, fake: ReturnType<typeof fakeSubstore>, id: number) {
  const old = new Date(Date.now() - 60_000).toISOString();
  const row = cacheRow(ctx, id);
  ctx.db
    .prepare(
      "UPDATE subscription_content_cache SET cached_at = ? WHERE aggregate_id = ? AND format_id = 'mihomo'",
    )
    .run(old, id);
  fake.failDownload = 'http500';
  const staleFail = await ctx.request('GET', '/sub/sub-bytes');
  assert.equal(staleFail.statusCode, 200, staleFail.payload);
  assert.equal(staleFail.headers['x-subdeck-cache'], 'stale');
  const failedRow = cacheRow(ctx, id);
  assert.ok(failedRow.last_error);
  assert.ok(failedRow.last_failed_at);
  const failedDetail = contentCacheOf(await ctx.request('GET', `/api/v1/aggregates/${id}`));
  assert.ok(failedDetail[0].lastError);
  assert.ok(failedDetail[0].lastFailedAt);
  return { old, beforeFailure: row };
}

test('AC-07 订阅快照按 UTF-8 字节返回，失败写脱敏元数据并回退 stale', async (t) => {
  const { ctx, fake, id, C0 } = await setupSubBytes(t);
  const fresh = await ctx.request('GET', '/sub/sub-bytes');
  assert.equal(fresh.statusCode, 200, fresh.payload);
  assert.equal(fresh.headers['x-subdeck-cache'], 'fresh');
  const cache = contentCacheOf(await ctx.request('GET', `/api/v1/aggregates/${id}`));
  assert.equal(cache.length, 1);
  assert.equal(cache[0].bytes, Buffer.byteLength(C0, 'utf8'));
  assert.ok(cache[0].bytes > C0.length, '字节数必须大于字符数');
  await makeSubBytesStale(ctx, fake, id);
});

test('AC-08 同内容成功续期清空失败元数据并返回 fresh', async (t) => {
  const { ctx, fake, id, C0 } = await setupSubBytes(t);
  await ctx.request('GET', '/sub/sub-bytes');
  const { old } = await makeSubBytesStale(ctx, fake, id);
  ctx.db
    .prepare(
      "UPDATE subscription_content_cache SET cached_at = ?, last_failed_at = ? WHERE aggregate_id = ? AND format_id = 'mihomo'",
    )
    .run(old, new Date(Date.now() - 400_000).toISOString(), id);
  fake.failDownload = '';
  const renewed = await ctx.request('GET', '/sub/sub-bytes');
  assert.equal(renewed.statusCode, 200, renewed.payload);
  assert.equal(renewed.headers['x-subdeck-cache'], 'fresh');
  assert.equal(renewed.headers['x-subdeck-cache-age'], undefined);
  const renewedRow = cacheRow(ctx, id);
  assert.equal(renewedRow.content, C0);
  assert.equal(renewedRow.last_error, null);
  assert.equal(renewedRow.last_failed_at, null);
  const renewedDetail = contentCacheOf(await ctx.request('GET', `/api/v1/aggregates/${id}`));
  assert.equal(renewedDetail[0].lastError, '');
  assert.equal(renewedDetail[0].lastFailedAt, null);
});

test('AC-14 全部停用 503 优先于快照/冷却且不调用引擎', async (t) => {
  const { ctx, fake } = await setupSubBytes(t);
  await ctx.request('GET', '/sub/sub-bytes');
  ctx.db.prepare('UPDATE subscription_states SET enabled = 0 WHERE name = ?').run('sub-a');
  const callsBefore = fake.downloadCalls;
  const allDisabled = await ctx.request('GET', '/sub/sub-bytes');
  assert.equal(allDisabled.statusCode, 503, allDisabled.payload);
  assert.equal(allDisabled.payload, 'All Subscriptions Disabled');
  assert.equal(allDisabled.headers['x-subdeck-cache'], undefined);
  assert.equal(fake.downloadCalls, callsBefore, '全停用不得调用引擎');
  const head = await ctx.request('HEAD', '/sub/sub-bytes');
  assert.equal(head.statusCode, 503);
  assert.equal(head.payload, '');
});

test('AC-14 引擎不可用无快照 502 Format Unavailable；有快照 stale 200', async (t) => {
  const { ctx, fake, id, C0 } = await setupSubBytes(t);
  const noSnap = await ctx.request('POST', '/api/v1/aggregates', {
    body: {
      name: 'Sub No Snapshot',
      slug: 'sub-no-snapshot',
      kind: 'substore',
      config: { subscriptions: ['sub-a'] },
    },
  });
  assert.equal(noSnap.statusCode, 201, noSnap.payload);
  for (const mode of ['network', 'http500', 'timeout'] as const) {
    fake.failDownload = mode;
    const res = await ctx.request('GET', '/sub/sub-no-snapshot');
    assert.equal(res.statusCode, 502, `${mode}: ${res.payload}`);
    assert.equal(res.payload, 'Format Unavailable');
    assert.equal(res.headers['x-subdeck-cache'], undefined);
    assert.ok(
      !res.payload.includes('subscriptions') && !res.payload.includes('upstream-secret-body'),
    );
  }
  fake.failDownload = '';
  fake.downloadBody = C0;
  const refill = await ctx.request('GET', '/sub/sub-bytes');
  assert.equal(refill.statusCode, 200, refill.payload);
  const oldCached = new Date(Date.now() - 60_000).toISOString();
  ctx.db
    .prepare(
      "UPDATE subscription_content_cache SET cached_at = ? WHERE aggregate_id = ? AND format_id = 'mihomo'",
    )
    .run(oldCached, id);
  fake.failDownload = 'network';
  const stale = await ctx.request('GET', '/sub/sub-bytes');
  assert.equal(stale.statusCode, 200, stale.payload);
  assert.equal(stale.headers['x-subdeck-cache'], 'stale');
  assert.ok(stale.payload.includes('中文节点🚀'));
  assert.notEqual(stale.payload, 'All Subscriptions Disabled');
  const headStale = await ctx.request('GET', '/sub/sub-bytes');
  assert.equal(headStale.statusCode, 200);
});

async function setupTvboxPartial(t: TestContext) {
  const clock = { now: Date.parse('2026-12-07T00:00:00.000Z') };
  const fake = fakeSubstore('proxies: []\n');
  const ctx = (await createB3bApp({
    substoreBaseUrl: 'http://stub.local',
    fetchImpl: fake.fetchImpl,
    b3bClock: () => clock.now,
  })) as Context;
  t.after(() => closeB3b(ctx));
  const settings = await ctx.request('PUT', '/api/v1/settings', {
    body: { publicBaseUrl: 'https://public.example' },
  });
  assert.equal(settings.statusCode, 200, settings.payload);
  const enabledResource = seedResource(ctx.db, {
    name: '可用 TVBox',
    slug: 'tv-enabled',
    kind: 'tvbox_json',
    content: JSON.stringify({
      sites: [{ key: 'a', name: '中文站点🚀', type: 0, api: 'https://tv-a.example.test/api' }],
      lives: [],
    }),
  });
  const disabledResource = seedResource(ctx.db, {
    name: '停用 TVBox',
    slug: 'tv-disabled',
    kind: 'tvbox_json',
    enabled: 0,
    content: JSON.stringify({
      sites: [{ key: 'b', name: 'Disabled', type: 0, api: 'https://tv-b.example.test/api' }],
    }),
  });
  const tvbox = await ctx.request('POST', '/api/v1/aggregates', {
    body: {
      name: 'TVBox Partial',
      slug: 'tvbox-partial-b3',
      kind: 'tvbox',
      config: {
        sources: [],
        customResourceIds: [enabledResource, disabledResource],
        options: { cacheTtl: 30 },
      },
    },
  });
  assert.equal(tvbox.statusCode, 201, tvbox.payload);
  return { clock, ctx, enabledResource, id: json(tvbox).data.aggregate.id as number };
}

function tvboxBuilder(ctx: Context, clock: { now: number }) {
  const resolveResource = (resourceId: unknown) => {
    const row = ctx.db.prepare('SELECT * FROM resources WHERE id = ?').get(Number(resourceId)) as
      | {
          id: number;
          name: string;
          slug: string;
          kind: string;
          enabled: number;
          content: string;
          source_url: string;
          revision: number;
          updated_at: string;
        }
      | undefined;
    if (!row) return null;
    return {
      id: Number(row.id),
      name: row.name,
      slug: row.slug,
      kind: row.kind,
      enabled: Boolean(row.enabled),
      content: row.content,
      sourceUrl: row.source_url,
      revision: Number(row.revision),
      updatedAt: row.updated_at,
    };
  };
  return createTvboxBuilder({
    db: ctx.db as unknown as Parameters<typeof createTvboxBuilder>[0]['db'],
    resolveResource: resolveResource as Parameters<typeof createTvboxBuilder>[0]['resolveResource'],
    now: () => clock.now,
  });
}

function aggregateLikeOf(ctx: Context, id: number) {
  const row = ctx.db.prepare('SELECT * FROM aggregates WHERE id = ?').get(id) as {
    id: number;
    slug: string;
    name: string;
    config: string;
    revision: number;
    updated_at: string;
    access_token: string | null;
  };
  return {
    id: Number(row.id),
    slug: row.slug,
    name: row.name,
    accessToken: row.access_token || '',
    revision: Number(row.revision),
    updatedAt: row.updated_at,
    config: JSON.parse(row.config) as Record<string, unknown>,
  };
}

test('AC-05/AC-07 TVBox 停用成员 partial 与 UTF-8 缓存字节', async (t) => {
  const { ctx, id } = await setupTvboxPartial(t);
  const fresh = await ctx.request('GET', '/tvbox/tvbox-partial-b3');
  assert.equal(fresh.statusCode, 200, fresh.payload);
  assert.equal(fresh.headers['x-subdeck-cache'], 'fresh');
  assert.equal(fresh.headers['x-subdeck-partial'], '1');
  assert.equal(fresh.headers['x-subdeck-urls'], '1');
  assert.equal(JSON.parse(fresh.payload).urls.length, 1);
  const cachedRow = ctx.db
    .prepare('SELECT content FROM aggregate_tvbox_cache WHERE aggregate_id = ?')
    .get(id) as { content: string };
  const detail = json(await ctx.request('GET', `/api/v1/aggregates/${id}`)).data as {
    cache: { bytes: number };
  };
  assert.equal(detail.cache.bytes, Buffer.byteLength(cachedRow.content, 'utf8'));
  assert.ok(detail.cache.bytes > cachedRow.content.length, 'TVBox 缓存字节按 UTF-8');
  const list = json(await ctx.request('GET', '/api/v1/aggregates?kind=tvbox')).data as Array<{
    id: number;
    cache: { bytes: number };
  }>;
  const listItem = list.find((item) => item.id === id);
  assert.ok(listItem);
  assert.equal(listItem.cache.bytes, detail.cache.bytes);
});

test('AC-05 TVBox memory/sqlite 命中保留 partial/stats，single fresh/memory 一致', async (t) => {
  const { clock, ctx, id } = await setupTvboxPartial(t);
  await ctx.request('GET', '/tvbox/tvbox-partial-b3');
  const memoryHit = await ctx.request('GET', '/tvbox/tvbox-partial-b3');
  assert.equal(memoryHit.headers['x-subdeck-cache'], 'memory');
  assert.equal(memoryHit.headers['x-subdeck-partial'], '1');
  assert.equal(memoryHit.headers['x-subdeck-urls'], '1');
  const builder2 = tvboxBuilder(ctx, clock);
  const sqliteHit = await builder2.buildAggregateBody(aggregateLikeOf(ctx, id), {
    publicBaseUrl: 'https://public.example',
  });
  assert.equal(sqliteHit.cache, 'sqlite');
  assert.equal(sqliteHit.partial, true);
  const sqliteStats = sqliteHit.stats as {
    urls?: number;
    resources?: number;
    enabledResources?: number;
  };
  assert.equal(sqliteStats.urls, 1);
  assert.equal(sqliteStats.resources, 2);
  assert.equal(sqliteStats.enabledResources, 1);
  assert.ok(sqliteHit.warnings.some((item) => String(item).includes('停用')));
  const singleFresh = await ctx.request('GET', '/tvbox/tvbox-partial-b3?format=single');
  assert.equal(singleFresh.headers['x-subdeck-partial'], '1');
  assert.equal(Number(singleFresh.headers['x-subdeck-sites']), 1);
  const singleMemory = await ctx.request('GET', '/tvbox/tvbox-partial-b3?format=single');
  assert.equal(singleMemory.headers['x-subdeck-cache'], 'memory');
  assert.equal(singleMemory.headers['x-subdeck-partial'], '1');
  assert.equal(Number(singleMemory.headers['x-subdeck-sites']), 1);
});

test('AC-05 过期 stale 保留 partial/stats，last_error 脱敏且无 memory 仍返回摘要', async (t) => {
  const { clock, ctx, enabledResource, id } = await setupTvboxPartial(t);
  await ctx.request('GET', '/tvbox/tvbox-partial-b3');
  await ctx.request('GET', '/tvbox/tvbox-partial-b3?format=single');
  clock.now += 31_000;
  ctx.db.prepare('UPDATE resources SET content = ? WHERE id = ?').run('{bad json', enabledResource);
  const staleMulti = await ctx.request('GET', '/tvbox/tvbox-partial-b3');
  assert.equal(staleMulti.statusCode, 200, staleMulti.payload);
  assert.equal(staleMulti.headers['x-subdeck-cache'], 'stale');
  assert.match(String(staleMulti.headers.warning), /Response is Stale/);
  assert.equal(staleMulti.headers['x-subdeck-partial'], '1');
  assert.equal(staleMulti.headers['x-subdeck-urls'], '1');
  const staleSingle = await ctx.request('GET', '/tvbox/tvbox-partial-b3?format=single');
  assert.equal(staleSingle.headers['x-subdeck-cache'], 'stale');
  assert.match(String(staleSingle.headers.warning), /Response is Stale/);
  assert.equal(staleSingle.headers['x-subdeck-partial'], '1');
  assert.equal(Number(staleSingle.headers['x-subdeck-sites']), 1);
  const lastError = (
    ctx.db
      .prepare('SELECT last_error FROM aggregate_tvbox_cache WHERE aggregate_id = ?')
      .get(id) as {
      last_error: string | null;
    }
  ).last_error;
  assert.ok(lastError);
  assert.ok(!String(lastError).includes('http://') && !String(lastError).includes('https://'));
  const builder3 = tvboxBuilder(ctx, clock);
  const staleNoMemory = await builder3.buildAggregateBody(aggregateLikeOf(ctx, id), {
    publicBaseUrl: 'https://public.example',
  });
  assert.equal(staleNoMemory.cache, 'stale');
  assert.equal(staleNoMemory.partial, true);
  assert.ok(staleNoMemory.stats);
  assert.equal(staleNoMemory.stats.urls, 1);
  assert.ok(staleNoMemory.warnings.length > 0);
});

test('AC-07 TVBox 缓存中文/emoji 字节数（legacy remote 源）', async (t) => {
  const { ctx } = await setup(t);
  const created = await ctx.request('POST', '/api/v1/aggregates', {
    body: {
      name: 'TVBox Bytes',
      slug: 'tvbox-bytes-b3',
      kind: 'tvbox',
      config: {
        sources: [{ name: '中文源🚀', url: 'https://tv.example.test/index.json' }],
        customResourceIds: [],
      },
    },
  });
  assert.equal(created.statusCode, 201, created.payload);
  const id = json(created).data.aggregate.id as number;
  const res = await ctx.request('GET', '/tvbox/tvbox-bytes-b3');
  assert.equal(res.statusCode, 200, res.payload);
  const row = ctx.db
    .prepare('SELECT content FROM aggregate_tvbox_cache WHERE aggregate_id = ?')
    .get(id) as { content: string };
  const detail = json(await ctx.request('GET', `/api/v1/aggregates/${id}`)).data as {
    cache: { bytes: number };
  };
  assert.equal(detail.cache.bytes, Buffer.byteLength(row.content, 'utf8'));
  assert.ok(detail.cache.bytes > row.content.length);
});

interface SubRace {
  fetchImpl: FakeSubstore['fetchImpl'];
  arm: () => void;
  entered: Promise<void>;
  release: () => void;
}

function createSubRaceFetch(fake: FakeSubstore): SubRace {
  const baseFetch = fake.fetchImpl;
  let releaseGate = () => {};
  const gate = new Promise<void>((resolve) => {
    releaseGate = resolve;
  });
  let enteredResolve = () => {};
  const entered = new Promise<void>((resolve) => {
    enteredResolve = resolve;
  });
  let armed = false;
  let calls = 0;
  const fetchImpl: FakeSubstore['fetchImpl'] = async (input, init = {}) => {
    const url = new URL(String(input));
    const method = String(init.method || 'GET').toUpperCase();
    if (armed && url.pathname.startsWith('/download/collection/') && method === 'GET') {
      calls += 1;
      if (calls === 1) {
        enteredResolve();
        await gate;
        return baseFetch(input, init);
      }
      if (calls === 2) return response(500, 'upstream-secret-body');
    }
    return baseFetch(input, init);
  };
  return {
    fetchImpl,
    arm: () => {
      armed = true;
    },
    entered,
    release: () => releaseGate(),
  };
}

async function setupSubRace(t: TestContext) {
  const fake = fakeSubstore(SUB_BYTES_CONTENT);
  const race = createSubRaceFetch(fake);
  fake.fetchImpl = race.fetchImpl;
  const ctx = (await createB3bApp({
    substoreBaseUrl: 'http://stub.local',
    fetchImpl: fake.fetchImpl,
  })) as Context;
  t.after(() => closeB3b(ctx));
  return { ctx, race };
}

async function primeStaleSubRaceCache(ctx: Context): Promise<number> {
  const created = await ctx.request('POST', '/api/v1/aggregates', {
    body: {
      name: 'Sub Race',
      slug: 'sub-race-b3',
      kind: 'substore',
      config: { subscriptions: ['sub-a'] },
    },
  });
  assert.equal(created.statusCode, 201, created.payload);
  const id = json(created).data.aggregate.id as number;
  seedSubscriptionState(ctx.db, 'sub-a', 1);
  const prime = await ctx.request('GET', '/sub/sub-race-b3');
  assert.equal(prime.statusCode, 200, prime.payload);
  assert.equal(prime.headers['x-subdeck-cache'], 'fresh');
  const old = new Date(Date.now() - 60_000).toISOString();
  ctx.db
    .prepare(
      "UPDATE subscription_content_cache SET cached_at = ?, last_failed_at = NULL, last_error = NULL WHERE aggregate_id = ? AND format_id = 'mihomo'",
    )
    .run(old, id);
  return id;
}

test('AC-08 并发：另一请求新写入的失败元数据不被旧同内容续期清除', async (t) => {
  const { ctx, race } = await setupSubRace(t);
  const id = await primeStaleSubRaceCache(ctx);
  race.arm();
  const slow = ctx.request('GET', '/sub/sub-race-b3');
  await race.entered;
  const concurrentFail = await ctx.request('GET', '/sub/sub-race-b3');
  assert.equal(concurrentFail.statusCode, 200, concurrentFail.payload);
  assert.equal(concurrentFail.headers['x-subdeck-cache'], 'stale');
  const failedRow = cacheRow(ctx, id);
  assert.ok(failedRow.last_failed_at);
  assert.ok(failedRow.last_error);
  race.release();
  const slowRes = await slow;
  assert.equal(slowRes.statusCode, 200, slowRes.payload);
  assert.equal(slowRes.headers['x-subdeck-cache'], 'fresh');
  const finalRow = cacheRow(ctx, id);
  assert.equal(finalRow.last_failed_at, failedRow.last_failed_at, '并发失败元数据不得被旧续期清除');
  assert.equal(finalRow.last_error, failedRow.last_error);
});

test('AC-05 TVBox 旧版内联源停用标记 partial 并跳过', async (t) => {
  const { ctx } = await setup(t);
  const config = {
    sources: [
      { name: '旧停用源', url: 'https://old-off.example.test/index.json', enabled: false },
      { name: '旧启用源', url: 'https://old-on.example.test/index.json' },
    ],
    customResourceIds: [],
  };
  const created = await ctx.request('POST', '/api/v1/aggregates', {
    body: { name: 'TVBox Legacy Off', slug: 'tvbox-legacy-off-b3', kind: 'tvbox', config },
  });
  assert.equal(created.statusCode, 201, created.payload);
  const res = await ctx.request('GET', '/tvbox/tvbox-legacy-off-b3');
  assert.equal(res.statusCode, 200, res.payload);
  assert.equal(res.headers['x-subdeck-partial'], '1');
  const body = JSON.parse(res.payload) as { urls: Array<{ name: string; url: string }> };
  assert.deepEqual(
    body.urls.map((item) => item.name),
    ['旧启用源'],
  );
  const preview = await ctx.request('POST', '/api/v1/aggregates/preview', {
    body: { name: 'TVBox Legacy Off', kind: 'tvbox', config },
  });
  assert.equal(preview.statusCode, 200, preview.payload);
  assert.ok(
    json(preview).data.warnings.some((item: string) => String(item).includes('停用')),
    preview.payload,
  );
});
