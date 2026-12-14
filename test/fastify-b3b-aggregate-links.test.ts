/*
 * B3b-AC-07：aggregates token 不下发、A17 服务端生成完整链接、只读/审计/限流。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { createB3bApp, closeB3b, json, auditRows, findForbiddenKeys } from './helpers/b3b-app.ts';
import { seedAggregate } from './helpers/b3b-seed.ts';

type B3bContext = Awaited<ReturnType<typeof createB3bApp>>;
type Db = B3bContext['db'];
type HttpResult = {
  statusCode: number;
  payload: string;
  headers: Record<string, string | string[] | undefined>;
};
type RequestOptions = {
  body?: unknown;
  headers?: Record<string, string>;
  ifMatch?: string;
  contentType?: string;
};
type Request = (method: string, url: string, options?: RequestOptions) => Promise<HttpResult>;
type InjectOptions = {
  method: string;
  url: string;
  headers?: Record<string, string>;
  payload?: string;
};
type Context = Omit<B3bContext, 'request' | 'app'> & {
  request: Request;
  app: B3bContext['app'] & { inject: (options: InjectOptions) => Promise<HttpResult> };
};
type AggregateOverrides = {
  name: string;
  slug: string;
  kind: string;
  config?: Record<string, unknown>;
  accessToken?: string | null;
};

const TOKEN = 'fixture-access-token-123';

function mk(db: Db, overrides: AggregateOverrides) {
  return seedAggregate(db, {
    name: overrides.name,
    kind: overrides.kind,
    config: JSON.stringify(overrides.config || {}),
    access_token: overrides.accessToken ?? null,
    slug: overrides.slug,
  });
}

function call(request: Request) {
  return (method: string, url: string, body?: unknown, options: RequestOptions = {}) =>
    request(method, url, { ...options, ...(body !== undefined ? { body } : {}) });
}

async function createApp(t: TestContext, config: Record<string, unknown> = {}) {
  const context = (await createB3bApp(config)) as Context;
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

async function assertKindLink(
  context: Context,
  request: Request,
  kind: string,
  config: Record<string, unknown>,
  expectedPath: (slug: string) => string,
) {
  const id = mk(context.db, {
    name: `${kind}-${Math.random().toString(36).slice(2, 8)}`,
    slug: `link-${kind}-${Math.random().toString(36).slice(2, 8)}`,
    kind,
    config,
    accessToken: TOKEN,
  });
  const slugRow = context.db.prepare('SELECT slug FROM aggregates WHERE id = ?').get(id);
  assert.ok(slugRow);
  const slug = slugRow.slug as string;
  const revisionRow = context.db.prepare('SELECT revision FROM aggregates WHERE id = ?').get(id);
  assert.ok(revisionRow);
  const revisionBefore = revisionRow.revision as number;
  const result = await request('POST', `/api/v1/aggregates/${id}/links`, {});
  assert.equal(result.statusCode, 200, `${kind}: ${result.payload}`);
  assert.equal(result.headers['cache-control'], 'no-store');
  const data = json(result).data;
  assert.equal(data.kind, kind);
  assert.equal(data.hasAccessToken, true);
  assert.equal(data.publicPath, expectedPath(slug), `${kind} -> ${data.publicPath}`);
  assert.doesNotMatch(data.publicPath, /\.(?:ya?ml|list|json|xml|txt)(?:[?#]|$)/, kind);
  assert.ok(data.url.startsWith('http'));
  assert.ok(data.url.includes(`token=${encodeURIComponent(TOKEN)}`));
  const afterRow = context.db.prepare('SELECT revision FROM aggregates WHERE id = ?').get(id);
  assert.ok(afterRow);
  assert.equal(afterRow.revision, revisionBefore);
}

test('A17 各 kind 公开路径与 token 规则（4.1 全部无后缀）', async (t) => {
  const context = await createApp(t);
  const request = call(context.request);
  await assertKindLink(
    context,
    request,
    'rules',
    { ruleType: 'proxy' },
    (s: string) => `/rules/proxy/${s}`,
  );
  await assertKindLink(
    context,
    request,
    'rules',
    { ruleType: 'replace' },
    (s: string) => `/rules/replacerule/${s}`,
  );
  await assertKindLink(
    context,
    request,
    'rules',
    { ruleType: 'toc' },
    (s: string) => `/rules/tocrule/${s}`,
  );
  await assertKindLink(context, request, 'tvbox', {}, (s: string) => `/tvbox/${s}`);
  await assertKindLink(context, request, 'book_source', {}, (s: string) => `/booksource/${s}`);
  await assertKindLink(
    context,
    request,
    'file',
    { format: 'opml', resourceIds: [] },
    (s: string) => `/opml/${s}`,
  );
  await assertKindLink(
    context,
    request,
    'file',
    { format: 'raw', resourceIds: [] },
    (s: string) => `/raw/${s}`,
  );
  await assertKindLink(
    context,
    request,
    'substore',
    { subscriptions: [] },
    (s: string) => `/sub/${s}`,
  );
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

test('A17 限流 30/60s，Retry-After 只在头', async (t) => {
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
    const response = await request('POST', `/api/v1/aggregates/${id}/links`, {});
    assert.equal(response.statusCode, 200, response.payload);
  }
  const limited = await request('POST', `/api/v1/aggregates/${id}/links`, {});
  assert.equal(limited.statusCode, 429);
  assert.equal(json(limited).error.code, 'rate_limited');
  assert.ok(Number(limited.headers['retry-after']) >= 1);
  assert.equal(json(limited).error.details, undefined);
});
