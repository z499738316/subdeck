/*
 * B3a-AC-01：auth 四端点（setup/login/logout/me）契约、Cookie、限流、CSRF、
 * 审计与 3.0 会话不落库。使用临时 3.0 库；根路径唯一，旧 /deck 一律 404。
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import type { FastifyInstance } from 'fastify';
import { closeB3a, createB3aApp, setupAdmin } from './helpers/b3a-app.ts';
import { setTimeout as delay } from 'node:timers/promises';
import { createAuthService } from '../src/modules/auth/core/service.js';
import { SESSION_TTL } from '../src/modules/auth/core/sessions.js';

const JSON_HEADERS = { 'content-type': 'application/json' };

type InjectedResponse = {
  statusCode: number;
  payload: string;
  headers: Record<string, string | string[] | undefined>;
};
type InjectedApp = Awaited<ReturnType<typeof createB3aApp>>['app'] & {
  inject: (options: {
    method: string;
    url: string;
    headers?: Record<string, string>;
    payload?: string | Buffer;
    remoteAddress?: string;
  }) => Promise<InjectedResponse>;
  get: FastifyInstance['get'];
  post: FastifyInstance['post'];
  put: FastifyInstance['put'];
  delete: FastifyInstance['delete'];
  server: { address: () => { port: number } };
  close: () => Promise<unknown>;
};
type B3aContext = Omit<Awaited<ReturnType<typeof createB3aApp>>, 'app'> & { app: InjectedApp };
type JsonBody = {
  data: {
    user: { username: string };
    initialized: boolean;
    authenticated: boolean;
    username: string | null;
    version: string;
    icpNumber: string;
    policeNumber: string;
  };
  error: {
    requestId?: string;
    code: string;
    fieldErrors: Array<{ path: string }>;
  };
};
type RawResponse = {
  status: number | undefined;
  headers: http.IncomingHttpHeaders;
  text: string;
};
type SettingsValues = {
  has: (key: string) => boolean;
  get: (key: string) => string;
  set: (key: string, value: string) => unknown;
};
type TestSettingsStore = {
  get: (key: string) => string;
  set: (key: string, value: string) => void;
};

function jsonOf(response: { payload: string }): JsonBody {
  return JSON.parse(response.payload);
}

function withoutRequestId(body: JsonBody): JsonBody {
  const copy = structuredClone(body);
  delete copy.error.requestId;
  return copy;
}

async function rawRequest(
  port: number,
  method: string,
  url: string,
  { headers = {}, body }: { headers?: Record<string, string>; body?: string } = {},
): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: url, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () =>
        resolve({
          status: res.statusCode,
          headers: res.headers,
          text: Buffer.concat(chunks).toString('utf8'),
        }),
      );
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

test('匿名 me 四字段 + 备案号；未初始化 login 409', async (t) => {
  const context = (await createB3aApp()) as B3aContext;
  t.after(() => closeB3a(context));
  const { app } = context;
  const me = await app.inject({ method: 'GET', url: '/api/v1/auth/me' });
  assert.equal(me.statusCode, 200);
  assert.equal(me.headers['cache-control'], 'no-store');
  const data = jsonOf(me).data;
  assert.equal(data.initialized, false);
  assert.equal(data.authenticated, false);
  assert.equal(data.username, null);
  assert.equal(typeof data.version, 'string');
  assert.equal(data.icpNumber, '');
  assert.equal(data.policeNumber, '');
  const meCookie = String(me.headers['set-cookie'] || '');
  if (meCookie) assert.match(meCookie, /^_csrf=/);

  const login = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    headers: JSON_HEADERS,
    payload: JSON.stringify({ username: 'admin', password: 'whatever' }),
  });
  assert.equal(login.statusCode, 409);
  assert.equal(jsonOf(login).error.code, 'not_initialized');
});

test('setup 校验、201 Cookie、重复 409 与审计', async (t) => {
  const context = (await createB3aApp()) as B3aContext;
  t.after(() => closeB3a(context));
  const { app, db } = context;
  const shortName = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/setup',
    headers: JSON_HEADERS,
    payload: JSON.stringify({ username: 'ab', password: 'admin-pass-123' }),
  });
  assert.equal(shortName.statusCode, 422);
  assert.ok(jsonOf(shortName).error.fieldErrors.some((e) => e.path === 'body.username'));

  const created = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/setup',
    headers: JSON_HEADERS,
    payload: JSON.stringify({ username: 'admin', password: 'admin-pass-123' }),
  });
  assert.equal(created.statusCode, 201);
  assert.deepEqual(jsonOf(created), { data: { user: { username: 'admin' } } });
  const cookie = String(created.headers['set-cookie']);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Lax/);
  assert.match(cookie, /Path=\//);
  assert.match(cookie, /Max-Age=604800/);
  assert.equal(/Secure/.test(cookie), false);
  assert.equal(/Domain=/.test(cookie), false);

  const repeat = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/setup',
    headers: JSON_HEADERS,
    payload: JSON.stringify({ username: 'admin', password: 'admin-pass-123' }),
  });
  assert.equal(repeat.statusCode, 409);
  assert.equal(jsonOf(repeat).error.code, 'already_initialized');

  const rows = db
    .prepare("SELECT action, request_id, detail FROM audit_logs WHERE action = 'auth.setup'")
    .all();
  assert.equal(rows.length, 1);
  assert.ok(rows[0].request_id);
  assert.ok(!String(rows[0].detail).includes('admin-pass-123'));
  // 会话持久化：setup 成功后写一条 auth_sessions（只存 token 哈希）。
  const sessionRow = db.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get();
  assert.ok(sessionRow);
  assert.equal(sessionRow.n, 1);
});

test('setup 跨站 Origin 403 csrf_origin_mismatch', async (t) => {
  const context = (await createB3aApp()) as B3aContext;
  t.after(() => closeB3a(context));
  const { app } = context;
  await setupAdmin(app);
  const csrf = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/setup',
    headers: { ...JSON_HEADERS, origin: 'https://evil.example.test' },
    payload: JSON.stringify({ username: 'admin', password: 'admin-pass-123' }),
  });
  assert.equal(csrf.statusCode, 403);
  assert.equal(jsonOf(csrf).error.code, 'csrf_origin_mismatch');
});

test('并发 setup 恰一个 201，其余 409', async (t) => {
  const context = (await createB3aApp()) as B3aContext;
  t.after(() => closeB3a(context));
  const { app } = context;
  const attempts = await Promise.all(
    Array.from({ length: 10 }, () =>
      app.inject({
        method: 'POST',
        url: '/api/v1/auth/setup',
        headers: JSON_HEADERS,
        payload: JSON.stringify({ username: 'admin', password: 'admin-pass-123' }),
      }),
    ),
  );
  const codes = attempts.map((item) => item.statusCode);
  assert.equal(codes.filter((code) => code === 201).length, 1);
  assert.equal(codes.filter((code) => code === 409).length, 9);
});

test('login 401 同体、logout 204 幂等、旧 /deck 404', async (t) => {
  const context = (await createB3aApp()) as B3aContext;
  t.after(() => closeB3a(context));
  const { app } = context;
  await setupAdmin(app);
  const wrong = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    headers: JSON_HEADERS,
    payload: JSON.stringify({ username: 'admin', password: 'wrong-pass' }),
  });
  const missing = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    headers: JSON_HEADERS,
    payload: JSON.stringify({ username: 'nobody', password: 'wrong-pass' }),
  });
  assert.equal(wrong.statusCode, 401);
  assert.equal(missing.statusCode, 401);
  assert.deepEqual(withoutRequestId(jsonOf(wrong)), withoutRequestId(jsonOf(missing)));
  assert.equal(wrong.headers['set-cookie'], undefined);

  const ok = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    headers: JSON_HEADERS,
    payload: JSON.stringify({ username: 'admin', password: 'admin-pass-123' }),
  });
  assert.deepEqual(jsonOf(ok), { data: { user: { username: 'admin' } } });
  const cookie = String(ok.headers['set-cookie']).split(';')[0];
  const me = await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie } });
  const deckMe = await app.inject({
    method: 'GET',
    url: '/deck/api/v1/auth/me',
    headers: { cookie },
  });
  assert.equal(deckMe.statusCode, 404);
  assert.equal(deckMe.payload, 'Not Found');
  assert.equal(jsonOf(me).data.authenticated, true);

  const logout = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/logout',
    headers: { cookie },
  });
  assert.equal(logout.statusCode, 204);
  assert.equal(logout.payload, '');
  assert.match(String(logout.headers['set-cookie']), /Max-Age=0/);
  const again = await app.inject({ method: 'POST', url: '/api/v1/auth/logout' });
  assert.equal(again.statusCode, 204);
});

test('login 6 次失败后第 7 次 429 + Retry-After，不带 Cookie', async (t) => {
  const context = (await createB3aApp()) as B3aContext;
  t.after(() => closeB3a(context));
  const { app } = context;
  await setupAdmin(app);
  for (let index = 0; index < 6; index += 1) {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: JSON_HEADERS,
      payload: JSON.stringify({ username: 'admin', password: 'wrong-pass' }),
    });
    assert.equal(res.statusCode, 401);
  }
  const limited = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    headers: JSON_HEADERS,
    payload: JSON.stringify({ username: 'admin', password: 'admin-pass-123' }),
  });
  assert.equal(limited.statusCode, 429);
  assert.equal(jsonOf(limited).error.code, 'rate_limited');
  assert.equal(limited.headers['retry-after'], '60');
  assert.equal(limited.headers['set-cookie'], undefined);
});

test('真实回环端口：setup Cookie 与 login 429 头一致', async (t) => {
  const context = (await createB3aApp()) as B3aContext;
  t.after(() => closeB3a(context));
  const { app } = context;
  await app.listen({ port: 0, host: '127.0.0.1' });
  const port = app.server.address().port;
  const setup = await rawRequest(port, 'POST', '/api/v1/auth/setup', {
    headers: JSON_HEADERS,
    body: JSON.stringify({ username: 'admin', password: 'admin-pass-123' }),
  });
  assert.equal(setup.status, 201);
  assert.match(String(setup.headers['set-cookie']), /HttpOnly/);

  for (let index = 0; index < 6; index += 1) {
    const failed = await rawRequest(port, 'POST', '/api/v1/auth/login', {
      headers: JSON_HEADERS,
      body: JSON.stringify({ username: 'admin', password: 'wrong-pass' }),
    });
    assert.equal(failed.status, 401);
  }
  const limited = await rawRequest(port, 'POST', '/api/v1/auth/login', {
    headers: JSON_HEADERS,
    body: JSON.stringify({ username: 'admin', password: 'admin-pass-123' }),
  });
  assert.equal(limited.status, 429);
  assert.equal(limited.headers['retry-after'], '60');
  assert.equal(limited.headers['set-cookie'], undefined);
});

test('3.0 auth 服务按 TTL 清理会话：定时 prune 与手动 prune', async () => {
  function settingsStore(values: SettingsValues = new Map()): TestSettingsStore {
    return {
      get: (key: string, fallback = '') => values.get(key) ?? fallback,
      set: (key: string, value: string) => values.set(key, String(value)),
    };
  }

  let now = 1_000_000;
  const timed = createAuthService({
    settings: settingsStore(),
    now: () => now,
    pruneIntervalMs: 10,
  });
  try {
    const token = timed.createSession();
    assert.ok(timed.getSession(token));
    now += SESSION_TTL + 1000;
    await delay(60);
    assert.equal(timed.getSession(token), null);
    assert.deepEqual(timed.prune(), { sessions: 0, attempts: 0 }, '定时器已按 TTL 清理');
  } finally {
    if (timed.dispose) timed.dispose();
  }

  let manualNow = 0;
  const manual = createAuthService({ settings: settingsStore(), now: () => manualNow });
  const token = manual.createSession();
  manualNow = SESSION_TTL + 1;
  assert.deepEqual(manual.prune(), { sessions: 1, attempts: 0 });
  assert.equal(manual.getSession(token), null);
  if (manual.dispose) manual.dispose();
});

test('initializeAdmin 原子性：哈希失败零写入；写入失败事务回滚；成功同事务落库', async () => {
  const values = new Map<string, string>();
  const settings = {
    get: (key: string) => values.get(key) ?? '',
    set: (key: string, value: string) => values.set(key, String(value)),
    transaction<T>(fn: () => T): T {
      const snapshot = new Map(values);
      try {
        return fn();
      } catch (err) {
        values.clear();
        for (const [key, value] of snapshot) values.set(key, value);
        throw err;
      }
    },
  };
  const passwords = {
    hashPassword: async () => 'hash-value',
    verifyPassword: async () => true,
    randomToken: () => 'session-token',
  };
  const hashFail = createAuthService({
    settings,
    passwords: {
      ...passwords,
      hashPassword: async () => {
        throw new Error('hash failed');
      },
    },
  });
  await assert.rejects(() => hashFail.initializeAdmin('admin', 'pass-123'));
  assert.deepEqual([...values.keys()], [], '哈希失败不得写入任何设置');

  const failingSet = {
    ...settings,
    set: (key: string, value: string) => {
      if (key === 'password_hash') throw new Error('write failed');
      values.set(key, String(value));
    },
  };
  const writeFail = createAuthService({ settings: failingSet, passwords });
  await assert.rejects(() => writeFail.initializeAdmin('admin2', 'pass-123'));
  assert.equal(values.get('admin_username'), undefined, '写入失败不得留下用户名');
  assert.equal(values.get('password_hash'), undefined);
  assert.equal(writeFail.isInitialized(), false);

  const ok = createAuthService({ settings, passwords });
  assert.equal(await ok.initializeAdmin('admin', 'pass-123'), true);
  assert.equal(values.get('admin_username'), 'admin');
  assert.equal(values.get('password_hash'), 'hash-value');
  assert.equal(ok.isInitialized(), true);
});
