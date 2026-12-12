import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { buildApp } from '../src/composition/fastify-app.js';
import { createStaticFixture } from './helpers/static-fixture.js';
import { createStubAuthService } from './helpers/fastify-test-app.js';
import { request } from './helpers/fastify-instance.js';

type ErrorPayload = {
  error: { code: string; fieldErrors: unknown[]; requestId: string; path?: unknown };
};
type HttpResult = {
  status: number;
  headers: Record<string, string>;
  raw: Buffer;
  text: string;
  json: () => ErrorPayload;
};
type InjectedApp = Awaited<ReturnType<typeof buildApp>> & {
  server: NonNullable<Awaited<ReturnType<typeof buildApp>>['server']> & {
    address: () => { port: number };
  };
  close: () => Promise<unknown>;
};
type BuildAppSeam = (options: object) => Promise<InjectedApp>;

/*
 * B1-AC-07：404/405 与 Allow（真实回环端口）。
 * 管理 API JSON 404/405 + 精确 Allow；HEAD 未显式注册 405 + Allow: GET；
 * OPTIONS 405 且无 CORS；/health 保持文本 405；公开面统一文本 404 防枚举。
 */
const fixture = createStaticFixture('subdeck-b1-404-');
const app = await (buildApp as BuildAppSeam)({
  staticRoot: fixture.root,
  authService: createStubAuthService(),
});
app.route({
  method: ['GET', 'POST'],
  url: '/api/v1/__multi',
  config: { auth: false },
  handler: async () => ({ data: { ok: true } }),
});
let port = 0;

before(async () => {
  await app.listen({ port: 0, host: '127.0.0.1' });
  port = app.server.address().port;
});

after(async () => {
  await app.close();
  fixture.cleanup();
});

function send(pathname: string, options: Record<string, unknown> = {}): Promise<HttpResult> {
  return request(port, { path: pathname, ...options });
}

function assertJsonError(response: HttpResult, status: number, code: string) {
  assert.equal(response.status, status);
  assert.equal(response.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(response.headers['cache-control'], 'no-store');
  const error = response.json().error;
  assert.equal(error.code, code);
  assert.deepEqual(error.fieldErrors, []);
  assert.equal(error.requestId, response.headers['x-request-id']);
  assert.equal(error.path, undefined);
}

test('管理 API 未知路径（解码一次）统一 JSON 404 not_found', async () => {
  for (const pathname of ['/api/v1/unknown', '/api/unknown', '/api', '/%61pi/v1/unknown']) {
    const response = await send(pathname);
    assertJsonError(response, 404, 'not_found');
    assert.equal(response.headers.allow, undefined, pathname);
    assert.doesNotMatch(response.text, /routes|manifest|auth\/login/, pathname);
  }
  // 旧 /deck 前缀不再识别为 API：404 纯文本，无 Allow、无 Location。
  for (const pathname of ['/deck/api/v1/unknown', '/deck/api/unknown', '/deck/api']) {
    const response = await send(pathname);
    assert.equal(response.status, 404, pathname);
    assert.equal(response.headers['content-type'], 'text/plain; charset=utf-8', pathname);
    assert.equal(response.headers.allow, undefined, pathname);
    assert.equal(response.headers.location, undefined, pathname);
    assert.equal(response.text, 'Not Found', pathname);
  }
});

test('方法不符 405 + 精确 Allow（大小写不敏感、顺序不限）', async () => {
  const cases = [
    { pathname: '/api/v1/auth/login', method: 'GET', allow: ['POST'] },
    { pathname: '/api/v1/auth/setup', method: 'PUT', allow: ['POST'] },
    { pathname: '/api/v1/auth/logout', method: 'GET', allow: ['POST'] },
    { pathname: '/api/v1/auth/me', method: 'POST', allow: ['GET'] },
    { pathname: '/api/v1/__multi', method: 'DELETE', allow: ['GET', 'POST'] },
    { pathname: '/%61pi/v1/auth/login', method: 'GET', allow: ['POST'] },
  ];
  for (const item of cases) {
    const response = await send(item.pathname, { method: item.method });
    assertJsonError(response, 405, 'method_not_allowed');
    const allow = (response.headers.allow || '')
      .split(',')
      .map((value) => value.trim().toUpperCase())
      .sort();
    assert.deepEqual(allow, [...item.allow].sort(), `${item.pathname} Allow`);
  }
});

test('HEAD 未显式注册时 405 + Allow: GET，不自动暴露 HEAD', async () => {
  const response = await send('/api/v1/auth/me', { method: 'HEAD' });
  assert.equal(response.status, 405);
  assert.equal(response.headers.allow, 'GET');
  assert.equal(response.text, '');
});

test('OPTIONS 405 且不开放 CORS', async () => {
  const response = await send('/api/v1/auth/login', { method: 'OPTIONS' });
  assertJsonError(response, 405, 'method_not_allowed');
  assert.equal(response.headers.allow, 'POST');
  for (const header of Object.keys(response.headers)) {
    assert.ok(!header.startsWith('access-control-'), `不得返回 CORS 头 ${header}`);
  }
});

test('/health 非 GET/HEAD 保持文本 405 + Allow: GET, HEAD + no-store', async () => {
  for (const method of ['POST', 'PUT', 'DELETE', 'OPTIONS']) {
    const response = await send('/health', { method });
    assert.equal(response.status, 405, method);
    assert.equal(response.headers['cache-control'], 'no-store', method);
    assert.equal(response.headers.allow, 'GET, HEAD', method);
    assert.equal(response.headers['content-type'], 'text/plain; charset=utf-8', method);
    assert.equal(response.text, 'Method Not Allowed', method);
  }
});

test('公开面未知路径文本 404、同 body 字节、不暴露路由清单', async () => {
  const first = await send('/does-not-exist');
  const second = await send('/another-unknown-path');
  const deck = await send('/deck/does-not-exist');
  for (const response of [first, second, deck]) {
    assert.equal(response.status, 404);
    assert.equal(response.headers['content-type'], 'text/plain; charset=utf-8');
    assert.equal(response.headers['cache-control'], 'no-store');
    assert.equal(response.text, 'Not Found');
  }
  assert.deepEqual(first.raw, second.raw);
  assert.deepEqual(deck.raw, first.raw);
  const healthSlash = await send('/health/');
  assert.equal(healthSlash.status, 404);
  assert.equal(healthSlash.text, 'Not Found');
});

test('静态 wildcard 不参与 405：POST 静态路径仍 404 文本', async () => {
  const response = await send('/assets/app.js', { method: 'POST' });
  assert.equal(response.status, 404);
  assert.equal(response.text, 'Not Found');
  const deckResponse = await send('/deck/assets/app.js', { method: 'POST' });
  assert.equal(deckResponse.status, 404);
  assert.equal(deckResponse.text, 'Not Found');
});
