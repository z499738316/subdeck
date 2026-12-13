/*
 * B3a-AC-04：密码修改、AI 连接测试（本地 stub：成功/500/超时/限流）与
 * 定价试算（details、无审计、3.0 节假日覆盖注入）。
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { setTimeout as delay } from 'node:timers/promises';
import { closeB3a, createB3aApp, inject, setupAdmin } from './helpers/b3a-app.ts';
import { createPricingService } from '../src/modules/settings/pricing-service.js';

const KEY_SENTINEL = 'sk-b3a-ai-test-sentinel-1234567890';
const UPSTREAM_ECHO = 'upstream-secret-echo-xyz';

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

async function startAiStub() {
  const state = { mode: 'ok', hits: 0 };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', async () => {
      state.hits += 1;
      if (state.mode === 'timeout') {
        await delay(400);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({ choices: [{ message: { content: 'late' } }], model: 'late-model' }),
        );
        return;
      }
      if (state.mode === 'fail') {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: UPSTREAM_ECHO } }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [{ message: { content: 'ok' } }],
          model: 'stub-model-1',
          echoed: body.length,
        }),
      );
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve as () => void));
  return { server, state, port: (server.address() as AddressInfo).port };
}

test('密码：错误 400 / 无变化 422 / 只改用户名保留会话 / 改密清 Cookie 与旧会话', async (t) => {
  const context = (await createB3aApp()) as B3aContext;
  t.after(() => closeB3a(context));
  const { app } = context;
  const { cookie } = await setupAdmin(app);
  const request = inject(app, cookie);

  const wrong = await request('PUT', '/api/v1/settings/password', {
    currentPassword: 'not-the-password',
  });
  assert.equal(wrong.statusCode, 400);
  assert.equal(JSON.parse(wrong.payload).error.code, 'invalid_current_password');

  const none = await request('PUT', '/api/v1/settings/password', {
    currentPassword: 'admin-pass-123',
  });
  assert.equal(none.statusCode, 422);

  const onlyUsername = await request('PUT', '/api/v1/settings/password', {
    currentPassword: 'admin-pass-123',
    username: 'admin-renamed',
  });
  assert.equal(onlyUsername.statusCode, 200);
  assert.deepEqual(JSON.parse(onlyUsername.payload).data, {
    username: 'admin-renamed',
    passwordChanged: false,
  });
  assert.equal(onlyUsername.headers['set-cookie'], undefined);
  const still = await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie } });
  assert.equal(JSON.parse(still.payload).data.authenticated, true);
});

test('密码修改复用 isValidAdminUsername：C0/空白/超长 422 且不落任何变更', async (t) => {
  const context = (await createB3aApp()) as B3aContext;
  t.after(() => closeB3a(context));
  const { app, db } = context;
  const { cookie } = await setupAdmin(app);
  const request = inject(app, cookie);

  const cases = ['adm\u0001in', 'adm\u001fin', 'bad name', 'a'.repeat(33)];
  for (const username of cases) {
    const res = await request('PUT', '/api/v1/settings/password', {
      currentPassword: 'admin-pass-123',
      newPassword: 'admin-pass-456',
      username,
    });
    assert.equal(res.statusCode, 422, `${JSON.stringify(username)} -> ${res.payload}`);
    const error = JSON.parse(res.payload).error;
    assert.equal(error.code, 'validation_failed');
    assert.ok(
      error.fieldErrors.some((entry: { path: string }) => entry.path === 'body.username'),
      res.payload,
    );
  }

  const me = await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie } });
  assert.equal(JSON.parse(me.payload).data.username, 'admin', '非法用户名不得写库');
  assert.equal(
    db.prepare("SELECT value FROM settings WHERE key = 'admin_username'").get()?.value,
    'admin',
    '非法用户名不得写库',
  );
  const oldLogin = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    headers: { 'content-type': 'application/json' },
    payload: JSON.stringify({ username: 'admin', password: 'admin-pass-123' }),
  });
  assert.equal(oldLogin.statusCode, 200, '整单 422 时不得改密码');
});

test('改密清 Cookie 与旧会话，旧密码失效/新密码可登录，审计无密码', async (t) => {
  const context = (await createB3aApp()) as B3aContext;
  t.after(() => closeB3a(context));
  const { app, db } = context;
  const { cookie } = await setupAdmin(app);
  const request = inject(app, cookie);
  const changed = await request('PUT', '/api/v1/settings/password', {
    currentPassword: 'admin-pass-123',
    newPassword: 'admin-pass-456',
  });
  assert.equal(changed.statusCode, 200);
  assert.deepEqual(JSON.parse(changed.payload).data, { username: 'admin', passwordChanged: true });
  assert.match(String(changed.headers['set-cookie']), /Max-Age=0/);
  const oldSession = await app.inject({
    method: 'GET',
    url: '/api/v1/auth/me',
    headers: { cookie },
  });
  assert.equal(JSON.parse(oldSession.payload).data.authenticated, false);
  const oldLogin = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    headers: { 'content-type': 'application/json' },
    payload: JSON.stringify({ username: 'admin', password: 'admin-pass-123' }),
  });
  assert.equal(oldLogin.statusCode, 401);
  const newLogin = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    headers: { 'content-type': 'application/json' },
    payload: JSON.stringify({ username: 'admin', password: 'admin-pass-456' }),
  });
  assert.equal(newLogin.statusCode, 200);
  const rows = db
    .prepare("SELECT detail FROM audit_logs WHERE action = 'auth.credentials_update'")
    .all();
  assert.equal(rows.length, 1);
  assert.ok(!String(rows[0].detail).includes('admin-pass-123'));
  assert.ok(!String(rows[0].detail).includes('admin-pass-456'));
});

test('密码修改 10 次/60s：第 11 次 429 + Retry-After', async (t) => {
  const context = (await createB3aApp()) as B3aContext;
  t.after(() => closeB3a(context));
  const { app } = context;
  const { cookie } = await setupAdmin(app);
  const request = inject(app, cookie);
  for (let index = 0; index < 10; index += 1) {
    const res = await request('PUT', '/api/v1/settings/password', {
      currentPassword: 'wrong-password',
    });
    assert.equal(res.statusCode, 400);
  }
  const limited = await request('PUT', '/api/v1/settings/password', {
    currentPassword: 'wrong-password',
  });
  assert.equal(limited.statusCode, 429);
  assert.equal(JSON.parse(limited.payload).error.code, 'rate_limited');
  assert.equal(limited.headers['retry-after'], '60');
});

test('AI test：未配置 400、成功 200、500→502、超时→504、第 6 次 429，无 key/URL/原文', async (t) => {
  const stub = await startAiStub();
  const context = (await createB3aApp({ aiTestTimeoutMs: 100 })) as B3aContext;
  t.after(async () => {
    await closeB3a(context);
    await new Promise((resolve) => stub.server.close(resolve));
  });
  const { app } = context;
  const { cookie } = await setupAdmin(app);
  const request = inject(app, cookie);

  const notConfigured = await request('POST', '/api/v1/settings/ai/test');
  assert.equal(notConfigured.statusCode, 400);
  assert.equal(JSON.parse(notConfigured.payload).error.code, 'ai_not_configured');

  await request('PUT', '/api/v1/settings', {
    aiBaseUrl: `http://127.0.0.1:${stub.port}/v1`,
    aiModel: 'stub-model-1',
    aiApiKey: KEY_SENTINEL,
  });

  stub.state.mode = 'ok';
  const success = await request('POST', '/api/v1/settings/ai/test');
  assert.equal(success.statusCode, 200, success.payload);
  const data = JSON.parse(success.payload).data;
  assert.equal(data.ok, true);
  assert.equal(data.model, 'stub-model-1');
  assert.equal(typeof data.latencyMs, 'number');
  assert.ok(stub.state.hits >= 1);

  stub.state.mode = 'fail';
  const failed = await request('POST', '/api/v1/settings/ai/test');
  assert.equal(failed.statusCode, 502);
  assert.equal(JSON.parse(failed.payload).error.code, 'upstream_error');
  assert.ok(!failed.payload.includes(UPSTREAM_ECHO));
  assert.ok(!failed.payload.includes(KEY_SENTINEL));
  assert.ok(!failed.payload.includes('127.0.0.1'));

  stub.state.mode = 'timeout';
  const timeout = await request('POST', '/api/v1/settings/ai/test');
  assert.equal(timeout.statusCode, 504);
  assert.equal(JSON.parse(timeout.payload).error.code, 'timeout');

  stub.state.mode = 'ok';
  const fifth = await request('POST', '/api/v1/settings/ai/test');
  assert.equal(fifth.statusCode, 200, '第 5 次仍应放行');
  stub.state.mode = 'ok';
  const limited = await request('POST', '/api/v1/settings/ai/test');
  assert.equal(limited.statusCode, 429);
  assert.equal(JSON.parse(limited.payload).error.code, 'rate_limited');
  assert.equal(limited.headers['retry-after'], '60');
});

test('AI test 限流按根路径计数；旧 /deck 404 且不占桶', async (t) => {
  const context = (await createB3aApp()) as B3aContext;
  t.after(() => closeB3a(context));
  const { app } = context;
  const { cookie } = await setupAdmin(app);
  const call = (url: string) => app.inject({ method: 'POST', url, headers: { cookie } });
  // 旧 /deck 前缀已 404，不进入限流器，也不消耗根路径名额。
  for (let index = 0; index < 5; index += 1) {
    const legacy = await call('/deck/api/v1/settings/ai/test');
    assert.equal(legacy.statusCode, 404);
    assert.equal(legacy.headers['retry-after'], undefined);
  }
  for (let index = 0; index < 5; index += 1) {
    const res = await call('/api/v1/settings/ai/test');
    assert.equal(res.statusCode, 400, '未配置 AI 但限流名额仍应消耗');
  }
  const limited = await call('/api/v1/settings/ai/test');
  assert.equal(limited.statusCode, 429);
  assert.equal(limited.headers['retry-after'], '60');
});

test('pricing：成功形状、非法表达式 details、非法 usage、非法 JSON、无审计', async (t) => {
  const context = (await createB3aApp()) as B3aContext;
  t.after(() => closeB3a(context));
  const { app, db } = context;
  const { cookie } = await setupAdmin(app);
  const request = inject(app, cookie);

  await request('PUT', '/api/v1/settings/ai-holidays', {
    json: JSON.stringify({
      version: 'b3a-pricing-1',
      source: 'test',
      years: { 2026: { holidays: ['2026-01-05'], workdays: [] } },
    }),
  });
  const beforeRow = db.prepare('SELECT COUNT(*) AS n FROM audit_logs').get();
  assert.ok(beforeRow);
  const beforeAudit = beforeRow.n;
  const ok = await request('POST', '/api/v1/ai/pricing/preview', {
    expression: 'p * 2 + c',
    usage: { input: 1000000, output: 500000 },
    time: '2026-01-05T01:00:00.000Z',
  });
  assert.equal(ok.statusCode, 200, ok.payload);
  const data = JSON.parse(ok.payload).data;
  assert.equal(typeof data.cost, 'number');
  assert.equal(data.holiday, true, '3.0 节假日覆盖应注入试算');
  assert.equal(typeof data.variables, 'object');
  assert.equal(typeof data.usage.billableInput, 'number');
  const afterRow = db.prepare('SELECT COUNT(*) AS n FROM audit_logs').get();
  assert.ok(afterRow);
  assert.equal(afterRow.n, beforeAudit);
});

test('pricing：非法表达式 details/非法 usage/非法 JSON/超长', async (t) => {
  const context = (await createB3aApp()) as B3aContext;
  t.after(() => closeB3a(context));
  const { app } = context;
  const { cookie } = await setupAdmin(app);
  const request = inject(app, cookie);
  const invalid = await request('POST', '/api/v1/ai/pricing/preview', { expression: 'p +' });
  assert.equal(invalid.statusCode, 422);
  const error = JSON.parse(invalid.payload).error;
  assert.equal(error.code, 'invalid_expression');
  assert.equal(Number.isInteger(error.details.index), true);
  assert.equal(Number.isInteger(error.details.length), true);
  assert.ok(!invalid.payload.includes('"p +"'));
  for (const usage of [{ input: -1 }, { input: '100' }, { unknownKey: 1 }]) {
    const res = await request('POST', '/api/v1/ai/pricing/preview', { expression: 'p * 2', usage });
    assert.equal(res.statusCode, 422, JSON.stringify(usage));
  }
  const badJson = await app.inject({
    method: 'POST',
    url: '/api/v1/ai/pricing/preview',
    headers: { cookie, 'content-type': 'application/json' },
    payload: '{"expression":',
  });
  assert.equal(badJson.statusCode, 400);
  assert.equal(JSON.parse(badJson.payload).error.code, 'invalid_json');
  const tooLong = await request('POST', '/api/v1/ai/pricing/preview', {
    expression: 'p'.repeat(2001),
  });
  assert.equal(tooLong.statusCode, 422);
  assert.equal(JSON.parse(tooLong.payload).error.code, 'validation_failed');
});

test('pricing：内部/日历异常映射 500 internal_error，不误映射 422', async (t) => {
  const context = (await createB3aApp()) as B3aContext;
  const { app, db } = context;
  const { cookie } = await setupAdmin(app);
  const request = inject(app, cookie);

  db.close();
  // 已关闭：用 null db 的副本交给 closeB3a，避免重复关闭。
  t.after(() => closeB3a({ ...context, db: null }));

  const failed = await request('POST', '/api/v1/ai/pricing/preview', {
    expression: 'p * 2',
    usage: { input: 1 },
  });
  assert.equal(failed.statusCode, 500, failed.payload);
  const error = JSON.parse(failed.payload).error;
  assert.equal(error.code, 'internal_error');
  assert.equal(error.message, '服务器内部错误');
  assert.ok(!failed.payload.includes('database'), '内部错误不得回显底层原因');
});

test('pricing 服务：非 ExpressionError 原样冒泡（由错误出口映射 500）', () => {
  const service = createPricingService({
    loadHolidayCalendar: () => {
      throw new Error('calendar store unavailable');
    },
  });
  assert.throws(
    () => service.preview({ expression: 'p * 2' }),
    /calendar store unavailable/,
    '日历读取异常不得被伪装成 invalid_expression',
  );
});
