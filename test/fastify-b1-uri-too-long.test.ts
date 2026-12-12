import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import test, { after, before } from 'node:test';
import Fastify from 'fastify';
import { buildApp, MAX_PARAM_LENGTH } from '../src/composition/fastify-app.js';
import { createFrameworkErrors } from '../src/http/fastify/errors.js';
import { createStaticFixture } from './helpers/static-fixture.js';
import { createStubAuthService } from './helpers/fastify-test-app.js';
import { request } from './helpers/fastify-instance.js';

type FrameworkErrors = (error: Error, request: unknown, reply: unknown) => void;
type TestHandler = (...args: never[]) => unknown;
type RouteRegistrar = {
  (path: string, handler: TestHandler): unknown;
  (path: string, options: object, handler: TestHandler): unknown;
};
type InjectedApp = Awaited<ReturnType<typeof buildApp>> & {
  get: RouteRegistrar;
  server: NonNullable<Awaited<ReturnType<typeof buildApp>>['server']> & {
    address: () => { port: number };
  };
  close: () => Promise<unknown>;
};
type BuildAppSeam = (options: object) => Promise<InjectedApp>;
type HttpResult = {
  status: number;
  headers: Record<string, string>;
  text: string;
  json: () => { error: { code: string; fieldErrors: unknown[]; requestId: string } };
};

/*
 * B1-AC-07 返工 D1：超长路径参数必须返回 414 uri_too_long（不是 405 Allow: GET）。
 * 静态 `/*` wildcard 会先兜住超长路径，使 find-my-way 的 onMaxParamLength 不可达；
 * 这里验证 notFound 出口按同一语义补发 414，并单独验证框架 onMaxParamLength 分支。
 */
const fixture = createStaticFixture('subdeck-b1-uri-');
const app = await (buildApp as BuildAppSeam)({
  staticRoot: fixture.root,
  authService: createStubAuthService(),
});
const paramHandler = async (request: { params: unknown }) => ({ data: request.params });
app.get('/api/v1/__uri/param/:id', { config: { auth: false } }, paramHandler);
let port = 0;

before(async () => {
  await app.listen({ port: 0, host: '127.0.0.1' });
  port = app.server.address().port;
});

after(async () => {
  await app.close();
  fixture.cleanup();
});

const LONG_PARAM = 'a'.repeat(MAX_PARAM_LENGTH + 1);

function assertUnifiedError(response: HttpResult, status: number, code: string) {
  assert.equal(response.status, status);
  assert.equal(response.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.equal(response.headers['x-content-type-options'], 'nosniff');
  assert.equal(response.headers['x-frame-options'], 'DENY');
  assert.equal(response.headers['referrer-policy'], 'no-referrer');
  assert.ok(response.headers['permissions-policy']);
  const error = response.json().error;
  assert.equal(error.code, code);
  assert.deepEqual(error.fieldErrors, []);
  assert.equal(error.requestId, response.headers['x-request-id']);
  return error;
}

test('超长路径参数（> maxParamLength）返回 414 uri_too_long，旧 /deck 前缀 404', async () => {
  const pathname = `/api/v1/__uri/param/${LONG_PARAM}`;
  for (const method of ['GET', 'POST']) {
    const response = await request(port, { method, path: pathname });
    assertUnifiedError(response, 414, 'uri_too_long');
    assert.equal(response.headers.allow, undefined, `${method} 不得返回 Allow`);
    assert.equal(response.text.includes(LONG_PARAM), false, '不得回显超长路径');
  }
  // 旧 /deck 前缀不再属于 API/静态挂载：404 纯文本，不回 414/405。
  for (const method of ['GET', 'POST']) {
    const legacy = await request(port, {
      method,
      path: `/deck/api/v1/__uri/param/${LONG_PARAM}`,
    });
    assert.equal(legacy.status, 404, method);
    assert.equal(legacy.headers.location, undefined, method);
    assert.equal(legacy.text, 'Not Found', method);
  }
});

test('正常长度参数仍命中路由；未注册的超长 API 路径为 414', async () => {
  const ok = await request(port, { path: '/api/v1/__uri/param/ok' });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.json(), { data: { id: 'ok' } });
  const deckOk = await request(port, { path: '/deck/api/v1/__uri/param/deck-ok' });
  assert.equal(deckOk.status, 404);
  assert.equal(deckOk.text, 'Not Found');
  const unknown = await request(port, { path: `/api/v1/__uri/unknown/${LONG_PARAM}` });
  // 静态 wildcard 统一边界：未注册的超长 API 路径同样按 414 处理。
  assertUnifiedError(unknown, 414, 'uri_too_long');
  assert.equal(unknown.headers.allow, undefined);
});

test('非法 URL（框架 400）与超长参数同出口、不回显 path', async () => {
  const response = await request(port, { path: '/bad%zz' });
  assertUnifiedError(response, 400, 'invalid_query');
  assert.equal(response.text.includes('bad%zz'), false);
});

test('框架 onMaxParamLength 分支（无静态 wildcard）→ 414 统一出口', async () => {
  const bare = Fastify({
    logger: false,
    exposeHeadRoutes: false,
    frameworkErrors: createFrameworkErrors({}) as FrameworkErrors,
    routerOptions: { maxParamLength: 16 },
  });
  bare.get('/api/v1/__fw/param/:id', async (request) => ({ data: request.params }));
  await bare.listen({ port: 0, host: '127.0.0.1' });
  const barePort = (bare.server.address() as AddressInfo).port;
  try {
    const response = await request(barePort, {
      path: `/api/v1/__fw/param/${'b'.repeat(17)}`,
    });
    assertUnifiedError(response, 414, 'uri_too_long');
    assert.equal(response.text.includes('bbbbbbbbbbbbbbbbb'), false);
  } finally {
    await bare.close();
  }
});
