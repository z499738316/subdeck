// B7-L3：/health 的非 GET/HEAD 必须在 query/body 预检之前返回
// 405 + Allow + no-store + text/plain；即使带非法 query、text/plain body、畸形 JSON、
// 超大 Content-Length（只发头）也不得先 400/413/415。GET/HEAD 语义不变。
// 4.1 起只有根路径 /health；旧 /deck/health 一律 404（没有 405/200）。
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { buildApp } from '../src/composition/fastify-app.js';
import type { RuntimeServiceOptions } from '../src/composition/runtime-services.js';
import { VERSION } from '../src/infra/config.js';
import { createStaticFixture } from './helpers/static-fixture.ts';
import { createStubAuthService } from './helpers/fastify-test-app.ts';
import { headersOnlyRequest, rawRequest } from './helpers/b4-raw-http.ts';

type AuthServicePort = NonNullable<RuntimeServiceOptions['authService']>;
type StubAuthService = { [K in keyof AuthServicePort]?: unknown };
type BuildAppOptions = Parameters<typeof buildApp>[0];
type RawRequestOptions = {
  method?: string;
  path?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
};
type RawResponse = {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  text: string;
};
type HealthApp = Awaited<ReturnType<typeof buildApp>> & {
  server: NonNullable<Awaited<ReturnType<typeof buildApp>>['server']> & {
    address: () => AddressInfo | string | null;
  };
};

const fixture = createStaticFixture('subdeck-b7-health-');
const app = (await buildApp({
  staticRoot: fixture.root,
  authService: createStubAuthService() as StubAuthService,
} as BuildAppOptions)) as HealthApp;
let port = 0;
test.before(async () => {
  await app.listen({ port: 0, host: '127.0.0.1' });
  port = (app.server.address() as AddressInfo).port;
});
test.after(async () => {
  await app.close?.();
  fixture.cleanup();
});

const HEALTH_PATH = '/health';

function assert405(response: RawResponse, label: string) {
  assert.equal(response.status, 405, label);
  assert.equal(response.headers.allow, 'GET, HEAD', label);
  assert.equal(response.headers['content-type'], 'text/plain; charset=utf-8', label);
  assert.equal(response.headers['cache-control'], 'no-store', label);
  assert.equal(response.text, 'Method Not Allowed', label);
}

function assertLegacy404(response: RawResponse, label: string) {
  assert.equal(response.status, 404, label);
  assert.equal(response.headers['content-type'], 'text/plain; charset=utf-8', label);
  assert.equal(response.headers['cache-control'], 'no-store', label);
  assert.equal(response.headers.allow, undefined, label);
  assert.equal(response.headers.location, undefined, label);
  if (String(label).toUpperCase() !== 'HEAD') {
    assert.equal(response.text, 'Not Found', label);
  } else {
    assert.equal(response.text, '', label);
  }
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
  for (const method of methods) {
    for (const body of bodies) {
      for (const query of queries) {
        const label = `${method} ${HEALTH_PATH}${query} ${body.label}`;
        const response = await rawRequest(port, {
          method,
          path: `${HEALTH_PATH}${query}`,
          ...body.options,
        });
        assert405(response, label);
      }
    }
    // 超大 Content-Length 但只发头：必须在读取 body 前 405。
    const huge = await headersOnlyRequest(port, {
      method,
      path: `${HEALTH_PATH}?x=%zz`,
      headers: { 'content-type': 'application/json' },
      declaredLength: 8 * 1024 * 1024,
    });
    assert405(huge, `${method} ${HEALTH_PATH} 超大 Content-Length`);
  }
});

test('TRACE/PROPFIND：未注册方法同样 405 + Allow', async () => {
  for (const method of ['TRACE', 'PROPFIND']) {
    const response = await rawRequest(port, { method, path: HEALTH_PATH });
    assert405(response, `${method} ${HEALTH_PATH}`);
  }
});

test('GET/HEAD 对照：200 JSON、no-store、无 Allow；HEAD body 为空', async () => {
  const get = await rawRequest(port, { method: 'GET', path: HEALTH_PATH });
  assert.equal(get.status, 200);
  assert.equal(get.headers['cache-control'], 'no-store');
  assert.equal(get.headers.allow, undefined);
  assert.equal(get.headers['content-type'], 'application/json; charset=utf-8');
  assert.deepEqual(JSON.parse(get.text), { status: 'ok', version: VERSION });
  const head = await rawRequest(port, { method: 'HEAD', path: HEALTH_PATH });
  assert.equal(head.status, 200);
  assert.equal(head.text, '');
  assert.equal(head.headers['cache-control'], 'no-store');
  assert.equal(head.headers.allow, undefined);
});

test('旧 /deck/health 一律 404：不返回 200/405、无 Allow', async () => {
  for (const method of ['GET', 'HEAD', 'POST', 'OPTIONS']) {
    const response = await rawRequest(port, {
      method,
      path: '/deck/health',
      body: method === 'GET' || method === 'HEAD' ? undefined : 'ignored',
    } as RawRequestOptions);
    assertLegacy404(response, method);
  }
});
