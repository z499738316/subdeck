// B7-L3：/health 与 /deck/health 的非 GET/HEAD 必须在 query/body 预检之前返回
// 405 + Allow + no-store + text/plain；即使带非法 query、text/plain body、畸形 JSON、
// 超大 Content-Length（只发头）也不得先 400/413/415。GET/HEAD 语义不变。
import assert from 'node:assert/strict';
import test from 'node:test';
import { buildApp } from '../src/composition/fastify-app.js';
import { VERSION } from '../src/infra/config.js';
import { createStaticFixture } from './helpers/static-fixture.js';
import { createStubAuthService } from './helpers/fastify-test-app.js';
import { headersOnlyRequest, rawRequest } from './helpers/b4-raw-http.js';

const fixture = createStaticFixture('subdeck-b7-health-');
const app = await buildApp({
  staticRoot: fixture.root,
  authService: createStubAuthService(),
});
let port = 0;
test.before(async () => {
  await app.listen({ port: 0, host: '127.0.0.1' });
  port = app.server.address().port;
});
test.after(async () => {
  await app.close();
  fixture.cleanup();
});

const PATHS = ['/health', '/deck/health'];

function assert405(response, label) {
  assert.equal(response.status, 405, label);
  assert.equal(response.headers.allow, 'GET, HEAD', label);
  assert.equal(response.headers['content-type'], 'text/plain; charset=utf-8', label);
  assert.equal(response.headers['cache-control'], 'no-store', label);
  assert.equal(response.text, 'Method Not Allowed', label);
}

test('方法 × body/query 矩阵：非 GET/HEAD 一律 405，不被 400/413/415 抢先', async () => {
  const methods = ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];
  const bodies = [
    { label: '空 body', options: {} },
    {
      label: 'text/plain body',
      options: { headers: { 'content-type': 'text/plain' }, body: 'not json' },
    },
    {
      label: '畸形 JSON body',
      options: { headers: { 'content-type': 'application/json' }, body: '{"broken":' },
    },
    {
      label: '无 Content-Type body',
      options: { body: '{"x":1}' },
    },
  ];
  const queries = ['', '?x=%zz', '?__proto__=x&x=1'];
  for (const pathname of PATHS) {
    for (const method of methods) {
      for (const body of bodies) {
        for (const query of queries) {
          const label = `${method} ${pathname}${query} ${body.label}`;
          const response = await rawRequest(port, {
            method,
            path: `${pathname}${query}`,
            ...body.options,
          });
          assert405(response, label);
        }
      }
      // 超大 Content-Length 但只发头：必须在读取 body 前 405。
      const huge = await headersOnlyRequest(port, {
        method,
        path: `${pathname}?x=%zz`,
        headers: { 'content-type': 'application/json' },
        declaredLength: 8 * 1024 * 1024,
      });
      assert405(huge, `${method} ${pathname} 超大 Content-Length`);
    }
  }
});

test('TRACE/PROPFIND：未注册方法同样 405 + Allow', async () => {
  for (const pathname of PATHS) {
    for (const method of ['TRACE', 'PROPFIND']) {
      const response = await rawRequest(port, { method, path: pathname });
      assert405(response, `${method} ${pathname}`);
    }
  }
});

test('GET/HEAD 对照：200 JSON、no-store、无 Allow；HEAD body 为空', async () => {
  for (const pathname of PATHS) {
    const get = await rawRequest(port, { method: 'GET', path: pathname });
    assert.equal(get.status, 200, pathname);
    assert.equal(get.headers['cache-control'], 'no-store', pathname);
    assert.equal(get.headers.allow, undefined, pathname);
    assert.equal(get.headers['content-type'], 'application/json; charset=utf-8', pathname);
    assert.deepEqual(JSON.parse(get.text), { status: 'ok', version: VERSION });
    const head = await rawRequest(port, { method: 'HEAD', path: pathname });
    assert.equal(head.status, 200, pathname);
    assert.equal(head.text, '', pathname);
    assert.equal(head.headers['cache-control'], 'no-store', pathname);
    assert.equal(head.headers.allow, undefined, pathname);
  }
});
