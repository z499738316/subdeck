/*
 * W1-3 AC-03：订阅列表与 overview 批量 enrich（01 裁决三：引擎 /api/subs 无过滤/分页
 * 参数，SQL 下推不可行，先过滤分页后对页内行批量 enrich）。
 * 断言：list 单请求只拉一次无参数引擎快照；响应与旧口径逐字段等价；本地查询数恒定。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { initDb } from '../src/platform/db.js';
import { generateSecretKey } from '../src/platform/crypto.js';
import { buildApp } from '../src/composition/fastify-app.js';
import { startSubstoreStub } from './helpers/b3b-stubs.ts';
import { closeB3b, setupAdmin } from './helpers/b3b-app.ts';
import {
  seedAggregate,
  seedSubscriptionAccessToken,
  seedSubscriptionState,
} from './helpers/b3b-seed.ts';
import { writePendingCleanup } from '../src/modules/b3b/subscriptions/repository.js';
import { subscriptionIdForName } from '../src/modules/b3b/subscription-id.js';
import type { PlatformDatabase } from '../src/types/db.js';

type HttpResult = {
  statusCode: number;
  payload: string;
  headers: Record<string, string | string[] | undefined>;
};
type InjectOptions = { method: string; url: string; headers?: Record<string, string> };
type TestApp = {
  inject(options: InjectOptions): Promise<HttpResult>;
  close(): Promise<unknown>;
};
type StatementRecord = { sql: string; method: string; params: unknown[] };
type AnyFn = (...args: unknown[]) => unknown;
type SubstoreStub = Awaited<ReturnType<typeof startSubstoreStub>>;
type ListContext = {
  app: TestApp;
  db: PlatformDatabase;
  cookie: string;
  statements: StatementRecord[];
  stub: SubstoreStub;
};
type CountingDatabase = { db: PlatformDatabase; statements: StatementRecord[] };
type Pagination = {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  hasMore: boolean;
};
type ListPayload = { data: Array<Record<string, unknown>>; pagination: Pagination };
type OverviewPayload = {
  configured: boolean;
  reachable: boolean;
  collections: unknown[];
  subscriptions: Array<Record<string, unknown>>;
  error: string;
};

const FIXED_TIME = '2026-01-02T03:04:05.000Z';
const ALPHA_TOKEN = 'alpha-token-0123456789';
const ALPHA_LINK_SLUG = 'w13s-alpha-link';
const PENDING_RAW = { name: 'pending-one', source: 'remote' };

function valuesOf(items: Array<Record<string, unknown>>, key: string): string[] {
  return items.map((item) => String(item[key]));
}

function paginationOf(page: number, pageSize: number, total: number): Pagination {
  return {
    page,
    pageSize,
    total,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
    hasMore: page * pageSize < total,
  };
}

function wrapDatabase(realDb: PlatformDatabase): CountingDatabase {
  const statements: StatementRecord[] = [];
  const db = new Proxy(realDb, {
    get(target, prop) {
      if (prop !== 'prepare') {
        const value = Reflect.get(target, prop, target);
        return typeof value === 'function' ? value.bind(target) : value;
      }
      return (sql: string) => {
        const statement = target.prepare(sql);
        return new Proxy(statement, {
          get(stmtTarget, stmtProp) {
            if (stmtProp !== 'run' && stmtProp !== 'get' && stmtProp !== 'all') {
              const value = Reflect.get(stmtTarget, stmtProp, stmtTarget);
              return typeof value === 'function' ? value.bind(stmtTarget) : value;
            }
            return (...params: unknown[]) => {
              statements.push({ sql, method: String(stmtProp), params });
              const fn = Reflect.get(stmtTarget, stmtProp, stmtTarget) as AnyFn;
              return fn.apply(stmtTarget, params);
            };
          },
        });
      };
    },
  });
  return { db: db as unknown as PlatformDatabase, statements };
}

function engineSubscriptions(): Array<Record<string, unknown>> {
  return [
    { name: '', displayName: 'Empty', source: 'remote', url: 'https://empty.example.test/x' },
    { name: '   ', displayName: 'Blank', source: 'remote', url: 'https://blank.example.test/x' },
    {
      name: ' 北 ',
      displayName: 'North Display',
      source: 'remote',
      url: 'https://north.example.test/sub',
    },
    {
      name: 'alpha',
      displayName: 'Alpha Show',
      remark: 'first remark',
      source: 'remote',
      url: 'HTTPS://ALPHA.Example.Test/alpha',
    },
    { name: 'beta', source: 'remote', url: 'https://beta.example.test/beta' },
    { name: 'gamma', displayName: 'Gamma 本地', source: 'local', content: 'x' },
  ];
}

function seedLocalSubscriptions(db: PlatformDatabase, key: Buffer): void {
  seedSubscriptionState(db, ' 北 ', 0);
  seedSubscriptionState(db, 'alpha', 0);
  seedAggregate(db, {
    slug: ALPHA_LINK_SLUG,
    name: 'alpha · 订阅链接',
    kind: 'substore',
    hidden: 1,
    config: JSON.stringify({ subscriptions: ['alpha'] }),
  });
  seedSubscriptionAccessToken(db, key, 'alpha', ALPHA_TOKEN);
  // 坏密文：解密失败按无令牌。
  db.prepare(
    'INSERT INTO subscription_access_tokens (name, secret_encrypted, updated_at) VALUES (?, ?, ?)',
  ).run('beta', 'v1.corrupted-payload', FIXED_TIME);
  // 空串令牌：解密为空按无令牌。
  seedSubscriptionAccessToken(db, key, 'gamma', '');
}

async function makeContext(
  t: TestContext,
  options: { pending?: boolean; configured?: boolean } = {},
): Promise<ListContext> {
  const stub = await startSubstoreStub({ subscriptions: engineSubscriptions() });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-w13s-'));
  fs.chmodSync(dir, 0o700);
  const key = generateSecretKey(path.join(dir, 'secret.key'));
  const { db: realDb } = initDb({ dataDir: dir });
  const counting = wrapDatabase(realDb);
  const app = (await buildApp({
    db: counting.db,
    dataDir: dir,
    substoreBaseUrl: options.configured === false ? '' : stub.url,
  })) as unknown as TestApp;
  const { cookie } = await setupAdmin(app, { username: 'w13subs', password: 'w13-subs-password' });
  seedLocalSubscriptions(counting.db, key);
  if (options.pending) {
    writePendingCleanup(counting.db, { names: ['pending-one'], hiddenIds: [] }, FIXED_TIME);
    stub.state.subscriptions.push(PENDING_RAW);
    // 引擎删除失败 → 待清理标记保留，列表过滤口径才可见。
    stub.state.failure = { status: 500, method: 'DELETE', pathPrefix: '/api/sub/' };
  }
  counting.statements.length = 0;
  t.after(async () => {
    await closeB3b({ app, db: realDb, dir });
    await stub.close();
  });
  return { app, db: counting.db, cookie, statements: counting.statements, stub };
}

function injectGet(ctx: ListContext, url: string): Promise<HttpResult> {
  return ctx.app.inject({ method: 'GET', url, headers: { cookie: ctx.cookie } });
}

async function getList(ctx: ListContext, url: string): Promise<ListPayload & { res: HttpResult }> {
  const res = await injectGet(ctx, url);
  return { res, ...(JSON.parse(res.payload) as ListPayload) };
}

function selectsOf(ctx: ListContext): StatementRecord[] {
  return ctx.statements.filter((item) => item.method !== 'run' && /^\s*SELECT\b/i.test(item.sql));
}

function selectCount(selects: StatementRecord[], pattern: RegExp): number {
  return selects.filter((item) => pattern.test(item.sql)).length;
}

function expectedView(overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    id: '',
    name: '',
    displayName: '',
    remark: '',
    source: 'remote',
    host: '',
    tag: [],
    noCache: false,
    noFlow: false,
    mergeSources: '',
    processCount: 0,
    enabled: true,
    link: null,
    hasAccessToken: false,
    ...overrides,
  };
}

function expectedViews(linkId: number): Array<Record<string, unknown>> {
  const views: Record<string, Record<string, unknown>> = {
    北: expectedView({
      id: subscriptionIdForName('北'),
      name: '北',
      displayName: 'North Display',
      host: 'north.example.test',
      enabled: false,
    }),
    alpha: expectedView({
      id: subscriptionIdForName('alpha'),
      name: 'alpha',
      displayName: 'Alpha Show',
      remark: 'first remark',
      host: 'alpha.example.test',
      enabled: false,
      hasAccessToken: true,
      link: {
        id: linkId,
        slug: ALPHA_LINK_SLUG,
        name: 'alpha · 订阅链接',
        publicPath: `/sub/${ALPHA_LINK_SLUG}`,
      },
    }),
    beta: expectedView({
      id: subscriptionIdForName('beta'),
      name: 'beta',
      host: 'beta.example.test',
    }),
    gamma: expectedView({
      id: subscriptionIdForName('gamma'),
      name: 'gamma',
      displayName: 'Gamma 本地',
      source: 'local',
    }),
  };
  return ['北', 'alpha', 'beta', 'gamma'].map((name) => views[name] as Record<string, unknown>);
}

function alphaLinkId(ctx: ListContext): number {
  const row = ctx.db.prepare('SELECT id FROM aggregates WHERE slug = ?').get(ALPHA_LINK_SLUG) as {
    id: number;
  };
  return Number(row.id);
}

function assertBatchEnrichQueries(selects: StatementRecord[], tokenNames: number): void {
  assert.equal(selectCount(selects, /FROM subscription_states/i), 1, '订阅状态整表一次');
  assert.equal(
    selectCount(selects, /FROM aggregates a WHERE a\.kind = 'substore' AND a\.hidden = 1/i),
    1,
    '隐藏链接一次',
  );
  const tokens = selects.filter((item) => /FROM subscription_access_tokens/i.test(item.sql));
  assert.equal(tokens.length, 1, '令牌批量一次');
  assert.ok(/WHERE name IN \(/i.test(tokens[0].sql), tokens[0].sql);
  assert.equal(tokens[0].params.length, tokenNames, '只查页内名称');
  assert.equal(selectCount(selects, /FROM app_meta/i), 2, '待清理恰好读两次（对账 + 列表）');
}

test('AC-03 列表等价：过滤/搜索/排序/分页五值/越界页与字段口径逐字段一致', async (t) => {
  const ctx = await makeContext(t, { pending: true });
  const expected = expectedViews(alphaLinkId(ctx));
  const full = await getList(ctx, '/api/v1/subscriptions?page=1&pageSize=50');
  assert.equal(full.res.statusCode, 200, full.res.payload);
  assert.equal(String(full.res.headers['cache-control']), 'no-store');
  assert.deepEqual(valuesOf(full.data, 'name'), ['北', 'alpha', 'beta', 'gamma']);
  assert.deepEqual(full.data, expected);
  assert.deepEqual(full.pagination, paginationOf(1, 50, 4));
  const page2 = await getList(ctx, '/api/v1/subscriptions?page=2&pageSize=2');
  assert.deepEqual(valuesOf(page2.data, 'name'), ['beta', 'gamma']);
  assert.deepEqual(page2.pagination, paginationOf(2, 2, 4));
  const beyond = await getList(ctx, '/api/v1/subscriptions?page=3&pageSize=2');
  assert.deepEqual(beyond.data, []);
  assert.equal(beyond.pagination.total, 4, '越界页 total 不变');
  const cases: Array<[string, string[]]> = [
    ['ALPHA', ['alpha']],
    ['Alpha Show', ['alpha']],
    ['first remark', ['alpha']],
    ['beta.example.test', ['beta']],
    ['north', ['北']],
    [encodeURIComponent('gamma 本地'), ['gamma']],
    ['empty', []],
    ['blank', []],
    ['pending-one', []],
  ];
  for (const [q, names] of cases) {
    const body = await getList(ctx, `/api/v1/subscriptions?pageSize=50&q=${q}`);
    assert.equal(body.res.statusCode, 200, `q=${q}: ${body.res.payload}`);
    assert.deepEqual(valuesOf(body.data, 'name'), names, `q=${q} 结果`);
    assert.equal(body.pagination.total, names.length, `q=${q} total`);
  }
});

test('AC-03 查询数与引擎快照：单请求一次无参数引擎列表，本地查询数恒定', async (t) => {
  const ctx = await makeContext(t);
  const engineWindow = ctx.stub.requests.length;
  const small = await getList(ctx, '/api/v1/subscriptions?page=1&pageSize=1');
  assert.equal(small.res.statusCode, 200, small.res.payload);
  const engineCalls = ctx.stub.requests.slice(engineWindow);
  const subsCalls = engineCalls.filter((item) => item.path === '/api/subs');
  assert.equal(subsCalls.length, 1, '引擎列表只拉一次');
  assert.equal(subsCalls[0]?.method, 'GET');
  assert.equal(subsCalls[0]?.query, '', '引擎接口不带分页/过滤参数');
  const smallSelects = selectsOf(ctx);
  ctx.statements.length = 0;
  const large = await getList(ctx, '/api/v1/subscriptions?page=1&pageSize=50');
  assert.equal(large.res.statusCode, 200, large.res.payload);
  const largeSelects = selectsOf(ctx);
  assertBatchEnrichQueries(smallSelects, 1);
  assertBatchEnrichQueries(largeSelects, 4);
  assert.equal(largeSelects.length, smallSelects.length, '本地 SELECT 数恒定');
  ctx.stub.state.subscriptions.push(
    ...Array.from({ length: 30 }, (_, index) => ({
      name: `extra-${String(index).padStart(2, '0')}`,
      source: 'remote',
      url: `https://extra.example.test/${index}`,
    })),
  );
  ctx.statements.length = 0;
  const grown = await getList(ctx, '/api/v1/subscriptions?page=1&pageSize=1');
  assert.equal(grown.res.statusCode, 200, grown.res.payload);
  assert.equal(grown.pagination.total, 34, '总数随订阅增长');
  const grownSelects = selectsOf(ctx);
  assert.equal(grownSelects.length, smallSelects.length, '订阅总数增长后查询数不变');
  assertBatchEnrichQueries(grownSelects, 1);
  ctx.stub.state.subscriptions.push(
    { name: 'dup', displayName: 'Dup 1', source: 'remote', url: 'https://dup.example.test/1' },
    { name: ' dup ', displayName: 'Dup 2', source: 'remote', url: 'https://dup.example.test/2' },
  );
  const stable = await getList(ctx, '/api/v1/subscriptions?pageSize=50');
  assert.equal(stable.res.statusCode, 200, stable.res.payload);
  const stableNames = valuesOf(stable.data, 'name');
  const dupStart = stableNames.indexOf('dup');
  assert.deepEqual(stableNames.slice(dupStart, dupStart + 2), ['dup', 'dup'], 'trim 同名相邻');
  const dupItems = stable.data.slice(dupStart, dupStart + 2);
  assert.deepEqual(valuesOf(dupItems, 'displayName'), ['Dup 1', 'Dup 2'], '稳定排序保留引擎顺序');
  const again = await getList(ctx, '/api/v1/subscriptions?pageSize=50');
  assert.deepEqual(valuesOf(again.data, 'name'), stableNames, '重复请求顺序一致');
});

test('AC-03 overview：可达批量 enrich、不可达本地回退、引擎未配置 503', async (t) => {
  const ctx = await makeContext(t);
  const ok = await injectGet(ctx, '/api/v1/subscriptions/overview');
  assert.equal(ok.statusCode, 200, ok.payload);
  const data = (JSON.parse(ok.payload) as { data: OverviewPayload }).data;
  assert.equal(data.configured, true);
  assert.equal(data.reachable, true);
  assert.equal(data.error, '');
  assert.deepEqual(data.subscriptions, expectedViews(alphaLinkId(ctx)));
  assertBatchEnrichQueries(selectsOf(ctx), 4);

  ctx.stub.state.failure = { status: 500, body: 'engine down' };
  ctx.statements.length = 0;
  const down = await injectGet(ctx, '/api/v1/subscriptions/overview');
  assert.equal(down.statusCode, 200, down.payload);
  const downData = (JSON.parse(down.payload) as { data: OverviewPayload }).data;
  assert.equal(downData.reachable, false);
  assert.equal(downData.error, '无法连接订阅引擎');
  assert.deepEqual(valuesOf(downData.subscriptions, 'name'), ['北', 'alpha', 'beta', 'gamma']);
  const alpha = downData.subscriptions.find((item) => item.name === 'alpha');
  assert.equal(alpha?.enabled, false, '本地回退同样批量 enrich（停用状态）');
  assert.equal(alpha?.hasAccessToken, true);
  const beta = downData.subscriptions.find((item) => item.name === 'beta');
  assert.equal(beta?.hasAccessToken, false, '坏密文按无令牌');

  const bare = await makeContext(t, { configured: false });
  const denied = await getList(bare, '/api/v1/subscriptions');
  assert.equal(denied.res.statusCode, 503, denied.res.payload);
  const deniedBody = JSON.parse(denied.res.payload) as { error: { code: string } };
  assert.equal(deniedBody.error.code, 'unavailable');
  const bareOverview = await injectGet(bare, '/api/v1/subscriptions/overview');
  assert.equal(bareOverview.statusCode, 200, bareOverview.payload);
  const bareData = (JSON.parse(bareOverview.payload) as { data: OverviewPayload }).data;
  assert.equal(bareData.configured, false);
  assert.equal(bareData.reachable, false);
  assert.deepEqual(valuesOf(bareData.subscriptions, 'name'), ['北', 'alpha', 'beta', 'gamma']);
});
