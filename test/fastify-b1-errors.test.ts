import assert from 'node:assert/strict';
import test from 'node:test';
import { buildApp } from '../src/composition/fastify-app.js';
import { HttpError } from '../src/infra/errors.js';
import { createStaticFixture } from './helpers/static-fixture.ts';
import { createStubAuthService } from './helpers/fastify-test-app.ts';

type InjectOptions = {
  method: string;
  url: string;
  headers?: Record<string, string>;
  payload?: string | Buffer;
  remoteAddress?: string;
};
type InjectResult = { statusCode: number; payload: string; headers: Record<string, string> };
type InternalRecord = { code?: string; name?: string; requestId?: string; message?: string };
type RouteRequest = { body: unknown };
type TestHandler = (...args: never[]) => unknown;
type RouteRegistrar = {
  (path: string, handler: TestHandler): unknown;
  (path: string, options: object, handler: TestHandler): unknown;
};
type InjectedApp = Awaited<ReturnType<typeof buildApp>> & {
  get: RouteRegistrar;
  post: RouteRegistrar;
  inject: (options: InjectOptions) => Promise<InjectResult>;
  close: () => Promise<unknown>;
};
type BuildAppSeam = (options: object) => Promise<InjectedApp>;

/*
 * B1-AC-01：统一错误模型。覆盖 400/401/403/404/405/409/412/413/415/422/429/500，
 * 409/412 用夹具显式发射；断言形状、状态码、no-store、requestId、不泄漏。
 */
const fixture = createStaticFixture('subdeck-b1-errors-');
const internalErrors: InternalRecord[] = [];
const app = await (buildApp as BuildAppSeam)({
  staticRoot: fixture.root,
  authService: createStubAuthService(),
  internalErrorSink: (record: InternalRecord) => internalErrors.push(record),
});

app.post('/api/v1/__errors/echo', { config: { auth: false } }, async (request: RouteRequest) => ({
  data: { body: request.body },
}));
app.post(
  '/api/v1/__errors/schema',
  {
    config: { auth: false },
    schema: {
      body: {
        type: 'object',
        required: ['name'],
        properties: { name: { type: 'string', minLength: 2 } },
        additionalProperties: false,
      },
    },
  },
  async (request: RouteRequest) => ({ data: request.body }),
);
app.get(
  '/api/v1/__errors/query',
  {
    config: { auth: false },
    schema: {
      querystring: {
        type: 'object',
        properties: { x: { type: 'string' } },
        additionalProperties: false,
      },
    },
  },
  async () => ({ data: {} }),
);
app.get('/api/v1/__errors/forbidden', { config: { auth: false } }, async () => {
  throw new HttpError(403, '没有访问权限');
});
app.post('/api/v1/__errors/conflict', { config: { auth: false } }, async () => {
  throw new HttpError(409, '资源冲突', { code: 'conflict', stack: '/srv/app/secret' });
});
app.post('/api/v1/__errors/precondition', { config: { auth: false } }, async () => {
  throw new HttpError(412, '请求前置条件不满足', { code: 'precondition_failed' });
});
app.post('/api/v1/__errors/too-large', { config: { auth: false } }, async () => {
  throw new HttpError(413, '请求体过大', { code: 'payload_too_large' });
});
app.get('/api/v1/__errors/server', { config: { auth: false } }, async () => {
  throw new Error(`secret ${'sk-' + 'X'.repeat(24)} /srv/app/keyfile.bin SELECT * FROM users`);
});
app.get('/api/v1/__errors/protected', async () => ({ data: { ok: true } }));
app.get(
  '/api/v1/__errors/limited',
  { config: { auth: false, rateLimit: { max: 1, windowMs: 60_000, key: 'ip' } } },
  async () => ({ data: { ok: true } }),
);

test.after(async () => {
  await app.close();
  fixture.cleanup();
});

function assertErrorResponse(response: InjectResult, status: number, code: string) {
  assert.equal(response.statusCode, status);
  assert.equal(response.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.equal(typeof response.headers['x-request-id'], 'string');
  const body = JSON.parse(response.payload);
  assert.deepEqual(Object.keys(body), ['error']);
  const error = body.error;
  for (const key of ['code', 'message', 'fieldErrors', 'requestId']) {
    assert.ok(Object.hasOwn(error, key), `缺少错误字段 ${key}`);
  }
  assert.equal(error.code, code);
  assert.equal(error.requestId, response.headers['x-request-id']);
  assert.ok(Array.isArray(error.fieldErrors));
  for (const entry of error.fieldErrors) {
    assert.deepEqual(Object.keys(entry).sort(), ['message', 'path']);
    assert.match(entry.path, /^(body|query|params)(\.|$)/);
  }
  assert.equal(typeof error.message, 'string');
  assert.ok(error.message.length > 0);
  assert.equal(body.data, undefined);
  assert.doesNotMatch(response.payload, /stack|\/data\/|sk-[A-Za-z0-9]{20,}|SELECT \*/);
  return error;
}

async function inject(options: InjectOptions) {
  return app.inject(options);
}

test('400 invalid_json / invalid_query', async () => {
  const badJson = await inject({
    method: 'POST',
    url: '/api/v1/__errors/echo',
    headers: { 'content-type': 'application/json' },
    payload: '{bad',
  });
  assertErrorResponse(badJson, 400, 'invalid_json');
  const badQuery = await inject({ method: 'GET', url: '/api/v1/__errors/query?x=%zz' });
  assertErrorResponse(badQuery, 400, 'invalid_query');
});

test('401 unauthorized 与 403 forbidden', async () => {
  const unauthorized = await inject({ method: 'GET', url: '/api/v1/__errors/protected' });
  const error = assertErrorResponse(unauthorized, 401, 'unauthorized');
  assert.equal(unauthorized.headers['set-cookie'], undefined);
  assert.doesNotMatch(JSON.stringify(error), /token|session|cookie/i);
  const forbidden = await inject({ method: 'GET', url: '/api/v1/__errors/forbidden' });
  assertErrorResponse(forbidden, 403, 'forbidden');
});

test('404 not_found 与 405 method_not_allowed + Allow', async () => {
  const notFound = await inject({ method: 'GET', url: '/api/v1/__errors/nope' });
  assertErrorResponse(notFound, 404, 'not_found');
  assert.equal(notFound.headers.allow, undefined);
  const method = await inject({ method: 'GET', url: '/api/v1/__errors/conflict' });
  assertErrorResponse(method, 405, 'method_not_allowed');
  assert.equal(method.headers.allow, 'POST');
});

test('409/412 用夹具显式发射并映射稳定 code', async () => {
  const conflict = await inject({
    method: 'POST',
    url: '/api/v1/__errors/conflict',
    headers: { 'content-type': 'application/json' },
    payload: '{}',
  });
  assertErrorResponse(conflict, 409, 'conflict');
  const precondition = await inject({
    method: 'POST',
    url: '/api/v1/__errors/precondition',
    headers: { 'content-type': 'application/json' },
    payload: '{}',
  });
  assertErrorResponse(precondition, 412, 'precondition_failed');
});

test('413/415/422 映射', async () => {
  const tooLarge = await inject({
    method: 'POST',
    url: '/api/v1/__errors/too-large',
    headers: { 'content-type': 'application/json' },
    payload: '{}',
  });
  assertErrorResponse(tooLarge, 413, 'payload_too_large');
  const mediaType = await inject({
    method: 'POST',
    url: '/api/v1/__errors/echo',
    headers: { 'content-type': 'text/plain' },
    payload: 'hello',
  });
  assertErrorResponse(mediaType, 415, 'unsupported_media_type');
  const validation = await inject({
    method: 'POST',
    url: '/api/v1/__errors/schema',
    headers: { 'content-type': 'application/json' },
    payload: JSON.stringify({ name: 'x', extra: true }),
  });
  const error = assertErrorResponse(validation, 422, 'validation_failed');
  assert.ok(error.fieldErrors.length >= 1);
  assert.ok(error.fieldErrors.every((entry: { path: string }) => entry.path.startsWith('body.')));
});

test('429 rate_limited：Retry-After 只在响应头', async () => {
  const first = await inject({ method: 'GET', url: '/api/v1/__errors/limited' });
  assert.equal(first.statusCode, 200);
  const limited = await inject({ method: 'GET', url: '/api/v1/__errors/limited' });
  const error = assertErrorResponse(limited, 429, 'rate_limited');
  assert.match(limited.headers['retry-after'], /^\d+$/);
  assert.equal(Object.hasOwn(error, 'retryAfterSeconds'), false);
  assert.equal(limited.headers['set-cookie'], undefined);
});

test('500 internal_error：固定文案，日志脱敏 name/message/code/requestId', async () => {
  const before = internalErrors.length;
  const response = await inject({ method: 'GET', url: '/api/v1/__errors/server' });
  const error = assertErrorResponse(response, 500, 'internal_error');
  assert.equal(error.message, '服务器内部错误');
  assert.equal(internalErrors.length, before + 1);
  const record = internalErrors.at(-1);
  assert.ok(record);
  assert.deepEqual(Object.keys(record).sort(), ['code', 'message', 'name', 'requestId']);
  assert.equal(record.name, 'Error');
  assert.equal(record.code, '');
  assert.equal(record.message, '[REDACTED] [REDACTED] [path] [sql]');
  assert.equal(record.requestId, response.headers['x-request-id']);
  assert.doesNotMatch(JSON.stringify(record), /sk-|\/srv\/|\/data\/|SELECT|secret/i);
});

test('成功响应不出现 error，错误响应不出现 data', async () => {
  const success = await inject({
    method: 'POST',
    url: '/api/v1/__errors/echo',
    headers: { 'content-type': 'application/json' },
    payload: JSON.stringify({ ok: true }),
  });
  assert.equal(success.statusCode, 200);
  const body = JSON.parse(success.payload);
  assert.equal(body.error, undefined);
  assert.deepEqual(body, { data: { body: { ok: true } } });
  const failure = await inject({ method: 'GET', url: '/api/v1/__errors/nope' });
  const errorBody = JSON.parse(failure.payload);
  assert.deepEqual(Object.keys(errorBody), ['error']);
});
