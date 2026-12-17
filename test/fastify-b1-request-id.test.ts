import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { buildApp } from '../src/composition/fastify-app.js';
import { createStubAuthService } from './helpers/fastify-test-app.ts';
import { REQUEST_ID_PATTERN } from '../src/http/fastify/request-id.js';

type InjectOptions = {
  method: string;
  url: string;
  headers?: Record<string, string>;
  payload?: string | Buffer;
  remoteAddress?: string;
};
type InjectResult = { statusCode: number; payload: string; headers: Record<string, string> };
type AccessLogRecord = { requestId?: string };
type InternalRecord = { requestId?: string; message?: string };
type TestHandler = (...args: never[]) => unknown;
type RouteRegistrar = {
  (path: string, handler: TestHandler): unknown;
  (path: string, options: object, handler: TestHandler): unknown;
};
type InjectedApp = Awaited<ReturnType<typeof buildApp>> & {
  get: RouteRegistrar;
  inject: (options: InjectOptions) => Promise<InjectResult>;
  server: NonNullable<Awaited<ReturnType<typeof buildApp>>['server']> & {
    address: () => { port: number };
    close: () => Promise<unknown>;
  };
  close: () => Promise<unknown>;
};
type BuildAppSeam = (options: object) => Promise<InjectedApp>;
type RawRequestOptions = { path: string; headers?: Record<string, string> };
type RawResponse = http.IncomingMessage & { headers: Record<string, string> };
type RawResult = { status: number; headers: Record<string, string>; payload: string };

/*
 * B1-AC-02：requestId 生成、透传与关联。
 * 合法入站原样透传；缺失/非法生成 UUID；头/体一致；日志同 ID；非法值不反射。
 */
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const accessLogs: AccessLogRecord[] = [];
const internalErrors: InternalRecord[] = [];

function lastAccessLog(): AccessLogRecord {
  const record = accessLogs.at(-1);
  if (record === undefined) throw new Error('访问日志为空');
  return record;
}

function lastInternalError(): InternalRecord {
  const record = internalErrors.at(-1);
  if (record === undefined) throw new Error('内部错误日志为空');
  return record;
}
const app = await (buildApp as BuildAppSeam)({
  authService: createStubAuthService(),
  accessLogSink: (record: AccessLogRecord) => accessLogs.push(record),
  internalErrorSink: (record: InternalRecord) => internalErrors.push(record),
});
app.get('/api/v1/__rid/ok', { config: { auth: false, accessLog: true } }, async () => ({
  data: { ok: true },
}));
app.get(
  '/api/v1/__rid/schema',
  {
    config: { auth: false, accessLog: true },
    schema: {
      querystring: {
        type: 'object',
        properties: { n: { type: 'string' } },
        additionalProperties: false,
      },
    },
  },
  async () => ({ data: { ok: true } }),
);
app.get('/api/v1/__rid/throw', { config: { auth: false, accessLog: true } }, async () => {
  throw new Error(`boom /srv/secret ${'sk-' + 'X'.repeat(24)}`);
});
app.get('/api/v1/__rid/protected', { config: { accessLog: true } }, async () => ({ data: {} }));

test.after(async () => {
  await app.close();
});

function errorRequestId(response: InjectResult) {
  return JSON.parse(response.payload).error.requestId;
}

test('合法入站 requestId 原样透传（8/64/128 位）', async () => {
  for (const value of ['a'.repeat(8), 'B'.repeat(64), 'c.-_'.repeat(32)]) {
    assert.equal(REQUEST_ID_PATTERN.test(value), true);
    const res = await app.inject({
      method: 'GET',
      url: '/health',
      headers: { 'x-request-id': value },
    });
    assert.equal(res.headers['x-request-id'], value);
  }
});

test('缺失或非法入站生成 UUID，且不反射非法值', async () => {
  const invalidValues = [
    'short7x',
    'x'.repeat(129),
    'has space',
    'bad;chars',
    '<script>alert(1)</script>',
    '中文中文中文中文',
  ];
  const generated = new Set();
  for (const value of invalidValues) {
    const res = await app.inject({
      method: 'GET',
      url: '/health',
      headers: { 'x-request-id': value },
    });
    const id = res.headers['x-request-id'];
    assert.equal(UUID_V4.test(id), true, `${value} 应生成 UUID`);
    assert.notEqual(id, value);
    assert.doesNotMatch(res.payload, new RegExp(value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    generated.add(id);
  }
  const missing = await app.inject({ method: 'GET', url: '/health' });
  assert.equal(UUID_V4.test(missing.headers['x-request-id']), true);
});

test('成功、404、401、422、500 头体一致，跨请求唯一', async () => {
  const seen = new Set();
  const cases = [
    { method: 'GET', url: '/health', status: 200 },
    { method: 'GET', url: '/api/v1/__rid/nope', status: 404 },
    { method: 'GET', url: '/api/v1/__rid/protected', status: 401 },
    { method: 'GET', url: '/api/v1/__rid/schema?bad=1', status: 422 },
    { method: 'GET', url: '/api/v1/__rid/throw', status: 500 },
  ];
  for (const item of cases) {
    const res = await app.inject({ method: item.method, url: item.url });
    assert.equal(res.statusCode, item.status, item.url);
    const header = res.headers['x-request-id'];
    assert.equal(typeof header, 'string');
    if (item.status >= 400) assert.equal(errorRequestId(res), header, item.url);
    seen.add(header);
  }
  assert.equal(seen.size, cases.length, 'requestId 必须跨请求唯一');
});

test('旧 /deck/health 一律 404，但同样带 request-id 头', async () => {
  const res = await app.inject({ method: 'GET', url: '/deck/health' });
  assert.equal(res.statusCode, 404);
  assert.equal(UUID_V4.test(res.headers['x-request-id']), true);
});

test('访问日志与内部错误日志收到同一 ID', async () => {
  const res = await app.inject({ method: 'GET', url: '/api/v1/__rid/ok' });
  const id = res.headers['x-request-id'];
  assert.equal(lastAccessLog().requestId, id);
  const failed = await app.inject({ method: 'GET', url: '/api/v1/__rid/throw' });
  const failedId = failed.headers['x-request-id'];
  assert.equal(lastInternalError().requestId, failedId);
  assert.match(String(lastInternalError().message), /\[path\]/);
  assert.doesNotMatch(String(lastInternalError().message), /sk-|\/srv\/secret/);
  assert.equal(lastAccessLog().requestId, failedId);
});

test('非法入站值不进入访问日志', async () => {
  const invalid = 'bad value;drop';
  const res = await app.inject({
    method: 'GET',
    url: '/api/v1/__rid/ok',
    headers: { 'x-request-id': invalid },
  });
  const record = lastAccessLog();
  assert.equal(record.requestId, res.headers['x-request-id']);
  assert.notEqual(record.requestId, invalid);
  assert.doesNotMatch(JSON.stringify(record), /bad value|drop/);
});

function rawRequest(port: number, options: RawRequestOptions): Promise<RawResult> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, method: 'GET', agent: false, ...options },
      (res) => {
        const response = res as RawResponse;
        let payload = '';
        response.setEncoding('utf8');
        response.on('data', (chunk) => {
          payload += chunk;
        });
        response.on('end', () => {
          if (response.statusCode === undefined) {
            reject(new Error('回环 HTTP 响应缺少 statusCode'));
            return;
          }
          resolve({
            status: response.statusCode,
            headers: response.headers,
            payload,
          });
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

test('frameworkErrors（非法 URL）也带头/体一致，并透传合法入站值', async () => {
  await app.listen({ port: 0, host: '127.0.0.1' });
  const { port } = app.server.address();
  try {
    const generated = await rawRequest(port, { path: '/bad%zz' });
    assert.equal(generated.status, 400);
    assert.equal(UUID_V4.test(generated.headers['x-request-id']), true);
    assert.equal(JSON.parse(generated.payload).error.requestId, generated.headers['x-request-id']);
    const passthrough = await rawRequest(port, {
      path: '/bad%zz',
      headers: { 'x-request-id': 'framework-id-1234' },
    });
    assert.equal(passthrough.headers['x-request-id'], 'framework-id-1234');
    assert.equal(
      JSON.parse(passthrough.payload).error.requestId,
      passthrough.headers['x-request-id'],
    );
  } finally {
    await app.server.close();
  }
});
