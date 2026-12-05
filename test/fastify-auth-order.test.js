import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { buildApp } from '../src/composition/fastify-app.js';
import { isPublicRouteConfig } from '../src/http/fastify/auth.js';
import { createStaticFixture } from './helpers/static-fixture.js';
import { createStubAuthService } from './helpers/fastify-test-app.js';

/*
 * AC-03 onRequest 鉴权先于 body：
 * - 未登录大 body → 401（非 413），内容类型解析器调用计数 0；
 * - 有效测试会话 → 200 且 body 正常解析；
 * - 公开路由显式 auth:false；其余默认受保护；
 * - /deck 与根路径同一时机；401 不带 Cookie/会话信息；
 * - 真实回环端口证明流未被消费（inject 已缓冲 payload 不能单独作为证据）。
 */
const fixture = createStaticFixture('subdeck-b1-auth-');
let parseCount = 0;
const app = await buildApp({
  staticRoot: fixture.root,
  authService: createStubAuthService(),
  resolveSession: async (token) => (token === 'test-session' ? { id: 'test-admin' } : null),
  contentTypeParsers: {
    'application/x-b1-probe': (request, body, done) => {
      parseCount += 1;
      try {
        done(null, JSON.parse(String(body || '{}')));
      } catch {
        done(null, {});
      }
    },
  },
});
const PROBE_TYPE = 'application/x-b1-probe';
const SECURE_OPTIONS = {
  schema: {
    params: {
      type: 'object',
      required: ['id'],
      properties: { id: { type: 'string', pattern: '^[a-z0-9-]+$', maxLength: 64 } },
    },
    body: {
      type: 'object',
      required: ['message'],
      properties: { message: { type: 'string', minLength: 1, maxLength: 100 } },
      additionalProperties: false,
    },
  },
};
const secureHandler = async (request) => ({
  ok: true,
  id: request.params.id,
  echo: request.body.message,
});
app.post('/api/v1/secure/:id', SECURE_OPTIONS, secureHandler);
await app.register(
  async (instance) => {
    instance.post('/api/v1/secure/:id', SECURE_OPTIONS, secureHandler);
  },
  { prefix: '/deck' },
);

test.after(async () => {
  await app.close();
  fixture.cleanup();
});

test('未登录大 body 在 onRequest 返回 401，解析器计数 0，不返回 413', async () => {
  const before = parseCount;
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/secure/x',
    headers: { 'content-type': PROBE_TYPE },
    payload: Buffer.alloc(9 * 1024 * 1024, 0x61),
  });
  assert.equal(res.statusCode, 401);
  assert.notEqual(res.statusCode, 413);
  assert.equal(parseCount, before, '未登录请求不得消费 body');
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.equal(res.headers['set-cookie'], undefined);
  assert.equal(res.headers['www-authenticate'], undefined);
  assert.equal(res.headers['content-type'], 'application/json; charset=utf-8');
  assert.doesNotMatch(res.payload, /token|session|cookie|secret/i);
  const error = JSON.parse(res.payload).error;
  assert.equal(error.code, 'unauthorized');
  assert.deepEqual(error.fieldErrors, []);
  assert.equal(error.requestId, res.headers['x-request-id']);
});

test('有效测试会话正常解析 body 并返回 200', async () => {
  const before = parseCount;
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/secure/abc',
    headers: { 'content-type': PROBE_TYPE, cookie: 'cd_session=test-session' },
    payload: JSON.stringify({ message: 'hello' }),
  });
  assert.equal(res.statusCode, 200);
  assert.equal(parseCount, before + 1, '已登录请求应解析一次 body');
  assert.deepEqual(JSON.parse(res.payload), { ok: true, id: 'abc', echo: 'hello' });
});

test('公开 auth 路由无会话可访问，受保护路由默认受保护', async () => {
  const me = await app.inject({ method: 'GET', url: '/api/v1/auth/me' });
  assert.equal(me.statusCode, 200);
  assert.equal(JSON.parse(me.payload).data.authenticated, false);
  const secure = await app.inject({ method: 'POST', url: '/api/v1/secure/x' });
  assert.equal(secure.statusCode, 401);
});

test('/deck 同一路径的 401 时机与根路径一致', async () => {
  const before = parseCount;
  const res = await app.inject({
    method: 'POST',
    url: '/deck/api/v1/secure/x',
    headers: { 'content-type': PROBE_TYPE },
    payload: Buffer.alloc(9 * 1024 * 1024, 0x61),
  });
  assert.equal(res.statusCode, 401);
  assert.equal(parseCount, before);
  assert.equal(res.headers['set-cookie'], undefined);
});

test('路由配置：公开集合恰为 /health + auth 路由，其余默认受保护', () => {
  const entries = app.routeManifest.flatMap((route) =>
    route.methods.map((method) => ({ method, url: route.url, auth: route.auth })),
  );
  const apiEntries = entries.filter((entry) => entry.url.includes('/api/v1/'));
  const publicEntries = apiEntries.filter((entry) => entry.auth === false);
  const protectedEntries = apiEntries.filter((entry) => entry.auth !== false);
  const expectedPublic = [];
  for (const prefix of ['', '/deck']) {
    for (const action of ['setup', 'login', 'logout']) {
      expectedPublic.push(`POST ${prefix}/api/v1/auth/${action}`);
    }
    expectedPublic.push(`GET ${prefix}/api/v1/auth/me`);
  }
  assert.deepEqual(
    publicEntries.map((entry) => `${entry.method} ${entry.url}`).sort(),
    expectedPublic.sort(),
  );
  assert.deepEqual(protectedEntries.map((entry) => `${entry.method} ${entry.url}`).sort(), [
    'POST /api/v1/secure/:id',
    'POST /deck/api/v1/secure/:id',
  ]);
  assert.equal(isPublicRouteConfig({ auth: false }), true);
  for (const auth of ['false', 0, null, undefined, true]) {
    assert.equal(isPublicRouteConfig({ auth }), false, `auth=${String(auth)} 不得视为公开`);
  }
});

function sendLargeBody(port, total) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('真实端口用例超时')), 5000);
    let written = 0;
    let status = 0;
    let payload = '';
    const request = http.request(
      {
        host: '127.0.0.1',
        port,
        path: '/api/v1/secure/x',
        method: 'POST',
        headers: { 'content-type': PROBE_TYPE, 'content-length': String(total) },
      },
      (response) => {
        status = response.statusCode;
        response.setEncoding('utf8');
        response.on('data', (chunk) => {
          payload += chunk;
        });
        response.on('end', () => {
          clearTimeout(timer);
          request.destroy();
          resolve({ status, written, payload });
        });
      },
    );
    request.on('error', (error) => {
      if (status === 401) return;
      clearTimeout(timer);
      reject(error);
    });
    const pump = () => {
      if (status >= 400) return;
      while (written < total) {
        const chunk = Buffer.alloc(64 * 1024, 0x61);
        written += chunk.length;
        if (!request.write(chunk)) {
          request.once('drain', pump);
          return;
        }
      }
      request.end();
    };
    pump();
  });
}

test('真实回环端口：9 MiB 请求在收到 401 后停止，写出字节远小于总量', async () => {
  const before = parseCount;
  await app.listen({ port: 0, host: '127.0.0.1' });
  const { port } = app.server.address();
  const total = 9 * 1024 * 1024;
  try {
    const result = await sendLargeBody(port, total);
    assert.equal(result.status, 401);
    assert.notEqual(result.status, 413);
    assert.ok(result.written < total, `写出 ${result.written} 字节，应远小于 ${total}`);
    assert.ok(
      result.written < 6 * 1024 * 1024,
      `写出 ${result.written} 字节，证明未消费 9 MiB body`,
    );
    assert.doesNotMatch(result.payload, /token|session|cookie|secret/i);
    assert.equal(parseCount, before, '真实端口未登录请求不得触发解析器');
  } finally {
    await app.server.close();
  }
});
