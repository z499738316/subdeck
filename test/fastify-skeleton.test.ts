import assert from 'node:assert/strict';
import test from 'node:test';
import { buildApp } from '../src/composition/fastify-app.js';

type InjectOptions = {
  method: string;
  url: string;
  headers?: Record<string, string>;
  payload?: string;
};
type InjectResult = { statusCode: number; payload: string; headers: Record<string, string> };
type TestRequest = { body?: unknown; query?: unknown };
type TestHandler = (request: TestRequest) => Promise<unknown>;
type TestApp = Awaited<ReturnType<typeof buildApp>> & {
  inject: (options: InjectOptions) => Promise<InjectResult>;
  post: (path: string, options: object, handler: TestHandler) => unknown;
  get: (path: string, options: object, handler: TestHandler) => unknown;
};
type HttpBody = { payload: string };

async function withApp(fn: (app: TestApp) => Promise<unknown>) {
  const app = (await buildApp()) as TestApp;
  try {
    return await fn(app);
  } finally {
    await app.close?.();
  }
}

function errorOf(response: HttpBody) {
  return JSON.parse(response.payload).error;
}

test('health: GET 返回版本 JSON', async () => {
  await withApp(async (app: TestApp) => {
    const res = await app.inject({ method: 'GET', url: '/health' });
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['cache-control'], 'no-store');
    const body = JSON.parse(res.payload);
    assert.equal(body.status, 'ok');
    assert.equal(typeof body.version, 'string');
  });
});

test('health: HEAD 无 body，其他方法 405 + Allow + no-store', async () => {
  await withApp(async (app: TestApp) => {
    const head = await app.inject({ method: 'HEAD', url: '/health' });
    assert.equal(head.statusCode, 200);
    assert.equal(head.payload, '');
    const post = await app.inject({ method: 'POST', url: '/health' });
    assert.equal(post.statusCode, 405);
    assert.equal(post.headers.allow, 'GET, HEAD');
    assert.equal(post.headers['cache-control'], 'no-store');
    assert.equal(post.payload, 'Method Not Allowed');
  });
});

test('404: API 路径返回统一错误体，其他路径返回文本', async () => {
  await withApp(async (app: TestApp) => {
    const api = await app.inject({ method: 'GET', url: '/api/nope' });
    assert.equal(api.statusCode, 404);
    assert.equal(api.headers['content-type'], 'application/json; charset=utf-8');
    const error = errorOf(api);
    assert.equal(error.code, 'not_found');
    assert.deepEqual(error.fieldErrors, []);
    assert.equal(typeof error.requestId, 'string');
    assert.equal(api.headers['x-request-id'], error.requestId);
    const other = await app.inject({ method: 'GET', url: '/nope' });
    assert.equal(other.statusCode, 404);
    assert.equal(other.payload, 'Not Found');
  });
});

test('安全头对成功与 404 都生效', async () => {
  await withApp(async (app: TestApp) => {
    for (const url of ['/health', '/nope']) {
      const res = await app.inject({ method: 'GET', url });
      assert.equal(res.headers['x-content-type-options'], 'nosniff');
      assert.equal(res.headers['referrer-policy'], 'no-referrer');
      assert.equal(res.headers['x-frame-options'], 'DENY');
      assert.match(res.headers['permissions-policy'] || '', /camera=\(\)/);
    }
  });
});

test('空 JSON body 解析为 {}，非法 JSON 返回 400 invalid_json', async () => {
  await withApp(async (app: TestApp) => {
    app.post('/__probe', { config: { auth: false } }, async (request) => ({ body: request.body }));
    const empty = await app.inject({
      method: 'POST',
      url: '/__probe',
      headers: { 'content-type': 'application/json' },
      payload: '',
    });
    assert.equal(empty.statusCode, 200);
    assert.deepEqual(JSON.parse(empty.payload), { body: {} });
    const bad = await app.inject({
      method: 'POST',
      url: '/__probe',
      headers: { 'content-type': 'application/json' },
      payload: '{bad',
    });
    assert.equal(bad.statusCode, 400);
    assert.equal(bad.headers['cache-control'], 'no-store');
    const error = errorOf(bad);
    assert.equal(error.code, 'invalid_json');
    assert.deepEqual(error.fieldErrors, []);
  });
});

test('重复 query 取第一个值', async () => {
  await withApp(async (app: TestApp) => {
    app.get('/__query', { config: { auth: false } }, async (request) => ({ query: request.query }));
    const res = await app.inject({ method: 'GET', url: '/__query?a=1&a=2&b=%E4%B8%AD' });
    assert.deepEqual(JSON.parse(res.payload), { query: { a: '1', b: '中' } });
  });
});
