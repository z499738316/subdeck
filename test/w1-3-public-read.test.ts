/*
 * W1-3：公开 profile 只读与请求级批量加载。
 * 断言历史路径（每次 GET UPDATE updated_at、缺失链接自动创建随机 slug、逐订阅查询）不再出现；
 * 仅订阅 token 实际变化时更新一次隐藏链接；其余公开契约（ETag/304/HEAD/缓存/鉴权）不变。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { initDb } from '../src/platform/db.js';
import { decryptCiphertext, encryptCiphertext, generateSecretKey } from '../src/platform/crypto.js';
import { buildApp } from '../src/composition/fastify-app.js';
import { startSubstoreStub } from './helpers/b3b-stubs.ts';
import { setupAdmin } from './helpers/b3b-app.ts';
import {
  registerSeedSecretKey,
  seedAggregate,
  seedResource,
  seedSubscriptionAccessToken,
  seedSubscriptionState,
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
interface PublicAppContext {
  app: TestApp;
  db: PlatformDatabase;
  cookie: string;
  statements: StatementRecord[];
  accessLogs: unknown[];
  stub: Awaited<ReturnType<typeof startSubstoreStub>>;
  key: Buffer;
}

const BUSINESS_TABLES = [
  'aggregates',
  'aggregate_access_keys',
  'resources',
  'resource_versions',
  'aggregate_versions',
  'subscription_states',
  'subscription_access_tokens',
  'subscription_content_cache',
  'subscription_node_stats',
  'subscription_checks',
];
const PROFILE_TOKEN = 'profile-token-w13';
const OLD_HIDDEN_TIME = '2026-01-02T03:04:05.000Z';
const STANDARD_RULE = {
  slug: 'w13-rule',
  name: 'W13 Rule',
  kind: 'rules',
  content: 'DOMAIN,w13.example.test,PROXY\n',
};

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

function totalChanges(db: PlatformDatabase): number {
  const row = db.prepare('SELECT total_changes() AS n').get() as { n: number };
  return Number(row.n);
}

function snapshotTable(db: PlatformDatabase, table: string): unknown[] {
  if (table === 'aggregate_access_keys') {
    return db
      .prepare(
        `SELECT id, aggregate_id, name, remark, key_hint, key_digest, enabled, is_legacy,
                created_at, updated_at FROM aggregate_access_keys ORDER BY id`,
      )
      .all();
  }
  return db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();
}

function snapshotBusiness(db: PlatformDatabase): Record<string, unknown[]> {
  const out: Record<string, unknown[]> = {};
  for (const table of BUSINESS_TABLES) out[table] = snapshotTable(db, table);
  return out;
}

function isUsageTelemetry(item: StatementRecord): boolean {
  return (
    item.method === 'run' && /UPDATE\s+aggregate_access_keys\s+SET\s+request_count/i.test(item.sql)
  );
}

function businessWrites(statements: StatementRecord[]): StatementRecord[] {
  return statements.filter((item) => {
    if (item.method !== 'run') return false;
    if (isUsageTelemetry(item)) return false;
    if (!/^\s*(?:INSERT|UPDATE|DELETE|REPLACE)\b/i.test(item.sql)) return false;
    return BUSINESS_TABLES.some((table) => new RegExp(`\\b${table}\\b`, 'i').test(item.sql));
  });
}

async function makePublicApp(
  t: TestContext,
  seed: (db: PlatformDatabase, key: Buffer) => void,
): Promise<PublicAppContext> {
  const stub = await startSubstoreStub();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-w1-3-'));
  fs.chmodSync(dir, 0o700);
  const key = generateSecretKey(path.join(dir, 'secret.key'));
  const { db: realDb } = initDb({ dataDir: dir });
  const counting = wrapDatabase(realDb);
  registerSeedSecretKey(counting.db, key);
  const accessLogs: unknown[] = [];
  const app = (await buildApp({
    db: counting.db,
    dataDir: dir,
    substoreBaseUrl: stub.url,
    accessLogSink: (record: unknown) => {
      accessLogs.push(record);
    },
  })) as unknown as TestApp;
  const { cookie } = await setupAdmin(app, {
    username: 'w13admin',
    password: 'w13-password-123',
  });
  seed(counting.db, key);
  // B3 起引擎可达时以引擎订阅名为准：夹具同时把本地订阅状态/令牌对应的名称放入引擎，
  // 保留「本地有状态/令牌但无隐藏链接」的 W1-3 夹具语义。
  const localNames = counting.db.prepare('SELECT name FROM subscription_states').all() as Array<{
    name: string;
  }>;
  stub.state.subscriptions = localNames.map(({ name }) => ({
    name,
    source: 'remote',
    url: `https://upstream.example/${encodeURIComponent(name)}`,
  }));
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
    await stub.close();
  });
  return {
    app,
    db: counting.db,
    cookie,
    statements: counting.statements,
    accessLogs,
    stub,
    key,
  };
}

function profileConfig(
  subscriptionNames: string[],
  ruleIds: number[],
  groups: unknown[] = [
    { name: 'PROXY', type: 'select', members: [{ type: 'builtin', name: 'DIRECT' }] },
  ],
) {
  return {
    subscriptions: subscriptionNames,
    rules: ruleIds.map((id) => ({ type: 'resource', id, interval: 86400 })),
    groups,
    settings: {},
    final: groups.length ? 'PROXY' : 'DIRECT',
  };
}

function seedHiddenLink(db: PlatformDatabase, name: string, slug: string, token: string): number {
  return seedAggregate(db, {
    slug,
    name: `${name} · 订阅链接`,
    kind: 'substore',
    hidden: 1,
    config: JSON.stringify({ subscriptions: [name] }),
    access_token: token,
  });
}

function seedSubscription(
  db: PlatformDatabase,
  key: Buffer,
  name: string,
  token: string,
  linkSlug?: string,
): void {
  seedSubscriptionState(db, name, 1);
  if (token) seedSubscriptionAccessToken(db, key, name, token);
  if (linkSlug) seedHiddenLink(db, name, linkSlug, token);
}

function seedStandardProfile(db: PlatformDatabase, key: Buffer): void {
  const ruleId = seedResource(db, STANDARD_RULE);
  seedSubscription(db, key, 'sub-a', 'sub-token-a', 'sub-a-link');
  seedSubscription(db, key, 'sub-b', 'sub-token-b', 'sub-b-link');
  seedAggregate(db, {
    slug: 'profile-read',
    name: 'Profile Read',
    kind: 'profile',
    access_token: PROFILE_TOKEN,
    config: JSON.stringify(profileConfig(['sub-a', 'sub-b'], [ruleId])),
  });
}

function seedRotatedProfile(db: PlatformDatabase, key: Buffer): void {
  seedSubscriptionState(db, 'sub-rot', 1);
  seedSubscriptionAccessToken(db, key, 'sub-rot', 'new-token-w13');
  seedAggregate(db, {
    slug: 'sub-rot-link',
    name: 'sub-rot · 订阅链接',
    kind: 'substore',
    hidden: 1,
    config: JSON.stringify({ subscriptions: ['sub-rot'] }),
    access_token: 'old-token-w13',
    updated_at: OLD_HIDDEN_TIME,
  });
  seedAggregate(db, {
    slug: 'profile-rot',
    name: 'Profile Rot',
    kind: 'profile',
    access_token: 'profile-rot-token',
    config: JSON.stringify(profileConfig(['sub-rot'], [])),
  });
}

function seedMissingProfile(db: PlatformDatabase, key: Buffer): number {
  seedSubscriptionState(db, 'sub-missing', 1);
  seedSubscriptionAccessToken(db, key, 'sub-missing', 'missing-token-w13');
  return seedAggregate(db, {
    slug: 'profile-missing',
    name: 'Profile Missing',
    kind: 'profile',
    access_token: 'profile-missing-token',
    config: JSON.stringify(profileConfig(['sub-missing'], [])),
  });
}

function seedPartialMissingProfile(db: PlatformDatabase, key: Buffer): number {
  const ruleId = seedResource(db, { ...STANDARD_RULE, slug: 'w13-partial-rule' });
  seedSubscription(db, key, 'sub-ready', 'ready-token-w13', 'sub-ready-link');
  seedSubscriptionState(db, 'sub-missing', 1);
  seedSubscriptionAccessToken(db, key, 'sub-missing', 'missing-token-w13');
  return seedAggregate(db, {
    slug: 'profile-partial',
    name: 'Profile Partial',
    kind: 'profile',
    access_token: 'profile-partial-token',
    config: JSON.stringify(profileConfig(['sub-ready', 'sub-missing'], [ruleId])),
  });
}

function seedProfileWithSubscriptions(
  db: PlatformDatabase,
  key: Buffer,
  slug: string,
  count: number,
  ruleIds: number[],
  aggregateRuleId: number,
): void {
  const names: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const padded = String(index).padStart(2, '0');
    const name = `${slug}-sub-${padded}`;
    const token = `tok-${slug}-${index}`;
    names.push(name);
    seedSubscription(db, key, name, token, `${slug}-link-${padded}`);
  }
  seedAggregate(db, {
    slug,
    name: `Profile ${slug}`,
    kind: 'profile',
    access_token: `${slug}-token`,
    config: JSON.stringify({
      subscriptions: names,
      rules: [
        ...ruleIds.map((id) => ({ type: 'resource', id, interval: 86400 })),
        { type: 'aggregate', id: aggregateRuleId, interval: 86400 },
      ],
      groups: [{ name: 'PROXY', type: 'select', members: [{ type: 'builtin', name: 'DIRECT' }] }],
      settings: {},
      final: 'PROXY',
    }),
  });
}

function seedQueryCountFixture(db: PlatformDatabase, key: Buffer): void {
  const ruleIds = [0, 1, 2, 3].map((index) =>
    seedResource(db, {
      slug: `w13-q-rule-${index}`,
      name: `Q Rule ${index}`,
      kind: 'rules',
      content: 'DOMAIN,q.example.test,PROXY\n',
    }),
  );
  const aggregateRuleId = seedAggregate(db, {
    slug: 'w13-q-rule-agg',
    name: 'Q Rule Agg',
    kind: 'rules',
    config: JSON.stringify({ ruleType: 'proxy' }),
    rule_ids: JSON.stringify([ruleIds[0]]),
  });
  seedProfileWithSubscriptions(db, key, 'profile-q2', 2, ruleIds, aggregateRuleId);
  seedProfileWithSubscriptions(db, key, 'profile-q20', 20, ruleIds, aggregateRuleId);
}

async function injectProfile(
  ctx: PublicAppContext,
  slug: string,
  token: string,
  options: { method?: string; tokenIn?: string; ifNoneMatch?: string } = {},
): Promise<InjectResult> {
  const headers: Record<string, string> = {};
  if (options.ifNoneMatch) headers['if-none-match'] = options.ifNoneMatch;
  const useHeader = options.tokenIn === 'header';
  if (useHeader) headers['x-access-token'] = token;
  const query = useHeader ? '' : `?token=${encodeURIComponent(token)}`;
  return ctx.app.inject({
    method: options.method || 'GET',
    url: `/profile/${slug}${query}`,
    headers,
  });
}

async function readOnlyInject(
  ctx: PublicAppContext,
  options: InjectOptions,
  label: string,
): Promise<InjectResult> {
  const before = snapshotBusiness(ctx.db);
  const changes = totalChanges(ctx.db);
  ctx.statements.length = 0;
  const res = await ctx.app.inject(options);
  const writes = businessWrites(ctx.statements);
  assert.equal(writes.length, 0, `${label} 不得写业务表：${JSON.stringify(writes)}`);
  assert.deepEqual(snapshotBusiness(ctx.db), before, `${label} 业务快照必须不变`);
  const telemetry = ctx.statements.filter(isUsageTelemetry).length;
  assert.equal(
    totalChanges(ctx.db),
    changes + telemetry,
    `${label} 仅允许访问密钥使用计数更新（${telemetry}）`,
  );
  return res;
}

function headerOf(res: InjectResult, name: string): string {
  const value = res.headers[name];
  return Array.isArray(value) ? value[0] : String(value ?? '');
}

function hiddenKeyToken(db: PlatformDatabase, key: Buffer): string {
  const row = db
    .prepare(
      `SELECT k.key_cipher FROM aggregates a
         JOIN aggregate_access_keys k ON k.aggregate_id = a.id
        WHERE a.hidden = 1 AND k.enabled = 1
        ORDER BY k.is_legacy DESC, k.created_at ASC, k.id ASC LIMIT 1`,
    )
    .get() as { key_cipher?: string } | undefined;
  if (!row?.key_cipher) return '';
  try {
    return decryptCiphertext(key, row.key_cipher) || '';
  } catch {
    return '';
  }
}

function hiddenCount(db: PlatformDatabase): number {
  const row = db.prepare('SELECT COUNT(*) AS n FROM aggregates WHERE hidden = 1').get() as {
    n: number;
  };
  return Number(row.n);
}

function aggregateState(db: PlatformDatabase, slug: string) {
  return db
    .prepare('SELECT id, revision, access_token, updated_at FROM aggregates WHERE slug = ?')
    .get(slug) as { id: number; revision: number; access_token: string | null; updated_at: string };
}

async function assertStandardReadOnly(ctx: PublicAppContext): Promise<void> {
  const url = `/profile/profile-read?token=${encodeURIComponent(PROFILE_TOKEN)}`;
  const beforeAgg = aggregateState(ctx.db, 'profile-read');
  const beforeHidden = hiddenCount(ctx.db);
  const first = await readOnlyInject(ctx, { method: 'GET', url }, '首次 GET');
  assert.equal(first.statusCode, 200, first.payload);
  assert.equal(headerOf(first, 'cache-control'), 'no-cache');
  assert.equal(headerOf(first, 'x-content-type-options'), 'nosniff');
  assert.equal(headerOf(first, 'access-control-allow-origin'), '*');
  assert.match(headerOf(first, 'content-type'), /^text\/yaml; charset=utf-8$/);
  assert.match(headerOf(first, 'etag'), /^"[0-9a-f]{40}"$/);
  assert.ok(first.payload.includes('/sub/sub-a-link?token=sub-token-a'));
  assert.ok(first.payload.includes('/sub/sub-b-link?token=sub-token-b'));
  assert.deepEqual(aggregateState(ctx.db, 'profile-read'), beforeAgg);
  assert.equal(hiddenCount(ctx.db), beforeHidden);

  const second = await readOnlyInject(ctx, { method: 'GET', url }, '第二次 GET');
  assert.equal(second.statusCode, 200);
  assert.equal(headerOf(second, 'etag'), headerOf(first, 'etag'));
  assert.equal(second.payload, first.payload);

  const cached = await readOnlyInject(
    ctx,
    {
      method: 'GET',
      url,
      headers: { 'if-none-match': headerOf(first, 'etag') },
    },
    '304',
  );
  assert.equal(cached.statusCode, 304);
  assert.equal(headerOf(cached, 'etag'), headerOf(first, 'etag'));
  assert.equal(cached.payload, '');

  const head = await readOnlyInject(ctx, { method: 'HEAD', url }, 'HEAD');
  assert.equal(head.statusCode, 200);
  assert.equal(head.payload, '');
  assert.equal(headerOf(head, 'etag'), headerOf(first, 'etag'));
  assert.equal(headerOf(head, 'cache-control'), 'no-cache');
}

async function assertStandardErrors(ctx: PublicAppContext, etag200: string): Promise<void> {
  const missing = await readOnlyInject(
    ctx,
    { method: 'GET', url: '/profile/profile-read?token=wrong-token' },
    '错误 token',
  );
  assert.equal(missing.statusCode, 404);
  assert.equal(missing.payload, 'Not Found');
  assert.equal(headerOf(missing, 'cache-control'), 'no-store');
  assert.equal(headerOf(missing, 'etag'), '', '404 不应带 ETag');
  assert.notEqual(headerOf(missing, 'etag'), etag200);

  const missingHead = await readOnlyInject(
    ctx,
    { method: 'HEAD', url: '/profile/profile-read?token=wrong-token' },
    'HEAD 错误 token',
  );
  assert.equal(missingHead.statusCode, 404);
  assert.equal(missingHead.payload, '');
  assert.equal(headerOf(missingHead, 'cache-control'), 'no-store');

  const headerAuth = await readOnlyInject(
    ctx,
    {
      method: 'GET',
      url: '/profile/profile-read',
      headers: { 'x-access-token': PROFILE_TOKEN },
    },
    'x-access-token',
  );
  assert.equal(headerAuth.statusCode, 200);
  assert.equal(headerOf(headerAuth, 'etag'), etag200);
}

async function waitForAccessLog(ctx: PublicAppContext): Promise<Record<string, unknown> | null> {
  const deadline = Date.now() + 1500;
  while (Date.now() < deadline) {
    const hit = ctx.accessLogs.find((item) => {
      const record = item as { path?: unknown; context?: { slug?: unknown } };
      return (
        String(record.path || '').startsWith('/profile/profile-read') ||
        record.context?.slug === 'profile-read'
      );
    }) as Record<string, unknown> | undefined;
    if (hit) return hit;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return null;
}

async function assertHiddenLinkAuth(
  ctx: PublicAppContext,
  slug: string,
  oldToken: string,
  newToken: string,
): Promise<void> {
  const oldRes = await ctx.app.inject({
    method: 'GET',
    url: `/sub/${slug}?token=${encodeURIComponent(oldToken)}`,
  });
  assert.equal(oldRes.statusCode, 404);
  assert.equal(oldRes.payload, 'Not Found');
  const newRes = await ctx.app.inject({
    method: 'GET',
    url: `/sub/${slug}?token=${encodeURIComponent(newToken)}`,
  });
  assert.equal(newRes.statusCode, 200, newRes.payload);
  const headerRes = await ctx.app.inject({
    method: 'GET',
    url: `/sub/${slug}`,
    headers: { 'x-access-token': newToken },
  });
  assert.equal(headerRes.statusCode, 200);
  const xTokenRes = await ctx.app.inject({
    method: 'GET',
    url: `/sub/${slug}`,
    headers: { 'x-token': newToken },
  });
  assert.equal(xTokenRes.statusCode, 200);
}

async function assertPrepareLinksIdempotent(
  ctx: PublicAppContext,
  profileId: number,
  subscriptionName: string,
): Promise<void> {
  const hiddenRow = () =>
    ctx.db.prepare('SELECT access_token, updated_at FROM aggregates WHERE hidden = 1').get() as {
      access_token: string | null;
      updated_at: string;
    };
  const request = () =>
    ctx.app.inject({
      method: 'POST',
      url: `/api/v1/aggregates/${profileId}/actions/prepare-links`,
      headers: { cookie: ctx.cookie, 'content-type': 'application/json' },
      payload: '{}',
    });
  const before = hiddenRow();
  const beforeToken = hiddenKeyToken(ctx.db, ctx.key);
  const second = await request();
  assert.equal(second.statusCode, 200, second.payload);
  assert.equal(JSON.parse(second.payload).data.created, 0);
  assert.deepEqual(hiddenRow(), before, '幂等 prepare-links 不得更新 updated_at');
  assert.equal(hiddenKeyToken(ctx.db, ctx.key), beforeToken);
  await new Promise((resolve) => setTimeout(resolve, 5));
  ctx.db
    .prepare('UPDATE subscription_access_tokens SET secret_encrypted = ? WHERE name = ?')
    .run(encryptCiphertext(ctx.key, 'rotated-token-w13'), subscriptionName);
  const third = await request();
  assert.equal(third.statusCode, 200, third.payload);
  assert.equal(JSON.parse(third.payload).data.created, 0);
  const after = hiddenRow();
  assert.equal(after.access_token, null, '旧列始终清空为 NULL');
  assert.equal(hiddenKeyToken(ctx.db, ctx.key), 'rotated-token-w13', '新令牌只写密钥表');
  assert.notEqual(after.updated_at, before.updated_at, 'token 变化时应更新 updated_at');
  const fourth = await request();
  assert.equal(JSON.parse(fourth.payload).data.created, 0);
  assert.deepEqual(hiddenRow(), after, 'token 未变化不得再次更新');
  assert.equal(hiddenKeyToken(ctx.db, ctx.key), 'rotated-token-w13');
}

function parsePreview(payload: string) {
  return JSON.parse(payload).data as {
    content: string;
    linksPrepared: boolean;
    warnings: string[];
  };
}

async function assertPreviewReadOnly(
  ctx: PublicAppContext,
  profileId: number,
): Promise<{ content: string; linksPrepared: boolean; warnings: string[] }> {
  const before = snapshotBusiness(ctx.db);
  ctx.statements.length = 0;
  const first = await ctx.app.inject({
    method: 'GET',
    url: `/api/v1/aggregates/${profileId}/profile/preview`,
    headers: { cookie: ctx.cookie },
  });
  const second = await ctx.app.inject({
    method: 'GET',
    url: `/api/v1/aggregates/${profileId}/profile/preview`,
    headers: { cookie: ctx.cookie },
  });
  assert.equal(first.statusCode, 200, first.payload);
  assert.equal(second.statusCode, 200, second.payload);
  assert.equal(businessWrites(ctx.statements).length, 0, '预览不得写库');
  assert.deepEqual(snapshotBusiness(ctx.db), before);
  const parsed = parsePreview(first.payload);
  assert.equal(parsePreview(second.payload).content, parsed.content);
  assert.equal(parsed.linksPrepared, false);
  assert.ok(parsed.warnings.some((item) => String(item).startsWith('link_not_prepared')));
  assert.ok(!/\/sub\/sub-[a-z0-9]{8}/.test(parsed.content), '预览不得生成随机 slug');
  return parsed;
}

function queriesMatching(selects: StatementRecord[], pattern: RegExp): StatementRecord[] {
  return selects.filter((item) => pattern.test(item.sql));
}

function assertBatchQueries(selects: StatementRecord[]): void {
  const hidden = queriesMatching(selects, /FROM\s+aggregates[\s\S]*hidden\s*=\s*1/i);
  assert.equal(hidden.length, 1, '隐藏链接应一次批量加载');
  const tokens = queriesMatching(selects, /FROM\s+subscription_access_tokens/i);
  assert.equal(tokens.length, 1, '订阅 token 应一次批量 SELECT');
  assert.ok(/WHERE\s+name\s+IN\s*\(/i.test(tokens[0].sql), tokens[0].sql);
  assert.equal(tokens[0].params.length, 20);
  const states = queriesMatching(selects, /FROM\s+subscription_states/i);
  assert.equal(states.length, 1, '订阅状态应一次批量加载');
  assert.ok(!/WHERE\s+name\s*=\s*\?/i.test(states[0].sql), states[0].sql);
  const resources = queriesMatching(selects, /FROM\s+resources\b/i);
  assert.equal(resources.length, 1, '规则资源应按 id 批量加载');
  assert.ok(/WHERE\s+id\s+IN\s*\(/i.test(resources[0].sql), resources[0].sql);
  assert.equal(resources[0].params.length, 4);
  assert.ok(!selects.some((item) => /FROM\s+resources\s+WHERE\s+id\s*=\s*\?/i.test(item.sql)));
  const aggregates = queriesMatching(selects, /FROM\s+aggregates\s+WHERE\s+id\s+IN\s*\(/i);
  assert.equal(aggregates.length, 1, '规则引用聚合应批量加载');
  assert.ok(!selects.some((item) => /FROM\s+aggregates\s+WHERE\s+id\s*=\s*\?/i.test(item.sql)));
}

function assertProfileYaml(body: string, slug: string, count: number): void {
  assert.match(body, /^# Sub-Deck 整包配置/m);
  assert.match(body, /proxy-providers:/);
  let lastIndex = -1;
  for (let index = 0; index < count; index += 1) {
    const suffix = `${slug}-link-${String(index).padStart(2, '0')}`;
    const needle = `/sub/${suffix}?token=tok-${slug}-${index}`;
    const position = body.indexOf(needle);
    assert.ok(position > lastIndex, `缺少订阅 ${index} 的 provider URL`);
    lastIndex = position;
  }
  assert.ok(body.includes(`/profile/${slug}/rule/`), '规则 provider 应使用 profile 路径');
}

async function captureProfileSelects(
  ctx: PublicAppContext,
  slug: string,
): Promise<{ res: InjectResult; selects: StatementRecord[] }> {
  ctx.statements.length = 0;
  const res = await ctx.app.inject({
    method: 'GET',
    url: `/profile/${slug}?token=${encodeURIComponent(`${slug}-token`)}`,
  });
  assert.equal(res.statusCode, 200, res.payload);
  const selects = ctx.statements.filter(
    (item) => item.method !== 'run' && /^\s*SELECT\b/i.test(item.sql),
  );
  return { res, selects };
}

test('W1-3 公开 profile 重复 GET/HEAD/304/404 零业务写且 ETag/缓存头/访问日志不变', async (t) => {
  const ctx = await makePublicApp(t, seedStandardProfile);
  await assertStandardReadOnly(ctx);
  const first = await injectProfile(ctx, 'profile-read', PROFILE_TOKEN);
  await assertStandardErrors(ctx, headerOf(first, 'etag'));
  const log = await waitForAccessLog(ctx);
  assert.ok(log, '公开 profile 应写入访问日志 sink');
  assert.equal(JSON.stringify(ctx.accessLogs).includes(PROFILE_TOKEN), false, '访问日志不含 token');
});

async function assertRotatedTokenSync(
  ctx: PublicAppContext,
  first: InjectResult,
  beforeHidden: { id: number; updated_at: string },
  changesBefore: number,
): Promise<void> {
  const updates = ctx.statements.filter(
    (item) =>
      item.method === 'run' &&
      /UPDATE\s+aggregates\s+SET\s+access_token\s*=\s*NULL/i.test(item.sql),
  );
  assert.equal(updates.length, 1, `应恰有一次隐藏链接旧列清空 UPDATE，实际 ${updates.length}`);
  assert.equal(Number(updates[0].params[1]), beforeHidden.id);
  const afterHidden = ctx.db
    .prepare('SELECT access_token, updated_at FROM aggregates WHERE id = ?')
    .get(beforeHidden.id) as { access_token: string | null; updated_at: string };
  assert.equal(afterHidden.access_token, null);
  assert.equal(hiddenKeyToken(ctx.db, ctx.key), 'new-token-w13');
  assert.notEqual(afterHidden.updated_at, beforeHidden.updated_at);
  const tokenWrites = businessWrites(ctx.statements);
  assert.equal(tokenWrites.length, 2, '首次 GET 仅更新隐藏链接旧列清空与密钥表令牌');
  assert.ok(
    tokenWrites.some((item) =>
      /UPDATE\s+aggregates\s+SET\s+access_token\s*=\s*NULL/i.test(item.sql),
    ),
    '隐藏链接旧列清空（不写明文）',
  );
  assert.ok(
    tokenWrites.some((item) => /UPDATE\s+aggregate_access_keys/i.test(item.sql)),
    '密钥表同步新令牌',
  );
  assert.ok(
    !tokenWrites.some((item) => /access_token\s*=\s*\?/i.test(item.sql)),
    '不得写入明文到旧列',
  );
  const telemetry = ctx.statements.filter(isUsageTelemetry).length;
  assert.equal(
    totalChanges(ctx.db),
    changesBefore + tokenWrites.length + telemetry,
    '首次 GET 仅允许令牌同步与访问密钥使用计数更新',
  );
  const second = await readOnlyInject(
    ctx,
    { method: 'GET', url: '/profile/profile-rot?token=profile-rot-token' },
    '第二次 GET',
  );
  assert.equal(second.statusCode, 200);
  assert.equal(headerOf(second, 'etag'), headerOf(first, 'etag'));
  assert.equal(second.payload, first.payload);
  await assertHiddenLinkAuth(ctx, 'sub-rot-link', 'old-token-w13', 'new-token-w13');
}

test('W1-3 订阅 token 与隐藏链接不一致：首次 GET 恰一次 UPDATE、后续零写并使用新 token', async (t) => {
  const ctx = await makePublicApp(t, seedRotatedProfile);
  ctx.stub.state.subscriptions = [
    { name: 'sub-rot', source: 'remote', url: 'https://upstream.example/rot' },
  ];
  const beforeHidden = ctx.db
    .prepare("SELECT id, access_token, updated_at FROM aggregates WHERE slug = 'sub-rot-link'")
    .get() as { id: number; access_token: string | null; updated_at: string };
  assert.equal(beforeHidden.access_token, null);
  assert.equal(hiddenKeyToken(ctx.db, ctx.key), 'old-token-w13');
  const changesBefore = totalChanges(ctx.db);
  ctx.statements.length = 0;
  const first = await ctx.app.inject({
    method: 'GET',
    url: '/profile/profile-rot?token=profile-rot-token',
  });
  assert.equal(first.statusCode, 200, first.payload);
  assert.ok(first.payload.includes('/sub/sub-rot-link?token=new-token-w13'));
  assert.ok(!first.payload.includes('old-token-w13'));
  await assertRotatedTokenSync(ctx, first, beforeHidden, changesBefore);
});

test('W1-3 缺失隐藏链接：预览只读、连续 GET 确定性失败不建链接、prepare-links 后稳定 200', async (t) => {
  const ctx = await makePublicApp(t, seedMissingProfile);
  const profileId = Number(
    (
      ctx.db.prepare("SELECT id FROM aggregates WHERE slug = 'profile-missing'").get() as {
        id: number;
      }
    ).id,
  );
  const preview = await assertPreviewReadOnly(ctx, profileId);
  assert.ok(!preview.content.includes('old-token-w13'));
  const url = '/profile/profile-missing?token=profile-missing-token';
  const first = await readOnlyInject(ctx, { method: 'GET', url }, '缺失链接第一次 GET');
  assert.equal(first.statusCode, 409);
  assert.equal(first.payload, 'No Usable Members');
  assert.equal(headerOf(first, 'cache-control'), 'no-store');
  assert.equal(hiddenCount(ctx.db), 0, '公开 GET 不得创建隐藏链接');
  const second = await readOnlyInject(ctx, { method: 'GET', url }, '缺失链接第二次 GET');
  assert.equal(second.statusCode, first.statusCode);
  assert.equal(second.payload, first.payload);
  assert.equal(headerOf(second, 'etag'), headerOf(first, 'etag'));
  ctx.statements.length = 0;
  const prepared = await ctx.app.inject({
    method: 'POST',
    url: `/api/v1/aggregates/${profileId}/actions/prepare-links`,
    headers: { cookie: ctx.cookie, 'content-type': 'application/json' },
    payload: '{}',
  });
  assert.equal(prepared.statusCode, 200, prepared.payload);
  assert.equal(JSON.parse(prepared.payload).data.created, 1);
  assert.equal(hiddenCount(ctx.db), 1);
  const linkSlug = (
    ctx.db.prepare('SELECT slug FROM aggregates WHERE hidden = 1').get() as { slug: string }
  ).slug;
  await assertPrepareLinksIdempotent(ctx, profileId, 'sub-missing');
  const okFirst = await readOnlyInject(ctx, { method: 'GET', url }, '准备链接后第一次 GET');
  assert.equal(okFirst.statusCode, 200, okFirst.payload);
  assert.ok(okFirst.payload.includes(`/sub/${linkSlug}?token=rotated-token-w13`));
  const okSecond = await readOnlyInject(ctx, { method: 'GET', url }, '准备链接后第二次 GET');
  assert.equal(okSecond.statusCode, 200);
  assert.equal(headerOf(okSecond, 'etag'), headerOf(okFirst, 'etag'));
  assert.equal(okSecond.payload, okFirst.payload);
});

test('W1-3 缺失隐藏链接只跳过该启用订阅：输出确定性跳过注释且不生成随机 slug', async (t) => {
  const ctx = await makePublicApp(t, seedPartialMissingProfile);
  const beforeHidden = hiddenCount(ctx.db);
  const url = '/profile/profile-partial?token=profile-partial-token';
  const first = await readOnlyInject(ctx, { method: 'GET', url }, '部分缺失第一次 GET');
  assert.equal(first.statusCode, 200, first.payload);
  assert.ok(first.payload.includes('已跳过代理订阅「sub-missing」'), first.payload);
  assert.ok(first.payload.includes('/sub/sub-ready-link?token=ready-token-w13'));
  assert.ok(!/\/sub\/sub-[a-z0-9]{8}/.test(first.payload), '不得分配随机 slug');
  assert.ok(!first.payload.includes('/sub/?'), '不得输出缺失链接占位路径');
  assert.equal(hiddenCount(ctx.db), beforeHidden);
  const second = await readOnlyInject(ctx, { method: 'GET', url }, '部分缺失第二次 GET');
  assert.equal(second.statusCode, 200);
  assert.equal(second.payload, first.payload);
  assert.equal(headerOf(second, 'etag'), headerOf(first, 'etag'));
});

test('W1-3 profile 请求批量加载：查询次数与订阅数无关且无逐订阅/逐规则查询', async (t) => {
  const ctx = await makePublicApp(t, seedQueryCountFixture);
  await captureProfileSelects(ctx, 'profile-q2');
  await captureProfileSelects(ctx, 'profile-q20');
  const small = await captureProfileSelects(ctx, 'profile-q2');
  const large = await captureProfileSelects(ctx, 'profile-q20');
  assert.equal(
    large.selects.length,
    small.selects.length,
    `2/20 订阅查询数应相同：${small.selects.length} vs ${large.selects.length}`,
  );
  assertBatchQueries(large.selects);
  assertProfileYaml(large.res.payload, 'profile-q20', 20);
  assert.match(headerOf(large.res, 'etag'), /^"[0-9a-f]{40}"$/);
  const repeat = await captureProfileSelects(ctx, 'profile-q20');
  assert.equal(headerOf(repeat.res, 'etag'), headerOf(large.res, 'etag'));
  assert.equal(repeat.res.payload, large.res.payload);
  assert.ok(small.res.payload.includes('/profile/profile-q2/rule/'));
});
