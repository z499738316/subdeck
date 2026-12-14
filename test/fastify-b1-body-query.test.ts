import assert from 'node:assert/strict';
import http from 'node:http';
import test, { after, before } from 'node:test';
import { buildApp } from '../src/composition/fastify-app.js';
import { BODY_LIMIT } from '../src/infra/config.js';
import { createStaticFixture } from './helpers/static-fixture.ts';
import { createStubAuthService, VALID_SESSION } from './helpers/fastify-test-app.ts';
import { request } from './helpers/fastify-instance.ts';

type InjectOptions = {
  method: string;
  url: string;
  headers?: Record<string, string>;
  payload?: string | Buffer;
  remoteAddress?: string;
};
type InjectResult = { statusCode: number; payload: string; headers: Record<string, string> };
type ErrorBody = {
  code: string;
  fieldErrors: { path: string }[];
  details: Record<string, unknown>;
};
type JsonResponse = { json: () => { error: ErrorBody } };
type RouteRequest = { body: unknown; query: Record<string, unknown> };
type TestHandler = (...args: never[]) => unknown;
type RouteRegistrar = {
  (path: string, handler: TestHandler): unknown;
  (path: string, options: object, handler: TestHandler): unknown;
};
type InjectedApp = Awaited<ReturnType<typeof buildApp>> & {
  get: RouteRegistrar;
  post: RouteRegistrar;
  inject: (options: InjectOptions) => Promise<InjectResult>;
  server: NonNullable<Awaited<ReturnType<typeof buildApp>>['server']> & {
    address: () => { port: number };
  };
  close: () => Promise<unknown>;
};
type ChunkedResult = { status: number; payload: string };
type BuildAppSeam = (options: object) => Promise<InjectedApp>;

/*
 * B1-AC-08：body/query 语义。415/400/422/413、空 body {}、未知字段、
 * 重复标量首值、数组重复键、严格布尔、未知参数、例外路由、空值、非法百分号。
 */
const QUERY_SCHEMA = {
  type: 'object',
  properties: {
    a: { type: 'string' },
    tags: { type: 'array', items: { type: 'string' } },
    flag: { type: 'boolean' },
  },
  additionalProperties: false,
};
const BODY_SCHEMA = {
  type: 'object',
  required: ['name'],
  properties: { name: { type: 'string', minLength: 2 }, count: { type: 'integer' } },
  additionalProperties: false,
};
const fixture = createStaticFixture('subdeck-b1-bq-');
const app = await (buildApp as BuildAppSeam)({
  staticRoot: fixture.root,
  authService: createStubAuthService(),
});
app.post('/api/v1/__bq/echo', { config: { auth: false } }, async (request: RouteRequest) => ({
  data: { body: request.body },
}));
app.post(
  '/api/v1/__bq/schema',
  { config: { auth: false }, schema: { body: BODY_SCHEMA } },
  async (request: RouteRequest) => ({ data: { body: request.body } }),
);
app.get(
  '/api/v1/__bq/query',
  { config: { auth: false }, schema: { querystring: QUERY_SCHEMA } },
  async (request: RouteRequest) => ({ data: { query: { ...request.query } } }),
);
app.get(
  '/api/v1/__bq/query-allow',
  { config: { auth: false, allowUnknownQuery: true }, schema: { querystring: QUERY_SCHEMA } },
  async (request: RouteRequest) => ({ data: { query: { ...request.query } } }),
);
app.get('/api/v1/__bq/query-open', { config: { auth: false } }, async (request: RouteRequest) => ({
  data: { query: { ...request.query } },
}));
app.post('/api/v1/__bq/protected', async (request: RouteRequest) => ({
  data: { body: request.body },
}));
let port = 0;

before(async () => {
  await app.listen({ port: 0, host: '127.0.0.1' });
  port = app.server.address().port;
});

after(async () => {
  await app.close();
  fixture.cleanup();
});

function send(pathname: string, options: Record<string, unknown> = {}) {
  return request(port, { path: pathname, ...options });
}

function jsonPost(pathname: string, body: string, headers: Record<string, string> = {}) {
  return send(pathname, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body,
  });
}

function errorOf(response: JsonResponse) {
  return response.json().error;
}

test('415：非空 body 缺/错 Content-Type；JSON charset 允许', async () => {
  const missing = await send('/api/v1/__bq/echo', { method: 'POST', body: 'hello' });
  assert.equal(missing.status, 415);
  assert.equal(errorOf(missing).code, 'unsupported_media_type');
  const wrong = await send('/api/v1/__bq/echo', {
    method: 'POST',
    headers: { 'content-type': 'text/plain' },
    body: 'hello',
  });
  assert.equal(wrong.status, 415);
  const json = await jsonPost('/api/v1/__bq/echo', '{"a":1}', {
    'content-type': 'application/json; charset=utf-8',
  });
  assert.equal(json.status, 200);
});

test('空 body → {}（无类型/不支持类型均允许）；非法 JSON → 400 invalid_json', async () => {
  const noType = await send('/api/v1/__bq/echo', { method: 'POST', body: '' });
  assert.equal(noType.status, 200);
  assert.deepEqual(noType.json().data.body, {});
  const textType = await send('/api/v1/__bq/echo', {
    method: 'POST',
    headers: { 'content-type': 'text/plain' },
    body: '',
  });
  assert.equal(textType.status, 200);
  assert.deepEqual(textType.json().data.body, {});
  const bad = await send('/api/v1/__bq/echo', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{bad',
  });
  assert.equal(bad.status, 400);
  assert.equal(errorOf(bad).code, 'invalid_json');
});

test('危险键/超深 JSON 递归拒绝为 422 validation_failed', async () => {
  const proto = await jsonPost('/api/v1/__bq/echo', '{"__proto__":{"polluted":true}}');
  assert.equal(proto.status, 422);
  assert.equal(errorOf(proto).code, 'validation_failed');
  const nestedProto = await jsonPost(
    '/api/v1/__bq/echo',
    JSON.stringify({ a: { constructor: { prototype: { x: 1 } } } }),
  );
  assert.equal(nestedProto.status, 422);
  let deep: unknown = 'x';
  for (let index = 0; index < 40; index += 1) deep = { a: deep };
  const tooDeep = await jsonPost('/api/v1/__bq/echo', JSON.stringify(deep));
  assert.equal(tooDeep.status, 422);
  assert.equal(errorOf(tooDeep).code, 'validation_failed');
});

test('未知 body 字段/类型不符 422，fieldErrors 指向 body.*', async () => {
  const unknown = await jsonPost('/api/v1/__bq/schema', JSON.stringify({ name: 'ok', extra: 1 }));
  assert.equal(unknown.status, 422);
  const unknownError = errorOf(unknown);
  assert.equal(unknownError.code, 'validation_failed');
  assert.ok(unknownError.fieldErrors.some((entry) => entry.path === 'body.extra'));
  const wrongType = await jsonPost(
    '/api/v1/__bq/schema',
    JSON.stringify({ name: 'ok', count: '3' }),
  );
  assert.equal(wrongType.status, 422);
  assert.ok(errorOf(wrongType).fieldErrors.some((entry) => entry.path === 'body.count'));
});

test('8MiB+1（Content-Length）→ 413 payload_too_large；已认证同样 413', async () => {
  const oversized = Buffer.alloc(BODY_LIMIT + 1, 0x61);
  const anonymous = await app.inject({
    method: 'POST',
    url: '/api/v1/__bq/echo',
    headers: { 'content-type': 'application/json' },
    payload: oversized,
  });
  assert.equal(anonymous.statusCode, 413);
  assert.equal(JSON.parse(anonymous.payload).error.code, 'payload_too_large');
  const authed = await app.inject({
    method: 'POST',
    url: '/api/v1/__bq/protected',
    headers: { 'content-type': 'application/json', cookie: `cd_session=${VALID_SESSION}` },
    payload: oversized,
  });
  assert.equal(authed.statusCode, 413);
});

function sendChunkedOverLimit(total: number): Promise<ChunkedResult> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('分块超限用例超时')), 10_000);
    let gotResponse = false;
    let settled = false;
    const finish = (result: ChunkedResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: '/api/v1/__bq/echo',
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        agent: false,
      },
      (res) => {
        gotResponse = true;
        let payload = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          payload += chunk;
        });
        res.on('end', () => {
          req.destroy();
          if (res.statusCode === undefined) {
            reject(new Error('回环 HTTP 响应缺少 statusCode'));
            return;
          }
          finish({ status: res.statusCode, payload });
        });
      },
    );
    req.on('error', (error) => {
      if (gotResponse || settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    const chunk = Buffer.alloc(64 * 1024, 0x61);
    let sent = 0;
    const pump = () => {
      if (settled) return;
      while (sent < total) {
        sent += chunk.length;
        if (!req.write(chunk)) {
          req.once('drain', pump);
          return;
        }
      }
      req.end();
    };
    pump();
  });
}

test('分块（Transfer-Encoding）超限 → 413', async () => {
  const result = await sendChunkedOverLimit(BODY_LIMIT + 64 * 1024);
  assert.equal(result.status, 413);
  assert.equal(JSON.parse(result.payload).error.code, 'payload_too_large');
});

test('query：标量重复取首值、数组收集有序重复键、严格布尔', async () => {
  const scalar = await send('/api/v1/__bq/query?a=1&a=2');
  assert.equal(scalar.status, 200);
  assert.equal(scalar.json().data.query.a, '1');
  const array = await send('/api/v1/__bq/query?tags=b&tags=a');
  assert.deepEqual(array.json().data.query.tags, ['b', 'a']);
  const single = await send('/api/v1/__bq/query?tags=only');
  assert.deepEqual(single.json().data.query.tags, ['only']);
  const boolTrue = await send('/api/v1/__bq/query?flag=true');
  assert.equal(boolTrue.json().data.query.flag, true);
  const boolFalse = await send('/api/v1/__bq/query?flag=false');
  assert.equal(boolFalse.json().data.query.flag, false);
  for (const value of ['1', 'yes', 'True', '']) {
    const invalid = await send(`/api/v1/__bq/query?flag=${value}`);
    assert.equal(invalid.status, 422, value);
    const error = errorOf(invalid);
    assert.equal(error.code, 'validation_failed');
    assert.ok(error.fieldErrors.some((entry) => entry.path === 'query.flag'));
  }
});

test('query：未知参数 422 + details.parameter；例外/无 schema 路由放行', async () => {
  const unknown = await send('/api/v1/__bq/query?x=1');
  assert.equal(unknown.status, 422);
  const error = errorOf(unknown);
  assert.equal(error.code, 'unknown_query_parameter');
  assert.deepEqual(error.details, { parameter: 'x' });
  assert.deepEqual(Object.keys(error.details), ['parameter']);
  const allowed = await send('/api/v1/__bq/query-allow?x=1');
  assert.equal(allowed.status, 200);
  const open = await send('/api/v1/__bq/query-open?anything=1');
  assert.equal(open.status, 200);
  assert.equal(open.json().data.query.anything, '1');
});

test('query：空值为空串、+ 与百分号解码一次、非法百分号 400', async () => {
  const empty = await send('/api/v1/__bq/query?a=');
  assert.equal(empty.json().data.query.a, '');
  const plus = await send('/api/v1/__bq/query?a=a+b');
  assert.equal(plus.json().data.query.a, 'a b');
  const encoded = await send('/api/v1/__bq/query?a=%E4%B8%AD');
  assert.equal(encoded.json().data.query.a, '中');
  const invalid = await send('/api/v1/__bq/query?a=%zz');
  assert.equal(invalid.status, 400);
  assert.equal(errorOf(invalid).code, 'invalid_query');
});

test('query：参数数/键长/值长超限 → 400 invalid_query', async () => {
  const many = Array.from({ length: 101 }, (_, index) => `a${index}=1`).join('&');
  const tooMany = await send(`/api/v1/__bq/query-open?${many}`);
  assert.equal(tooMany.status, 400);
  const longKey = await send(`/api/v1/__bq/query-open?${'k'.repeat(129)}=1`);
  assert.equal(longKey.status, 400);
  const longValue = await send(`/api/v1/__bq/query-open?a=${'v'.repeat(4097)}`);
  assert.equal(longValue.status, 400);
});
