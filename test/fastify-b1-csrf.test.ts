import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { buildApp } from '../src/composition/fastify-app.js';
import { createStubAuthService, VALID_SESSION } from './helpers/fastify-test-app.js';
import { request } from './helpers/fastify-instance.js';

type TestHandler = (...args: never[]) => unknown;
type RouteRegistrar = {
  (path: string, handler: TestHandler): unknown;
  (path: string, options: object, handler: TestHandler): unknown;
};
type InjectedApp = Awaited<ReturnType<typeof buildApp>> & {
  get: RouteRegistrar;
  post: RouteRegistrar;
  server: NonNullable<Awaited<ReturnType<typeof buildApp>>['server']> & {
    address: () => { port: number };
  };
  close: () => Promise<unknown>;
};
type BuildAppSeam = (options: object) => Promise<InjectedApp>;
type ManifestRoute = { url: string; config?: { csrf?: unknown } };
type AuthedOptions = { method?: string; headers?: Record<string, string>; body?: string };
type CsrfResponse = {
  status: number;
  headers: Record<string, string>;
  text: string;
  json: () => { error: { code: string; fieldErrors: unknown[]; requestId: string } };
};

/*
 * B1-AC-04：CSRF/Origin 同源校验（真实回环端口）。
 * 同源/Sec-Fetch-Site 通过；跨站/Origin null/畸形/冲突 403；GET/HEAD 不受影响；
 * 无可信代理时忽略 forwarded 头；豁免只认 config.csrf === false（B1 为空）。
 */
const app = await (buildApp as BuildAppSeam)({ authService: createStubAuthService() });
const protectedHandler = async () => ({ data: { ok: true } });
app.post('/api/v1/__csrf/protected', protectedHandler);
app.get('/api/v1/__csrf/protected', protectedHandler);
let port = 0;
let origin = '';
let csrfToken = '';
let csrfCookie = '';

before(async () => {
  await app.listen({ port: 0, host: '127.0.0.1' });
  port = app.server.address().port;
  origin = `http://127.0.0.1:${port}`;
  const me = await request(port, {
    path: '/api/v1/auth/me',
    headers: { cookie: `cd_session=${VALID_SESSION}` },
  });
  csrfToken = me.json().data.csrfToken;
  const raw = me.headers['set-cookie'];
  const text = Array.isArray(raw) ? raw.join(';') : String(raw || '');
  const match = /(?:^|,\s*)_csrf=([^;,]+)/.exec(text);
  if (match) csrfCookie = `_csrf=${match[1]}`;
});

after(async () => {
  await app.close();
});

function send(pathname: string, options: Record<string, unknown> = {}) {
  return request(port, { path: pathname, ...options });
}

function authed(options: AuthedOptions = {}) {
  const headers: Record<string, string> = { ...(options.headers || {}) };
  if (options.body !== undefined && headers['content-type'] === undefined) {
    headers['content-type'] = 'application/json';
  }
  return {
    ...options,
    headers: {
      cookie: `cd_session=${VALID_SESSION}${csrfCookie ? `; ${csrfCookie}` : ''}`,
      ...(csrfToken ? { 'x-csrf-token': csrfToken } : {}),
      ...headers,
    },
  };
}

function assertCsrfError(response: CsrfResponse) {
  assert.equal(response.status, 403);
  assert.equal(response.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(response.headers['cache-control'], 'no-store');
  const error = response.json().error;
  assert.equal(error.code, 'csrf_origin_mismatch');
  assert.deepEqual(error.fieldErrors, []);
  assert.equal(error.requestId, response.headers['x-request-id']);
  assert.equal(response.headers['set-cookie'], undefined);
  for (const header of Object.keys(response.headers)) {
    assert.ok(!header.startsWith('access-control-'), `不得返回 CORS 头 ${header}`);
  }
}

test('同源 Origin 或 Sec-Fetch-Site: same-origin 通过', async () => {
  const byOrigin = await send(
    '/api/v1/__csrf/protected',
    authed({
      method: 'POST',
      headers: { origin },
      body: '{}',
    }),
  );
  assert.equal(byOrigin.status, 200);
  const byFetchSite = await send(
    '/api/v1/__csrf/protected',
    authed({
      method: 'POST',
      headers: { 'sec-fetch-site': 'same-origin' },
      body: '{}',
    }),
  );
  assert.equal(byFetchSite.status, 200);
  const noneFetchSite = await send(
    '/api/v1/__csrf/protected',
    authed({
      method: 'POST',
      headers: { 'sec-fetch-site': 'none' },
      body: '{}',
    }),
  );
  assert.equal(noneFetchSite.status, 200);
});

test('跨站 Origin / Origin: null / 畸形 Origin 一律 403', async () => {
  const cases = [
    { origin: 'https://evil.example' },
    { origin: 'null' },
    { origin: `${origin}/path` },
    { origin: `${origin}/?x=1` },
    { origin: `http://user@127.0.0.1:${port}` },
    { origin: `${origin}, https://evil.example` },
    { origin: 'not-a-url' },
  ];
  for (const headers of cases) {
    const response = await send(
      '/api/v1/__csrf/protected',
      authed({
        method: 'POST',
        headers,
        body: '{}',
      }),
    );
    assertCsrfError(response);
  }
});

test('Sec-Fetch-Site cross-site/same-site/未知 403；与 Origin 冲突 403', async () => {
  for (const value of ['cross-site', 'same-site', 'weird', 'same-origin, cross-site']) {
    const response = await send(
      '/api/v1/__csrf/protected',
      authed({
        method: 'POST',
        headers: { 'sec-fetch-site': value },
        body: '{}',
      }),
    );
    assertCsrfError(response);
  }
  const mismatched = await send(
    '/api/v1/__csrf/protected',
    authed({
      method: 'POST',
      headers: { origin: 'https://evil.example', 'sec-fetch-site': 'same-origin' },
      body: '{}',
    }),
  );
  assertCsrfError(mismatched);
  const conflicting = await send(
    '/api/v1/__csrf/protected',
    authed({
      method: 'POST',
      headers: { origin, 'sec-fetch-site': 'none' },
      body: '{}',
    }),
  );
  assertCsrfError(conflicting);
});

test('GET/HEAD 携带任意 Origin 不因 CSRF 被拒', async () => {
  const get = await send(
    '/api/v1/__csrf/protected',
    authed({
      headers: { origin: 'https://evil.example' },
    }),
  );
  assert.equal(get.status, 200);
  const head = await send('/health', {
    method: 'HEAD',
    headers: { origin: 'https://evil.example' },
  });
  assert.equal(head.status, 200);
});

test('无 Origin/Sec-Fetch-Site 的非浏览器客户端继续（仍需认证）', async () => {
  const anonymous = await send('/api/v1/__csrf/protected', { method: 'POST', body: '{}' });
  assert.equal(anonymous.status, 401);
  const authedResponse = await send(
    '/api/v1/__csrf/protected',
    authed({
      method: 'POST',
      body: '{}',
    }),
  );
  assert.equal(authedResponse.status, 200);
});

test('auth 写路由（setup/login/logout）跨站 Origin 403', async () => {
  for (const pathname of ['/api/v1/auth/setup', '/api/v1/auth/login', '/api/v1/auth/logout']) {
    const response = await send(pathname, {
      method: 'POST',
      headers: { origin: 'https://evil.example', 'content-type': 'application/json' },
      body: '{}',
    });
    assertCsrfError(response);
  }
  // 旧 /deck 前缀不再挂载 auth 路由：跨站请求也只会得到 404，不进入 CSRF 判定。
  const deckLogout = await send('/deck/api/v1/auth/logout', {
    method: 'POST',
    headers: { origin: 'https://evil.example' },
  });
  assert.equal(deckLogout.status, 404);
  assert.equal(deckLogout.text, 'Not Found');
});

test('不可信代理的 forwarded 头不参与同源判断', async () => {
  const previous = process.env.TRUST_PROXY;
  delete process.env.TRUST_PROXY;
  try {
    const forged = await send(
      '/api/v1/__csrf/protected',
      authed({
        method: 'POST',
        headers: {
          origin: 'https://panel.example.test',
          'x-forwarded-host': 'panel.example.test',
          'x-forwarded-proto': 'https',
        },
        body: '{}',
      }),
    );
    assertCsrfError(forged);
  } finally {
    if (previous === undefined) delete process.env.TRUST_PROXY;
    else process.env.TRUST_PROXY = previous;
  }
});

test('可信代理下按 forwarded Host/Proto 同源判断', async () => {
  const previous = process.env.TRUST_PROXY;
  process.env.TRUST_PROXY = '127.0.0.1';
  try {
    const trusted = await send(
      '/api/v1/__csrf/protected',
      authed({
        method: 'POST',
        headers: {
          origin: 'https://panel.example.test',
          'x-forwarded-host': 'panel.example.test',
          'x-forwarded-proto': 'https',
        },
        body: '{}',
      }),
    );
    assert.equal(trusted.status, 200);
    const mismatch = await send(
      '/api/v1/__csrf/protected',
      authed({
        method: 'POST',
        headers: {
          origin: 'https://other.example.test',
          'x-forwarded-host': 'panel.example.test',
          'x-forwarded-proto': 'https',
        },
        body: '{}',
      }),
    );
    assertCsrfError(mismatch);
  } finally {
    if (previous === undefined) delete process.env.TRUST_PROXY;
    else process.env.TRUST_PROXY = previous;
  }
});

test('Host 畸形时拒绝', async () => {
  const badHost = await send(
    '/api/v1/__csrf/protected',
    authed({
      method: 'POST',
      headers: { origin, host: 'bad_host!' },
      body: '{}',
    }),
  );
  assertCsrfError(badHost);
  const badPort = await send(
    '/api/v1/__csrf/protected',
    authed({
      method: 'POST',
      headers: { origin, host: '127.0.0.1:99999' },
      body: '{}',
    }),
  );
  assertCsrfError(badPort);
});

test('路由清单：B1 无 csrf:false 公开写路由（逐条严格布尔）', () => {
  const exempt = (app.routeManifest as ManifestRoute[]).filter(
    (route) => route.config?.csrf === false,
  );
  assert.deepEqual(exempt, []);
  for (const route of app.routeManifest as ManifestRoute[]) {
    if (route.config?.csrf === undefined || route.config?.csrf === false) continue;
    assert.fail(`csrf 配置必须是严格布尔 false：${route.url}`);
  }
});
