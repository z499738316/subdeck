import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { buildApp } from '../src/composition/fastify-app.js';
import { createStubAuthService } from './helpers/fastify-test-app.js';

/*
 * B1-AC-09：限流骨架。
 * 公开路由 max/window、路由级覆盖、rateLimit:false、subject 键、
 * 不可信 XFF 不改键、可信代理按解析 IP、注入时钟窗口释放；
 * 登录 6 次失败/60s 第 7 次 429 由真实 auth service 验证。
 */
let now = 1_700_000_000_000;
const stubApp = await buildApp({
  authService: createStubAuthService(),
  rateLimitNow: () => now,
});
const ipRoute = { config: { auth: false, rateLimit: { max: 2, windowMs: 1000, key: 'ip' } } };
const subjectRoute = {
  config: { auth: false, rateLimit: { max: 1, windowMs: 60_000, key: 'subject' } },
};
stubApp.get('/api/v1/__rl/ip', ipRoute, async () => ({ data: { ok: true } }));
stubApp.get(
  '/api/v1/__rl/override',
  {
    config: { auth: false, rateLimit: { max: 1, windowMs: 60_000, key: 'ip' } },
  },
  async () => ({ data: { ok: true } }),
);
stubApp.get('/api/v1/__rl/off', { config: { auth: false, rateLimit: false } }, async () => ({
  data: { ok: true },
}));
stubApp.get('/api/v1/__rl/subject', subjectRoute, async () => ({ data: { ok: true } }));

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-b1-rl-'));
process.env.DATA_DIR = dataDir;
const realApp = await buildApp();

after(async () => {
  await stubApp.close();
  await realApp.close();
  const { db } = await import('../src/db.js');
  db.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function inject(instance, options) {
  return instance.inject(options);
}

function assertLimited(response) {
  assert.equal(response.statusCode, 429);
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.equal(response.headers['set-cookie'], undefined);
  assert.match(response.headers['retry-after'], /^\d+$/);
  const error = JSON.parse(response.payload).error;
  assert.equal(error.code, 'rate_limited');
  assert.equal(error.requestId, response.headers['x-request-id']);
  assert.equal(Object.hasOwn(error, 'retryAfterSeconds'), false);
}

test('公开路由 max/window 生效，窗口过后释放；路由级覆盖独立', async () => {
  now = 1_700_000_000_000;
  const ip = '203.0.113.5';
  assert.equal(
    (await inject(stubApp, { method: 'GET', url: '/api/v1/__rl/ip', remoteAddress: ip }))
      .statusCode,
    200,
  );
  assert.equal(
    (await inject(stubApp, { method: 'GET', url: '/api/v1/__rl/ip', remoteAddress: ip }))
      .statusCode,
    200,
  );
  assertLimited(
    await inject(stubApp, { method: 'GET', url: '/api/v1/__rl/ip', remoteAddress: ip }),
  );
  now += 1001;
  assert.equal(
    (await inject(stubApp, { method: 'GET', url: '/api/v1/__rl/ip', remoteAddress: ip }))
      .statusCode,
    200,
  );
  const ip2 = '203.0.113.6';
  assert.equal(
    (await inject(stubApp, { method: 'GET', url: '/api/v1/__rl/override', remoteAddress: ip2 }))
      .statusCode,
    200,
  );
  assertLimited(
    await inject(stubApp, { method: 'GET', url: '/api/v1/__rl/override', remoteAddress: ip2 }),
  );
  assert.equal(
    (await inject(stubApp, { method: 'GET', url: '/api/v1/__rl/ip', remoteAddress: ip2 }))
      .statusCode,
    200,
  );
});

test('rateLimit:false 路由不限制', async () => {
  const ip = '203.0.113.7';
  for (let index = 0; index < 10; index += 1) {
    const response = await inject(stubApp, {
      method: 'GET',
      url: '/api/v1/__rl/off',
      remoteAddress: ip,
    });
    assert.equal(response.statusCode, 200);
  }
});

test('subject 键：按 Authorization 分桶，不同 token 独立', async () => {
  const first = {
    method: 'GET',
    url: '/api/v1/__rl/subject',
    headers: { authorization: 'Bearer alpha' },
  };
  const second = {
    method: 'GET',
    url: '/api/v1/__rl/subject',
    headers: { authorization: 'Bearer beta' },
  };
  assert.equal((await inject(stubApp, first)).statusCode, 200);
  assertLimited(await inject(stubApp, first));
  assert.equal((await inject(stubApp, second)).statusCode, 200);
});

test('不可信直连伪造 X-Forwarded-For 不改变限流键', async () => {
  const previous = process.env.TRUST_PROXY;
  delete process.env.TRUST_PROXY;
  try {
    now += 10_000;
    const ip = '203.0.113.8';
    const withSpoof = (value) =>
      inject(stubApp, {
        method: 'GET',
        url: '/api/v1/__rl/override',
        remoteAddress: ip,
        headers: { 'x-forwarded-for': value },
      });
    assert.equal((await withSpoof('198.51.100.1')).statusCode, 200);
    assertLimited(await withSpoof('198.51.100.2'));
  } finally {
    if (previous === undefined) delete process.env.TRUST_PROXY;
    else process.env.TRUST_PROXY = previous;
  }
});

test('可信代理下按解析后的客户端 IP 分桶', async () => {
  const previous = process.env.TRUST_PROXY;
  process.env.TRUST_PROXY = '127.0.0.1';
  try {
    now += 20_000;
    const submit = (xff) =>
      inject(stubApp, {
        method: 'GET',
        url: '/api/v1/__rl/override',
        remoteAddress: '127.0.0.1',
        headers: { 'x-forwarded-for': xff },
      });
    assert.equal((await submit('198.51.100.10')).statusCode, 200);
    assert.equal((await submit('198.51.100.11')).statusCode, 200);
    assertLimited(await submit('198.51.100.10'));
  } finally {
    if (previous === undefined) delete process.env.TRUST_PROXY;
    else process.env.TRUST_PROXY = previous;
  }
});

test('登录限流：6 次失败后第 7 次 429 + Retry-After 60（真实 auth service）', async () => {
  const setup = await inject(realApp, {
    method: 'POST',
    url: '/api/v1/auth/setup',
    headers: { 'content-type': 'application/json' },
    payload: JSON.stringify({ username: 'admin', password: 'secret123' }),
  });
  assert.equal(setup.statusCode, 201);
  const ip = '198.51.100.50';
  const attempt = () =>
    inject(realApp, {
      method: 'POST',
      url: '/api/v1/auth/login',
      remoteAddress: ip,
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ username: 'admin', password: 'wrong-password' }),
    });
  for (let index = 0; index < 6; index += 1) {
    assert.equal((await attempt()).statusCode, 401);
  }
  const limited = await attempt();
  assertLimited(limited);
  assert.equal(limited.headers['retry-after'], '60');
  const otherIp = await inject(realApp, {
    method: 'POST',
    url: '/api/v1/auth/login',
    remoteAddress: '198.51.100.51',
    headers: { 'content-type': 'application/json' },
    payload: JSON.stringify({ username: 'admin', password: 'wrong-password' }),
  });
  assert.equal(otherIp.statusCode, 401, '不同 IP 不应被锁定');
});
