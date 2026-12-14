import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { buildApp } from '../src/composition/fastify-app.js';
import { createStaticFixture } from './helpers/static-fixture.ts';
import { createStubAuthService } from './helpers/fastify-test-app.ts';
import { cookieHeader, readCookie, request } from './helpers/fastify-instance.ts';

type InjectOptions = {
  method: string;
  url: string;
  headers?: Record<string, string>;
  payload?: string | Buffer;
  remoteAddress?: string;
};
type InjectResult = { statusCode: number; payload: string; headers: Record<string, string> };
type AuditEvent = { action?: string; requestId?: string };
type ManifestRoute = {
  url: string;
  methods: unknown[];
  config: { auth?: unknown; csrf?: unknown };
};
type TestHandler = (...args: never[]) => unknown;
type InjectedApp = Awaited<ReturnType<typeof buildApp>> & {
  inject: (options: InjectOptions) => Promise<InjectResult>;
  get: (path: string, handler: TestHandler) => unknown;
  post: (path: string, handler: TestHandler) => unknown;
  server: NonNullable<Awaited<ReturnType<typeof buildApp>>['server']> & {
    address: () => { port: number };
  };
  close: () => Promise<unknown>;
};
type BuildAppSeam = (options: object) => Promise<InjectedApp>;
type PlainResponse = { text?: string; payload?: string };

/*
 * B1-AC-03：认证、Cookie、登录限流与公开白名单（真实回环端口 + 临时 DATA_DIR）。
 * 覆盖 setup/login/logout/me、401 防枚举、Cookie 属性、8MiB 先 401、
 * 6 次失败/60s 第 7 次 429、窗口恢复、成功重置、不同 IP 隔离、并发 pending。
 */
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-b1-auth-'));
process.env.DATA_DIR = dataDir;
const fixture = createStaticFixture('subdeck-b1-auth-static-');
const { createAuthService } = await import('../src/modules/auth/core/service.js');
const settingsValues = new Map();
const authService = createAuthService({
  settings: {
    get: (key) => settingsValues.get(key),
    set: (key, value) => {
      settingsValues.set(key, value);
    },
  },
  dataDir,
  env: {},
});
const auditEvents: AuditEvent[] = [];
const app = await (buildApp as BuildAppSeam)({
  staticRoot: fixture.root,
  authService,
  auditSink: (event: AuditEvent) => auditEvents.push(event),
});
const protectedHandler = async (request: { session?: unknown }) => ({
  data: { session: Boolean(request.session) },
});
app.get('/api/v1/__auth/protected', protectedHandler);
app.post('/api/v1/__auth/protected', protectedHandler);
let basePort = 0;
const PASSWORD = 'secret123';

before(async () => {
  await app.listen({ port: 0, host: '127.0.0.1' });
  basePort = app.server.address().port;
});

after(async () => {
  await app.close();
  if (authService.dispose) authService.dispose();
  fixture.cleanup();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function send(pathname: string, options: Record<string, unknown> = {}) {
  return request(basePort, { path: pathname, ...options });
}

function jsonBody() {
  return { 'content-type': 'application/json' };
}

function setupBody(overrides: Record<string, string> = {}) {
  return JSON.stringify({ username: 'admin', password: PASSWORD, ...overrides });
}

async function injectLogin(remoteAddress: string, password: string) {
  return app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    remoteAddress,
    headers: jsonBody(),
    payload: JSON.stringify({ username: 'admin', password }),
  });
}

function payloadOf(response: PlainResponse): string {
  const payload = response.text ?? response.payload;
  if (payload === undefined) throw new Error('响应缺少 payload');
  return payload;
}

function errorCode(response: PlainResponse) {
  return JSON.parse(payloadOf(response)).error.code;
}

test('未初始化：me 200 未认证；login 409 not_initialized', async () => {
  const me = await send('/api/v1/auth/me');
  assert.equal(me.status, 200);
  assert.equal(me.headers['cache-control'], 'no-store');
  const data = me.json().data;
  assert.equal(data.initialized, false);
  assert.equal(data.authenticated, false);
  assert.equal(data.username, null);
  assert.equal(typeof data.version, 'string');
  const login = await send('/api/v1/auth/login', {
    method: 'POST',
    headers: jsonBody(),
    body: setupBody(),
  });
  assert.equal(login.status, 409);
  assert.equal(errorCode(login), 'not_initialized');
});

test('setup 校验失败 422 validation_failed，fieldErrors 指向 body', async () => {
  const shortName = await send('/api/v1/auth/setup', {
    method: 'POST',
    headers: jsonBody(),
    body: JSON.stringify({ username: 'ab', password: PASSWORD }),
  });
  assert.equal(shortName.status, 422);
  const error = shortName.json().error;
  assert.equal(error.code, 'validation_failed');
  assert.ok(error.fieldErrors.some((entry: { path: string }) => entry.path === 'body.username'));
  const shortPassword = await send('/api/v1/auth/setup', {
    method: 'POST',
    headers: jsonBody(),
    body: JSON.stringify({ username: 'admin', password: '123' }),
  });
  assert.equal(shortPassword.status, 422);
  assert.ok(
    shortPassword
      .json()
      .error.fieldErrors.some((entry: { path: string }) => entry.path === 'body.password'),
  );
});

let sessionCookie = '';

test('setup 成功 201 + Cookie；重复 setup 409 already_initialized', async () => {
  const res = await send('/api/v1/auth/setup', {
    method: 'POST',
    headers: jsonBody(),
    body: setupBody(),
  });
  assert.equal(res.status, 201);
  const body = res.json();
  assert.deepEqual(body, { data: { user: { username: 'admin' } } });
  const cookie = readCookie(res.headers['set-cookie']);
  assert.ok(cookie, '缺少 cd_session Cookie');
  assert.match(cookie.raw, /HttpOnly/);
  assert.match(cookie.raw, /SameSite=Lax/);
  assert.match(cookie.raw, /Path=\//);
  const maxAge = /Max-Age=(\d+)/.exec(cookie.raw);
  assert.ok(maxAge);
  assert.ok(Number(maxAge[1]) > 0);
  assert.doesNotMatch(cookie.raw, /Domain=/);
  assert.doesNotMatch(cookie.raw, /Secure/);
  assert.ok(!res.text.includes(cookie.value), '会话 token 不得出现在 JSON');
  sessionCookie = cookie.value;
  // B3a 裁决：审计动作统一 auth.* 前缀，不再出现裸 setup。
  assert.ok(auditEvents.some((event) => event.action === 'auth.setup' && event.requestId));
  const repeat = await send('/api/v1/auth/setup', {
    method: 'POST',
    headers: jsonBody(),
    body: setupBody({ password: 'another123' }),
  });
  assert.equal(repeat.status, 409);
  assert.equal(errorCode(repeat), 'already_initialized');
});

test('me：未登录 authenticated false；带 Cookie authenticated true 且带版本', async () => {
  const anonymous = await send('/api/v1/auth/me');
  assert.equal(anonymous.json().data.authenticated, false);
  assert.equal(anonymous.json().data.username, null);
  const authed = await send('/api/v1/auth/me', {
    headers: { cookie: cookieHeader(sessionCookie) },
  });
  assert.equal(authed.status, 200);
  assert.equal(authed.json().data.authenticated, true);
  assert.equal(authed.json().data.username, 'admin');
  assert.equal(typeof authed.json().data.version, 'string');
  // 4.1 起 auth 路由只挂根路径：旧 /deck 副本 404 纯文本，不返回会话数据。
  const deck = await send('/deck/api/v1/auth/me', {
    headers: { cookie: cookieHeader(sessionCookie) },
  });
  assert.equal(deck.status, 404);
  assert.equal(deck.text, 'Not Found');
  assert.equal(deck.headers['content-type'], 'text/plain; charset=utf-8');
});

test('logout 204 + 清 Cookie 且幂等', async () => {
  const first = await send('/api/v1/auth/logout', {
    method: 'POST',
    headers: { cookie: cookieHeader(sessionCookie) },
  });
  assert.equal(first.status, 204);
  assert.equal(first.text, '');
  const cleared = readCookie(first.headers['set-cookie']);
  assert.ok(cleared);
  assert.match(cleared.raw, /Max-Age=0/);
  const me = await send('/api/v1/auth/me', { headers: { cookie: cookieHeader(sessionCookie) } });
  assert.equal(me.json().data.authenticated, false);
  const second = await send('/api/v1/auth/logout', { method: 'POST' });
  assert.equal(second.status, 204);
});

test('登录失败：错误密码与不存在账号同一 401 body/code', async () => {
  const wrongPassword = await send('/api/v1/auth/login', {
    method: 'POST',
    headers: jsonBody(),
    body: JSON.stringify({ username: 'admin', password: 'wrong-password' }),
  });
  const unknownUser = await send('/api/v1/auth/login', {
    method: 'POST',
    headers: jsonBody(),
    body: JSON.stringify({ username: 'nobody', password: 'wrong-password' }),
  });
  assert.equal(wrongPassword.status, 401);
  assert.equal(unknownUser.status, 401);
  assert.equal(errorCode(wrongPassword), 'invalid_credentials');
  const strip = (response: PlainResponse) => {
    const error = JSON.parse(payloadOf(response)).error;
    return { code: error.code, message: error.message, fieldErrors: error.fieldErrors };
  };
  assert.deepEqual(strip(unknownUser), strip(wrongPassword));
  assert.equal(wrongPassword.headers['set-cookie'], undefined);
});

test('登录成功 200 + Cookie；受保护路由无 Cookie 401、有 Cookie 200', async () => {
  const login = await send('/api/v1/auth/login', {
    method: 'POST',
    headers: jsonBody(),
    body: setupBody(),
  });
  assert.equal(login.status, 200);
  assert.deepEqual(login.json(), { data: { user: { username: 'admin' } } });
  const cookie = readCookie(login.headers['set-cookie']);
  assert.ok(cookie);
  const anonymous = await send('/api/v1/__auth/protected');
  assert.equal(anonymous.status, 401);
  assert.equal(anonymous.headers['set-cookie'], undefined);
  const authed = await send('/api/v1/__auth/protected', {
    headers: { cookie: cookieHeader(cookie.value) },
  });
  assert.equal(authed.status, 200);
  assert.deepEqual(authed.json(), { data: { session: true } });
});

test('未认证大 body 先 401，不是 413/422', async () => {
  const total = 8 * 1024 * 1024 + 1;
  const res = (await new Promise((resolve, reject) => {
    const outgoing = http.request(
      {
        host: '127.0.0.1',
        port: basePort,
        method: 'POST',
        path: '/api/v1/__auth/protected',
        headers: { 'content-type': 'application/json', 'content-length': String(total) },
        agent: false,
      },
      (response) => {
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
          resolve({ status: response.statusCode, payload });
        });
      },
    );
    outgoing.on('error', reject);
    outgoing.end();
  })) as { status: number; payload: string };
  assert.equal(res.status, 401);
  assert.equal(JSON.parse(res.payload).error.code, 'unauthorized');
});

test('可信代理 HTTPS 时 Cookie 带 Secure，不可信时不带', async () => {
  const previous = process.env.TRUST_PROXY;
  try {
    delete process.env.TRUST_PROXY;
    const plain = await send('/api/v1/auth/login', {
      method: 'POST',
      headers: { ...jsonBody(), 'x-forwarded-proto': 'https' },
      body: setupBody(),
    });
    const plainCookie = readCookie(plain.headers['set-cookie']);
    assert.ok(plainCookie);
    assert.doesNotMatch(plainCookie.raw, /Secure/);
    process.env.TRUST_PROXY = '127.0.0.1';
    const secure = await send('/api/v1/auth/login', {
      method: 'POST',
      headers: { ...jsonBody(), 'x-forwarded-proto': 'https' },
      body: setupBody(),
    });
    const secureCookie = readCookie(secure.headers['set-cookie']);
    assert.ok(secureCookie);
    assert.match(secureCookie.raw, /Secure/);
  } finally {
    if (previous === undefined) delete process.env.TRUST_PROXY;
    else process.env.TRUST_PROXY = previous;
  }
});

test('配置了合法 COOKIE_DOMAIN 时 Cookie 带 Domain', async () => {
  const stubApp = await (buildApp as BuildAppSeam)({
    authService: createStubAuthService({ verifyAdminCredentials: async () => true }),
    cookieDomain: '.example.test',
  });
  try {
    const res = await stubApp.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: jsonBody(),
      payload: setupBody(),
    });
    assert.equal(res.statusCode, 200);
    const domainCookie = readCookie(res.headers['set-cookie']);
    assert.ok(domainCookie);
    assert.match(domainCookie.raw, /Domain=\.example\.test/);
  } finally {
    await stubApp.close();
  }
});

test('登录限流：6 次失败后第 7 次 429 + Retry-After 整数，窗口后恢复', async (t) => {
  const ip = '198.51.100.10';
  for (let index = 0; index < 6; index += 1) {
    const res = await injectLogin(ip, 'wrong-password');
    assert.equal(res.statusCode, 401, `第 ${index + 1} 次失败应为 401`);
  }
  const limited = await injectLogin(ip, 'wrong-password');
  assert.equal(limited.statusCode, 429);
  assert.match(limited.headers['retry-after'], /^\d+$/);
  assert.equal(limited.headers['retry-after'], '60');
  assert.equal(limited.headers['set-cookie'], undefined);
  assert.equal(errorCode(limited), 'rate_limited');
  const start = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now: start });
  try {
    t.mock.timers.tick(61_000);
    const recovered = await injectLogin(ip, PASSWORD);
    assert.equal(recovered.statusCode, 200);
  } finally {
    t.mock.timers.reset();
  }
});

test('登录成功重置失败计数', async () => {
  const ip = '198.51.100.11';
  for (let index = 0; index < 3; index += 1) {
    assert.equal((await injectLogin(ip, 'wrong-password')).statusCode, 401);
  }
  assert.equal((await injectLogin(ip, PASSWORD)).statusCode, 200);
  for (let index = 0; index < 6; index += 1) {
    assert.equal((await injectLogin(ip, 'wrong-password')).statusCode, 401);
  }
  assert.equal((await injectLogin(ip, 'wrong-password')).statusCode, 429);
});

test('不同 IP 的登录失败互不影响', async () => {
  const locked = '198.51.100.12';
  for (let index = 0; index < 6; index += 1) await injectLogin(locked, 'wrong-password');
  assert.equal((await injectLogin(locked, 'wrong-password')).statusCode, 429);
  const other = await injectLogin('198.51.100.13', 'wrong-password');
  assert.equal(other.statusCode, 401);
});

test('并发 pending 占位：7 个并发失败恰好 6 个 401、1 个 429', async () => {
  const ip = '198.51.100.14';
  const responses = await Promise.all(
    Array.from({ length: 7 }, () => injectLogin(ip, 'wrong-password')),
  );
  const statuses = responses.map((res) => res.statusCode).sort();
  assert.deepEqual(statuses, [401, 401, 401, 401, 401, 401, 429]);
});

test('登录限流先于 body 解析：锁定后带 8MiB Content-Length 直接 429', async () => {
  // 先前成功登录清空 127.0.0.1 的失败计数，再制造 6 次失败锁定。
  assert.equal(
    (await send('/api/v1/auth/login', { method: 'POST', headers: jsonBody(), body: setupBody() }))
      .status,
    200,
  );
  for (let index = 0; index < 6; index += 1) {
    const wrong = await send('/api/v1/auth/login', {
      method: 'POST',
      headers: jsonBody(),
      body: JSON.stringify({ username: 'admin', password: 'wrong-password' }),
    });
    assert.equal(wrong.status, 401, `第 ${index + 1} 次失败应为 401`);
  }
  const total = 8 * 1024 * 1024 + 1;
  const limited = (await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('超时：限流未在 body 解析前生效')), 5000);
    const outgoing = http.request(
      {
        host: '127.0.0.1',
        port: basePort,
        method: 'POST',
        path: '/api/v1/auth/login',
        headers: { 'content-type': 'application/json', 'content-length': String(total) },
        agent: false,
      },
      (response: http.IncomingMessage) => {
        let payload = '';
        response.setEncoding('utf8');
        response.on('data', (chunk) => {
          payload += chunk;
        });
        response.on('end', () => {
          clearTimeout(timer);
          if (response.statusCode === undefined) {
            reject(new Error('回环 HTTP 响应缺少 statusCode'));
            return;
          }
          resolve({
            status: response.statusCode,
            headers: response.headers as Record<string, string>,
            payload,
          });
        });
      },
    );
    outgoing.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    // 不发送 body：只有限流在解析前生效才会立即得到 429。
    outgoing.end();
  })) as { status: number; headers: Record<string, string>; payload: string };
  assert.equal(limited.status, 429);
  assert.equal(JSON.parse(limited.payload).error.code, 'rate_limited');
  assert.match(limited.headers['retry-after'], /^\d+$/);
  assert.equal(limited.headers['set-cookie'], undefined);
});

test('body 解析失败不消耗登录尝试次数，占位会释放且锁定后先于解析拒绝', async () => {
  const ip = '198.51.100.22';
  for (let index = 0; index < 5; index += 1) {
    assert.equal((await injectLogin(ip, 'wrong-password')).statusCode, 401);
  }
  const badJson = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    remoteAddress: ip,
    headers: jsonBody(),
    payload: '{',
  });
  assert.equal(badJson.statusCode, 400);
  assert.equal(JSON.parse(badJson.payload).error.code, 'invalid_json');
  // 坏 body 不计数：第 6 次失败仍 401，第 7 次才 429。
  assert.equal((await injectLogin(ip, 'wrong-password')).statusCode, 401);
  assert.equal((await injectLogin(ip, 'wrong-password')).statusCode, 429);
  // 已锁定时坏 body 也先 429（证明 onRequest 占位早于 body 解析）。
  const lockedBadJson = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    remoteAddress: ip,
    headers: jsonBody(),
    payload: '{',
  });
  assert.equal(lockedBadJson.statusCode, 429);
  assert.equal(JSON.parse(lockedBadJson.payload).error.code, 'rate_limited');
});

test('登录占位在客户端中途断开时释放（onRequestAbort）', async () => {
  const calls = { begin: 0, abandon: 0, finish: 0 };
  const stubApp = await (buildApp as BuildAppSeam)({
    staticRoot: fixture.root,
    authService: createStubAuthService({
      isInitialized: () => true,
      beginLoginAttempt: () => {
        calls.begin += 1;
        return true;
      },
      abandonLoginAttempt: () => {
        calls.abandon += 1;
      },
      finishLoginAttempt: () => {
        calls.finish += 1;
      },
      verifyAdminCredentials: async () => false,
    }),
  });
  await stubApp.listen({ port: 0, host: '127.0.0.1' });
  const stubPort = stubApp.server.address().port;
  try {
    const outgoing = http.request({
      host: '127.0.0.1',
      port: stubPort,
      method: 'POST',
      path: '/api/v1/auth/login',
      headers: { 'content-type': 'application/json', 'content-length': '1000' },
      agent: false,
    });
    outgoing.on('error', () => {});
    outgoing.write('{"username"');
    await new Promise((resolve) => setTimeout(resolve, 100));
    outgoing.destroy();
    for (let index = 0; index < 40 && calls.abandon === 0; index += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(calls.begin, 1);
    assert.equal(calls.abandon, 1);
    assert.equal(calls.finish, 0);
  } finally {
    await stubApp.close();
  }
});

test('公开白名单：仅 /health + 根路径 auth 路由，无 csrf:false', () => {
  const entries = (app.routeManifest as ManifestRoute[]).flatMap((route) =>
    route.methods.map((method) => ({ method, url: route.url, config: route.config })),
  );
  const apiEntries = entries.filter((entry) => entry.url.includes('/api/v1/'));
  assert.deepEqual(
    apiEntries
      .filter((entry) => entry.config?.auth === false)
      .map((entry) => entry.url)
      .sort(),
    [
      '/api/v1/auth/login',
      '/api/v1/auth/login/2fa',
      '/api/v1/auth/logout',
      '/api/v1/auth/me',
      '/api/v1/auth/setup',
    ],
  );
  assert.equal(
    entries.some((entry) => entry.url.startsWith('/deck')),
    false,
    '旧 /deck 不得注册',
  );
  assert.equal(entries.filter((entry) => entry.config?.csrf === false).length, 0);
});
