/*
 * W1-3：管理端聚合列表先过滤/分页再 enrich，共享关联数据批量 Map 加载。
 * 夹具 60 可见聚合（7 种 kind、含停用/密钥/缓存/统计）+ 4 隐藏聚合；
 * 断言分页/过滤/排序/字段/统计与基线等价，查询数不随总行数增长且只 enrich 当前页。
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
import {
  seedAggregate,
  seedAiResource,
  seedResource,
  seedSubscriptionState,
  seedUpstreamKey,
  seedVersion,
} from './helpers/b3b-seed.ts';
import type { PlatformDatabase } from '../src/types/db.js';

interface InjectResult {
  statusCode: number;
  payload: string;
  headers: Record<string, string | string[] | undefined>;
}
interface InjectOptions {
  method: string;
  url: string;
  headers?: Record<string, string>;
  payload?: string;
}
interface TestApp {
  inject(options: InjectOptions): Promise<InjectResult>;
  close(): Promise<unknown>;
}
interface StatementRecord {
  sql: string;
  method: string;
  params: unknown[];
}
interface CountingDatabase {
  db: PlatformDatabase;
  statements: StatementRecord[];
}
interface ListResources {
  rules: number[];
  ai: number[];
  book: number[];
  raw: number[];
  opml: number[];
  tvbox: number[];
}
interface AggMeta {
  index: number;
  id: number;
  slug: string;
  name: string;
  kind: string;
  updatedAt: string;
  publicPath: string;
  subscriptions: string[];
  ruleIds: number[];
  keyCount: number;
  enabledKeyCount: number;
  expectedStats: Record<string, unknown>;
}
interface ListFixture {
  metaList: AggMeta[];
  resources: ListResources;
  profileSubs: string[];
}
interface ListAppContext {
  app: TestApp;
  db: PlatformDatabase;
  cookie: string;
  statements: StatementRecord[];
  fixture: ListFixture;
}
interface ListPayload {
  data: Array<Record<string, unknown>>;
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
    hasMore: boolean;
  };
  meta: { formats: unknown[] };
}

const KINDS = ['substore', 'rules', 'tvbox', 'ai', 'book_source', 'profile', 'file'] as const;
const VISIBLE_COUNT = 60;
const FIXED_TIME = '2026-01-01T12:00:00.000Z';
const TVBOX_CACHE_TIME = '2026-01-01T13:00:00.000Z';
const HIDDEN_SLUGS = ['l-hidden-0', 'l-hidden-1', 'l-hidden-2', 'l-hidden-3'];
const PROFILE_SUB_ENABLED = [true, false, true, false, true];

function wrapDatabase(realDb: PlatformDatabase): CountingDatabase {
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

function seedListRuleResources(db: PlatformDatabase, key: Buffer) {
  const rules = Array.from({ length: 10 }, (_, index) =>
    seedResource(db, {
      slug: `l-rule-${index}`,
      name: `List Rule ${index}`,
      kind: 'rules',
      content: 'DOMAIN,list.example.test,PROXY\n',
      enabled: index % 3 === 0 ? 0 : 1,
    }),
  );
  const ai = Array.from({ length: 3 }, (_, index) =>
    seedAiResource(db, {
      slug: `l-ai-${index}`,
      name: `List AI ${index}`,
      enabled: index === 2 ? 0 : 1,
      ai_models: JSON.stringify([
        { model: `list-model-${index}`, enabled: true, type: 'chat' },
        { model: `list-model-${index}-off`, enabled: index === 1 ? 0 : 1, type: 'chat' },
      ]),
    }),
  );
  seedUpstreamKey(db, key, ai[0], 'list-upstream-key-0', { enabled: 1 });
  seedUpstreamKey(db, key, ai[0], 'list-upstream-key-0b', { enabled: 0 });
  return { rules, ai };
}

function seedListFileResources(db: PlatformDatabase) {
  const book = Array.from({ length: 4 }, (_, index) =>
    seedResource(db, {
      slug: `l-book-${index}`,
      name: `List Book ${index}`,
      kind: 'legado_book_source',
      content: JSON.stringify([
        { bookSourceName: `LB${index}`, bookSourceUrl: `https://book.example/${index}` },
      ]),
      enabled: index === 3 ? 0 : 1,
    }),
  );
  const raw = Array.from({ length: 2 }, (_, index) =>
    seedResource(db, {
      slug: `l-raw-${index}`,
      name: `List Raw ${index}`,
      kind: 'raw',
      content: `raw content ${index}\n`,
      enabled: 1,
    }),
  );
  const opml = Array.from({ length: 2 }, (_, index) =>
    seedResource(db, {
      slug: `l-opml-${index}`,
      name: `List Opml ${index}`,
      kind: 'opml',
      content: JSON.stringify({
        version: 1,
        title: `T${index}`,
        feeds: [{ title: `F${index}`, xmlUrl: `https://feed.example/${index}.xml` }],
      }),
      enabled: index === 1 ? 0 : 1,
    }),
  );
  const tvbox = [
    seedResource(db, {
      slug: 'l-tvbox-0',
      name: 'List TVBox 0',
      kind: 'tvbox_json',
      content: JSON.stringify({ sites: [], lives: [], urls: [] }),
      enabled: 1,
    }),
  ];
  return { book, raw, opml, tvbox };
}

function seedListResources(db: PlatformDatabase, key: Buffer): ListResources {
  return { ...seedListRuleResources(db, key), ...seedListFileResources(db) };
}

function seedProfileSubscriptions(db: PlatformDatabase): string[] {
  const names = Array.from({ length: 5 }, (_, index) => `List Profile Sub ${index}`);
  for (const [index, name] of names.entries()) {
    seedSubscriptionState(db, name, PROFILE_SUB_ENABLED[index] || false);
  }
  return names;
}

function aiAggregateConfig(index: number, resources: ListResources) {
  const slot = index % 3;
  return {
    config: {
      mode: 'primary_backup',
      targets: [
        {
          resourceId: resources.ai[slot],
          model: `list-model-${slot}`,
          type: 'chat',
          mapping: `list-model-${slot}`,
          priority: 10,
          weight: 10,
        },
      ],
    },
    ruleIds: [] as number[],
    subscriptions: [] as string[],
  };
}

function profileAggregateConfig(
  index: number,
  resources: ListResources,
  profileSubs: string[],
  ruleAggId: number | null,
) {
  const subscriptions = [profileSubs[index % 5], profileSubs[(index + 1) % 5]];
  const rules: Array<Record<string, unknown>> = [
    { type: 'resource', id: resources.rules[1], interval: 86400 },
  ];
  if (ruleAggId) rules.push({ type: 'aggregate', id: ruleAggId, interval: 86400 });
  return {
    config: {
      subscriptions,
      rules,
      groups: [{ name: 'PROXY', type: 'select', members: [{ type: 'builtin', name: 'DIRECT' }] }],
      settings: {},
      final: 'PROXY',
    },
    ruleIds: [] as number[],
    subscriptions,
  };
}

function listAggregateConfig(
  index: number,
  kind: string,
  resources: ListResources,
  profileSubs: string[],
  ruleAggId: number | null,
): { config: Record<string, unknown>; ruleIds: number[]; subscriptions: string[] } {
  if (kind === 'substore') {
    const subscriptions = [`Unique Sub ${index}`];
    return { config: { subscriptions }, ruleIds: [], subscriptions };
  }
  if (kind === 'rules') {
    const ruleIds = [resources.rules[index % 10], resources.rules[(index + 1) % 10]];
    return {
      config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
      ruleIds,
      subscriptions: [],
    };
  }
  if (kind === 'tvbox') {
    return {
      config: {
        customResourceIds: [resources.tvbox[0]],
        sources: [{ name: `src-${index}`, url: 'https://tvbox.example/index.json', enabled: true }],
      },
      ruleIds: [],
      subscriptions: [],
    };
  }
  if (kind === 'ai') return aiAggregateConfig(index, resources);
  if (kind === 'book_source') {
    const all = index % 2 === 0;
    return {
      config: {
        mode: all ? 'all' : 'selected',
        resourceIds: all ? [] : [resources.book[0], resources.book[1]],
        healthFilter: 'all',
      },
      ruleIds: [],
      subscriptions: [],
    };
  }
  if (kind === 'profile') {
    return profileAggregateConfig(index, resources, profileSubs, ruleAggId);
  }
  const format = index % 2 === 0 ? 'opml' : 'raw';
  const resourceIds = format === 'opml' ? resources.opml : resources.raw;
  return { config: { format, resourceIds }, ruleIds: [], subscriptions: [] };
}

function expectedStatsFor(
  index: number,
  kind: string,
  config: Record<string, unknown>,
): Record<string, unknown> {
  if (kind === 'substore') return { formats: 14, subscriptions: 1 };
  if (kind === 'rules') {
    const first = resourcesEnabled(index % 10);
    const second = resourcesEnabled((index + 1) % 10);
    return {
      ruleType: 'proxy',
      rules: 2,
      enabledRules: (first ? 1 : 0) + (second ? 1 : 0),
      behavior: 'classical',
      format: 'text',
    };
  }
  if (kind === 'tvbox') {
    return { sources: 1, enabledSources: 1, customResources: 1, enabledCustomResources: 1 };
  }
  if (kind === 'ai') {
    const slot = index % 3;
    return {
      mode: 'primary_backup',
      targets: 1,
      enabledTargets: slot === 2 ? 0 : 1,
      healthy: slot === 0 ? 1 : 0,
    };
  }
  if (kind === 'book_source') {
    const all = config.mode === 'all';
    return {
      mode: all ? 'all' : 'selected',
      healthFilter: 'all',
      resources: all ? 4 : 2,
      enabledResources: all ? 3 : 2,
    };
  }
  if (kind === 'profile') {
    const subscriptions = Array.isArray(config.subscriptions) ? config.subscriptions : [];
    const enabledCount = subscriptions.filter((name) => {
      const position = Number(String(name).replace('List Profile Sub ', ''));
      return PROFILE_SUB_ENABLED[position] === true;
    }).length;
    return {
      subscriptions: subscriptions.length,
      enabledSubscriptions: enabledCount,
      rules: 2,
      enabledRules: 2,
      groups: 1,
      final: 'PROXY',
    };
  }
  const format = config.format === 'opml' ? 'opml' : 'raw';
  return {
    format,
    resources: 2,
    enabledResources: format === 'opml' ? 1 : 2,
  };
}

function resourcesEnabled(index: number): boolean {
  return index % 3 !== 0;
}

function expectedPublicPath(index: number, slug: string, kind: string, format?: unknown): string {
  if (kind === 'substore') return `/sub/${slug}`;
  if (kind === 'rules') return `/rules/proxy/${slug}`;
  if (kind === 'tvbox') return `/tvbox/${slug}`;
  if (kind === 'ai') return `/ai/${slug}`;
  if (kind === 'book_source') return `/booksource/${slug}`;
  if (kind === 'profile') return `/profile/${slug}`;
  return format === 'opml' ? `/opml/${slug}` : format === 'raw' ? `/raw/${slug}` : '';
}

function seedAggregateKeys(db: PlatformDatabase, aggregateId: number, seedIndex: number): void {
  const now = '2026-01-01T00:00:00.000Z';
  for (let slot = 0; slot < 2; slot += 1) {
    db.prepare(
      `INSERT INTO aggregate_access_keys
        (aggregate_id, name, key_cipher, key_hint, key_digest, enabled, is_legacy, created_at, updated_at)
       VALUES (?, ?, 'cipher', 'hint', ?, ?, 0, ?, ?)`,
    ).run(
      aggregateId,
      `List Key ${seedIndex}-${slot}`,
      `list-digest-${seedIndex}-${slot}`,
      slot === 0 ? 1 : 0,
      now,
      now,
    );
  }
}

function seedOneListAggregate(
  db: PlatformDatabase,
  index: number,
  resources: ListResources,
  profileSubs: string[],
  ruleAggIds: number[],
): AggMeta {
  const kind = KINDS[index % KINDS.length];
  const slug = `l-agg-${String(index).padStart(2, '0')}`;
  const ruleAggId = kind === 'profile' && ruleAggIds.length ? ruleAggIds[0] : null;
  const built = listAggregateConfig(index, kind, resources, profileSubs, ruleAggId);
  const keyMode = index % 5;
  const accessToken = keyMode === 0 ? `legacy-token-${index}` : null;
  const migrated = keyMode === 1;
  const id = seedAggregate(db, {
    slug,
    name: `List Agg ${index}`,
    kind,
    config: JSON.stringify(built.config),
    rule_ids: JSON.stringify(built.ruleIds),
    updated_at: new Date(Date.UTC(2026, 0, 1, 0, index, 0)).toISOString(),
    access_token: accessToken,
    access_keys_migrated: migrated ? 1 : 0,
    enabled: index % 11 === 0 ? 0 : 1,
  });
  if (kind === 'rules') ruleAggIds.push(id);
  if (migrated) seedAggregateKeys(db, id, index);
  return {
    index,
    id,
    slug,
    name: `List Agg ${index}`,
    kind,
    updatedAt: new Date(Date.UTC(2026, 0, 1, 0, index, 0)).toISOString(),
    publicPath: expectedPublicPath(index, slug, kind, built.config.format),
    subscriptions: built.subscriptions,
    ruleIds: built.ruleIds,
    keyCount: keyMode === 1 ? 2 : 0,
    enabledKeyCount: keyMode === 1 ? 1 : 0,
    expectedStats: expectedStatsFor(index, kind, built.config),
  };
}

function seedHiddenAggregates(db: PlatformDatabase): void {
  for (const [index, slug] of HIDDEN_SLUGS.entries()) {
    seedAggregate(db, {
      slug,
      name: `Hidden Agg ${index}`,
      kind: 'substore',
      hidden: 1,
      config: JSON.stringify({ subscriptions: [`Unique Sub ${index}`] }),
      updated_at: `2026-01-02T00:00:0${index}.000Z`,
      enabled: 1,
    });
  }
}

function seedAggregateVersion(db: PlatformDatabase, aggregateId: number, versionNo: number): void {
  db.prepare(
    `INSERT INTO aggregate_versions
      (aggregate_id, version_no, created_at, actor, source, content_bytes, content_hash, summary, config_json)
     VALUES (?, ?, '2026-01-01T00:00:00.000Z', 'admin', 'manual', 2, ?, '{}', '{}')`,
  ).run(aggregateId, versionNo, `hash-${aggregateId}-${versionNo}`);
}

function seedListExtras(db: PlatformDatabase, key: Buffer, metas: AggMeta[]): void {
  const substore = metas.find((meta) => meta.index === 56);
  const tvbox = metas.find((meta) => meta.index === 58);
  assert.ok(substore && tvbox);
  const statsSql = `INSERT INTO subscription_node_stats
    (aggregate_id, format, member_sequence, stats_at, node_count, dedupe_count, duplicate_count, partial)
    VALUES (?, ?, 'seq', ?, ?, ?, 1, 0)`;
  db.prepare(statsSql).run(substore.id, 'mihomo', FIXED_TIME, 11, 10);
  db.prepare(statsSql).run(substore.id, 'singbox', FIXED_TIME, 22, 20);
  db.prepare(
    `INSERT INTO aggregate_tvbox_cache (aggregate_id, content, cached_at, signature, last_error)
     VALUES (?, '{}', ?, '', NULL)`,
  ).run(tvbox.id, TVBOX_CACHE_TIME);
  seedAggregateVersion(db, metas[0].id, 1);
  seedAggregateVersion(db, metas[1].id, 1);
  seedVersion(db, key, { resourceId: 1, versionNo: 1 });
}

function seedListFixture(db: PlatformDatabase, key: Buffer): ListFixture {
  const resources = seedListResources(db, key);
  const profileSubs = seedProfileSubscriptions(db);
  const metaList: AggMeta[] = [];
  const ruleAggIds: number[] = [];
  for (let index = 0; index < VISIBLE_COUNT; index += 1) {
    metaList.push(seedOneListAggregate(db, index, resources, profileSubs, ruleAggIds));
  }
  seedHiddenAggregates(db);
  seedListExtras(db, key, metaList);
  return { metaList, resources, profileSubs };
}

function seedExtraOldAggregates(db: PlatformDatabase, count: number): void {
  for (let index = 0; index < count; index += 1) {
    seedAggregate(db, {
      slug: `l-extra-${String(index).padStart(2, '0')}`,
      name: `Extra Old ${index}`,
      kind: 'substore',
      config: JSON.stringify({ subscriptions: [`Extra Sub ${index}`] }),
      updated_at: '2025-12-01T00:00:00.000Z',
      enabled: 1,
    });
  }
}

async function makeListApp(
  t: TestContext,
  seed: (db: PlatformDatabase, key: Buffer) => ListFixture,
): Promise<ListAppContext> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-w1-3-list-'));
  fs.chmodSync(dir, 0o700);
  const key = generateSecretKey(path.join(dir, 'secret.key'));
  const { db: realDb } = initDb({ dataDir: dir });
  const counting = wrapDatabase(realDb);
  const app = (await buildApp({ db: counting.db, dataDir: dir })) as unknown as TestApp;
  const { cookie } = await setupAdmin(app, {
    username: 'w13list',
    password: 'w13-list-password',
  });
  const fixture = seed(counting.db, key);
  counting.statements.length = 0;
  t.after(async () => {
    try {
      await app.close();
    } catch {
      /* ignore close */
    }
    try {
      realDb.close();
    } catch {
      /* ignore close */
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { app, db: counting.db, cookie, statements: counting.statements, fixture };
}

function sortedMeta(metaList: AggMeta[]): AggMeta[] {
  return [...metaList].sort(
    (left, right) => right.updatedAt.localeCompare(left.updatedAt) || right.id - left.id,
  );
}

async function requestList(
  ctx: ListAppContext,
  query: string,
): Promise<{ res: InjectResult; body: ListPayload; selects: StatementRecord[] }> {
  ctx.statements.length = 0;
  const res = await ctx.app.inject({
    method: 'GET',
    url: `/api/v1/aggregates${query}`,
    headers: { cookie: ctx.cookie },
  });
  const selects = ctx.statements.filter(
    (item) => item.method !== 'run' && /^\s*SELECT\b/i.test(item.sql),
  );
  return { res, body: JSON.parse(res.payload), selects };
}

function queriesMatching(selects: StatementRecord[], pattern: RegExp): StatementRecord[] {
  return selects.filter((item) => pattern.test(item.sql));
}

function assertItemCommon(item: Record<string, unknown>, meta: AggMeta): void {
  assert.equal(item.id, meta.id, meta.slug);
  assert.equal(item.slug, meta.slug);
  assert.equal(item.name, meta.name);
  assert.equal(item.kind, meta.kind);
  assert.equal(item.publicPath, meta.publicPath);
  assert.equal(item.keyCount, meta.keyCount, `${meta.slug} keyCount`);
  assert.equal(item.enabledKeyCount, meta.enabledKeyCount, `${meta.slug} enabledKeyCount`);
  assert.deepEqual(item.subscriptions, meta.subscriptions, `${meta.slug} subscriptions`);
  assert.ok(item.stats && typeof item.stats === 'object', `${meta.slug} stats`);
  assert.equal(Object.hasOwn(item, 'accessToken'), false);
  assert.equal(Object.hasOwn(item, 'accessTokenMask'), false);
  assert.equal(Object.hasOwn(item, 'quality'), meta.kind === 'substore');
  for (const [key, value] of Object.entries(meta.expectedStats)) {
    assert.deepEqual(
      (item.stats as Record<string, unknown>)[key],
      value,
      `${meta.slug} stats.${key}`,
    );
  }
}

function assertQualityAndCache(items: Array<Record<string, unknown>>, metaList: AggMeta[]): void {
  for (const item of items) {
    const meta = metaList.find((entry) => entry.slug === item.slug);
    assert.ok(meta, `未知 ${String(item.slug)}`);
    if (item.kind === 'substore') {
      if (meta.index === 56) {
        assert.deepEqual(item.quality, {
          latest: { format: 'mihomo', nodeCount: 11, statsAt: FIXED_TIME, partial: false },
        });
      } else {
        assert.deepEqual(item.quality, { latest: null });
      }
    }
    if (item.kind === 'tvbox') {
      if (meta.index === 58) {
        assert.deepEqual(item.cache, {
          cachedAt: TVBOX_CACHE_TIME,
          bytes: 2,
          lastError: '',
        });
      } else {
        assert.deepEqual(item.cache, { cachedAt: '', bytes: 0, lastError: '' });
      }
    }
  }
}

function assertPageOne(body: ListPayload, metaList: AggMeta[]): void {
  const expected = sortedMeta(metaList).slice(0, 10);
  assert.deepEqual(
    body.data.map((item) => item.slug),
    expected.map((meta) => meta.slug),
  );
  assert.equal(body.pagination.total, 60);
  assert.equal(body.pagination.totalPages, 6);
  assert.equal(body.pagination.hasMore, true);
  assert.ok(Array.isArray(body.meta.formats));
  const kinds = new Set<string>();
  for (const item of body.data) {
    const meta = expected.find((entry) => entry.slug === item.slug);
    assert.ok(meta);
    assertItemCommon(item, meta);
    kinds.add(String(item.kind));
  }
  assert.equal(kinds.size, 7, `首页应覆盖 7 种 kind，实际 ${[...kinds].join(',')}`);
  assertQualityAndCache(body.data, metaList);
}

test('W1-3 列表先过滤分页再 enrich：首页排序/总数/字段/统计/质量与缓存等价', async (t) => {
  const ctx = await makeListApp(t, seedListFixture);
  const { res, body } = await requestList(ctx, '?page=1&pageSize=10');
  assert.equal(res.statusCode, 200, res.payload);
  assert.equal(String(res.headers['cache-control']), 'no-store');
  assertPageOne(body, ctx.fixture.metaList);
});

async function assertKindFilters(ctx: ListAppContext, expected: AggMeta[]): Promise<void> {
  for (const kind of ['rules', 'profile', 'tvbox']) {
    const list = expected.filter((meta) => meta.kind === kind);
    const result = await requestList(ctx, `?kind=${kind}&pageSize=200`);
    assert.equal(result.res.statusCode, 200);
    assert.equal(result.body.pagination.total, list.length, `kind=${kind} total`);
    assert.deepEqual(
      result.body.data.map((item) => item.slug),
      list.map((meta) => meta.slug),
      `kind=${kind} 顺序`,
    );
  }
  const bad = await requestList(ctx, '?kind=unknown');
  assert.equal(bad.res.statusCode, 422);
  assert.equal(JSON.parse(bad.res.payload).error.code, 'validation_failed');
}

async function assertSearchQueries(ctx: ListAppContext, expected: AggMeta[]): Promise<void> {
  const profileTwo = expected
    .filter((meta) => meta.subscriptions.includes('List Profile Sub 2'))
    .map((meta) => meta.slug);
  const cases: Array<{ q: string; slugs: string[] }> = [
    { q: 'List Agg 7', slugs: ['l-agg-07'] },
    { q: 'Unique Sub 7', slugs: ['l-agg-07'] },
    { q: 'List Profile Sub 2', slugs: profileTwo },
    {
      q: '/rules/proxy/l-agg-',
      slugs: expected.filter((meta) => meta.kind === 'rules').map((meta) => meta.slug),
    },
    {
      q: '/profile/l-agg-',
      slugs: expected.filter((meta) => meta.kind === 'profile').map((meta) => meta.slug),
    },
    { q: 'Hidden Agg', slugs: [] },
    { q: 'l-hidden-', slugs: [] },
  ];
  for (const item of cases) {
    const result = await requestList(ctx, `?pageSize=200&q=${encodeURIComponent(item.q)}`);
    assert.equal(result.res.statusCode, 200);
    assert.equal(result.body.pagination.total, item.slugs.length, `q=${item.q}`);
    assert.deepEqual(
      result.body.data.map((entry) => entry.slug),
      item.slugs,
      `q=${item.q} 结果集`,
    );
  }
}

async function assertPagingAndCombined(ctx: ListAppContext, expected: AggMeta[]): Promise<void> {
  const page2 = await requestList(ctx, '?page=2&pageSize=5');
  assert.equal(page2.body.pagination.total, 60);
  assert.deepEqual(
    page2.body.data.map((item) => item.slug),
    expected.slice(5, 10).map((meta) => meta.slug),
  );
  const last = await requestList(ctx, '?page=6&pageSize=10');
  assert.equal(last.body.pagination.hasMore, false);
  assert.deepEqual(
    last.body.data.map((item) => item.slug),
    expected.slice(50, 60).map((meta) => meta.slug),
  );
  const beyond = await requestList(ctx, '?page=7&pageSize=10');
  assert.equal(beyond.body.data.length, 0);
  assert.equal(beyond.body.pagination.total, 60);
  const combined = await requestList(ctx, '?kind=rules&q=List%20Agg%2050');
  assert.equal(combined.body.pagination.total, 1);
  assert.equal(combined.body.data[0].slug, 'l-agg-50');
}

test('W1-3 列表 kind/q/分页过滤与隐藏排除语义等价', async (t) => {
  const ctx = await makeListApp(t, seedListFixture);
  const expected = sortedMeta(ctx.fixture.metaList);
  await assertKindFilters(ctx, expected);
  await assertSearchQueries(ctx, expected);
  await assertPagingAndCombined(ctx, expected);
});

function assertListBatchQueries(selects: StatementRecord[]): void {
  const keyCounts = queriesMatching(selects, /FROM\s+aggregate_access_keys/i);
  const grouped = keyCounts.filter((item) => /GROUP BY\s+aggregate_id/i.test(item.sql));
  assert.equal(grouped.length, 1, '密钥计数应批量 GROUP BY');
  assert.equal(grouped[0].params.length, 10, '只统计当前页聚合密钥');
  assert.ok(
    !selects.some((item) =>
      /FROM\s+aggregate_access_keys\s+WHERE\s+aggregate_id\s*=\s*\?/i.test(item.sql),
    ),
  );
  const states = queriesMatching(selects, /FROM\s+subscription_states/i);
  assert.equal(states.length, 1, '订阅状态应批量加载一次');
  assert.ok(!/WHERE\s+name\s*=\s*\?/i.test(states[0].sql), states[0].sql);
  assert.equal(states[0].params.length, 0, '订阅状态整表一次加载');
  const resources = queriesMatching(selects, /FROM\s+resources\b/i);
  const byIds = resources.filter((item) => /WHERE\s+id\s+IN\s*\(/i.test(item.sql));
  assert.equal(byIds.length, 1, '资源应按 id 批量加载');
  const bookResources = resources.filter(
    (item) => /WHERE\s+kind\s*=\s*\?/i.test(item.sql) && item.params[0] === 'legado_book_source',
  );
  assert.equal(bookResources.length, 1, '书源资源整表一次加载');
  assert.ok(!selects.some((item) => /FROM\s+resources\s+WHERE\s+id\s*=\s*\?/i.test(item.sql)));
  const aggRefs = queriesMatching(selects, /FROM\s+aggregates\s+WHERE\s+id\s+IN\s*\(/i);
  assert.equal(aggRefs.length, 1, '规则引用聚合应批量加载');
  assert.ok(!selects.some((item) => /FROM\s+aggregates\s+WHERE\s+id\s*=\s*\?/i.test(item.sql)));
  const tvboxCache = queriesMatching(selects, /FROM\s+aggregate_tvbox_cache/i);
  assert.equal(tvboxCache.length, 1, 'TVBox 缓存应批量加载');
  assert.equal(tvboxCache[0].params.length, 2, '只查询当前页 TVBox 缓存');
  const nodeStats = queriesMatching(selects, /FROM\s+subscription_node_stats/i);
  assert.equal(nodeStats.length, 1, '节点统计摘要应批量加载');
  assert.equal(nodeStats[0].params.length, 1, '只查询当前页订阅聚合统计');
}

test('W1-3 列表查询数不随总行数增长且仅对当前页批量 enrich', async (t) => {
  const ctx = await makeListApp(t, seedListFixture);
  const first = await requestList(ctx, '?page=1&pageSize=10');
  assert.equal(first.res.statusCode, 200, first.res.payload);
  assert.equal(first.body.pagination.total, 60);
  assertListBatchQueries(first.selects);
  seedExtraOldAggregates(ctx.db, 40);
  const second = await requestList(ctx, '?page=1&pageSize=10');
  assert.equal(second.res.statusCode, 200, second.res.payload);
  assert.equal(second.body.pagination.total, 100);
  assert.deepEqual(
    second.body.data.map((item) => item.slug),
    first.body.data.map((item) => item.slug),
  );
  assert.equal(
    second.selects.length,
    first.selects.length,
    `查询数不应随总行数增长：${first.selects.length} vs ${second.selects.length}`,
  );
});
