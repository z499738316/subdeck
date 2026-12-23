import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import {
  accessLogRows,
  closeB5a,
  createB5aApp,
  seedAiAggregate,
  seedAiResource,
  seedUpstreamKey,
} from './helpers/b5a-app.ts';
import { flushAppAccessLogs } from './helpers/access-log-flush.ts';

type CreateB5aAppSeam = (options?: B5aOptions) => Promise<Context>;
type B5aContext = Awaited<ReturnType<typeof createB5aApp>>;
type InjectResult = {
  statusCode: number;
  payload: string;
  headers: Record<string, string>;
};
type InjectOptions = {
  method: string;
  url: string;
  payload?: string;
  headers?: Record<string, string>;
};
type AppWithInject = B5aContext['app'] & {
  inject: (options: InjectOptions) => Promise<InjectResult>;
};
type Context = Omit<B5aContext, 'app'> & { app: AppWithInject };
type B5aSeedEnv = { db: B5aContext['db']; key: B5aContext['key'] };
type B5aOptions = {
  withAdmin?: boolean;
  fetchImpl?: typeof fetch;
  seed?: (env: B5aSeedEnv) => void;
};
type SeedResourceOptions = { slug?: string; model?: string };
type SeedUpstreamKeyOptions = { key?: string };
type TargetSeed = {
  resourceId: number;
  model: string;
  type: string;
  priority: number;
  weight: number;
};
type SeedAggregateOptions = {
  slug?: string;
  token?: string;
  enabled?: boolean;
  expiresAt?: string;
  targets?: TargetSeed[];
};
type SetupReprobeOptions = { aggregate?: SeedAggregateOptions };
type AccessRow = {
  status: number;
  variant: string;
  path: string;
  slug: string;
  target_id: number | null;
};

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers':
    'Content-Type, x-api-key, authorization, anthropic-version, anthropic-beta, x-access-token',
  'access-control-expose-headers': 'request-id, x-request-id',
  'access-control-max-age': '86400',
};

function assertCors(response: InjectResult) {
  for (const [key, value] of Object.entries(CORS)) {
    assert.equal(response.headers[key], value, `CORS ${key}`);
  }
  const id = response.headers['request-id'];
  assert.match(id, /^[0-9a-f-]{36}$/);
  assert.equal(response.headers['x-request-id'], id);
}

function noUpstream() {
  return async () => {
    throw new Error('探测/信息接口不应触达上游');
  };
}

async function setupReprobe(t: TestContext, options: SetupReprobeOptions = {}) {
  const context = await (createB5aApp as CreateB5aAppSeam)({
    fetchImpl: noUpstream(),
    seed: ({ db, key }) => {
      const resourceId = seedAiResource(db, {
        slug: 'probe-res',
        model: 'claude-test',
      } as SeedResourceOptions);
      assert.ok(key, 'secret.key 未生成');
      seedUpstreamKey(db, key, resourceId, { key: 'sk-probe' } as SeedUpstreamKeyOptions);
      seedAiAggregate(db, {
        slug: 'probe-agg',
        token: 'probe-token',
        targets: [
          {
            resourceId,
            model: 'claude-test',
            mapping: 'claude-test',
            type: 'chat',
            priority: 10,
            weight: 10,
          },
        ],
        ...options.aggregate,
      } as SeedAggregateOptions);
    },
  });
  t.after(() => closeB5a(context));
  return context;
}

test('B5a-AC-01：info/models/hello 探测、CORS 五头、request-id 不采信入站', async (t) => {
  const ctx = await setupReprobe(t);
  const credentialCases: Array<Record<string, string>> = [
    { 'x-api-key': 'probe-token' },
    { authorization: 'Bearer probe-token' },
    { 'x-access-token': 'probe-token' },
  ];
  for (const credentials of credentialCases) {
    const info = await ctx.app.inject({
      method: 'GET',
      url: '/ai/probe-agg',
      headers: credentials,
    });
    assert.equal(info.statusCode, 200, info.payload);
    assertCors(info);
    assert.ok(info.payload.startsWith('{\n  "name": "AI 聚合"'));
  }
  const query = await ctx.app.inject({ method: 'GET', url: '/ai/probe-agg?token=probe-token' });
  assert.equal(query.statusCode, 200);
});

test('B5a-AC-01：info HEAD 与 models 列表/单模型/405', async (t) => {
  const ctx = await setupReprobe(t);
  const head = await ctx.app.inject({
    method: 'HEAD',
    url: '/ai/probe-agg',
    headers: { 'x-api-key': 'probe-token' },
  });
  assert.equal(head.statusCode, 200);
  assert.equal(head.payload, '');
  assert.equal(head.headers['content-type'], 'application/json; charset=utf-8');

  const models = await ctx.app.inject({
    method: 'GET',
    url: '/ai/probe-agg/v1/models',
    headers: { 'x-api-key': 'probe-token', 'x-request-id': 'inbound-should-be-ignored' },
  });
  assert.equal(models.statusCode, 200);
  assertCors(models);
  assert.notEqual(models.headers['request-id'], 'inbound-should-be-ignored');
  const list = JSON.parse(models.payload);
  assert.equal(list.object, 'list');
  assert.equal(list.data[0].id, 'claude-test');
  assert.equal(models.headers['cache-control'], 'no-store');

  const headModels = await ctx.app.inject({
    method: 'HEAD',
    url: '/ai/probe-agg/v1/models',
    headers: { 'x-api-key': 'probe-token' },
  });
  assert.equal(headModels.statusCode, 200);
  assert.equal(headModels.payload, '');
  assert.equal(headModels.headers['cache-control'], undefined);

  const one = await ctx.app.inject({
    method: 'GET',
    url: '/ai/probe-agg/v1/models/claude-test',
    headers: { 'x-api-key': 'probe-token' },
  });
  assert.equal(one.statusCode, 200);
  assert.equal(JSON.parse(one.payload).id, 'claude-test');
  const missing = await ctx.app.inject({
    method: 'GET',
    url: '/ai/probe-agg/v1/models/nope',
    headers: { 'x-api-key': 'probe-token' },
  });
  assert.equal(missing.statusCode, 404);
  assert.equal(JSON.parse(missing.payload).error.type, 'not_found_error');

  const notAllowed = await ctx.app.inject({
    method: 'POST',
    url: '/ai/probe-agg/v1/models',
    headers: { 'x-api-key': 'probe-token' },
  });
  assert.equal(notAllowed.statusCode, 405);
  assert.equal(notAllowed.headers.allow, 'GET, HEAD');
  assert.equal(JSON.parse(notAllowed.payload).type, 'error');
});

test('B5a-AC-01：/api/hello 探测豁免、401 头、聚合 404 先于鉴权、OPTIONS 不记日志', async (t) => {
  const ctx = await setupReprobe(t);
  const hello = await ctx.app.inject({ method: 'GET', url: '/ai/probe-agg/api/hello' });
  assert.equal(hello.statusCode, 200);
  assert.equal(hello.payload, JSON.stringify({ ok: true }));
  assert.equal(hello.headers['cache-control'], 'no-store');
  assertCors(hello);

  const helloHead = await ctx.app.inject({ method: 'HEAD', url: '/ai/probe-agg/api/hello' });
  assert.equal(helloHead.statusCode, 200);
  assert.equal(helloHead.payload, '');

  const helloAuth = await ctx.app.inject({
    method: 'GET',
    url: '/ai/probe-agg/api/hello',
    headers: { 'x-api-key': 'probe-token' },
  });
  assert.equal(helloAuth.statusCode, 200);

  const helloBad = await ctx.app.inject({
    method: 'GET',
    url: '/ai/probe-agg/api/hello',
    headers: { 'x-api-key': 'wrong' },
  });
  assert.equal(helloBad.statusCode, 401);
  assert.equal(helloBad.headers['www-authenticate'], 'Bearer');
  assertCors(helloBad);

  const postHello = await ctx.app.inject({ method: 'POST', url: '/ai/probe-agg/api/hello' });
  assert.equal(postHello.statusCode, 401);
  const postHelloAuth = await ctx.app.inject({
    method: 'POST',
    url: '/ai/probe-agg/api/hello',
    headers: { 'x-api-key': 'probe-token' },
  });
  assert.equal(postHelloAuth.statusCode, 404);
});

test('B5a-AC-01：聚合 401 先于未知路径、OPTIONS 不记日志、探测统计排除', async (t) => {
  const ctx = await setupReprobe(t);
  const info = await ctx.app.inject({
    method: 'GET',
    url: '/ai/probe-agg',
    headers: { 'x-api-key': 'wrong' },
  });
  assert.equal(info.statusCode, 401);
  const unknown = await ctx.app.inject({
    method: 'GET',
    url: '/ai/not-exist/api/hello',
    headers: { 'x-api-key': 'probe-token' },
  });
  assert.equal(unknown.statusCode, 404);
  const root = await ctx.app.inject({ method: 'GET', url: '/ai' });
  assert.equal(root.statusCode, 404);
  assert.equal(JSON.parse(root.payload).type, 'error');

  flushAppAccessLogs(ctx.app);
  const before = accessLogRows(ctx.db).length;
  for (const url of ['/ai/probe-agg/any/path', '/ai/not-exist/any', '/ai']) {
    const response = await ctx.app.inject({ method: 'OPTIONS', url });
    assert.equal(response.statusCode, 204);
    assertCors(response);
    assert.equal(response.payload, '');
  }
  // 否定断言先 flush：确认 OPTIONS 的潜在日志（若有）已落库后再断言不增长。
  flushAppAccessLogs(ctx.app);
  assert.equal(accessLogRows(ctx.db).length, before, 'OPTIONS 不得写访问日志');

  await ctx.app.inject({ method: 'GET', url: '/ai/probe-agg/api/hello' });
  const rows: AccessRow[] = accessLogRows(ctx.db, {
    slug: 'probe-agg',
    flush: () => flushAppAccessLogs(ctx.app),
  });
  assert.ok(rows.some((row) => row.variant === '/api/hello' && row.status === 200));
  const usage = ctx.db.prepare('SELECT COUNT(*) AS n FROM ai_usage_counters').get();
  assert.ok(usage, '缺少用量统计行');
  assert.equal(Number(usage.n), 0, '探测/信息不写用量');
});

test('B5a-AC-09/C24：编码的 ?/# 不进入访问日志 path（按路径脱敏）', async (t) => {
  const ctx = await setupReprobe(t);
  for (const suffix of ['%3Ftoken=CANARY', '%23frag%3Ftoken=CANARY']) {
    const response = await ctx.app.inject({
      method: 'GET',
      url: `/ai/probe-agg/v1/models${suffix}`,
      headers: { 'x-api-key': 'probe-token' },
    });
    assert.equal(response.statusCode, 404, suffix);
  }
  const rows: AccessRow[] = accessLogRows(ctx.db, {
    slug: 'probe-agg',
    flush: () => flushAppAccessLogs(ctx.app),
  });
  for (const row of rows) {
    assert.doesNotMatch(row.path, /CANARY|\?|#/, row.path);
    assert.ok(row.path.startsWith('/ai/probe-agg/v1/models'), row.path);
  }
});

test('B5a-AC-09/R-01：variant 按旧 writer 截断到 80 并脱敏 token/签名/query', async (t) => {
  const ctx = await setupReprobe(t);
  const encoded = await ctx.app.inject({
    method: 'GET',
    url: '/ai/probe-agg/v1/models%3Ftoken=CANARY-VARIANT',
    headers: { 'x-api-key': 'probe-token' },
  });
  assert.equal(encoded.statusCode, 404);
  const doubleEncoded = await ctx.app.inject({
    method: 'GET',
    url: '/ai/probe-agg/v1/models%253Ffoo=bar',
    headers: { 'x-api-key': 'probe-token' },
  });
  assert.equal(doubleEncoded.statusCode, 404);

  const signedId = `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(
    JSON.stringify({ r: 1, u: 'upstream-1', t: 1 }),
  ).toString('base64url')}.${'S'.repeat(43)}`;
  const signed = await ctx.app.inject({
    method: 'GET',
    url: `/ai/probe-agg/v1/videos/${signedId}`,
    headers: { 'x-api-key': 'probe-token' },
  });
  assert.equal(signed.statusCode, 404);
  assert.ok(!signed.payload.includes(signedId), '响应不得回显签名 ID');

  // 未认证未知 slug 也会写访问日志；长 rest 曾把接近请求行长度的 variant 入库。
  const long = await ctx.app.inject({
    method: 'GET',
    url: `/ai/unknown-long/v1/models/${'L'.repeat(1500)}`,
  });
  assert.equal(long.statusCode, 404);

  const rows: AccessRow[] = accessLogRows(ctx.db, { flush: () => flushAppAccessLogs(ctx.app) });
  const variants = rows.map((row) => String(row.variant));
  assert.ok(
    variants.filter((value) => value === '/v1/models').length >= 2,
    '单层/双层编码的 ?query 都必须从 variant 中剥离',
  );
  assert.ok(
    variants.some((value) => value === '/v1/videos/[signed]'),
    '视频签名替换 [signed]',
  );
  assert.ok(
    variants.every((value) => value.length <= 80),
    'variant 截断到 80',
  );
  assert.doesNotMatch(variants.join('\n'), /CANARY|eyJ[A-Za-z0-9_-]*\.|[?#]|%3F|%23/);
  const longRow = rows.find((row) => row.slug === 'unknown-long');
  assert.ok(longRow, '未认证 404 必须写访问日志');
  assert.equal(String(longRow.variant).length, 80);
  assert.doesNotMatch(JSON.stringify(rows), /CANARY-VARIANT/);
});

test('B5a-AC-01：聚合停用/到期/无 token 一律 404，且不带 CORS 之外的 3.0 JSON', async (t) => {
  const ctx = await (createB5aApp as CreateB5aAppSeam)({
    fetchImpl: noUpstream(),
    seed: ({ db, key }) => {
      const resourceId = seedAiResource(db, { slug: 'r2' } as SeedResourceOptions);
      assert.ok(key, 'secret.key 未生成');
      seedUpstreamKey(db, key, resourceId);
      const target = [
        {
          resourceId,
          model: 'claude-test',
          mapping: 'claude-test',
          type: 'chat',
          priority: 10,
          weight: 10,
        },
      ];
      seedAiAggregate(db, {
        slug: 'off',
        token: 't',
        enabled: false,
        targets: target,
      } as SeedAggregateOptions);
      seedAiAggregate(db, {
        slug: 'expired',
        token: 't',
        expiresAt: '2020-01-01T00:00:00.000Z',
        targets: target,
      } as SeedAggregateOptions);
      seedAiAggregate(db, {
        slug: 'notoken',
        token: '',
        targets: target,
      } as SeedAggregateOptions);
    },
  });
  t.after(() => closeB5a(ctx));
  for (const slug of ['off', 'expired', 'notoken']) {
    const response = await ctx.app.inject({
      method: 'GET',
      url: `/ai/${slug}`,
      headers: { 'x-api-key': 't' },
    });
    assert.equal(response.statusCode, 404, slug);
    assertCors(response);
    assert.equal(JSON.parse(response.payload).type, 'error');
  }
});

test('N1 404 族访问日志：聚合不存在/停用的请求 target_id 为 NULL，已解析聚合写真实 id', async (t) => {
  // 读方（归因、日志接口、用量分组）以 NULL 表示未归属；0 会被当成真实聚合 id。
  const ctx = await setupReprobe(t);
  const aggregateId = Number(
    (ctx.db.prepare("SELECT id FROM aggregates WHERE slug = 'probe-agg'").get() as { id: number })
      .id,
  );
  const missing = await ctx.app.inject({ method: 'GET', url: '/ai/n1-missing/v1/models' });
  const root = await ctx.app.inject({ method: 'GET', url: '/ai' });
  const resolved = await ctx.app.inject({
    method: 'GET',
    url: '/ai/probe-agg/api/hello',
    headers: { 'x-api-key': 'probe-token' },
  });
  assert.equal(missing.statusCode, 404);
  assert.equal(root.statusCode, 404);
  assert.equal(resolved.statusCode, 200);
  flushAppAccessLogs(ctx.app);
  const rows: AccessRow[] = accessLogRows(ctx.db);
  const byPath = (path: string) => rows.find((row) => row.path === path);
  assert.equal(byPath('/ai/n1-missing/v1/models')?.target_id, null, '聚合不存在：NULL');
  assert.equal(byPath('/ai')?.target_id ?? null, null, '/ai 根 404：NULL');
  assert.equal(
    Number(byPath('/ai/probe-agg/api/hello')?.target_id),
    aggregateId,
    '已解析聚合：真实 id',
  );

  const off = await setupReprobe(t, { aggregate: { enabled: false } });
  const disabled = await off.app.inject({
    method: 'GET',
    url: '/ai/probe-agg/v1/models',
    headers: { 'x-api-key': 'probe-token' },
  });
  assert.equal(disabled.statusCode, 404);
  flushAppAccessLogs(off.app);
  const disabledRows: AccessRow[] = accessLogRows(off.db);
  assert.ok(disabledRows.length > 0, '停用聚合的 404 请求仍落访问日志');
  assert.ok(
    disabledRows.every((row) => row.target_id === null),
    '聚合停用：404 族全部 NULL',
  );
});
