/*
 * C 批 M17：公开状态页按 IP 限流（120/60s）与 404 负缓存。
 *
 * HTTP 回环覆盖：混合路径/方法计数、120/121 边界、429 头/正文/HEAD、Retry-After、
 * 不可信 XFF 不能绕过、窗口恢复、设置变化立即生效（轮换/重置/停用/重启用）。
 * 渲染器级覆盖：404 缓存命中不调用 decrypt/监控数据、字节一致、HEAD、正确 token、
 * TTL 30s、429 不缓存、其他 IP 隔离、缓存上限淘汰。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { closeB4, createB4App } from './helpers/b4-app.ts';
import { rawRequest } from './helpers/b4-raw-http.ts';
import {
  STATUS_PAGE_404_CACHE_MAX,
  STATUS_PAGE_CACHE_TTL_MS,
  STATUS_PAGE_RATE_LIMIT,
  STATUS_PAGE_RATE_WINDOW_MS,
  createMonitorStatusPageHandler,
} from '../src/modules/monitor-services/public-status-page.js';
import type {
  StatusPageRequest,
  StatusPageSettingsLike,
  StatusPageStorePort,
} from '../src/modules/monitor-services/public-status-page.js';

const CSP = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
const FIXTURE_SLUG = `sp-${'ab'.repeat(16)}`;
const RATE_LIMIT_BODY_PARTS = [
  '<!doctype html><html lang="zh-CN">',
  '<meta name="viewport" content="width=device-width, initial-scale=1">',
  '<meta name="robots" content="noindex, nofollow">',
  '<title>请求过于频繁</title>',
  '<h1>请求过于频繁</h1>',
  '<p>请求过于频繁，请稍后重试</p>',
  'prefers-color-scheme: dark',
  '--bg:#f8fafc',
  '--fg:#0f172a',
  '--muted:#64748b',
  '--card:#fff',
  '--line:#e2e8f0',
  'padding:24px',
  'max-width:720px',
  'margin:0 auto',
  'font-size:22px',
  'font-size:15px',
  'line-height:1.6',
  'color:var(--fg)',
];
const RATE_LIMIT_BANNED = ['<script', '<button', 'http://', 'https://', 'refresh', '120'];

type AppContext = Awaited<ReturnType<typeof createB4App>>;
type RawResponse = Awaited<ReturnType<typeof rawRequest>>;
type RawOptions = NonNullable<Parameters<typeof rawRequest>[1]>;
type TestSettings = {
  enabled: boolean;
  tokenRequired: boolean;
  slug: string;
  tokenCipher: string;
};
type HarnessCalls = {
  read: number;
  rows: number;
  heartbeats: number;
  availability: number;
  decrypt: number;
};
type FakeResponse = {
  status: number;
  headers: Record<string, unknown>;
  body: Buffer;
  writeHead(status: number, headers: Record<string, unknown>): FakeResponse;
  end(payload?: unknown): void;
};
type HitOptions = { method?: string; headers?: Record<string, string>; ip?: string };

function clearProxyEnv(t: TestContext): void {
  const prevTrust = process.env.TRUST_PROXY;
  const prevSecret = process.env.PROXY_SECRET;
  delete process.env.TRUST_PROXY;
  delete process.env.PROXY_SECRET;
  t.after(() => {
    if (prevTrust === undefined) delete process.env.TRUST_PROXY;
    else process.env.TRUST_PROXY = prevTrust;
    if (prevSecret === undefined) delete process.env.PROXY_SECRET;
    else process.env.PROXY_SECRET = prevSecret;
  });
}

async function setupHttp(t: TestContext) {
  clearProxyEnv(t);
  let clock = 1_800_000_000_000;
  const context = await createB4App({ b4Clock: () => clock });
  t.after(() => closeB4(context));
  const port = Number(new URL(await context.listen()).port);
  return {
    context,
    port,
    advance(ms: number) {
      clock += ms;
    },
  };
}

function page(env: { port: number }, target: string, options: RawOptions = {}) {
  return rawRequest(env.port, { path: target, ...options });
}

async function enableStatusPage(context: AppContext) {
  const res = await context.request('PUT', '/api/v1/status-pages/current', {
    body: { enabled: true, tokenRequired: true },
  });
  assert.equal(res.statusCode, 200, res.payload);
  return JSON.parse(res.payload).data as { path: string };
}

async function revealToken(context: AppContext) {
  const res = await context.request('POST', '/api/v1/status-pages/current/secrets/token/reveal');
  assert.equal(res.statusCode, 200, res.payload);
  return JSON.parse(res.payload).data.token as string;
}

function assertRateLimited(res: RawResponse, forbidden: string[]): void {
  assert.equal(res.status, 429);
  assert.equal(res.headers['content-type'], 'text/html; charset=utf-8');
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.equal(res.headers['content-security-policy'], CSP);
  assert.equal(res.headers['referrer-policy'], 'no-referrer');
  assert.equal(res.headers['x-robots-tag'], 'noindex, nofollow');
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
  assert.equal(res.headers.etag, undefined);
  for (const key of Object.keys(res.headers)) {
    assert.equal(key.startsWith('access-control-'), false, key);
  }
  assert.match(String(res.headers['retry-after']), /^[1-9]\d*$/);
  assert.ok(Number(res.headers['retry-after']) <= 60);
  assert.equal(res.headers['content-length'], String(res.raw.length));
  for (const part of RATE_LIMIT_BODY_PARTS) assert.ok(res.text.includes(part), part);
  for (const banned of [...RATE_LIMIT_BANNED, ...forbidden]) {
    assert.equal(res.text.includes(banned), false, banned);
  }
}

function makeRes(): FakeResponse {
  const res: FakeResponse = {
    status: 0,
    headers: {},
    body: Buffer.alloc(0),
    writeHead(status, headers) {
      res.status = status;
      res.headers = { ...headers };
      return res;
    },
    end(payload) {
      if (payload === undefined) return;
      res.body = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload));
    },
  };
  return res;
}

function makeReq(options: HitOptions): StatusPageRequest {
  const socket = { remoteAddress: options.ip || '127.0.0.1' } as {
    remoteAddress?: string;
    [key: symbol]: unknown;
  };
  return { method: options.method || 'GET', headers: options.headers || {}, socket };
}

async function hit(
  renderer: ReturnType<typeof createMonitorStatusPageHandler>,
  target: string,
  options: HitOptions = {},
): Promise<FakeResponse> {
  const url = new URL(target, 'http://localhost');
  const res = makeRes();
  await renderer(makeReq(options), res, url.pathname, url.searchParams);
  return res;
}

function createHarness(overrides: Partial<TestSettings> = {}) {
  const state = {
    settings: {
      enabled: true,
      tokenRequired: true,
      slug: 'sp-live',
      tokenCipher: 'cipher-1',
      ...overrides,
    } as TestSettings,
    token: 'token-1',
    now: 1_800_000_000_000,
    calls: {
      read: 0,
      rows: 0,
      heartbeats: 0,
      availability: 0,
      decrypt: 0,
    } as HarnessCalls,
  };
  const store: StatusPageStorePort = {
    readStatusPageSettings(): StatusPageSettingsLike {
      state.calls.read += 1;
      return { ...state.settings };
    },
    listStatusPageRows() {
      state.calls.rows += 1;
      return [
        {
          id: 1,
          name: '服务甲',
          group_name: 'A组',
          status: 'up',
          last_checked_at: new Date(state.now).toISOString(),
        },
      ];
    },
    listRecentHeartbeats() {
      state.calls.heartbeats += 1;
      return [];
    },
    availability() {
      state.calls.availability += 1;
      return 100;
    },
  };
  const decryptToken = () => {
    state.calls.decrypt += 1;
    return state.token;
  };
  const renderer = createMonitorStatusPageHandler({ store, decryptToken, now: () => state.now });
  return { state, renderer };
}

test('HTTP 限流：混合路径/方法 120 次内放行，第 121 次起 429 且头/正文/HEAD 合规，窗口后恢复', async (t) => {
  const env = await setupHttp(t);
  const view = await enableStatusPage(env.context);
  const token = await revealToken(env.context);
  const methods = ['GET', 'HEAD', 'POST', 'PUT', 'OPTIONS'];
  const paths = [
    view.path,
    `${view.path}?token=${token}`,
    `${view.path}?token=wrong`,
    `/status/${FIXTURE_SLUG}`,
    '/status/missing/extra',
    '/status',
  ];
  const statuses: number[] = [];
  for (let i = 0; i < STATUS_PAGE_RATE_LIMIT; i += 1) {
    const method = methods[i % methods.length] || 'GET';
    const headers = { 'x-forwarded-for': `203.0.113.${(i % 200) + 1}` };
    const body = method === 'GET' || method === 'HEAD' || method === 'OPTIONS' ? undefined : 'x';
    const res = await page(env, paths[i % paths.length] || '/status', { method, headers, body });
    assert.notEqual(res.status, 429, `第 ${i + 1} 次不应限流`);
    statuses.push(res.status);
  }
  assert.ok(statuses.includes(200) && statuses.includes(404));
  const blockedTarget = `${view.path}?token=wrong`;
  const blocked = await page(env, blockedTarget);
  assertRateLimited(blocked, [token, 'sp-', '127.0.0.1']);
  const head = await page(env, blockedTarget, { method: 'HEAD' });
  assert.equal(head.status, 429);
  assert.equal(head.raw.length, 0);
  assert.equal(head.headers['content-length'], blocked.headers['content-length']);
  for (const key of [
    'content-type',
    'cache-control',
    'content-security-policy',
    'referrer-policy',
    'x-robots-tag',
    'x-content-type-options',
    'retry-after',
  ]) {
    assert.equal(head.headers[key], blocked.headers[key], key);
  }
  const postBlocked = await page(env, view.path, { method: 'POST', body: 'x' });
  assertRateLimited(postBlocked, [token, 'sp-']);
  env.advance(STATUS_PAGE_RATE_WINDOW_MS);
  assert.equal((await page(env, blockedTarget)).status, 404);
  assert.equal((await page(env, `${view.path}?token=${token}`)).status, 200);
});

test('HTTP 框架级畸形/超长 /status 404 与正常请求共享 IP 限流桶', async (t) => {
  const env = await setupHttp(t);
  const long = 'a'.repeat(5000);
  const targets = ['/status/missing', '/status/%zz', `/status/${long}`, '/status'];
  for (let i = 0; i < STATUS_PAGE_RATE_LIMIT; i += 1) {
    const res = await page(env, targets[i % targets.length] ?? '/status', {
      headers: { 'x-forwarded-for': `203.0.113.${(i % 200) + 1}` },
    });
    assert.equal(res.status, 404, `第 ${i + 1} 次不应限流`);
  }
  const blockedMalformed = await page(env, '/status/%zz');
  assertRateLimited(blockedMalformed, ['sp-', '127.0.0.1', '/status']);
  const blockedNormal = await page(env, '/status/missing');
  assert.equal(blockedNormal.status, 429);
  const headBlocked = await page(env, `/status/${long}`, { method: 'HEAD' });
  assert.equal(headBlocked.status, 429);
  assert.equal(headBlocked.raw.length, 0);
  assert.equal(headBlocked.headers['content-length'], blockedMalformed.headers['content-length']);
  env.advance(STATUS_PAGE_RATE_WINDOW_MS);
  assert.equal((await page(env, '/status/%zz')).status, 404);
  assert.equal((await page(env, '/status/missing')).status, 404);
});

test('HTTP 设置变化（轮换/重置/停用/重启用）立即生效，不等 404 缓存过期', async (t) => {
  const env = await setupHttp(t);
  const view = await enableStatusPage(env.context);
  const token1 = await revealToken(env.context);
  const wrong = `${view.path}?token=wrong`;
  assert.equal((await page(env, wrong)).status, 404);
  assert.equal((await page(env, wrong)).status, 404);
  const rotated = await env.context.request(
    'POST',
    '/api/v1/status-pages/current/actions/rotate-token',
  );
  assert.equal(rotated.statusCode, 200, rotated.payload);
  const token2 = await revealToken(env.context);
  assert.equal((await page(env, `${view.path}?token=${token1}`)).status, 404);
  assert.equal((await page(env, `${view.path}?token=${token2}`)).status, 200);
  assert.equal((await page(env, wrong)).status, 404);
  assert.equal((await page(env, `/status/${FIXTURE_SLUG}`)).status, 404);
  const reset = await env.context.request(
    'POST',
    '/api/v1/status-pages/current/actions/reset-slug',
  );
  assert.equal(reset.statusCode, 200, reset.payload);
  const newPath = (JSON.parse(reset.payload).data as { path: string }).path;
  assert.notEqual(newPath, view.path);
  assert.equal((await page(env, `${view.path}?token=${token2}`)).status, 404);
  assert.equal((await page(env, `${newPath}?token=${token2}`)).status, 200);
  assert.equal((await page(env, `${newPath}?token=wrong`)).status, 404);
  const off = await env.context.request('PUT', '/api/v1/status-pages/current', {
    body: { enabled: false, tokenRequired: true },
  });
  assert.equal(off.statusCode, 200, off.payload);
  assert.equal((await page(env, `${newPath}?token=${token2}`)).status, 404);
  assert.equal((await page(env, `${newPath}?token=${token2}`, { method: 'HEAD' })).status, 404);
  const on = await env.context.request('PUT', '/api/v1/status-pages/current', {
    body: { enabled: true, tokenRequired: true },
  });
  assert.equal(on.statusCode, 200, on.payload);
  const enabledPath = (JSON.parse(on.payload).data as { path: string }).path;
  const token3 = await revealToken(env.context);
  assert.equal((await page(env, `${newPath}?token=${token2}`)).status, 404);
  assert.equal((await page(env, `${enabledPath}?token=${token3}`)).status, 200);
});

test('渲染器 404 缓存：错误/缺失 token 只解密一次、不读监控数据，命中与未缓存逐字节一致', async (t) => {
  clearProxyEnv(t);
  const { state, renderer } = createHarness();
  const target = '/status/sp-live?token=wrong';
  const first = await hit(renderer, target);
  assert.equal(first.status, 404);
  assert.equal(state.calls.decrypt, 1);
  const second = await hit(renderer, target);
  assert.equal(second.status, 404);
  assert.equal(state.calls.decrypt, 1);
  assert.equal(state.calls.rows, 0);
  assert.equal(state.calls.heartbeats, 0);
  assert.equal(state.calls.availability, 0);
  const fresh = createHarness();
  const uncached = await hit(fresh.renderer, target);
  assert.equal(uncached.status, 404);
  assert.deepEqual(second.body, uncached.body);
  assert.deepEqual(second.headers, uncached.headers);
  const missing1 = await hit(renderer, '/status/sp-live');
  const missing2 = await hit(renderer, '/status/sp-live');
  assert.equal(missing1.status, 404);
  assert.equal(missing2.status, 404);
  assert.equal(state.calls.decrypt, 2);
  assert.equal(state.calls.rows, 0);
});

test('渲染器 404 缓存：HEAD 写入后 GET 命中；错误 token 不影响正确 token 200 与 token 优先级', async (t) => {
  clearProxyEnv(t);
  const { state, renderer } = createHarness();
  const target = '/status/sp-live?token=wrong-head';
  const headers = { 'x-access-token': 'token-1' };
  const head = await hit(renderer, target, { method: 'HEAD', headers });
  assert.equal(head.status, 404);
  assert.equal(head.body.length, 0);
  assert.equal(state.calls.decrypt, 1);
  const get = await hit(renderer, target, { headers });
  assert.equal(get.status, 404);
  assert.equal(state.calls.decrypt, 1);
  assert.equal(String(get.headers['Content-Length']), String(get.body.length));
  assert.equal(head.headers['Content-Length'], get.headers['Content-Length']);
  const ok = await hit(renderer, '/status/sp-live?token=token-1', {
    headers: { 'x-access-token': 'wrong' },
  });
  assert.equal(ok.status, 200);
  assert.ok(ok.body.toString('utf8').includes('服务甲'));
  assert.equal(state.calls.rows, 1);
  const okByHeader = await hit(renderer, '/status/sp-live', {
    headers: { 'x-access-token': 'token-1' },
  });
  assert.equal(okByHeader.status, 200);
  assert.equal(state.calls.rows, 1);
});

test('渲染器 404 缓存：TTL 30 秒过期；重置/停用/轮换后立即失效', async (t) => {
  clearProxyEnv(t);
  const { state, renderer } = createHarness();
  const target = '/status/sp-live?token=wrong';
  assert.equal((await hit(renderer, target)).status, 404);
  assert.equal(state.calls.decrypt, 1);
  state.now += STATUS_PAGE_CACHE_TTL_MS - 1;
  assert.equal((await hit(renderer, target)).status, 404);
  assert.equal(state.calls.decrypt, 1);
  state.now += 1;
  assert.equal((await hit(renderer, target)).status, 404);
  assert.equal(state.calls.decrypt, 2);
  assert.equal((await hit(renderer, target)).status, 404);
  state.settings.slug = 'sp-reset';
  assert.equal((await hit(renderer, target)).status, 404);
  assert.equal((await hit(renderer, '/status/sp-reset?token=wrong')).status, 404);
  assert.equal((await hit(renderer, '/status/sp-reset?token=token-1')).status, 200);
  state.settings.enabled = false;
  assert.equal((await hit(renderer, '/status/sp-reset?token=token-1')).status, 404);
  state.settings.enabled = true;
  state.settings.tokenCipher = 'cipher-2';
  state.token = 'token-2';
  assert.equal((await hit(renderer, '/status/sp-reset?token=token-1')).status, 404);
  assert.equal((await hit(renderer, '/status/sp-reset?token=token-2')).status, 200);
});

test('渲染器 404 缓存有界：超过上限淘汰最旧，随机无效请求不无限增长', async (t) => {
  clearProxyEnv(t);
  const { state, renderer } = createHarness();
  const total = STATUS_PAGE_404_CACHE_MAX + 3;
  const ipOf = (index: number) => `10.0.${Math.floor(index / 250)}.${(index % 250) + 1}`;
  for (let i = 0; i < total; i += 1) {
    const res = await hit(renderer, `/status/sp-live?token=bad-${i}`, { ip: ipOf(i) });
    assert.equal(res.status, 404);
  }
  assert.equal(state.calls.decrypt, total);
  for (let i = total - STATUS_PAGE_404_CACHE_MAX; i < total; i += 1) {
    await hit(renderer, `/status/sp-live?token=bad-${i}`, { ip: ipOf(i) });
  }
  assert.equal(state.calls.decrypt, total);
  for (let i = 0; i < total - STATUS_PAGE_404_CACHE_MAX; i += 1) {
    await hit(renderer, `/status/sp-live?token=bad-${i}`, { ip: ipOf(i) });
  }
  assert.equal(state.calls.decrypt, total + 3);
});

test('渲染器限流：按 IP 隔离、不可信 XFF 共享桶、429 头/HEAD/POST 与不写 404 缓存、窗口恢复', async (t) => {
  clearProxyEnv(t);
  const { state, renderer } = createHarness();
  const ip = '198.51.100.10';
  for (let i = 0; i < STATUS_PAGE_RATE_LIMIT; i += 1) {
    const headers = { 'x-forwarded-for': `203.0.113.${(i % 200) + 1}` };
    const res = await hit(renderer, '/status/sp-live?token=wrong', { ip, headers });
    assert.equal(res.status, 404);
  }
  const blocked = await hit(renderer, '/status/sp-live?token=wrong', {
    ip,
    headers: { 'x-forwarded-for': '192.0.2.77' },
  });
  assert.equal(blocked.status, 429);
  assert.equal(blocked.headers['Retry-After'], '60');
  assert.equal(blocked.headers['Content-Type'], 'text/html; charset=utf-8');
  assert.equal(blocked.headers['Cache-Control'], 'no-store');
  assert.equal(blocked.headers['Content-Security-Policy'], CSP);
  assert.equal(String(blocked.headers['Content-Length']), String(blocked.body.length));
  assert.equal(state.calls.decrypt, 1);
  const other = await hit(renderer, '/status/sp-live?token=token-1', { ip: '198.51.100.11' });
  assert.equal(other.status, 200);
  const headBlocked = await hit(renderer, '/status/sp-live?token=token-1', {
    ip,
    method: 'HEAD',
  });
  assert.equal(headBlocked.status, 429);
  assert.equal(headBlocked.body.length, 0);
  assert.equal(headBlocked.headers['Content-Length'], blocked.headers['Content-Length']);
  assert.equal(headBlocked.headers['Retry-After'], blocked.headers['Retry-After']);
  const postBlocked = await hit(renderer, '/status/sp-live', { ip, method: 'POST' });
  assert.equal(postBlocked.status, 429);
  assert.ok(postBlocked.body.toString('utf8').includes('请求过于频繁，请稍后重试'));
  state.now += STATUS_PAGE_RATE_WINDOW_MS;
  assert.equal((await hit(renderer, '/status/sp-live?token=wrong', { ip })).status, 404);
  assert.equal((await hit(renderer, '/status/sp-live?token=token-1', { ip })).status, 200);
});
