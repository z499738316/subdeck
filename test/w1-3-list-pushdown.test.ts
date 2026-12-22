/*
 * W1-3 AC-02：聚合列表 SQL 下推等价夹具（01 裁决二：SQL 定集合、JS 定搜索）。
 * matchesListQuery 全量参照比对（含排序）+ LIMIT 整行/窄列优先/语句数不增长。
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
import { setupAdmin } from './helpers/b3b-app.ts';
import { seedAggregate } from './helpers/b3b-seed.ts';
import { AGGREGATE_KINDS } from '../src/modules/b3b/aggregates/normalize/constants.js';
import { paginationOf, type PaginationMeta } from '../src/modules/b3b/pagination.js';
import {
  matchesListQuery,
  type AggregateSearchRow,
  type ListPageQuery,
} from '../src/modules/b3b/aggregates/repository.js';
import type { PlatformDatabase } from '../src/types/db.js';

type StatementRecord = { sql: string; method: string; params: unknown[] };
type QuerySeed = Partial<Pick<ListPageQuery, 'kind' | 'enabled' | 'q'>>;
type InjectOptions = { method: string; url: string; headers?: Record<string, string> };
type InjectLike = { statusCode: number; payload: string };
type SpecDraft = {
  slug: string;
  name: string;
  kind: string;
  enabled?: number;
  expires_at?: string | null;
  updated_at?: string;
  hidden?: number;
  config?: Record<string, unknown>;
};
type SeedSpec = Omit<Required<SpecDraft>, 'config'> & { config: string };
type StatsPayload = {
  total: number;
  enabled: number;
  protected: number;
  expired: number;
  kinds: Record<string, number>;
};
type ListPayload = {
  data: Array<Record<string, unknown>>;
  pagination: PaginationMeta;
  meta: { stats: StatsPayload };
};
type TestApp = {
  inject(options: InjectOptions): Promise<InjectLike>;
  close(): Promise<unknown>;
};
interface PushContext {
  app: TestApp;
  db: PlatformDatabase;
  cookie: string;
  statements: StatementRecord[];
  specs: SeedSpec[];
}

const LIST_URL = '/api/v1/aggregates';
const OLDEST = '2025-01-01T00:00:00.000Z';
const PAST = '2026-01-01T00:00:00.000Z';
const FUTURE = '2030-06-01T00:00:00.000Z';
const TIE = '2026-06-01T12:00:00.000Z';
const BAD_DATE = 'not-a-date';
const BASE = (index: number) => new Date(Date.UTC(2026, 4, 1, 0, index)).toISOString();
const DEPS = { deps: { AGGREGATE_KINDS } };
const NARROW_SELECT = 'SELECT id, name, slug, kind, config, enabled FROM';
const SUB_A = { subscriptions: ['Push Member A'] };
const SUB_B = { subscriptions: [{ name: 'Push Member B', interval: 300 }] };
const RULE_PROXY = { ruleType: 'proxy' };
const RULE_TOC = { ruleType: 'toc' };
const OPML = { format: 'opml' };
const RAW = { format: 'raw' };
const BULK = { subscriptions: bulkMembers(22) };

function wrapDatabase(realDb: PlatformDatabase): {
  db: PlatformDatabase;
  statements: StatementRecord[];
} {
  const statements: StatementRecord[] = [];
  const db = new Proxy(realDb, {
    get(target, prop) {
      if (prop === 'prepare') {
        return (sql: string) => {
          const statement = target.prepare(sql);
          return new Proxy(statement, {
            get(stmtTarget, stmtProp) {
              if (stmtProp === 'run' || stmtProp === 'get' || stmtProp === 'all') {
                return (...params: unknown[]) => {
                  statements.push({ sql, method: String(stmtProp), params });
                  const fn = Reflect.get(stmtTarget, stmtProp, stmtTarget) as (
                    ...args: unknown[]
                  ) => unknown;
                  return fn.apply(stmtTarget, params);
                };
              }
              const value = Reflect.get(stmtTarget, stmtProp, stmtTarget);
              return typeof value === 'function' ? value.bind(stmtTarget) : value;
            },
          });
        };
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return { db: db as unknown as PlatformDatabase, statements };
}

function bulkMembers(count: number): Array<Record<string, unknown>> {
  return Array.from({ length: count }, (_, i) => ({ name: `Push Bulk M${i}`, interval: 600 }));
}

/** 27 行夹具：7 类各若干 + 未知类型残留 + 隐藏 + 停用 + 五种到期形态 + 同 updated_at 平局。 */
function seedSpecs(nowIso: string): SeedSpec[] {
  const drafts: SpecDraft[] = [
    { slug: 'p-sub-a', name: 'Push Sub Alpha', kind: 'substore', config: SUB_A },
    { slug: 'p-sub-b', name: 'Push Sub Beta', kind: 'substore', config: SUB_B },
    { slug: 'p-rules-a', name: 'Push Rules Proxy', kind: 'rules', config: RULE_PROXY },
    { slug: 'p-rules-t', name: 'Push Rules Toc', kind: 'rules', config: RULE_TOC },
    { slug: 'p-tvbox', name: 'Push TVBox', kind: 'tvbox' },
    { slug: 'p-ai', name: 'Push AI', kind: 'ai' },
    { slug: 'p-book', name: 'Push Book', kind: 'book_source' },
    { slug: 'p-profile', name: 'Push Profile', kind: 'profile', config: SUB_A },
    { slug: 'p-file-o', name: 'Push File Opml', kind: 'file', config: OPML },
    { slug: 'p-file-r', name: 'Push File Raw', kind: 'file', config: RAW },
    { slug: 'p-legacy', name: 'Push Legacy', kind: 'legacy_kind' },
    { slug: 'p-off', name: 'Push Disabled', kind: 'substore', enabled: 0 },
    { slug: 'p-exp-on', name: 'Push Expired On', kind: 'tvbox', expires_at: PAST },
    { slug: 'p-exp-off', name: 'Push Expired Off', kind: 'ai', enabled: 0, expires_at: PAST },
    { slug: 'p-future', name: 'Push Future', kind: 'rules', expires_at: FUTURE },
    { slug: 'p-now', name: 'Push Now', kind: 'book_source', expires_at: nowIso },
    {
      slug: 'p-badiso',
      name: 'Push Bad Iso',
      kind: 'file',
      config: OPML,
      expires_at: '2026-13-45',
    },
    { slug: 'p-badd', name: 'Push Bad Date', kind: 'profile', config: SUB_A, expires_at: BAD_DATE },
    { slug: 'p-pct', name: 'Push 100% Rate', kind: 'substore' },
    { slug: 'p-under', name: 'Push under_score', kind: 'tvbox' },
    { slug: 'p-ecole', name: 'École primaire', kind: 'ai' },
    { slug: 'p-bulk21', name: 'Push Profile Bulk', kind: 'profile', config: BULK },
    { slug: 'p-tie-0', name: 'Push Tie Zero', kind: 'substore', updated_at: TIE },
    { slug: 'p-tie-1', name: 'Push Tie One', kind: 'tvbox', updated_at: TIE },
    { slug: 'p-tie-2', name: 'Push Tie Two', kind: 'ai', enabled: 0, updated_at: TIE },
    { slug: 'p-keyed', name: 'Push Keyed', kind: 'substore' },
    { slug: 'p-hidden', name: 'Push Hidden', kind: 'substore', hidden: 1, updated_at: TIE },
  ];
  return drafts.map((draft, index) =>
    Object.assign({ enabled: 1, expires_at: null, hidden: 0, updated_at: BASE(index) }, draft, {
      config: JSON.stringify(draft.config || {}),
    }),
  );
}

function seedPushFixture(db: PlatformDatabase, specs: SeedSpec[]): void {
  for (const row of specs) {
    const id = seedAggregate(db, { ...row, created_at: row.updated_at });
    // protected 统计依赖启用密钥：给 p-keyed 补一条启用密钥行。
    if (row.slug === 'p-keyed') {
      db.prepare(
        `INSERT INTO aggregate_access_keys
          (aggregate_id, name, key_cipher, key_hint, key_digest, enabled, is_legacy, created_at, updated_at)
         VALUES (?, 'Push Key', 'cipher', 'hint', ?, 1, 0, ?, ?)`,
      ).run(id, `push-digest-${id}`, PAST, PAST);
    }
  }
}

async function makePushApp(t: TestContext, specs?: SeedSpec[]): Promise<PushContext> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-w1-3-pushdown-'));
  fs.chmodSync(dir, 0o700);
  generateSecretKey(path.join(dir, 'secret.key'));
  const { db: realDb } = initDb({ dataDir: dir });
  const counting = wrapDatabase(realDb);
  const app = (await buildApp({ db: counting.db, dataDir: dir })) as unknown as TestApp;
  const { cookie } = await setupAdmin(app, { username: 'w13push', password: 'w13-push-password' });
  const rows = specs ?? seedSpecs(new Date(Date.now()).toISOString());
  seedPushFixture(counting.db, rows);
  counting.statements.length = 0;
  t.after(async () => {
    await app.close().catch(() => {});
    try {
      realDb.close();
    } catch {
      /* ignore close */
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { app, db: counting.db, cookie, statements: counting.statements, specs: rows };
}

async function requestList(ctx: PushContext, query: string): Promise<ListPayload> {
  ctx.statements.length = 0;
  const headers = { cookie: ctx.cookie };
  const res = await ctx.app.inject({ method: 'GET', url: `${LIST_URL}${query}`, headers });
  assert.equal(res.statusCode, 200, res.payload);
  return JSON.parse(res.payload) as ListPayload;
}

/** JS 全量基线：整行读出、JS 排序（与 API 同口径）、matchesListQuery 过滤。 */
function expectedSlugs(ctx: PushContext, seed: QuerySeed): string[] {
  const rows = ctx.db.prepare('SELECT * FROM aggregates WHERE hidden = 0').all() as Array<
    AggregateSearchRow & { updated_at: string }
  >;
  rows.sort((x, y) => y.updated_at.localeCompare(x.updated_at) || Number(y.id) - Number(x.id));
  const criterion = Object.assign({ q: '', page: 1, pageSize: 500 }, seed) as ListPageQuery;
  return rows.filter((row) => matchesListQuery(DEPS, row, criterion)).map((row) => row.slug);
}

/** 从夹具推导 stats 五组数：protected 固定 1（p-keyed 有 1 条启用密钥）。 */
function expectedStats(specs: SeedSpec[]): StatsPayload {
  const kinds: Record<string, number> = {};
  for (const kind of AGGREGATE_KINDS) kinds[kind] = 0;
  let enabledRaw = 0;
  let expired = 0;
  let expiredEnabled = 0;
  for (const row of specs) {
    if (row.hidden) continue;
    kinds[AGGREGATE_KINDS.includes(row.kind) ? row.kind : 'substore'] += 1;
    if (row.enabled) enabledRaw += 1;
    const at = row.expires_at ? Date.parse(row.expires_at) : NaN;
    if (Number.isFinite(at) && at <= Date.now()) {
      expired += 1;
      if (row.enabled) expiredEnabled += 1;
    }
  }
  const total = specs.filter((row) => !row.hidden).length;
  return { total, enabled: enabledRaw - expiredEnabled, protected: 1, expired, kinds };
}

const slugsOf = (payload: ListPayload): string[] => payload.data.map((item) => String(item.slug));
const aggregateSelects = (statements: StatementRecord[]): StatementRecord[] =>
  statements.filter((item) => item.method !== 'run' && /FROM\s+aggregates\b/i.test(item.sql));
const fullRowSelects = (selects: StatementRecord[]): StatementRecord[] =>
  selects.filter((item) => /rule_ids/.test(item.sql));

test('W1-3 下推：无搜索词分页与 stats 五组数（任何筛选不变/到期边界）', async (t) => {
  const ctx = await makePushApp(t);
  const expected = expectedSlugs(ctx, {});
  const first = await requestList(ctx, '?page=1&pageSize=10');
  assert.deepEqual(slugsOf(first), expected.slice(0, 10));
  assert.deepEqual(first.pagination, paginationOf({ page: 1, pageSize: 10, total: 26 }));
  const last = await requestList(ctx, '?page=3&pageSize=10');
  assert.deepEqual(slugsOf(last), expected.slice(20));
  assert.equal(last.pagination.hasMore, false);
  const beyond = await requestList(ctx, '?page=4&pageSize=10');
  assert.deepEqual(beyond.data, []);
  assert.equal(beyond.pagination.total, 26);
  const stats = expectedStats(ctx.specs);
  assert.deepEqual(beyond.meta.stats, stats);
  const urls = [
    '?',
    '?kind=tvbox',
    '?enabled=off',
    '?q=Push',
    '?kind=substore&enabled=on&q=%2Fsub%2F',
  ];
  for (const url of urls) {
    const res = await requestList(ctx, `${url}&pageSize=5`);
    assert.deepEqual(res.meta.stats, stats, url);
  }
  const kindsSum = Object.values(stats.kinds).reduce((sum, n) => sum + n, 0);
  assert.equal(kindsSum, stats.total, 'kinds 之和=总数');
  assert.equal(stats.expired, 3, '恰到期+过去到期计入；2026-13-45 与 not-a-date 不计入');
  assert.equal(stats.protected, 1, 'protected 只计有启用密钥的可见聚合');
  assert.equal(stats.enabled, 21, '启用原始数 23 扣掉启用且到期 2 行（p-exp-on/p-now）');
  const empty = await makePushApp(t, []);
  const none = await requestList(empty, '?page=1&pageSize=10');
  assert.deepEqual(none.data, []);
  assert.deepEqual(none.pagination, paginationOf({ page: 1, pageSize: 10, total: 0 }));
});

test('W1-3 下推：kind/enabled 过滤与基线等价（substore 含残留行/到期无关）', async (t) => {
  const ctx = await makePushApp(t);
  for (const kind of AGGREGATE_KINDS) {
    const res = await requestList(ctx, `?kind=${kind}&pageSize=100`);
    assert.deepEqual(slugsOf(res), expectedSlugs(ctx, { kind }), kind);
  }
  const substore = slugsOf(await requestList(ctx, '?kind=substore&pageSize=100'));
  assert.ok(substore.includes('p-legacy'), '未知类型残留行应归订阅聚合桶');
  const headers = { cookie: ctx.cookie };
  const bad = await ctx.app.inject({ method: 'GET', url: `${LIST_URL}?kind=legacy_kind`, headers });
  assert.equal(bad.statusCode, 422);
  assert.equal(JSON.parse(bad.payload).error.code, 'validation_failed');
  for (const enabled of ['on', 'off', 'all']) {
    const res = await requestList(ctx, `?enabled=${enabled}&pageSize=100`);
    assert.deepEqual(slugsOf(res), expectedSlugs(ctx, { enabled }), enabled);
  }
  const on = slugsOf(await requestList(ctx, '?enabled=on&pageSize=100'));
  assert.ok(!on.includes('p-off'), '停用但未到期不入 enabled=on');
  assert.ok(on.includes('p-exp-on'), '启用但已到期仍出现在 enabled=on（筛选与到期无关）');
  assert.ok(on.includes('p-now'), '恰到期启用行仍出现在 enabled=on');
  const off = slugsOf(await requestList(ctx, '?enabled=off&pageSize=100')).sort();
  assert.deepEqual(off, ['p-exp-off', 'p-off', 'p-tie-2'].sort(), 'off 只含停用行');
});

test('W1-3 下推：搜索名称/slug/路径/成员/组合翻页/大小写折叠/字面 % _ 与基线等价', async (t) => {
  const ctx = await makePushApp(t);
  const cases = ['Push TVBox', 'p-rules-a', '/rules/proxy/', '/rules/tocrule/', '/profile/'];
  const extra = ['/opml/', '/sub/', 'Push Member A', 'Push Member B', 'Push Bulk M19'];
  for (const q of [...cases, ...extra]) {
    const res = await requestList(ctx, `?pageSize=100&q=${encodeURIComponent(q)}`);
    assert.deepEqual(slugsOf(res), expectedSlugs(ctx, { q }), q);
  }
  const subPaths = slugsOf(await requestList(ctx, '?pageSize=100&q=%2Fsub%2F'));
  assert.ok(subPaths.includes('p-legacy'), '残留行公开路径 /sub/ 应可搜索');
  const bulk20 = await requestList(ctx, '?pageSize=100&q=Push%20Bulk%20M20');
  assert.equal(bulk20.pagination.total, 0, '第 21 个成员不参与搜索');
  const bulk19 = slugsOf(await requestList(ctx, '?pageSize=100&q=Push%20Bulk%20M19'));
  assert.deepEqual(bulk19, ['p-bulk21'], '前 20 个成员参与搜索');
  const comboSeed: QuerySeed = { kind: 'rules', enabled: 'on', q: 'rules' };
  const combo = expectedSlugs(ctx, comboSeed);
  assert.ok(combo.length >= 2, `夹具应多行命中：${combo.join(',')}`);
  const page1 = await requestList(ctx, '?kind=rules&enabled=on&q=rules&page=1&pageSize=1');
  assert.deepEqual(slugsOf(page1), combo.slice(0, 1));
  assert.equal(page1.pagination.total, combo.length);
  const page2 = await requestList(ctx, '?kind=rules&enabled=on&q=rules&page=2&pageSize=1');
  assert.deepEqual(slugsOf(page2), combo.slice(1, 2));
  assert.equal(page2.pagination.hasMore, combo.length > 2);
  const folded: Array<{ q: string; slugs: string[]; label: string }> = [
    { q: 'ÉCO', slugs: ['p-ecole'], label: '非 ASCII 大小写折叠' },
    { q: '100%', slugs: ['p-pct'], label: '% 按字面匹配' },
    { q: 'under_score', slugs: ['p-under'], label: '_ 按字面匹配' },
    { q: '  Push TVBox  ', slugs: ['p-tvbox'], label: '首尾空白被忽略' },
  ];
  for (const item of folded) {
    const res = await requestList(ctx, `?pageSize=100&q=${encodeURIComponent(item.q)}`);
    assert.deepEqual(slugsOf(res), item.slugs, item.label);
  }
  // q 上界 100 由 HTTP 契约 maxLength 兜底：101 字符在入口被拒（422）；
  // parseAggregateListQuery 的截断只对非 HTTP 调用方兜底，不经此 API 路径。
  const over = encodeURIComponent('Push TVBox'.padEnd(101, 'y'));
  const headers = { cookie: ctx.cookie };
  const rejected = await ctx.app.inject({ method: 'GET', url: `${LIST_URL}?q=${over}`, headers });
  assert.equal(rejected.statusCode, 422, '契约拒绝超长 q');
  const full = encodeURIComponent('Push TVBox'.padEnd(100, 'y'));
  const boundary = await requestList(ctx, `?pageSize=100&q=${full}`);
  assert.equal(boundary.pagination.total, 0, '100 字符上界可正常处理且无命中');
});

test('W1-3 下推：语句形状（无搜索带 LIMIT 整行、搜索窄列优先、数量不随行数增长）', async (t) => {
  const ctx = await makePushApp(t);
  const first = await requestList(ctx, '?page=1&pageSize=5');
  const fullRows = fullRowSelects(aggregateSelects(ctx.statements));
  assert.equal(fullRows.length, 1, '整行查询应只有当前页一条');
  assert.ok(/LIMIT\s+\?/i.test(fullRows[0].sql), fullRows[0].sql);
  assert.equal(Number(fullRows[0].params.at(-2)), 5, 'LIMIT 绑定 pageSize');
  const selectsBefore = ctx.statements.length;
  for (let index = 0; index < 10; index += 1) {
    seedAggregate(ctx.db, { slug: `p-extra-${index}`, kind: 'substore', updated_at: OLDEST });
  }
  const second = await requestList(ctx, '?page=1&pageSize=5');
  assert.deepEqual(slugsOf(second), slugsOf(first), '旧行更晚时首页内容不变');
  assert.equal(second.pagination.total, 36);
  assert.equal(ctx.statements.length, selectsBefore, '总语句数不随总行数增长');
  assert.equal(fullRowSelects(aggregateSelects(ctx.statements)).length, 1);
  const search = await requestList(ctx, '?q=Push&page=1&pageSize=5');
  assert.equal(search.data.length, 5);
  const selects = aggregateSelects(ctx.statements);
  const inIndex = selects.findIndex((item) => /WHERE\s+id\s+IN\s*\(/i.test(item.sql));
  assert.ok(inIndex > 0, '搜索分支应有按页 id 批量整行查询');
  const narrow = selects.slice(0, inIndex);
  const narrowOnly = narrow.every((item) => !/rule_ids/.test(item.sql));
  assert.ok(narrowOnly, '整行查询不得出现在 id IN 之前');
  const hasNarrow = narrow.some((item) => item.sql.startsWith(NARROW_SELECT));
  assert.ok(hasNarrow, '应有窄列候选查询');
  const pageFullRows = fullRowSelects(selects);
  assert.equal(pageFullRows.length, 1, '整行查询只有页内批量一条');
  assert.ok(/WHERE\s+id\s+IN\s*\(/i.test(pageFullRows[0].sql), '整行查询按 id IN');
  const limitRows = selects.filter((item) => /LIMIT\s+\?/i.test(item.sql));
  assert.deepEqual(limitRows, [], '搜索分支不应有 LIMIT 整行查询');
});

test('W1-3 下推：matchesListQuery 全量参照与 API 逐值比对（含排序）', async (t) => {
  const ctx = await makePushApp(t);
  const combos: QuerySeed[] = [{ q: 'push' }, { q: 'PUSH', enabled: 'on' }];
  const more: QuerySeed[] = [
    { kind: 'substore', q: '/sub/' },
    { kind: 'file', enabled: 'off', q: 'file' },
  ];
  const extra: QuerySeed[] = [{ enabled: 'on', q: 'ÉCO' }, {}];
  for (const seed of [...combos, ...more, ...extra]) {
    const params = new URLSearchParams({ pageSize: '200' });
    if (seed.kind) params.set('kind', seed.kind);
    if (seed.enabled) params.set('enabled', seed.enabled);
    if (seed.q) params.set('q', seed.q);
    const res = await requestList(ctx, `?${params.toString()}`);
    const expected = expectedSlugs(ctx, seed);
    assert.deepEqual(slugsOf(res), expected, JSON.stringify(seed));
    assert.equal(res.pagination.total, expected.length, JSON.stringify(seed));
  }
});
