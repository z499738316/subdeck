import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { rawRequest } from './helpers/b4-raw-http.ts';
import {
  closeB5a,
  createB5aApp,
  seedAiAggregate,
  seedAiResource,
  seedUpstreamKey,
} from './helpers/b5a-app.ts';
import { OPENAPI_OPERATIONS, OPENAPI_PATHS } from './helpers/structure-baseline.ts';

type A = SeedAggregateOptions;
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
type ManifestRoute = {
  url: string;
  methods: unknown[];
  config?: { auth?: unknown; csrf?: unknown; external?: unknown };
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
type SeedResourceOptions = { slug?: string; name?: string };
type TargetSeed = {
  resourceId: number;
  model: string;
  type: string;
  mapping: string;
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

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function noUpstream() {
  return async () => {
    throw new Error('外部面 404 不应触达上游');
  };
}

async function setup(t: TestContext) {
  const ctx = await (createB5aApp as CreateB5aAppSeam)({
    fetchImpl: noUpstream(),
    seed: ({ db, key }) => {
      const resourceId = seedAiResource(db, { slug: 'ext-res' } as SeedResourceOptions);
      assert.ok(key, 'secret.key 未生成');
      seedUpstreamKey(db, key, resourceId);
      seedAiAggregate(db, {
        slug: 'ext-agg',
        token: 'ext-token',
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
      } as SeedAggregateOptions);
    },
  });
  t.after(() => closeB5a(ctx));
  return ctx;
}

function assertAiHeaders(response: InjectResult) {
  assert.equal(response.headers['access-control-allow-origin'], '*');
  assert.match(String(response.headers['request-id']), /^[0-9a-f-]{36}$/);
  assert.equal(response.headers['x-request-id'], response.headers['request-id']);
}

test('B5a-AC-07：/ai 非法百分号/超长路径在框架级按协议 404，OPTIONS 204', async (t) => {
  const ctx = await setup(t);
  const base = await ctx.listen();
  const port = Number(new URL(base).port);

  const bad = await rawRequest(port, { path: '/ai/%zz' });
  assert.equal(bad.status, 404);
  assertAiHeaders(bad);
  assert.match(bad.headers['content-type'], /application\/json/);
  assert.equal(JSON.parse(bad.text).type, 'error');
  assert.equal(JSON.parse(bad.text).error.type, 'not_found_error');

  const badOptions = await rawRequest(port, { method: 'OPTIONS', path: '/ai/%zz' });
  assert.equal(badOptions.status, 204);
  assertAiHeaders(badOptions);
  assert.equal(badOptions.raw.length, 0);

  const overlong = await rawRequest(port, {
    path: `/ai/${'a'.repeat(5000)}`,
    headers: { 'x-api-key': 'ext-token' },
  });
  assert.equal(overlong.status, 404);
  assertAiHeaders(overlong);
  assert.equal(JSON.parse(overlong.text).type, 'error');

  const badQuery = await rawRequest(port, {
    path: '/ai/ext-agg?token=%zz',
    headers: { 'x-api-key': 'ext-token' },
  });
  assert.equal(badQuery.status, 200);
  assertAiHeaders(badQuery);

  const badModel = await rawRequest(port, {
    path: '/ai/ext-agg/v1/models/%zz',
    headers: { 'x-api-key': 'ext-token' },
  });
  assert.equal(badModel.status, 400);
  assertAiHeaders(badModel);
  assert.equal(JSON.parse(badModel.text).error.type, 'invalid_request_error');

  // 4.1 起旧 `/cc` 不再是外部面：框架级解析失败走通用 400/414，
  // 不带 AI CORS 头、不出现 5xx（上游桩抛错，触达即 5xx）。
  const legacy = await rawRequest(port, { path: '/cc/%zz' });
  assert.ok(legacy.status === 400 || legacy.status === 414, String(legacy.status));
  assert.notEqual(legacy.headers['access-control-allow-origin'], '*');
});

test('B5a-AC-07：未知/停用/到期/无 token slug 的 404 按协议家族返回', async (t) => {
  const ctx = await (createB5aApp as CreateB5aAppSeam)({
    fetchImpl: noUpstream(),
    seed: ({ db }) => {
      const a: TargetSeed[] = [];
      seedAiAggregate(db, { slug: 'off-agg', token: 'tok-off', enabled: false, targets: a } as A);
      seedAiAggregate(db, {
        slug: 'expired-agg',
        token: 'tok-expired',
        expiresAt: '2020-01-01T00:00:00.000Z',
        targets: a,
      } as A);
      seedAiAggregate(db, { slug: 'notoken-agg', token: '', targets: a } as A);
    },
  });
  t.after(() => closeB5a(ctx));
  const openAiPaths = [
    '/v1/chat/completions',
    '/v1/responses',
    '/v1/responses/compact',
    '/v1/embeddings',
    '/v1/rerank',
    '/v1/moderations',
    '/v1/audio/speech',
    '/v1/audio/transcriptions',
    '/v1/images/generations',
    '/v1/videos',
    '/v1/videos/sdv1.abc.def/content',
  ];
  const anthropicPaths = ['/v1/messages', '/v1/messages/count_tokens', '/nope'];
  for (const slug of ['missing-agg', 'off-agg', 'expired-agg', 'notoken-agg']) {
    for (const path of openAiPaths) {
      const response = await ctx.app.inject({
        method: 'POST',
        url: `/ai/${slug}${path}`,
        headers: { 'x-api-key': 'any-token', 'content-type': 'application/json' },
        payload: '{}',
      });
      assert.equal(response.statusCode, 404, `${slug}${path}`);
      assertAiHeaders(response);
      const body = JSON.parse(response.payload);
      assert.equal(body.type, undefined, `OpenAI 家族不得用 Anthropic 信封：${slug}${path}`);
      assert.equal(body.error.type, 'invalid_request_error', `${slug}${path}`);
      assert.equal(body.error.message, 'Not Found');
    }
    for (const path of anthropicPaths) {
      const response = await ctx.app.inject({
        method: 'POST',
        url: `/ai/${slug}${path}`,
        headers: { 'x-api-key': 'any-token', 'content-type': 'application/json' },
        payload: '{}',
      });
      assert.equal(response.statusCode, 404, `${slug}${path}`);
      assertAiHeaders(response);
      const body = JSON.parse(response.payload);
      assert.equal(body.type, 'error', `${slug}${path}`);
      assert.equal(body.error.type, 'not_found_error', `${slug}${path}`);
    }
  }
});

test('B5a-AC-07：/AI、/aix、/deck/ai 不是网关；/ai 不随 /deck 双挂载', async (t) => {
  const ctx = await setup(t);
  const base = await ctx.listen();
  const port = Number(new URL(base).port);
  for (const requestPath of ['/AI/ext-agg', '/aix/ext-agg', '/deck/ai/ext-agg']) {
    const response = await rawRequest(port, { path: requestPath });
    assert.equal(response.status, 404, requestPath);
    assert.notEqual(response.headers['access-control-allow-origin'], '*', requestPath);
    assert.doesNotMatch(response.text, /"type":"error"/, requestPath);
  }
  const manifest = (ctx.app.routeManifest as ManifestRoute[]).filter(
    (route) => route.url === '/ai' || route.url.startsWith('/ai/'),
  );
  assert.ok(manifest.length > 0);
  for (const route of manifest) {
    assert.ok(
      route.url === '/ai' ||
        route.url === '/ai/*' ||
        route.url === '/ai/:slug/v1/audio/transcriptions',
      `根路径外不得注册：${route.url}`,
    );
    assert.equal(route.config?.external, true);
    assert.equal(route.config?.auth, false);
  }
  const methods = new Set(manifest.flatMap((route) => route.methods));
  for (const method of ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
    assert.ok(methods.has(method), `缺少逐方法注册：${method}`);
  }
  assert.equal(
    (ctx.app.routeManifest as ManifestRoute[]).some((route) => route.url.startsWith('/deck/ai')),
    false,
  );
});

test('B5a-AC-07：未知路径按 Anthropic/OpenAI 协议体返回，B1 横切不改写', async (t) => {
  const ctx = await setup(t);
  const auth = { 'x-api-key': 'ext-token' };
  const openai = await ctx.app.inject({
    method: 'POST',
    url: '/ai/ext-agg/v1/videos/abc/extra',
    headers: { ...auth, origin: 'https://evil.example', 'content-type': 'text/plain' },
    payload: 'not-json',
  });
  assert.equal(openai.statusCode, 404);
  const openaiBody = JSON.parse(openai.payload);
  assert.equal(openaiBody.error.type, 'invalid_request_error');

  const anthropic = await ctx.app.inject({
    method: 'GET',
    url: '/ai/ext-agg/nope',
    headers: { ...auth, origin: 'https://evil.example' },
  });
  assert.equal(anthropic.statusCode, 404);
  assert.equal(JSON.parse(anthropic.payload).error.type, 'not_found_error');

  // 无 Content-Type 的 POST 不得被 B1 415 拦截；CSRF 跨站不得 403。
  const noType = await ctx.app.inject({
    method: 'POST',
    url: '/ai/ext-agg/v1/embeddings',
    headers: auth,
    payload: '{}',
  });
  assert.notEqual(noType.statusCode, 415);
  assert.notEqual(noType.statusCode, 403);
});

test('B5a-AC-10：旧 /cc 与外部 /ai 不进 OpenAPI/前端类型；旧对话路径批次 5 起删除（基线计数）', () => {
  const openapi = fs.readFileSync(path.join(ROOT, 'contracts/openapi.json'), 'utf8');
  const types = fs.readFileSync(path.join(ROOT, 'web/src/lib/contracts/generated.ts'), 'utf8');
  assert.ok(!openapi.includes('/cc'));
  assert.ok(!types.includes('/cc'));
  const doc: { paths: Record<string, Record<string, Record<string, unknown>>> } =
    JSON.parse(openapi);
  assert.equal(Object.hasOwn(doc.paths, '/ai'), false);
  assert.equal(Object.hasOwn(doc.paths, '/ai/*'), false);
  // 批次 5：旧对话端点从契约删除（404 矩阵另行覆盖），不新增替代登记。
  assert.equal(Object.hasOwn(doc.paths, '/api/v1/ai/chat'), false);
  assert.equal(openapi.includes('aiChat'), false);
  assert.equal(types.includes('aiChat'), false);
  assert.equal(Object.keys(doc.paths).length, OPENAPI_PATHS);
  const operations = Object.values(doc.paths).reduce(
    (sum: number, item: Record<string, unknown>) => sum + Object.keys(item).length,
    0,
  );
  assert.equal(operations, OPENAPI_OPERATIONS);
  assert.equal(doc.paths['/api/ai/chat'], undefined);
});
