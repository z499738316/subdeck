/*
 * B3 整包/订阅/书源可靠性：
 * - AC-03 删除订阅清理 profile 引用、缺失订阅跳过且不重建隐藏链接、公开 GET 只读；
 * - AC-06 书源手动顺序按 config.resourceIds 首次出现顺序；
 * - AC-10 profile rule-provider 过期在读取时判定、续期恢复、直接 URL 404。
 * 临时 DATA_DIR + 本机 Sub-Store 桩；不访问外网/生产。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { closeB3b, createB3bApp, json } from './helpers/b3b-app.ts';
import {
  seedAggregate,
  seedResource,
  seedSubscriptionAccessToken,
  seedSubscriptionState,
} from './helpers/b3b-seed.ts';
import { startSubstoreStub } from './helpers/b3b-stubs.ts';
import { aggregateProviderKey } from '../src/shared/aggregate-provider-key.js';
import { subscriptionIdForName } from '../src/modules/b3b/subscription-id.js';
import {
  parseMemberEntry,
  parseRuleEntry,
  parseSubscriptionEntry,
} from '../src/modules/profile/normalize/parse.js';
import { writePendingCleanup } from '../src/modules/b3b/subscriptions/repository.js';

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

const PROFILE_TOKEN = 'profile-token-b3-reliability';
const PROFILE_SLUG = 'profile-b3';

function bookSource(name: string, url: string) {
  return {
    bookSourceName: name,
    bookSourceUrl: url,
    searchUrl: `${url}/search?q={{key}}`,
  };
}

function bookContent(name: string, url: string) {
  return `${JSON.stringify([bookSource(name, url)], null, 2)}\n`;
}

async function setupWithStub(t: TestContext, names: string[] = ['S1', 'S2']) {
  const stub = await startSubstoreStub({
    subscriptions: names.map((name) => ({
      name,
      source: 'remote',
      url: `https://sub.example.test/${name}`,
    })),
  });
  const ctx = (await createB3bApp({ substoreBaseUrl: stub.url })) as Context;
  t.after(async () => {
    await closeB3b(ctx);
    await stub.close();
  });
  return { ctx, stub };
}

async function createSubscription(ctx: Context, name: string, token: string) {
  const res = await ctx.request('POST', '/api/v1/subscriptions', {
    body: { name, source: 'remote', url: `https://sub.example.test/${name}`, accessToken: token },
  });
  assert.equal(res.statusCode, 201, res.payload);
}

async function createProfile(
  ctx: Context,
  slug: string,
  config: Record<string, unknown>,
  token = PROFILE_TOKEN,
) {
  const res = await ctx.request('POST', '/api/v1/aggregates', {
    body: { name: slug, slug, kind: 'profile', accessToken: token, config },
  });
  assert.equal(res.statusCode, 201, res.payload);
  return json(res).data as {
    aggregate: { id: number; slug: string; revision: number; config: Record<string, unknown> };
    warnings: string[];
  };
}

function profileConfig(
  subscriptions: unknown[],
  rules: unknown[] = [],
  groups: unknown[] = [
    { name: 'PROXY', type: 'select', members: [{ type: 'builtin', name: 'DIRECT' }] },
  ],
  final = groups.length ? 'PROXY' : 'DIRECT',
) {
  return { subscriptions, rules, groups, settings: {}, final };
}

function hiddenCount(ctx: Context) {
  return Number(
    (ctx.db.prepare('SELECT COUNT(*) AS n FROM aggregates WHERE hidden = 1').get() as { n: number })
      .n,
  );
}

async function assertProfileCleanupAfterDelete(
  ctx: Context,
  profile: { aggregate: { id: number; revision: number } },
  normalId: number,
): Promise<void> {
  const profileId = profile.aggregate.id;
  assert.equal(hiddenCount(ctx), 1, '只删除 S1 隐藏链接');
  const stateRows = ctx.db.prepare('SELECT name FROM subscription_states').all() as Array<{
    name: string;
  }>;
  assert.equal(
    stateRows.some((item) => item.name === 'S1'),
    false,
  );
  const tokenRows = ctx.db.prepare('SELECT name FROM subscription_access_tokens').all() as Array<{
    name: string;
  }>;
  assert.deepEqual(
    tokenRows.map((item) => item.name),
    ['S2'],
  );
  const detail = json(await ctx.request('GET', `/api/v1/aggregates/${profileId}`)).data as {
    revision: number;
    config: {
      subscriptions: unknown[];
      groups: Array<{ name: string; members: Array<{ name: string }> }>;
      rules: unknown[];
      final: string;
    };
  };
  assert.deepEqual(
    (detail.config.subscriptions as Array<{ name: string }>).map((item) => item.name),
    ['S2'],
  );
  assert.equal((detail.config.subscriptions as Array<{ interval?: number }>)[0].interval, 3600);
  assert.deepEqual(detail.config.groups[0].members, [{ type: 'subscription', name: 'S2' }]);
  assert.equal(detail.config.groups[1].name, 'PROXY');
  assert.equal(detail.config.rules.length, 1);
  assert.equal(detail.config.final, 'PROXY');
  assert.ok(detail.revision > profile.aggregate.revision);
  const normalRow = ctx.db
    .prepare('SELECT config, revision, updated_at FROM aggregates WHERE id = ?')
    .get(normalId) as { config: string; revision: number; updated_at: string };
  assert.deepEqual(JSON.parse(normalRow.config), { subscriptions: ['S1', 'S2'] });
  assert.equal(normalRow.revision, 5);
  assert.equal(normalRow.updated_at, '2026-01-02T03:04:05.000Z');
}

async function assertProfilePreviewHasNoDeleted(ctx: Context, profileId: number): Promise<void> {
  const preview = await ctx.request('GET', `/api/v1/aggregates/${profileId}/profile/preview`);
  assert.equal(preview.statusCode, 200, preview.payload);
  assert.ok(!preview.payload.includes('S1'));
  assert.ok(!String(json(preview).data.content).includes('/sub/?'));
  const publicProfile = await ctx.request(
    'GET',
    `/profile/${PROFILE_SLUG}?token=${encodeURIComponent(PROFILE_TOKEN)}`,
  );
  assert.equal(publicProfile.statusCode, 200, publicProfile.payload);
  assert.ok(publicProfile.payload.includes('/sub/'));
  assert.ok(!publicProfile.payload.includes('S1'));
  assert.ok(!publicProfile.payload.includes('/sub/?'));
}

test('AC-03 删除订阅清理 profile 引用/组成员/隐藏链接，普通聚合引用保持原样', async (t) => {
  const { ctx } = await setupWithStub(t, []);
  await createSubscription(ctx, 'S1', 'token-s1-0123456789');
  await createSubscription(ctx, 'S2', 'token-s2-0123456789');
  const ruleId = seedResource(ctx.db, {
    name: 'Profile Rule',
    slug: 'profile-rule-b3',
    kind: 'rules',
    content: 'DOMAIN-SUFFIX,profile.example.test,PROXY\n',
  });
  const created = await createProfile(
    ctx,
    PROFILE_SLUG,
    profileConfig(
      ['S1', 'S2'],
      [{ type: 'resource', id: ruleId, interval: 86400 }],
      [
        {
          name: 'AUTO',
          type: 'url-test',
          members: [
            { type: 'subscription', name: 'S1' },
            { type: 'subscription', name: 'S2' },
          ],
        },
        {
          name: 'PROXY',
          type: 'select',
          members: [
            { type: 'group', name: 'AUTO' },
            { type: 'builtin', name: 'DIRECT' },
          ],
        },
      ],
      'PROXY',
    ),
  );
  assert.equal(hiddenCount(ctx), 2);
  const profileId = created.aggregate.id;
  const normalId = seedAggregate(ctx.db, {
    slug: 'normal-substore-ref',
    kind: 'substore',
    config: JSON.stringify({ subscriptions: ['S1', 'S2'] }),
    revision: 5,
    updated_at: '2026-01-02T03:04:05.000Z',
  });

  const deleted = await ctx.request(
    'DELETE',
    `/api/v1/subscriptions/${subscriptionIdForName('S1')}`,
  );
  assert.equal(deleted.statusCode, 204, deleted.payload);
  await assertProfileCleanupAfterDelete(ctx, created, normalId);
  await assertProfilePreviewHasNoDeleted(ctx, profileId);
});

async function assertMissingPreviewAndPublic(
  ctx: Context,
  profileId: number,
  missing: string,
): Promise<void> {
  const preview = await ctx.request('GET', `/api/v1/aggregates/${profileId}/profile/preview`);
  assert.equal(preview.statusCode, 200, preview.payload);
  const previewData = json(preview).data;
  assert.ok(
    previewData.skipped.some(
      (item: { type: string; name?: string; reason: string }) =>
        item.type === 'subscription' && item.name === missing && item.reason.includes('已删除'),
    ),
    preview.payload,
  );
  assert.ok(
    !previewData.content.includes(`「${missing}」:`) &&
      !previewData.content.includes(`"${missing}":`),
  );
  assert.ok(!previewData.content.includes('/sub/?'));
  assert.ok(!previewData.content.includes(`/${missing}`));
  const download = await ctx.request('GET', `/api/v1/aggregates/${profileId}/profile/download`);
  assert.equal(download.statusCode, 200, download.payload);
  assert.ok(!download.payload.includes(`"${missing}":`));
  assert.ok(!download.payload.includes('/sub/?'));
  const publicGet = await ctx.request(
    'GET',
    `/profile/profile-dangling?token=${encodeURIComponent(PROFILE_TOKEN)}`,
  );
  assert.equal(publicGet.statusCode, 200, publicGet.payload);
  assert.ok(!publicGet.payload.includes(`"${missing}":`));
  assert.ok(!publicGet.payload.includes('/sub/?'));
}

async function assertOnlyMissingProfile(ctx: Context, missing: string): Promise<void> {
  // 仅剩缺失订阅：公开 409、管理预览 409、重复 GET 零业务写、不建隐藏链接。
  const onlyMissing = await createProfile(ctx, 'profile-only-missing', profileConfig([missing]));
  assert.equal(hiddenCount(ctx), 1, '缺失成员不得生成隐藏链接');
  const missingPublic = await ctx.request(
    'GET',
    `/profile/profile-only-missing?token=${encodeURIComponent(PROFILE_TOKEN)}`,
  );
  assert.equal(missingPublic.statusCode, 409, missingPublic.payload);
  assert.equal(missingPublic.payload, 'No Usable Members');
  const profileRowBefore = ctx.db
    .prepare('SELECT revision, updated_at FROM aggregates WHERE id = ?')
    .get(onlyMissing.aggregate.id);
  const missingPublicAgain = await ctx.request(
    'GET',
    `/profile/profile-only-missing?token=${encodeURIComponent(PROFILE_TOKEN)}`,
  );
  assert.equal(missingPublicAgain.statusCode, 409);
  assert.deepEqual(
    ctx.db
      .prepare('SELECT revision, updated_at FROM aggregates WHERE id = ?')
      .get(onlyMissing.aggregate.id),
    profileRowBefore,
  );
  assert.equal(hiddenCount(ctx), 1);
  const previewMissing = await ctx.request(
    'GET',
    `/api/v1/aggregates/${onlyMissing.aggregate.id}/profile/preview`,
  );
  assert.equal(previewMissing.statusCode, 409, previewMissing.payload);
  assert.equal(json(previewMissing).error.code, 'profile_no_members');
  const downloadMissing = await ctx.request(
    'GET',
    `/api/v1/aggregates/${onlyMissing.aggregate.id}/profile/download`,
  );
  assert.equal(downloadMissing.statusCode, 409, downloadMissing.payload);
}

test('AC-03 缺失订阅跳过且绝不重建隐藏链接；全部缺失 409；公开 GET 零写入', async (t) => {
  const { ctx } = await setupWithStub(t, []);
  await createSubscription(ctx, 'S1', 'token-s1-0123456789');
  const missing = 'S3-deleted';
  const created = await createProfile(ctx, 'profile-dangling', profileConfig(['S1', missing]));
  assert.equal(hiddenCount(ctx), 1, '只为存在订阅创建隐藏链接');
  assert.ok(
    created.warnings.some((item) => item.includes(missing)),
    created.warnings.join('\n'),
  );
  const profileId = created.aggregate.id;

  const prepare = await ctx.request(
    'POST',
    `/api/v1/aggregates/${profileId}/actions/prepare-links`,
    { body: {} },
  );
  assert.equal(prepare.statusCode, 200, prepare.payload);
  assert.equal(json(prepare).data.created, 0);
  assert.ok(json(prepare).data.warnings.some((item: string) => item.includes(missing)));
  assert.equal(hiddenCount(ctx), 1);

  await assertMissingPreviewAndPublic(ctx, profileId, missing);
  await assertOnlyMissingProfile(ctx, missing);
});

test('AC-03 引擎可达时仅引擎存在的订阅可 prepare-links 并用于整包', async (t) => {
  const { ctx } = await setupWithStub(t, ['engine-only']);
  const created = await createProfile(ctx, 'profile-engine-only', profileConfig(['engine-only']));
  assert.equal(hiddenCount(ctx), 1);
  assert.ok(!created.warnings.some((item) => item.includes('engine-only')));
  const publicProfile = await ctx.request(
    'GET',
    `/profile/profile-engine-only?token=${encodeURIComponent(PROFILE_TOKEN)}`,
  );
  assert.equal(publicProfile.statusCode, 200, publicProfile.payload);
  assert.ok(publicProfile.payload.includes('/sub/sub-'));
});

function seedBookOrderFixtures(ctx: Context) {
  const a = seedResource(ctx.db, {
    name: '合集 A',
    slug: 'book-a',
    kind: 'legado_book_source',
    content: bookContent('书源 A', 'https://a.example.test'),
  });
  const b = seedResource(ctx.db, {
    name: '合集 B',
    slug: 'book-b',
    kind: 'legado_book_source',
    content: bookContent('书源 B', 'https://b.example.test'),
  });
  const c = seedResource(ctx.db, {
    name: '合集 C',
    slug: 'book-c',
    kind: 'legado_book_source',
    content: bookContent('书源 C', 'https://c.example.test'),
  });
  const disabled = seedResource(ctx.db, {
    name: '停用合集',
    slug: 'book-off',
    kind: 'legado_book_source',
    enabled: 0,
    content: bookContent('停用书源', 'https://off.example.test'),
  });
  const raw = seedResource(ctx.db, {
    name: '非书源',
    slug: 'raw-not-book',
    kind: 'raw',
    content: 'hello',
  });

  return { a, b, c, disabled, raw };
}

async function assertBookOrderUpdates(
  ctx: Context,
  bookAggId: number,
  revision: number,
  ids: { a: number; b: number; c: number; disabled: number; raw: number },
  urlsOf: (content: string) => string[],
): Promise<void> {
  const { a, b, c, disabled, raw } = ids;
  const updated = await ctx.request('PUT', `/api/v1/aggregates/${bookAggId}`, {
    body: {
      name: '书源顺序',
      config: {
        mode: 'selected',
        resourceIds: [b, c, a, c, 999999, raw, disabled, b],
        healthFilter: 'reachable',
      },
    },
    ifMatch: `"rev-${revision}"`,
  });
  assert.equal(updated.statusCode, 200, updated.payload);
  const pub2 = await ctx.request('GET', '/booksource/book-order');
  assert.equal(pub2.statusCode, 200, pub2.payload);
  assert.deepEqual(urlsOf(pub2.payload), [
    'https://b.example.test',
    'https://c.example.test',
    'https://a.example.test',
  ]);

  const allMode = await ctx.request('PUT', `/api/v1/aggregates/${bookAggId}`, {
    body: { name: '书源顺序', config: { mode: 'all' } },
    ifMatch: updated.headers.etag,
  });
  assert.equal(allMode.statusCode, 200, allMode.payload);
  const pubAll = await ctx.request('GET', '/booksource/book-order');
  assert.equal(pubAll.statusCode, 200, pubAll.payload);
  assert.deepEqual(urlsOf(pubAll.payload), [
    'https://a.example.test',
    'https://b.example.test',
    'https://c.example.test',
  ]);
}

test('AC-06 书源手动模式按 config.resourceIds 首次出现顺序合并（公开与预览一致）', async (t) => {
  const ctx = (await createB3bApp()) as Context;
  t.after(() => closeB3b(ctx));
  const fixtures = seedBookOrderFixtures(ctx);
  const { a, b, c } = fixtures;
  const urlsOf = (content: string) =>
    (JSON.parse(content) as Array<{ bookSourceUrl: string }>).map((item) => item.bookSourceUrl);
  const created = await ctx.request('POST', '/api/v1/aggregates', {
    body: {
      name: '书源顺序',
      slug: 'book-order',
      kind: 'book_source',
      config: { mode: 'selected', resourceIds: [c, a, b], healthFilter: 'all' },
    },
  });
  assert.equal(created.statusCode, 201, created.payload);
  const bookAggId = json(created).data.aggregate.id;
  const pub = await ctx.request('GET', '/booksource/book-order');
  assert.equal(pub.statusCode, 200, pub.payload);
  assert.deepEqual(urlsOf(pub.payload), [
    'https://c.example.test',
    'https://a.example.test',
    'https://b.example.test',
  ]);
  const preview = await ctx.request('POST', '/api/v1/aggregates/preview', {
    body: {
      name: '书源顺序',
      kind: 'book_source',
      config: { mode: 'selected', resourceIds: [c, a, b], healthFilter: 'all' },
    },
  });
  assert.equal(preview.statusCode, 200, preview.payload);
  const previewContent = json(preview).data.content as string;
  assert.deepEqual(urlsOf(previewContent), urlsOf(pub.payload));

  await assertBookOrderUpdates(
    ctx,
    bookAggId,
    json(created).data.aggregate.revision,
    fixtures,
    urlsOf,
  );
});

async function createRuleExpiryProfile(ctx: Context) {
  const ruleResourceId = seedResource(ctx.db, {
    name: '正常规则',
    slug: 'rule-normal-b3',
    kind: 'rules',
    content: 'DOMAIN-SUFFIX,normal.example.test,PROXY\n',
  });
  const ruleAggSourceId = seedResource(ctx.db, {
    name: '过期聚合源规则',
    slug: 'rule-agg-source-b3',
    kind: 'rules',
    content: 'DOMAIN-SUFFIX,expired.example.test,PROXY\n',
  });
  const expiredRuleAgg = seedAggregate(ctx.db, {
    slug: 'expired-rule-agg',
    name: '过期规则聚合',
    kind: 'rules',
    enabled: 1,
    expires_at: '2000-01-01T00:00:00.000Z',
    config: JSON.stringify({ ruleType: 'proxy', behavior: 'classical', format: 'text' }),
    rule_ids: JSON.stringify([ruleAggSourceId]),
  });
  const futureRuleAgg = seedAggregate(ctx.db, {
    slug: 'future-rule-agg',
    name: '未过期规则聚合',
    kind: 'rules',
    enabled: 1,
    expires_at: '2099-01-01T00:00:00.000Z',
    config: JSON.stringify({ ruleType: 'proxy', behavior: 'classical', format: 'text' }),
    rule_ids: JSON.stringify([ruleAggSourceId]),
  });
  const created = await createProfile(
    ctx,
    'profile-rule-expiry',
    profileConfig(
      [],
      [
        { type: 'resource', id: ruleResourceId, interval: 86400 },
        { type: 'aggregate', id: expiredRuleAgg, interval: 7200 },
      ],
      [{ name: 'PROXY', type: 'select', members: [{ type: 'builtin', name: 'DIRECT' }] }],
      'PROXY',
    ),
  );
  const profileId = created.aggregate.id;
  return {
    profileId,
    ruleResourceId,
    expiredRuleAgg,
    futureRuleAgg,
  };
}

async function assertExpiredRulePreview(
  ctx: Context,
  fixture: Awaited<ReturnType<typeof createRuleExpiryProfile>>,
): Promise<void> {
  const { profileId, expiredRuleAgg } = fixture;
  const preview = await ctx.request('GET', `/api/v1/aggregates/${profileId}/profile/preview`);
  assert.equal(preview.statusCode, 200, preview.payload);
  const previewData = json(preview).data;
  assert.ok(
    previewData.skipped.some(
      (item: { type: string; name?: string; reason: string }) =>
        item.type === 'rule' && item.name === '过期规则聚合' && item.reason === '已到期',
    ),
    preview.payload,
  );
  assert.ok(
    previewData.warnings.some(
      (item: string) => item.includes('过期规则聚合') && item.includes('到期'),
    ),
  );
  assert.equal(previewData.stats.ruleProviders, 1);
  const expiredKey = aggregateProviderKey(profileId, 'aggregate', expiredRuleAgg);
  const download = await ctx.request('GET', `/api/v1/aggregates/${profileId}/profile/download`);
  assert.equal(download.statusCode, 200, download.payload);
  assert.ok(!download.payload.includes(expiredKey));
  const publicProfile = await ctx.request(
    'GET',
    `/profile/profile-rule-expiry?token=${encodeURIComponent(PROFILE_TOKEN)}`,
  );
  assert.equal(publicProfile.statusCode, 200, publicProfile.payload);
  assert.ok(!publicProfile.payload.includes(expiredKey));
}

async function assertRuleUrlsAndReadOnly(
  ctx: Context,
  fixture: Awaited<ReturnType<typeof createRuleExpiryProfile>>,
): Promise<void> {
  const { profileId, expiredRuleAgg, ruleResourceId } = fixture;
  const resourceKey = aggregateProviderKey(profileId, 'resource', ruleResourceId);
  const expiredKey = aggregateProviderKey(profileId, 'aggregate', expiredRuleAgg);
  const expiredRuleUrl = `/profile/profile-rule-expiry/rule/${expiredKey}?token=${encodeURIComponent(PROFILE_TOKEN)}`;
  const resourceRuleUrl = `/profile/profile-rule-expiry/rule/${resourceKey}?token=${encodeURIComponent(PROFILE_TOKEN)}`;
  const missing = await ctx.request('GET', expiredRuleUrl);
  assert.equal(missing.statusCode, 404, missing.payload);
  const okRule = await ctx.request('GET', resourceRuleUrl);
  assert.equal(okRule.statusCode, 200, okRule.payload);

  const ruleRowBefore = ctx.db
    .prepare('SELECT enabled, expires_at FROM aggregates WHERE id = ?')
    .get(expiredRuleAgg) as { enabled: number; expires_at: string };
  const profileBefore = ctx.db
    .prepare('SELECT revision, updated_at FROM aggregates WHERE id = ?')
    .get(profileId);
  const hiddenBefore = hiddenCount(ctx);
  const publicAgain = await ctx.request(
    'GET',
    `/profile/profile-rule-expiry?token=${encodeURIComponent(PROFILE_TOKEN)}`,
  );
  assert.equal(publicAgain.statusCode, 200);
  assert.deepEqual(
    ctx.db.prepare('SELECT revision, updated_at FROM aggregates WHERE id = ?').get(profileId),
    profileBefore,
  );
  assert.equal(hiddenCount(ctx), hiddenBefore, '读取不得写隐藏链接');
  const ruleRowAfter = ctx.db
    .prepare('SELECT enabled, expires_at FROM aggregates WHERE id = ?')
    .get(expiredRuleAgg) as { enabled: number; expires_at: string };
  assert.deepEqual(ruleRowAfter, ruleRowBefore);
}

async function assertRenewedRuleOutput(
  ctx: Context,
  fixture: Awaited<ReturnType<typeof createRuleExpiryProfile>>,
): Promise<void> {
  const { profileId, expiredRuleAgg, futureRuleAgg, ruleResourceId } = fixture;
  const expiredKey = aggregateProviderKey(profileId, 'aggregate', expiredRuleAgg);
  const expiredRuleUrl = `/profile/profile-rule-expiry/rule/${expiredKey}?token=${encodeURIComponent(PROFILE_TOKEN)}`;
  // 续期后无需修改 enabled 即恢复输出与直接访问。
  ctx.db
    .prepare('UPDATE aggregates SET expires_at = ? WHERE id = ?')
    .run('2099-01-01T00:00:00.000Z', expiredRuleAgg);
  const renewed = await ctx.request('GET', `/api/v1/aggregates/${profileId}/profile/preview`);
  assert.equal(renewed.statusCode, 200, renewed.payload);
  assert.equal(json(renewed).data.stats.ruleProviders, 2);
  const recovered = await ctx.request('GET', expiredRuleUrl);
  assert.equal(recovered.statusCode, 200, recovered.payload);

  // 保存引用过期规则聚合：保留引用并给 warning；未过期聚合照常输出。
  ctx.db
    .prepare('UPDATE aggregates SET expires_at = ? WHERE id = ?')
    .run('2000-01-01T00:00:00.000Z', expiredRuleAgg);
  const detail = await ctx.request('GET', `/api/v1/aggregates/${profileId}`);
  const saved = await ctx.request('PUT', `/api/v1/aggregates/${profileId}`, {
    body: {
      name: '过期规则整包',
      config: {
        ...(json(detail).data.config as Record<string, unknown>),
        rules: [
          { type: 'resource', id: ruleResourceId, interval: 86400 },
          { type: 'aggregate', id: expiredRuleAgg, interval: 7200 },
          { type: 'aggregate', id: futureRuleAgg, interval: 7200 },
        ],
      },
    },
    ifMatch: detail.headers.etag,
  });
  assert.equal(saved.statusCode, 200, saved.payload);
  assert.ok(json(saved).data.warnings.some((item: string) => item.includes('过期规则聚合')));
}

async function assertExpiredProfileSelf(ctx: Context, ruleResourceId: number): Promise<void> {
  // profile 自身到期：/profile 与 /profile/rule 都 404。
  const expiredProfile = await createProfile(
    ctx,
    'profile-self-expired',
    profileConfig([], [{ type: 'resource', id: ruleResourceId, interval: 86400 }]),
  );
  ctx.db
    .prepare('UPDATE aggregates SET expires_at = ? WHERE id = ?')
    .run('2000-01-01T00:00:00.000Z', expiredProfile.aggregate.id);
  const selfKey = aggregateProviderKey(expiredProfile.aggregate.id, 'resource', ruleResourceId);
  assert.equal(
    (
      await ctx.request(
        'GET',
        `/profile/profile-self-expired?token=${encodeURIComponent(PROFILE_TOKEN)}`,
      )
    ).statusCode,
    404,
  );
  assert.equal(
    (
      await ctx.request(
        'GET',
        `/profile/profile-self-expired/rule/${selfKey}?token=${encodeURIComponent(PROFILE_TOKEN)}`,
      )
    ).statusCode,
    404,
  );
}

test('AC-10 profile rule-provider 过期读取时跳过，直接 URL 404，续期自动恢复且只读', async (t) => {
  const ctx = (await createB3bApp()) as Context;
  t.after(() => closeB3b(ctx));
  const fixture = await createRuleExpiryProfile(ctx);
  await assertExpiredRulePreview(ctx, fixture);
  await assertRuleUrlsAndReadOnly(ctx, fixture);
  await assertRenewedRuleOutput(ctx, fixture);
  await assertExpiredProfileSelf(ctx, fixture.ruleResourceId);
});

test('AC-09/SEC-B3-16 profile 非字符串 name 不产生 [object Object] 且不读原型链', () => {
  assert.equal(parseSubscriptionEntry({ name: { x: 1 } }).name, '');
  assert.equal(parseSubscriptionEntry({ name: 123 }).name, '');
  assert.equal(parseSubscriptionEntry({ name: ['a'] }).name, '');
  assert.equal(parseSubscriptionEntry({ name: '   ' }).name, '');
  assert.equal(parseSubscriptionEntry(Object.create({ name: 'proto' })).name, '');
  assert.deepEqual(parseSubscriptionEntry({ name: ' 旧订阅 ', interval: 120 }), {
    name: '旧订阅',
    interval: 120,
  });
  assert.equal(parseMemberEntry({ type: 'subscription', name: { y: 2 } }).name, '');
  assert.equal(parseMemberEntry(Object.create({ type: 'subscription', name: 'proto' })).name, '');
  assert.equal(parseRuleEntry({ type: 'resource', id: 1, name: { z: 3 } }).name, '');
  assert.equal(parseRuleEntry({ type: 'resource', id: 1, name: ' 规则 ' }).name, '规则');
});

function profileCountOf(ctx: Context): number {
  return Number(
    (
      ctx.db.prepare("SELECT COUNT(*) AS n FROM aggregates WHERE kind = 'profile'").get() as {
        n: number;
      }
    ).n,
  );
}

async function assertProfileCreateRejected(
  ctx: Context,
  slug: string,
  config: Record<string, unknown>,
  fieldPart: string,
): Promise<void> {
  const res = await ctx.request('POST', '/api/v1/aggregates', {
    body: {
      name: slug,
      slug,
      kind: 'profile',
      accessToken: PROFILE_TOKEN,
      config,
    },
  });
  assert.equal(res.statusCode, 422, res.payload);
  assert.equal(json(res).error.code, 'validation_failed');
  assert.ok(!res.payload.includes('[object Object]'));
  assert.ok(
    json(res).error.fieldErrors.some(
      (item: { path?: string }) => item.path?.includes(fieldPart) === true,
    ),
    res.payload,
  );
}

async function assertProfileMalformedCreates(ctx: Context): Promise<void> {
  const before = profileCountOf(ctx);
  await assertProfileCreateRejected(
    ctx,
    'profile-bad-sub-b3',
    {
      subscriptions: [{ name: { x: 1 } }, { name: 123 }, { name: ['a'] }, { name: 'S1' }],
      rules: [],
      groups: [],
      settings: {},
      final: 'DIRECT',
    },
    'subscriptions',
  );
  await assertProfileCreateRejected(
    ctx,
    'profile-bad-member-b3',
    profileConfig(
      ['S1'],
      [],
      [{ name: 'G', type: 'select', members: [{ type: 'subscription', name: { y: 2 } }] }],
      'G',
    ),
    'members',
  );
  await assertProfileCreateRejected(
    ctx,
    'profile-bad-group-b3',
    profileConfig(['S1'], [], [{ name: { x: 1 }, type: 'select', members: [] }], 'DIRECT'),
    'groups',
  );
  assert.equal(profileCountOf(ctx), before, '畸形 profile 不得落库');
}

async function assertLegacyMalformedProfileReadable(ctx: Context): Promise<void> {
  const legacyId = seedAggregate(ctx.db, {
    slug: 'profile-legacy-bad-b3',
    kind: 'profile',
    access_token: PROFILE_TOKEN,
    config: JSON.stringify({
      subscriptions: [
        { name: { x: 1 } },
        { name: 123 },
        { name: ['a'] },
        { name: 'S1', interval: 120 },
      ],
      rules: [],
      groups: [
        { name: { x: 1 }, type: 'select', members: [] },
        {
          name: 'G',
          type: 'select',
          members: [
            { type: 'subscription', name: { y: 2 } },
            { type: 'builtin', name: 'DIRECT' },
          ],
        },
      ],
      settings: {},
      final: 'G',
    }),
  });
  const detail = await ctx.request('GET', `/api/v1/aggregates/${legacyId}`);
  assert.equal(detail.statusCode, 200, detail.payload);
  assert.ok(!detail.payload.includes('[object Object]'));
  assert.deepEqual(json(detail).data.config.subscriptions, [{ name: 'S1', interval: 120 }]);
  assert.equal(json(detail).data.stats.subscriptions, 1);
  assert.equal(
    json(detail).data.config.groups.some((group: { name: string }) => group.name === 'G'),
    true,
  );
  const list = await ctx.request('GET', '/api/v1/aggregates?kind=profile');
  assert.equal(list.statusCode, 200, list.payload);
  assert.ok(!list.payload.includes('[object Object]'));
  const preview = await ctx.request('GET', `/api/v1/aggregates/${legacyId}/profile/preview`);
  assert.ok([200, 409].includes(preview.statusCode), preview.payload);
  assert.ok(!preview.payload.includes('[object Object]'));
}

test('AC-09/SEC-B3-16 profile 畸形名称 422 不落库，旧畸形行读取/统计/预览无 [object Object]', async (t) => {
  const { ctx } = await setupWithStub(t, ['S1']);
  await assertProfileMalformedCreates(ctx);
  await assertLegacyMalformedProfileReadable(ctx);
});

test('AC-09 profile 旧 {name,interval} 条目与组成员保留，统计/预览一致', async (t) => {
  const { ctx } = await setupWithStub(t, ['S1', 'S2']);
  const created = await createProfile(
    ctx,
    'profile-old-b3',
    profileConfig(
      [{ name: 'S1', interval: 120 }, { name: 'S2', interval: 60 }, { name: '  S1  ' }],
      [],
      [
        {
          name: 'G',
          type: 'select',
          members: [
            { type: 'subscription', name: 'S1' },
            { type: 'builtin', name: 'DIRECT' },
          ],
        },
      ],
      'G',
    ),
  );
  assert.deepEqual(created.aggregate.config.subscriptions, [
    { name: 'S1', interval: 120 },
    { name: 'S2', interval: 60 },
  ]);
  const detail = await ctx.request('GET', `/api/v1/aggregates/${created.aggregate.id}`);
  assert.equal(detail.statusCode, 200, detail.payload);
  assert.equal(json(detail).data.stats.subscriptions, 2);
  assert.equal(hiddenCount(ctx), 2);
  const preview = await ctx.request(
    'GET',
    `/api/v1/aggregates/${created.aggregate.id}/profile/preview`,
  );
  assert.equal(preview.statusCode, 200, preview.payload);
  assert.ok(String(json(preview).data.content).includes('/sub/sub-'));
  assert.ok(!preview.payload.includes('[object Object]'));
});

function seedProfileEngineGhosts(ctx: Context): Buffer {
  const key = ctx.key as Buffer;
  seedSubscriptionState(ctx.db, 'ghost', 1);
  seedSubscriptionAccessToken(ctx.db, key, 'ghost', 'ghost-token-b3');
  ctx.db
    .prepare(
      `INSERT INTO subscription_checks (subscription_name, status, checked_at, created_at)
       VALUES ('ghost', 'ok', ?, ?)`,
    )
    .run(new Date().toISOString(), new Date().toISOString());
  seedSubscriptionState(ctx.db, 'ghost-link', 1);
  seedSubscriptionAccessToken(ctx.db, key, 'ghost-link', 'ghost-link-token');
  seedAggregate(ctx.db, {
    slug: 'ghost-link-b3',
    name: 'ghost-link · 订阅链接',
    kind: 'substore',
    hidden: 1,
    config: JSON.stringify({ subscriptions: ['ghost-link'] }),
    access_token: 'ghost-link-token',
  });
  return key;
}

function ghostHiddenLinkCount(ctx: Context): number {
  return Number(
    (
      ctx.db
        .prepare("SELECT COUNT(*) AS n FROM aggregates WHERE hidden = 1 AND config LIKE '%ghost%'")
        .get() as { n: number }
    ).n,
  );
}

async function assertEngineAwareProfileContent(ctx: Context, profileId: number): Promise<void> {
  const preview = await ctx.request('GET', `/api/v1/aggregates/${profileId}/profile/preview`);
  assert.equal(preview.statusCode, 200, preview.payload);
  const content = String(json(preview).data.content);
  assert.ok(content.includes('/sub/'));
  assert.ok(!content.includes('ghost-link-b3'));
  assert.ok(!content.includes('ghost-token-b3'));
  assert.ok(!content.includes('ghost:'));
  const prepared = await ctx.request(
    'POST',
    `/api/v1/aggregates/${profileId}/actions/prepare-links`,
    { body: {} },
  );
  assert.equal(prepared.statusCode, 200, prepared.payload);
  assert.equal(json(prepared).data.created, 0);
  assert.equal(hiddenCount(ctx), 1);
  const download = await ctx.request('GET', `/api/v1/aggregates/${profileId}/profile/download`);
  assert.equal(download.statusCode, 200, download.payload);
  assert.ok(!download.payload.includes('ghost-link-b3'));
  assert.ok(!download.payload.includes('ghost-token-b3'));
}

test('SEC-B3-23/AC-03 引擎可达以引擎订阅名为准：本地残留记录不建链接也不输出 provider', async (t) => {
  const { ctx } = await setupWithStub(t, ['engine-live']);
  seedProfileEngineGhosts(ctx);
  const created = await createProfile(
    ctx,
    'profile-engine-auth-b3',
    profileConfig(['engine-live', 'ghost', 'ghost-link']),
  );
  assert.equal(hiddenCount(ctx), 1, '启动/变更对账清理幽灵隐藏链接，只保留 engine-live');
  assert.ok(created.warnings.some((item) => item.includes('ghost')));
  assert.ok(created.warnings.some((item) => item.includes('ghost-link')));
  assert.equal(ghostHiddenLinkCount(ctx), 0, '幽灵隐藏链接随对账清理');
  const ghostState = ctx.db
    .prepare("SELECT COUNT(*) AS n FROM subscription_states WHERE name IN ('ghost','ghost-link')")
    .get() as { n: number };
  assert.equal(Number(ghostState.n), 0, '幽灵订阅 state 清理');
  const ghostChecks = ctx.db
    .prepare("SELECT COUNT(*) AS n FROM subscription_checks WHERE subscription_name = 'ghost'")
    .get() as { n: number };
  assert.equal(Number(ghostChecks.n), 0, '幽灵体检记录清理');
  await assertEngineAwareProfileContent(ctx, created.aggregate.id);
});

test('AC-03 引擎未配置时回退本地显式记录，待删名称与体检残留不计入', async (t) => {
  const ctx = (await createB3bApp()) as Context;
  t.after(() => closeB3b(ctx));
  const key = ctx.key as Buffer;
  seedSubscriptionState(ctx.db, 'local-only', 1);
  seedSubscriptionAccessToken(ctx.db, key, 'local-only', 'local-token-b3');
  seedSubscriptionState(ctx.db, 'pending-ghost', 1);
  ctx.db
    .prepare(
      `INSERT INTO subscription_checks (subscription_name, status, checked_at, created_at)
       VALUES ('pending-ghost', 'ok', ?, ?)`,
    )
    .run(new Date().toISOString(), new Date().toISOString());
  writePendingCleanup(
    ctx.db,
    { names: ['pending-ghost'], hiddenIds: [] },
    new Date().toISOString(),
  );
  const created = await createProfile(
    ctx,
    'profile-local-fallback-b3',
    profileConfig(['local-only', 'pending-ghost']),
  );
  assert.equal(hiddenCount(ctx), 1, '仅本地活跃订阅创建隐藏链接');
  assert.ok(created.warnings.some((item) => item.includes('pending-ghost')));
  const ghosts = Number(
    (
      ctx.db
        .prepare(
          "SELECT COUNT(*) AS n FROM aggregates WHERE hidden = 1 AND config LIKE '%pending-ghost%'",
        )
        .get() as { n: number }
    ).n,
  );
  assert.equal(ghosts, 0);
});
