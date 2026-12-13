import assert from 'node:assert/strict';
import http from 'node:http';
import test, { after, before } from 'node:test';
import { buildApp } from '../src/composition/fastify-app.js';
import { createStaticFixture } from './helpers/static-fixture.ts';
import { createStubAuthService } from './helpers/fastify-test-app.ts';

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
type RawResponse = http.IncomingMessage & { headers: Record<string, string> };
type RawResult = { status: number; headers: Record<string, string>; payload: string };

/*
 * B1-AC-06：安全响应头（HTTP 与可信代理 HTTPS）。
 * 所有响应（含错误/404/框架 400）带四个基础头；HSTS 仅可信 HTTPS；
 * HTML 才带 CSP 且不含 unsafe-eval；错误处理器不得绕过基础头。
 */
const fixture = createStaticFixture('subdeck-b1-headers-');
const app = await (buildApp as BuildAppSeam)({
  staticRoot: fixture.root,
  authService: createStubAuthService(),
});
app.get('/api/v1/__headers/protected', async () => ({ data: {} }));
app.get('/api/v1/__headers/throw', { config: { auth: false } }, async () => {
  throw new Error('boom');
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

function rawRequest(pathname: string, headers: Record<string, string> = {}): Promise<RawResult> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path: pathname, method: 'GET', headers, agent: false },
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

function assertBaseHeaders(response: RawResult) {
  assert.equal(response.headers['x-content-type-options'], 'nosniff');
  assert.equal(response.headers['referrer-policy'], 'no-referrer');
  assert.equal(response.headers['x-frame-options'], 'DENY');
  const permissions = response.headers['permissions-policy'] || '';
  assert.match(permissions, /camera=\(\)/);
  assert.match(permissions, /microphone=\(\)/);
  assert.match(permissions, /geolocation=\(\)/);
}

async function withTrustedProxy(value: string | undefined, fn: () => Promise<RawResult>) {
  const previous = process.env.TRUST_PROXY;
  if (value === undefined) delete process.env.TRUST_PROXY;
  else process.env.TRUST_PROXY = value;
  try {
    return await fn();
  } finally {
    if (previous === undefined) delete process.env.TRUST_PROXY;
    else process.env.TRUST_PROXY = previous;
  }
}

test('HTTP：JSON 200/静态 HTML/静态 JS 带基础头，不带 HSTS', async () => {
  for (const pathname of ['/health', '/', '/assets/app.js']) {
    const response = await rawRequest(pathname);
    assert.equal([200].includes(response.status), true, pathname);
    assertBaseHeaders(response);
    assert.equal(response.headers['strict-transport-security'], undefined, pathname);
  }
});

test('HTML 带 CSP（default/script/frame-ancestors，无 unsafe-eval）；JSON 不要求 CSP', async () => {
  const html = await rawRequest('/');
  const csp = html.headers['content-security-policy'] || '';
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /script-src 'self'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.doesNotMatch(csp, /unsafe-eval/);
  const htmlAgain = await rawRequest('/index.html');
  assert.match(htmlAgain.headers['content-security-policy'] || '', /default-src 'self'/);
  for (const pathname of ['/health', '/assets/app.js']) {
    const response = await rawRequest(pathname);
    assert.equal(response.headers['content-security-policy'], undefined, pathname);
  }
});

test('401/404 JSON/404 文本/500 也带基础头与 no-store', async () => {
  const unauthorized = await rawRequest('/api/v1/__headers/protected');
  assert.equal(unauthorized.status, 401);
  assertBaseHeaders(unauthorized);
  assert.equal(unauthorized.headers['cache-control'], 'no-store');
  const json404 = await rawRequest('/api/v1/__headers/nope');
  assert.equal(json404.status, 404);
  assertBaseHeaders(json404);
  const text404 = await rawRequest('/nope');
  assert.equal(text404.status, 404);
  assertBaseHeaders(text404);
  const serverError = await rawRequest('/api/v1/__headers/throw');
  assert.equal(serverError.status, 500);
  assertBaseHeaders(serverError);
  assert.equal(serverError.headers['cache-control'], 'no-store');
});

test('框架错误（非法 URL）也带基础头、no-store、requestId，且不回显 path', async () => {
  const badUrl = await rawRequest('/bad%zz');
  assert.equal(badUrl.status, 400);
  assertBaseHeaders(badUrl);
  assert.equal(badUrl.headers['cache-control'], 'no-store');
  assert.equal(typeof badUrl.headers['x-request-id'], 'string');
  assert.doesNotMatch(badUrl.payload, /bad%zz|\/bad/);
});

test('不可信代理的 X-Forwarded-Proto: https 不触发 HSTS', async () => {
  const response = await withTrustedProxy(undefined, () =>
    rawRequest('/health', {
      'x-forwarded-proto': 'https',
      'x-forwarded-host': 'panel.example.test',
    }),
  );
  assert.equal(response.headers['strict-transport-security'], undefined);
});

test('可信代理 HTTPS 才带 HSTS（max-age≥15552000，无 preload），HTTP 不带', async () => {
  const secure = await withTrustedProxy('127.0.0.1', () =>
    rawRequest('/health', {
      'x-forwarded-proto': 'https',
      'x-forwarded-host': 'panel.example.test',
    }),
  );
  const hsts = secure.headers['strict-transport-security'] || '';
  assert.match(hsts, /max-age=(\d+)/);
  const maxAgeMatch = /max-age=(\d+)/.exec(hsts);
  assert.ok(maxAgeMatch);
  const maxAge = Number(maxAgeMatch[1]);
  assert.ok(maxAge >= 15_552_000);
  assert.doesNotMatch(hsts, /preload/);
  const plain = await withTrustedProxy('127.0.0.1', () =>
    rawRequest('/health', {
      'x-forwarded-proto': 'http',
      'x-forwarded-host': 'panel.example.test',
    }),
  );
  assert.equal(plain.headers['strict-transport-security'], undefined);
});

test('可信代理 HTTPS 下错误与框架错误也带 HSTS', async () => {
  const unauthorized = await withTrustedProxy('127.0.0.1', () =>
    rawRequest('/api/v1/__headers/protected', {
      'x-forwarded-proto': 'https',
      'x-forwarded-host': 'panel.example.test',
    }),
  );
  assert.equal(unauthorized.status, 401);
  assert.match(unauthorized.headers['strict-transport-security'] || '', /max-age=/);
  const framework = await withTrustedProxy('127.0.0.1', () =>
    rawRequest('/bad%zz', {
      'x-forwarded-proto': 'https',
      'x-forwarded-host': 'panel.example.test',
    }),
  );
  assert.equal(framework.status, 400);
  assert.match(framework.headers['strict-transport-security'] || '', /max-age=/);
});
