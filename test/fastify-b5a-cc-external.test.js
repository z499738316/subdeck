import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { rawRequest } from './helpers/b4-raw-http.js';
import {
  closeB5a,
  createB5aApp,
  seedAiAggregate,
  seedAiResource,
  seedUpstreamKey,
} from './helpers/b5a-app.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function noUpstream() {
  return async () => {
    throw new Error('外部面 404 不应触达上游');
  };
}

async function setup(t) {
  const ctx = await createB5aApp({
    fetchImpl: noUpstream(),
    seed: ({ db, key }) => {
      const resourceId = seedAiResource(db, { slug: 'ext-res' });
      seedUpstreamKey(db, key, resourceId);
      seedAiAggregate(db, {
        slug: 'ext-agg',
        token: 'ext-token',
        targets: [{ resourceId, model: 'claude-test', type: 'chat', priority: 10, weight: 10 }],
      });
    },
  });
  t.after(() => closeB5a(ctx));
  return ctx;
}

function assertCcHeaders(response) {
  assert.equal(response.headers['access-control-allow-origin'], '*');
  assert.match(String(response.headers['request-id']), /^[0-9a-f-]{36}$/);
  assert.equal(response.headers['x-request-id'], response.headers['request-id']);
}

test('B5a-AC-07：非法百分号/超长路径在框架级按协议 404，OPTIONS 204', async (t) => {
  const ctx = await setup(t);
  const base = await ctx.listen();
  const port = Number(new URL(base).port);

  const bad = await rawRequest(port, { path: '/cc/%zz' });
  assert.equal(bad.status, 404);
  assertCcHeaders(bad);
  assert.match(bad.headers['content-type'], /application\/json/);
  assert.equal(JSON.parse(bad.text).type, 'error');
  assert.equal(JSON.parse(bad.text).error.type, 'not_found_error');

  const badOptions = await rawRequest(port, { method: 'OPTIONS', path: '/cc/%zz' });
  assert.equal(badOptions.status, 204);
  assertCcHeaders(badOptions);
  assert.equal(badOptions.raw.length, 0);

  const overlong = await rawRequest(port, {
    path: `/cc/${'a'.repeat(5000)}`,
    headers: { 'x-api-key': 'ext-token' },
  });
  assert.equal(overlong.status, 404);
  assertCcHeaders(overlong);
  assert.equal(JSON.parse(overlong.text).type, 'error');

  const badQuery = await rawRequest(port, {
    path: '/cc/ext-agg?token=%zz',
    headers: { 'x-api-key': 'ext-token' },
  });
  assert.equal(badQuery.status, 200);
  assertCcHeaders(badQuery);

  const badModel = await rawRequest(port, {
    path: '/cc/ext-agg/v1/models/%zz',
    headers: { 'x-api-key': 'ext-token' },
  });
  assert.equal(badModel.status, 400);
  assertCcHeaders(badModel);
  assert.equal(JSON.parse(badModel.text).error.type, 'invalid_request_error');
});

test('B5a-AC-07：未知/停用/到期/无 token slug 的 404 按协议家族返回', async (t) => {
  const ctx = await createB5aApp({
    fetchImpl: noUpstream(),
    seed: ({ db }) => {
      const target = [];
      seedAiAggregate(db, { slug: 'off-agg', token: 'tok-off', enabled: false, targets: target });
      seedAiAggregate(db, {
        slug: 'expired-agg',
        token: 'tok-expired',
        expiresAt: '2020-01-01T00:00:00.000Z',
        targets: target,
      });
      seedAiAggregate(db, { slug: 'notoken-agg', token: '', targets: target });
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
        url: `/cc/${slug}${path}`,
        headers: { 'x-api-key': 'any-token', 'content-type': 'application/json' },
        payload: '{}',
      });
      assert.equal(response.statusCode, 404, `${slug}${path}`);
      assertCcHeaders(response);
      const body = JSON.parse(response.payload);
      assert.equal(body.type, undefined, `OpenAI 家族不得用 Anthropic 信封：${slug}${path}`);
      assert.equal(body.error.type, 'invalid_request_error', `${slug}${path}`);
      assert.equal(body.error.message, 'Not Found');
    }
    for (const path of anthropicPaths) {
      const response = await ctx.app.inject({
        method: 'POST',
        url: `/cc/${slug}${path}`,
        headers: { 'x-api-key': 'any-token', 'content-type': 'application/json' },
        payload: '{}',
      });
      assert.equal(response.statusCode, 404, `${slug}${path}`);
      assertCcHeaders(response);
      const body = JSON.parse(response.payload);
      assert.equal(body.type, 'error', `${slug}${path}`);
      assert.equal(body.error.type, 'not_found_error', `${slug}${path}`);
    }
  }
});

test('B5a-AC-07：/CC、/ccx、/deck/cc 不是网关；/cc 不随 /deck 双挂载', async (t) => {
  const ctx = await setup(t);
  const base = await ctx.listen();
  const port = Number(new URL(base).port);
  for (const requestPath of ['/CC/ext-agg', '/ccx/ext-agg', '/deck/cc/ext-agg']) {
    const response = await rawRequest(port, { path: requestPath });
    assert.equal(response.status, 404, requestPath);
    assert.notEqual(response.headers['access-control-allow-origin'], '*', requestPath);
    assert.doesNotMatch(response.text, /"type":"error"/, requestPath);
  }
  const manifest = ctx.app.routeManifest.filter((route) => route.url.includes('/cc'));
  assert.ok(manifest.length > 0);
  for (const route of manifest) {
    assert.ok(
      route.url === '/cc' ||
        route.url === '/cc/*' ||
        route.url === '/cc/:slug/v1/audio/transcriptions',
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
    ctx.app.routeManifest.some((route) => route.url.startsWith('/deck/cc')),
    false,
  );
});

test('B5a-AC-07：未知路径按 Anthropic/OpenAI 协议体返回，B1 横切不改写', async (t) => {
  const ctx = await setup(t);
  const auth = { 'x-api-key': 'ext-token' };
  const openai = await ctx.app.inject({
    method: 'POST',
    url: '/cc/ext-agg/v1/videos/abc/extra',
    headers: { ...auth, origin: 'https://evil.example', 'content-type': 'text/plain' },
    payload: 'not-json',
  });
  assert.equal(openai.statusCode, 404);
  const openaiBody = JSON.parse(openai.payload);
  assert.equal(openaiBody.error.type, 'invalid_request_error');

  const anthropic = await ctx.app.inject({
    method: 'GET',
    url: '/cc/ext-agg/nope',
    headers: { ...auth, origin: 'https://evil.example' },
  });
  assert.equal(anthropic.statusCode, 404);
  assert.equal(JSON.parse(anthropic.payload).error.type, 'not_found_error');

  // 无 Content-Type 的 POST 不得被 B1 415 拦截；CSRF 跨站不得 403。
  const noType = await ctx.app.inject({
    method: 'POST',
    url: '/cc/ext-agg/v1/embeddings',
    headers: auth,
    payload: '{}',
  });
  assert.notEqual(noType.statusCode, 415);
  assert.notEqual(noType.statusCode, 403);
});

test('B5a-AC-10：/cc 不进 OpenAPI/前端类型，契约只新增 /api/v1/ai/chat', () => {
  const openapi = fs.readFileSync(path.join(ROOT, 'contracts/openapi.json'), 'utf8');
  const types = fs.readFileSync(path.join(ROOT, 'web/src/lib/contracts/generated.ts'), 'utf8');
  assert.ok(!openapi.includes('/cc'));
  assert.ok(!types.includes('/cc'));
  const doc = JSON.parse(openapi);
  assert.ok(doc.paths['/api/v1/ai/chat']);
  assert.equal(doc.paths['/api/v1/ai/chat'].post.operationId, 'aiChat');
  assert.equal(Object.keys(doc.paths).length, 120);
  const operations = Object.values(doc.paths).reduce(
    (sum, item) => sum + Object.keys(item).length,
    0,
  );
  assert.equal(operations, 157);
  assert.equal(doc.paths['/api/ai/chat'], undefined);
});
