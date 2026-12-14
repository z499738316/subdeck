import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { buildApp } from '../src/composition/fastify-app.js';
import { generateSecretKey } from '../src/platform/crypto.js';
import { initDb } from '../src/platform/db.js';
import { createStubAuthService } from './helpers/fastify-test-app.ts';

type InjectOptions = {
  method: string;
  url: string;
  headers?: Record<string, string>;
  payload?: string | Buffer;
  remoteAddress?: string;
};
type InjectResult = { statusCode: number; payload: string; headers: Record<string, string> };
type TestHandler = (...args: never[]) => unknown;
type RouteRegistrar = {
  (path: string, handler: TestHandler): unknown;
  (path: string, options: object, handler: TestHandler): unknown;
};
type InjectedApp = Awaited<ReturnType<typeof buildApp>> & {
  get: RouteRegistrar;
  inject: (options: InjectOptions) => Promise<InjectResult>;
  close: () => Promise<unknown>;
};
type BuildAppSeam = (options: object) => Promise<InjectedApp>;

/*
 * B1-AC-09：限流骨架。
 * 公开路由 max/window、路由级覆盖、rateLimit:false、subject 键、
 * 不可信 XFF 不改键、可信代理按解析 IP、注入时钟窗口释放；
 * 登录 6 次失败/60s 第 7 次 429 由真实 auth service 验证。
 */
let now = 1_700_000_000_000;
const stubApp = await (buildApp as BuildAppSeam)({
  authService: createStubAuthService(),
  rateLimitNow: () => now,
});
const ipRoute = { config: { auth: false, rateLimit: { max: 2, windowMs: 50, key: 'ip' } } };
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
const { createAuthService } = await import('../src/modules/auth/core/service.js');
const realSettings = new Map();
const realAuthService = createAuthService({
  settings: {
    get: (key) => realSettings.get(key),
    set: (key, value) => {
      realSettings.set(key, value);
    },
  },
  dataDir,
  env: {},
});
const realApp = await (buildApp as BuildAppSeam)({ authService: realAuthService });

after(async () => {
  await stubApp.close();
  await realApp.close();
  if (realAuthService.dispose) realAuthService.dispose();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function inject(instance: InjectedApp, options: InjectOptions) {
  return instance.inject(options);
}

function assertLimited(response: InjectResult) {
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
  // 注入时钟推进 50ms，窗口按注入时钟释放（不再依赖真实 sleep）。
  now += 50;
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
    const withSpoof = (value: string) =>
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
    const submit = (xff: string) =>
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

async function assertMethodBucketsIndependent(methodApp: InjectedApp, cookie: string) {
  const ip = '198.51.100.60';
  const readUrl = '/api/v1/mcp/servers'; // 真实路由：GET max 120 / POST max 30，均为 key=ip
  const read = () =>
    methodApp.inject({ method: 'GET', url: readUrl, remoteAddress: ip, headers: { cookie } });
  const write = () =>
    methodApp.inject({
      method: 'POST',
      url: readUrl,
      remoteAddress: ip,
      headers: { cookie, 'content-type': 'application/json' },
      payload: JSON.stringify({}),
    });
  // 31 次读：全部通过（远低于 GET max 120）。
  for (let index = 0; index < 31; index += 1) {
    const response = await read();
    assert.equal(response.statusCode, 200, `第 ${index + 1} 次 GET：${response.payload}`);
  }
  // 读额度已用 31：写方法必须从自己的桶开始计数，不得 429。
  const firstWrite = await write();
  assert.notEqual(firstWrite.statusCode, 429, 'GET 不应耗尽写额度');
  // 写桶独立计数：再写 29 次（共 30）仍放行，第 31 次写才 429。
  for (let index = 0; index < 29; index += 1) {
    const response = await write();
    assert.notEqual(response.statusCode, 429, `第 ${index + 2} 次 POST 不应被限流`);
  }
  const limited = await write();
  assertLimited(limited);
  // 写桶耗尽不影响读桶：GET 仍放行。
  const readAfterWriteLimit = await read();
  assert.equal(readAfterWriteLimit.statusCode, 200, '写桶耗尽不应影响 GET');
  // 读桶满 120：同一根路由第 121 次 GET 触发 429（不再按 /deck 归一化）。
  for (let index = 32; index < 120; index += 1) {
    const response = await read();
    assert.equal(response.statusCode, 200, `第 ${index + 1} 次 GET：${response.payload}`);
  }
  assertLimited(await read());
  // 旧 /deck 前缀已 404，既不共享也不消耗根路径限流额度。
  const deckRead = await methodApp.inject({
    method: 'GET',
    url: '/deck/api/v1/mcp/servers',
    remoteAddress: ip,
    headers: { cookie },
  });
  assert.equal(deckRead.statusCode, 404);
}

test('桶键含方法：同 IP 同路由 31 GET 不耗尽写额度，GET/写桶互不影响', async () => {
  const methodDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-b1-rl-method-'));
  let methodApp = null;
  let methodDb = null;
  try {
    generateSecretKey(path.join(methodDir, 'secret.key'));
    ({ db: methodDb } = initDb({ dataDir: methodDir }));
    methodApp = await (buildApp as BuildAppSeam)({
      db: methodDb,
      dataDir: methodDir,
    });
    const setup = await methodApp.inject({
      method: 'POST',
      url: '/api/v1/auth/setup',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ username: 'admin', password: 'secret123' }),
    });
    assert.equal(setup.statusCode, 201);
    await assertMethodBucketsIndependent(
      methodApp,
      String(setup.headers['set-cookie']).split(';')[0],
    );
  } finally {
    await methodApp?.close();
    methodDb?.close();
    fs.rmSync(methodDir, { recursive: true, force: true });
  }
});
