/*
 * B3b-AC-07：aggregates token 不下发、A17 服务端生成完整链接、只读/审计/限流。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createB3bApp, closeB3b, json, auditRows, findForbiddenKeys } from './helpers/b3b-app.js';
import { seedAggregate } from './helpers/b3b-seed.js';

const TOKEN = 'fixture-access-token-123';

function mk(db, overrides) {
  return seedAggregate(db, {
    name: overrides.name,
    kind: overrides.kind,
    config: JSON.stringify(overrides.config || {}),
    access_token: overrides.accessToken ?? null,
    slug: overrides.slug,
  });
}

function call(request) {
  return (method, url, body, options = {}) =>
    request(method, url, { ...options, ...(body !== undefined ? { body } : {}) });
}

async function createApp(t, config = {}) {
  const context = await createB3bApp(config);
  t.after(() => closeB3b(context));
  return context;
}

test('A1/A4 不返回 token/掩码/缓存正文，只有顶层 hasAccessToken', async (t) => {
  const context = await createApp(t);
  const request = call(context.request);
  const id = mk(context.db, {
    name: 'Profile Token',
    slug: 'profile-token',
    kind: 'profile',
    accessToken: TOKEN,
    config: { subscriptions: [], rules: [] },
  });
  const list = await request('GET', '/api/v1/aggregates');
  const detail = await request('GET', `/api/v1/aggregates/${id}`);
  for (const response of [list, detail]) {
    assert.equal(response.statusCode, 200);
    assert.deepEqual(
      findForbiddenKeys(json(response), [
        'accessToken',
        'accessTokenMask',
        'cachedContent',
        'cachedAt',
        'cachedBytes',
      ]),
      [],
    );
    assert.ok(!response.payload.includes(TOKEN));
  }
  assert.equal(json(detail).data.hasAccessToken, true);
  assert.equal(json(detail).data.stats.hasAccessToken, undefined);
});

async function assertKindLink(context, request, kind, config, expectedPrefix) {
  const id = mk(context.db, {
    name: `${kind}-${Math.random().toString(36).slice(2, 8)}`,
    slug: `link-${kind}-${Math.random().toString(36).slice(2, 8)}`,
    kind,
    config,
    accessToken: TOKEN,
  });
  const revisionBefore = context.db
    .prepare('SELECT revision FROM aggregates WHERE id = ?')
    .get(id).revision;
  const result = await request('POST', `/api/v1/aggregates/${id}/links`, {});
  assert.equal(result.statusCode, 200, `${kind}: ${result.payload}`);
  assert.equal(result.headers['cache-control'], 'no-store');
  const data = json(result).data;
  assert.equal(data.kind, kind);
  assert.equal(data.hasAccessToken, true);
  assert.ok(data.publicPath.startsWith(expectedPrefix), `${kind} -> ${data.publicPath}`);
  assert.ok(data.url.startsWith('http'));
  assert.ok(data.url.includes(`token=${encodeURIComponent(TOKEN)}`));
  assert.equal(
    context.db.prepare('SELECT revision FROM aggregates WHERE id = ?').get(id).revision,
    revisionBefore,
  );
}

test('A17 各 kind 公开路径与 token 规则', async (t) => {
  const context = await createApp(t);
  const request = call(context.request);
  await assertKindLink(context, request, 'rules', { ruleType: 'proxy' }, '/rules/proxy/');
  await assertKindLink(context, request, 'rules', { ruleType: 'replace' }, '/rules/replacerule/');
  await assertKindLink(context, request, 'rules', { ruleType: 'toc' }, '/rules/tocrule/');
  await assertKindLink(context, request, 'tvbox', {}, '/tvbox/');
  await assertKindLink(context, request, 'book_source', {}, '/booksource/');
  await assertKindLink(context, request, 'file', { format: 'opml', resourceIds: [] }, '/opml/');
  await assertKindLink(context, request, 'file', { format: 'raw', resourceIds: [] }, '/raw/');
  await assertKindLink(context, request, 'substore', { subscriptions: [] }, '/sub/');
});

test('A17 profile/ai 缺 token、file 损坏、非订阅选项 422', async (t) => {
  const context = await createApp(t);
  const request = call(context.request);
  const noToken = mk(context.db, {
    name: 'No Token Profile',
    slug: 'no-token-profile',
    kind: 'profile',
    config: { subscriptions: [], rules: [] },
  });
  const required = await request('POST', `/api/v1/aggregates/${noToken}/links`, {});
  assert.equal(required.statusCode, 409);
  assert.equal(json(required).error.code, 'access_token_required');

  const aiNoToken = mk(context.db, {
    name: 'No Token AI',
    slug: 'no-token-ai',
    kind: 'ai',
    config: { mode: 'primary_backup', targets: [] },
  });
  const aiRequired = await request('POST', `/api/v1/aggregates/${aiNoToken}/links`, {});
  assert.equal(aiRequired.statusCode, 409);

  const brokenFile = mk(context.db, {
    name: 'Broken File',
    slug: 'broken-file',
    kind: 'file',
    config: { format: '', resourceIds: [] },
    accessToken: TOKEN,
  });
  const notPublishable = await request('POST', `/api/v1/aggregates/${brokenFile}/links`, {});
  assert.equal(notPublishable.statusCode, 409);
  assert.equal(json(notPublishable).error.code, 'aggregate_not_publishable');

  const rulesId = mk(context.db, {
    name: 'Rules Options',
    slug: 'rules-options',
    kind: 'rules',
    config: { ruleType: 'proxy' },
    accessToken: TOKEN,
  });
  const badOptions = await request('POST', `/api/v1/aggregates/${rulesId}/links`, {
    format: 'mihomo',
  });
  assert.equal(badOptions.statusCode, 422);
});

test('A17 订阅格式/选项、未登录 401、审计脱敏', async (t) => {
  const context = await createApp(t);
  const request = call(context.request);
  const substoreId = mk(context.db, {
    name: 'Sub Formats',
    slug: 'sub-formats',
    kind: 'substore',
    config: { subscriptions: ['Sub One'] },
    accessToken: TOKEN,
  });
  const stash = await request('POST', `/api/v1/aggregates/${substoreId}/links`, {
    format: 'stash',
    prettyYaml: true,
  });
  assert.equal(stash.statusCode, 200, stash.payload);
  assert.ok(json(stash).data.publicPath.startsWith('/sub/sub-formats?target=stash'));
  assert.ok(json(stash).data.publicPath.includes('prettyYaml=true'));
  assert.equal(json(stash).data.format.id, 'stash');
  const badFormat = await request('POST', `/api/v1/aggregates/${substoreId}/links`, {
    format: 'nope',
  });
  assert.equal(badFormat.statusCode, 422);

  const unauthorized = await context.app.inject({
    method: 'POST',
    url: `/api/v1/aggregates/${substoreId}/links`,
    headers: { 'content-type': 'application/json' },
    payload: '{}',
  });
  assert.equal(unauthorized.statusCode, 401);
  for (const row of auditRows(context.db, 'aggregate.link')) {
    assert.ok(!String(row.detail).includes(TOKEN));
    assert.ok(!String(row.detail).includes('token='));
  }
});

test('A17 限流 30/60s 且根/deck 共享桶，Retry-After 只在头', async (t) => {
  const now = 1_800_000_000_000;
  const context = await createApp(t, { rateLimitNow: () => now });
  const request = call(context.request);
  const id = mk(context.db, {
    name: 'Rate Link',
    slug: 'rate-link',
    kind: 'rules',
    config: { ruleType: 'proxy' },
    accessToken: TOKEN,
  });
  for (let index = 0; index < 30; index += 1) {
    const url =
      index % 2 === 0 ? `/api/v1/aggregates/${id}/links` : `/deck/api/v1/aggregates/${id}/links`;
    const response = await request('POST', url, {});
    assert.equal(response.statusCode, 200, response.payload);
  }
  const limited = await request('POST', `/deck/api/v1/aggregates/${id}/links`, {});
  assert.equal(limited.statusCode, 429);
  assert.equal(json(limited).error.code, 'rate_limited');
  assert.ok(Number(limited.headers['retry-after']) >= 1);
  assert.equal(json(limited).error.details, undefined);
});
