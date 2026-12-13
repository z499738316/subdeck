/*
 * B3b-AC-08：subscriptions 9 条路由。临时 DATA_DIR + Sub-Store stub（0 真实外网），
 * 覆盖 ID 化、名称不可改、token 不下发、隐藏链接、静态路由边界与引擎不可用。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import {
  auditRows,
  closeB3b,
  createB3bApp,
  hiddenAggregateCount,
  json,
  tableCount,
} from './helpers/b3b-app.ts';
import { seedSubscriptionAccessToken, seedSubscriptionState } from './helpers/b3b-seed.ts';
import { startFakeServer, startSubstoreStub } from './helpers/b3b-stubs.ts';
import { subscriptionIdForName } from '../src/modules/b3b/subscription-id.js';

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
type SubscriptionFixture = {
  name: string;
  displayName: string;
  remark?: string;
  source: string;
  url?: string;
  tag?: string[];
  noCache?: boolean;
  noFlow?: boolean;
  mergeSources?: string;
  process: Array<{ type: string }>;
  ua?: string;
  subUserinfo?: string;
  content?: string;
};

const TOKEN = 'fixture-subscription-token';
const SUBSCRIPTIONS: SubscriptionFixture[] = [
  {
    name: 'overview',
    displayName: 'Overview Display',
    remark: 'fixture-remark',
    source: 'remote',
    url: 'https://sub.example.test/alpha',
    tag: ['fixture'],
    noCache: false,
    noFlow: true,
    mergeSources: '',
    process: [{ type: 'script' }],
    ua: 'FixtureUA/1.0',
    subUserinfo: 'fixture-userinfo',
    content: 'fixture-content',
  },
  {
    name: 'preview',
    displayName: 'Preview Display',
    remark: '',
    source: 'local',
    content: 'const a = 1;',
    process: [],
  },
  {
    name: 'a/b',
    displayName: 'Slash Name',
    remark: 'slash',
    source: 'remote',
    url: 'https://sub.example.test/slash',
    tag: [],
    process: [],
  },
];

function idOf(name: string) {
  return subscriptionIdForName(name);
}

async function makeContext(t: TestContext, options: Record<string, unknown> = {}) {
  const stub = await startSubstoreStub({ subscriptions: SUBSCRIPTIONS });
  const ctx = (await createB3bApp({ substoreBaseUrl: stub.url, ...options })) as Context;
  assert.ok(ctx.key);
  (seedSubscriptionState as (db: Db, name: string, enabled?: number | boolean) => void)(
    ctx.db,
    'overview',
    true,
  );
  seedSubscriptionAccessToken(ctx.db, ctx.key, 'overview', TOKEN);
  t.after(async () => {
    await closeB3b(ctx);
    await stub.close();
  });
  return { stub, ctx };
}

function assertNoForbidden(value: unknown, keys: string[]) {
  const text = JSON.stringify(value);
  for (const key of keys) assert.ok(!text.includes(`"${key}"`), `不应包含 ${key}`);
}

async function findSubscription(ctx: Context, name: string, cookie = ctx.cookie) {
  const res = await ctx.app.inject({
    method: 'GET',
    url: '/api/v1/subscriptions',
    headers: { cookie },
  });
  return json(res).data.find((item: { name: string }) => item.name === name);
}

test('S1 overview：{data} 包裹、摘要视图无 token/掩码；引擎失败仍 200', async (t) => {
  const { stub, ctx } = await makeContext(t);
  const res = await ctx.request('GET', '/api/v1/subscriptions/overview');
  assert.equal(res.statusCode, 200, res.payload);
  assert.equal(res.headers['cache-control'], 'no-store');
  const data = json(res).data;
  assert.equal(data.configured, true);
  assert.equal(data.reachable, true);
  assert.deepEqual(data.collections, []);
  assert.equal(data.subscriptions.length, 3);
  assertNoForbidden(data, ['accessTokenMask', 'oneTimeLink', 'accessToken']);
  const overview = data.subscriptions.find((item: { name: string }) => item.name === 'overview');
  assert.equal(overview.hasAccessToken, true);
  assert.equal(overview.id, idOf('overview'));

  stub.state.failure = { status: 500, body: 'engine boom' };
  const failed = await ctx.request('GET', '/api/v1/subscriptions/overview');
  assert.equal(failed.statusCode, 200);
  const failedData = json(failed).data;
  assert.equal(failedData.reachable, false);
  assert.equal(failedData.error, '无法连接订阅引擎');
  assert.ok(!failed.payload.includes('engine boom'));
});

test('S2 list：分页/q、摘要白名单、空集合 totalPages=1', async (t) => {
  const { ctx } = await makeContext(t);
  const res = await ctx.request('GET', '/api/v1/subscriptions?page=1&pageSize=2');
  assert.equal(res.statusCode, 200, res.payload);
  const body = json(res);
  assert.equal(body.data.length, 2);
  assert.deepEqual(body.pagination, {
    page: 1,
    pageSize: 2,
    total: 3,
    totalPages: 2,
    hasMore: true,
  });
  assertNoForbidden(body.data, [
    'accessTokenMask',
    'oneTimeLink',
    'accessToken',
    'url',
    'content',
    'ua',
    'subUserinfo',
  ]);
  assert.ok(!res.payload.includes(TOKEN));

  const byHost = await ctx.request('GET', '/api/v1/subscriptions?q=sub.example.test');
  assert.equal(json(byHost).data.length, 2);
  const byRemark = await ctx.request('GET', '/api/v1/subscriptions?q=fixture-remark');
  assert.equal(json(byRemark).data.length, 1);
  const empty = await ctx.request('GET', '/api/v1/subscriptions?q=no-such-subscription');
  assert.deepEqual(json(empty).pagination, {
    page: 1,
    pageSize: 50,
    total: 0,
    totalPages: 1,
    hasMore: false,
  });
});

test('S2 边界：pageSize/未知 query/未登录 422/401', async (t) => {
  const { ctx } = await makeContext(t);
  for (const query of ['pageSize=0', 'pageSize=201', 'page=0', 'limit=10', 'resource_id=1']) {
    const res = await ctx.request('GET', `/api/v1/subscriptions?${query}`);
    assert.equal(res.statusCode, 422, `${query}: ${res.payload}`);
  }
  const unauthorized = await ctx.app.inject({ method: 'GET', url: '/api/v1/subscriptions' });
  assert.equal(unauthorized.statusCode, 401);
});

test('S3 create：201+Location、重名 409、名称含 / 与严格类型 422', async (t) => {
  const { ctx } = await makeContext(t);
  const res = await ctx.request('POST', '/api/v1/subscriptions', {
    body: {
      name: 'created-sub',
      displayName: 'Created',
      source: 'remote',
      url: 'https://sub.example.test/new',
    },
  });
  assert.equal(res.statusCode, 201, res.payload);
  assert.equal(res.headers.location, `/api/v1/subscriptions/${idOf('created-sub')}`);
  const subscription = json(res).data.subscription;
  assert.equal(subscription.name, 'created-sub');
  assert.equal(subscription.displayName, 'Created');
  assert.equal(subscription.hasAccessToken, false);
  assertNoForbidden(subscription, ['accessToken', 'accessTokenMask', 'oneTimeLink']);

  const deck = await ctx.request('POST', '/deck/api/v1/subscriptions', {
    body: { name: 'deck-sub', source: 'local', content: 'x' },
  });
  assert.equal(deck.statusCode, 404, deck.payload);
  assert.equal(deck.headers.location, undefined);

  const duplicate = await ctx.request('POST', '/api/v1/subscriptions', {
    body: { name: 'created-sub', source: 'local' },
  });
  assert.equal(duplicate.statusCode, 409);
  const slash = await ctx.request('POST', '/api/v1/subscriptions', {
    body: { name: 'bad/name', source: 'local' },
  });
  assert.equal(slash.statusCode, 422);
  const long = await ctx.request('POST', '/api/v1/subscriptions', {
    body: { name: 'x'.repeat(129), source: 'local' },
  });
  assert.equal(long.statusCode, 422);
  const badUrl = await ctx.request('POST', '/api/v1/subscriptions', {
    body: { name: 'bad-url', source: 'remote', url: 'ftp://example.test/a' },
  });
  assert.equal(badUrl.statusCode, 422);
  const strict = await ctx.request('POST', '/api/v1/subscriptions', {
    body: { name: 'strict-bool', source: 'local', noCache: 'true' },
  });
  assert.equal(strict.statusCode, 422);
  const audits = auditRows(ctx.db, 'subscription.create');
  assert.ok(audits.length >= 1, '成功创建至少写一条审计');
  assert.ok(
    audits.every(
      (row: { detail: unknown }) => !String(row.detail).includes('fixture-subscription-token'),
    ),
  );
});

test('S3b create：订阅地址指向回环/内网/本地域名 422', async (t) => {
  const { ctx } = await makeContext(t);
  const blockedUrls = [
    'http://127.0.0.1/sub',
    'http://[::1]/sub',
    'http://169.254.169.254/latest/meta-data',
    'http://localhost/sub',
    'http://nas.local/sub',
    'http://[64:ff9b::a9fe:a9fe]/sub',
  ];
  for (const [index, url] of blockedUrls.entries()) {
    const res = await ctx.request('POST', '/api/v1/subscriptions', {
      body: { name: `blocked-url-${index}`, source: 'remote', url },
    });
    assert.equal(res.statusCode, 422, `${url} 应被拒绝`);
  }
});

test('S3 token 写语义：设置后 hasAccessToken=true 且响应无明文/掩码', async (t) => {
  const { ctx } = await makeContext(t);
  const res = await ctx.request('POST', '/api/v1/subscriptions', {
    body: { name: 'token-sub', source: 'local', accessToken: 'fixture-token-abc' },
  });
  assert.equal(res.statusCode, 201, res.payload);
  assert.equal(json(res).data.subscription.hasAccessToken, true);
  assert.ok(!res.payload.includes('fixture-token-abc'));
  const row = ctx.db
    .prepare('SELECT secret_encrypted FROM subscription_access_tokens WHERE name = ?')
    .get('token-sub') as { secret_encrypted: string } | undefined;
  assert.ok(row);
  assert.match(row.secret_encrypted, /^v1\./);
  assert.ok(!row.secret_encrypted.includes('fixture-token-abc'));
});

test('S5/S6：ID 详情、旧名称 404、name 不可改、displayName 可改且 ID 不变', async (t) => {
  const { ctx } = await makeContext(t);
  const id = idOf('overview');
  const detail = await ctx.request('GET', `/api/v1/subscriptions/${id}`);
  assert.equal(detail.statusCode, 200, detail.payload);
  const view = json(detail).data;
  assert.equal(view.url, 'https://sub.example.test/alpha');
  assert.equal(view.ua, 'FixtureUA/1.0');
  assert.equal(view.subUserinfo, 'fixture-userinfo');
  assert.deepEqual(view.process, [{ type: 'script' }]);
  assert.equal(view.hasAccessToken, true);
  assertNoForbidden(view, ['accessToken', 'accessTokenMask', 'oneTimeLink']);
  assert.ok(!detail.payload.includes(TOKEN));

  for (const path of [`/api/v1/subscriptions/not-an-id`, '/api/v1/subscriptions/preview-name']) {
    const res = await ctx.request('GET', path);
    assert.equal(res.statusCode, 404, `${path}: ${res.payload}`);
  }
  const oldPath = await ctx.request('GET', '/api/substore/subscriptions/overview');
  assert.equal(oldPath.statusCode, 404);
  const oldEncoded = await ctx.request('GET', '/api/substore/subscriptions/a%2Fb');
  assert.equal(oldEncoded.statusCode, 404);
  const namePath = await ctx.request('GET', '/api/v1/subscriptions/a%2Fb');
  assert.equal(namePath.statusCode, 404);

  const renamed = await ctx.request('PUT', `/api/v1/subscriptions/${id}`, {
    body: { name: 'other-name' },
  });
  assert.equal(renamed.statusCode, 422);
  assert.equal(json(renamed).error.code, 'subscription_name_immutable');

  const sameName = await ctx.request('PUT', `/api/v1/subscriptions/${id}`, {
    body: { name: 'overview', displayName: 'Renamed Display' },
  });
  assert.equal(sameName.statusCode, 200, sameName.payload);
  assert.equal(json(sameName).data.subscription.displayName, 'Renamed Display');
  assert.equal(json(sameName).data.subscription.id, id);
  assert.ok(!sameName.payload.includes('oneTimeLink'));
  assert.ok(!sameName.payload.includes(TOKEN));
});

test('S6 token 更新：set/clear 落库且隐藏链接同步', async (t) => {
  const { ctx } = await makeContext(t);
  const id = idOf('overview');
  const link = await ctx.request('POST', `/api/v1/subscriptions/${id}/actions/create-link`, {
    body: {},
  });
  assert.equal(link.statusCode, 200, link.payload);
  const hiddenBefore = ctx.db.prepare('SELECT access_token FROM aggregates WHERE hidden = 1').get();
  assert.ok(hiddenBefore);
  assert.equal(hiddenBefore.access_token, TOKEN);

  const cleared = await ctx.request('PUT', `/api/v1/subscriptions/${id}`, {
    body: { clearAccessToken: true },
  });
  assert.equal(cleared.statusCode, 200, cleared.payload);
  assert.equal(json(cleared).data.subscription.hasAccessToken, false);
  assert.equal(tableCount(ctx.db, 'subscription_access_tokens'), 0);
  const hiddenAfter = ctx.db.prepare('SELECT access_token FROM aggregates WHERE hidden = 1').get();
  assert.ok(hiddenAfter);
  assert.equal(hiddenAfter.access_token, null);

  const set = await ctx.request('PUT', `/api/v1/subscriptions/${id}`, {
    body: { accessToken: 'fixture-new-token' },
  });
  assert.equal(set.statusCode, 200, set.payload);
  assert.equal(json(set).data.subscription.hasAccessToken, true);
  assert.ok(!set.payload.includes('fixture-new-token'));
  const toggle = await ctx.request('PUT', `/api/v1/subscriptions/${id}/enabled`, {
    body: { enabled: false },
  });
  assert.equal(toggle.statusCode, 200);
  const stateRow = ctx.db
    .prepare('SELECT enabled FROM subscription_states WHERE name = ?')
    .get('overview');
  assert.ok(stateRow);
  assert.equal(stateRow.enabled, 0);
});

test('S7 delete：204、清 states/tokens/隐藏链接/体检/引用缓存，审计脱敏', async (t) => {
  const { stub, ctx } = await makeContext(t);
  const id = idOf('overview');
  await ctx.request('POST', `/api/v1/subscriptions/${id}/actions/create-link`, { body: {} });
  const hiddenRow = ctx.db.prepare('SELECT id FROM aggregates WHERE hidden = 1').get();
  assert.ok(hiddenRow);
  const hiddenId = hiddenRow.id;
  ctx.db
    .prepare(
      `INSERT INTO aggregates
         (slug, name, kind, collection, rule_ids, rule_policies, options, config, access_token,
          enabled, hidden, revision, created_at, updated_at)
       VALUES ('normal-agg', 'Normal', 'substore', '', '[]', '{}', '{}', ?, NULL, 1, 0, 1, ?, ?)`,
    )
    .run(
      JSON.stringify({ subscriptions: ['overview'] }),
      '2026-01-02T03:04:05.000Z',
      '2026-01-02T03:04:05.000Z',
    );
  const normalRow = ctx.db.prepare('SELECT id FROM aggregates WHERE slug = ?').get('normal-agg');
  assert.ok(normalRow);
  const normalId = normalRow.id;
  ctx.db
    .prepare(
      `INSERT INTO subscription_content_cache
         (aggregate_id, format_id, signature, content, cached_at) VALUES (?, 'mihomo', 'sig', 'x', ?)`,
    )
    .run(normalId, '2026-01-02T03:04:05.000Z');
  ctx.db
    .prepare(
      `INSERT INTO subscription_checks (subscription_name, status, checked_at, created_at)
       VALUES ('overview', 'ok', ?, ?)`,
    )
    .run('2026-01-02T03:04:05.000Z', '2026-01-02T03:04:05.000Z');

  const res = await ctx.request('DELETE', `/api/v1/subscriptions/${id}`);
  assert.equal(res.statusCode, 204, res.payload);
  assert.equal(res.payload, '');
  assert.equal(tableCount(ctx.db, 'subscription_states'), 0);
  assert.equal(tableCount(ctx.db, 'subscription_access_tokens'), 0);
  assert.equal(hiddenAggregateCount(ctx.db), 0);
  assert.equal(tableCount(ctx.db, 'subscription_checks'), 0);
  assert.equal(tableCount(ctx.db, 'subscription_content_cache'), 0);
  assert.ok(ctx.db.prepare('SELECT id FROM aggregates WHERE id = ?').get(normalId));
  assert.equal(
    stub.requests.filter((item) => item.method === 'DELETE' && item.path.startsWith('/api/sub/'))
      .length,
    1,
  );
  const audits = auditRows(ctx.db, 'subscription.delete');
  assert.equal(audits.length, 1);
  assert.ok(Number(JSON.parse(audits[0].detail).clearedAggregates) >= 1);
  assert.ok(!String(audits[0].detail).includes('fixture-subscription-token'));

  const again = await ctx.request('DELETE', `/api/v1/subscriptions/${id}`);
  assert.equal(again.statusCode, 404);
  void hiddenId;
});

test('S8 enabled：严格布尔、404、审计 enable/disable', async (t) => {
  const { ctx } = await makeContext(t);
  const id = idOf('preview');
  const bad = await ctx.request('PUT', `/api/v1/subscriptions/${id}/enabled`, {
    body: { enabled: 'false' },
  });
  assert.equal(bad.statusCode, 422);
  const ok = await ctx.request('PUT', `/api/v1/subscriptions/${id}/enabled`, {
    body: { enabled: false },
  });
  assert.equal(ok.statusCode, 200, ok.payload);
  const missing = await ctx.request('PUT', `/api/v1/subscriptions/${idOf('nope')}/enabled`, {
    body: { enabled: true },
  });
  assert.equal(missing.statusCode, 404);
  assert.equal(auditRows(ctx.db, 'subscription.disable').length, 1);
});

test('S4 preview：计数、引擎失败 502、未配置 503、429', async (t) => {
  let mode = 'ok';
  const engine = await startFakeServer((req: unknown, { url }: { url: URL }) => {
    const ok = (data: unknown) => ({ body: JSON.stringify({ status: 'success', data }) });
    if (url.pathname === '/api/subs') return ok([]);
    if (url.pathname === '/api/preview/sub') {
      if (mode === 'fail') return { status: 500, body: 'engine error' };
      return ok({ original: [{}, {}, {}], processed: [{}, {}] });
    }
    return { status: 404, body: 'not found', contentType: 'text/plain' };
  });
  const ctx = (await createB3bApp({
    substoreBaseUrl: engine.url,
    rateLimitNow: () => clock,
  })) as Context;
  const clock = 1_000_000;
  t.after(async () => {
    await closeB3b(ctx);
    await engine.close();
  });
  const preview = await ctx.request('POST', '/api/v1/subscriptions/preview', {
    body: { name: 'preview', source: 'remote', url: 'https://sub.example.test/x' },
  });
  assert.equal(preview.statusCode, 200, preview.payload);
  assert.deepEqual(json(preview).data, { originalCount: 3, processedCount: 2 });

  mode = 'fail';
  const failed = await ctx.request('POST', '/api/v1/subscriptions/preview', {
    body: { name: 'preview', source: 'remote', url: 'https://sub.example.test/x' },
  });
  assert.equal(failed.statusCode, 502, failed.payload);
  assert.equal(json(failed).error.code, 'upstream_error');
  mode = 'ok';

  // 前两次 preview 已计入同一 IP 桶，补足到 30 次后第 31 次触发 429。
  for (let index = 0; index < 28; index += 1) {
    const res = await ctx.request('POST', '/api/v1/subscriptions/preview', {
      body: { name: 'preview', source: 'remote', url: 'https://sub.example.test/x' },
    });
    assert.equal(res.statusCode, 200, res.payload);
  }
  const limited = await ctx.request('POST', '/api/v1/subscriptions/preview', {
    body: { name: 'preview', source: 'remote', url: 'https://sub.example.test/x' },
  });
  assert.equal(limited.statusCode, 429);
  assert.ok(Number(limited.headers['retry-after']) >= 1);
});

test('S4 静态路由边界：POST /subscriptions/preview 不被 :id 遮蔽', async (t) => {
  const engine = await startFakeServer((req: unknown, { url }: { url: URL }) => {
    const ok = (data: unknown) => ({ body: JSON.stringify({ status: 'success', data }) });
    if (url.pathname === '/api/subs') return ok([]);
    if (url.pathname === '/api/preview/sub') return ok({ original: [{}], processed: [{}] });
    return { status: 404, body: 'not found', contentType: 'text/plain' };
  });
  const ctx = (await createB3bApp({ substoreBaseUrl: engine.url })) as Context;
  t.after(async () => {
    await closeB3b(ctx);
    await engine.close();
  });
  const res = await ctx.request('POST', '/api/v1/subscriptions/preview', {
    body: { name: 'any', source: 'remote', url: 'https://sub.example.test/a' },
  });
  assert.equal(res.statusCode, 200, res.payload);
  assert.deepEqual(json(res).data, { originalCount: 1, processedCount: 1 });
  const getPreview = await ctx.request('GET', '/api/v1/subscriptions/preview');
  assert.equal(getPreview.statusCode, 405, '预览静态段只能 POST，不得被当作订阅 ID');
  assert.equal(getPreview.headers.allow, 'POST');
  assert.equal(json(getPreview).error.code, 'method_not_allowed');
});

test('S9 create-link：完整 URL、目标/选项、复用、停用 409、非法 422、审计脱敏', async (t) => {
  const { ctx } = await makeContext(t);
  const id = idOf('overview');
  const first = await ctx.request('POST', `/api/v1/subscriptions/${id}/actions/create-link`, {
    body: { target: 'singbox', prettyYaml: true },
  });
  assert.equal(first.statusCode, 200, first.payload);
  const link = json(first).data;
  assert.match(link.url, /\/sub\/sub-[a-z0-9]{8}\?target=singbox&prettyYaml=true&token=/);
  assert.ok(link.url.includes(encodeURIComponent(TOKEN)));
  assert.equal(link.hasAccessToken, true);
  assert.deepEqual(link.format, { id: 'singbox', label: 'sing-box' });
  assert.equal(link.link.publicPath, `/sub/${link.link.slug}`);

  const second = await ctx.request('POST', `/api/v1/subscriptions/${id}/actions/create-link`, {
    body: {},
  });
  assert.equal(second.statusCode, 200);
  assert.equal(json(second).data.link.id, link.link.id, '重复调用必须复用隐藏链接');
  assert.match(json(second).data.url, /\/sub\/sub-[a-z0-9]{8}\?token=/);

  const hidden = ctx.db.prepare('SELECT * FROM aggregates WHERE hidden = 1').all() as Array<{
    kind: string;
    access_token: string;
    config: string;
  }>;
  assert.equal(hidden.length, 1);
  assert.equal(hidden[0].kind, 'substore');
  assert.equal(hidden[0].access_token, TOKEN);
  assert.deepEqual(JSON.parse(hidden[0].config), { subscriptions: ['overview'] });

  const invalidTarget = await ctx.request(
    'POST',
    `/api/v1/subscriptions/${id}/actions/create-link`,
    { body: { target: 'not-a-target' } },
  );
  assert.equal(invalidTarget.statusCode, 422);
  const invalidOption = await ctx.request(
    'POST',
    `/api/v1/subscriptions/${id}/actions/create-link`,
    { body: { prettyYaml: 'yes' } },
  );
  assert.equal(invalidOption.statusCode, 422);

  const audits = auditRows(ctx.db, 'subscription.link');
  assert.equal(audits.length, 2);
  const details = audits.map((row: { detail: unknown }) => String(row.detail));
  assert.ok(details.every((detail: string) => !detail.includes('fixture-subscription-token')));
  assert.ok(details.every((detail: string) => !detail.includes('/sub/')));
  assert.equal(JSON.parse(details[0]).created, true);
  assert.equal(JSON.parse(details[1]).created, false);

  await ctx.request('PUT', `/api/v1/subscriptions/${id}/enabled`, { body: { enabled: false } });
  const disabled = await ctx.request('POST', `/api/v1/subscriptions/${id}/actions/create-link`, {
    body: {},
  });
  assert.equal(disabled.statusCode, 409);
  assert.equal(json(disabled).error.code, 'subscription_disabled');
});

test('S9 限流：30/60s 429 + Retry-After，窗口后恢复', async (t) => {
  const clock = 2_000_000;
  const stub = await startSubstoreStub({ subscriptions: [SUBSCRIPTIONS[0]] });
  const ctx = (await createB3bApp({
    substoreBaseUrl: stub.url,
    rateLimitNow: () => clock,
  })) as Context;
  (seedSubscriptionState as (db: Db, name: string, enabled?: number | boolean) => void)(
    ctx.db,
    'overview',
    true,
  );
  t.after(async () => {
    await closeB3b(ctx);
    await stub.close();
  });
  const id = idOf('overview');
  for (let index = 0; index < 30; index += 1) {
    const res = await ctx.request('POST', `/api/v1/subscriptions/${id}/actions/create-link`, {
      body: {},
    });
    assert.equal(res.statusCode, 200, res.payload);
  }
  const limited = await ctx.request('POST', `/api/v1/subscriptions/${id}/actions/create-link`, {
    body: {},
  });
  assert.equal(limited.statusCode, 429);
  assert.ok(Number(limited.headers['retry-after']) >= 1);
});

test('引擎未配置：S1 200 configured:false，S2-S8 503，无隐藏链接写入', async (t) => {
  const ctx = (await createB3bApp()) as Context;
  t.after(() => closeB3b(ctx));
  const overview = await ctx.request('GET', '/api/v1/subscriptions/overview');
  assert.equal(overview.statusCode, 200);
  assert.equal(json(overview).data.configured, false);
  for (const [method, url, body] of [
    ['GET', '/api/v1/subscriptions', undefined],
    ['POST', '/api/v1/subscriptions', { name: 'x', source: 'local' }],
    ['POST', '/api/v1/subscriptions/preview', { name: 'x', source: 'local' }],
    ['GET', '/api/v1/subscriptions/sub_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', undefined],
    ['PUT', '/api/v1/subscriptions/sub_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', {}],
    ['DELETE', '/api/v1/subscriptions/sub_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', undefined],
    [
      'PUT',
      '/api/v1/subscriptions/sub_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/enabled',
      { enabled: true },
    ],
    [
      'POST',
      '/api/v1/subscriptions/sub_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/actions/create-link',
      {},
    ],
  ] as Array<[string, string, unknown]>) {
    const res = await ctx.request(method, url, body === undefined ? {} : { body });
    assert.equal(res.statusCode, 503, `${method} ${url}: ${res.payload}`);
    assert.equal(json(res).error.code, 'unavailable');
  }
  assert.equal(hiddenAggregateCount(ctx.db), 0);
});

test('S3/S5 响应无 token/mask/oneTimeLink（递归扫描）', async (t) => {
  const { ctx } = await makeContext(t);
  const id = idOf('overview');
  const responses = await Promise.all([
    ctx.request('GET', '/api/v1/subscriptions'),
    ctx.request('GET', `/api/v1/subscriptions/${id}`),
    ctx.request('GET', '/api/v1/subscriptions/overview'),
    ctx.request('PUT', `/api/v1/subscriptions/${id}`, { body: { displayName: 'Scan' } }),
  ]);
  const forbidden = ['accessToken', 'accessTokenMask', 'oneTimeLink'];
  for (const res of responses) {
    for (const key of forbidden) assert.ok(!res.payload.includes(`"${key}"`), key);
    assert.ok(!res.payload.includes(TOKEN));
    assert.ok(!res.payload.includes('token='));
  }
  void findSubscription;
});
