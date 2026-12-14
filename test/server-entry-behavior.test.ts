import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { buildChildEnv } from './helpers/fixture-instance.ts';

interface RequestOptions {
  method?: string;
  body?: unknown;
  auth?: boolean;
  headers?: Record<string, string>;
}

interface RawResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  text: string;
}

/*
 * B6a 默认入口 smoke：server.js 默认走 Fastify。
 * - /health GET/HEAD 200，所有其它方法（含 TRACE/PROPFIND）405 + Allow；
 * - 管理面只在 /api/v1；旧 /api 管理路径 404 JSON，旧 /deck/api 一律 404；
 * - / 静态、CSP、/agent/** 不公开；旧 /deck/ 404（无 SPA 副本）；
 * - host 外部面固定在 /api/v1/host/report；旧 /api/host/* 与 /deck 前缀 404；
 * - SIGTERM 5 秒内 exit 0。
 * 临时 DATA_DIR + 随机端口 + silent stdio，不读仓库 data/，不访问外网。
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-entry-behavior-'));
const password = crypto.randomBytes(18).toString('base64url');
const PKG_VERSION = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;

let child: ChildProcess | null = null;
let base = '';
let cookie = '';

function freePort() {
  return new Promise<number>((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

function waitForExit(proc: ChildProcess, timeoutMs: number): Promise<number | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), timeoutMs);
    proc.once('exit', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
}

async function waitForHealth(timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    assert.ok(child, '服务尚未启动');
    if (child.exitCode !== null) throw new Error(`临时服务提前退出（${child.exitCode}）`);
    try {
      const response = await fetch(`${base}/health`);
      if (response.ok) return;
    } catch {
      /* 服务尚未就绪 */
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('临时服务未就绪');
}

async function request(
  pathname: string,
  { method = 'GET', body, auth = true, headers = {} }: RequestOptions = {},
) {
  const requestHeaders = { ...headers };
  if (body !== undefined) requestHeaders['content-type'] = 'application/json';
  if (auth && cookie) requestHeaders.cookie = cookie;
  const response = await fetch(`${base}${pathname}`, {
    method,
    headers: requestHeaders,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { response, text, json };
}

// fetch 不允许 TRACE/PROPFIND；用 node:http 直发原始方法。
function rawRequest(
  pathname: string,
  method: string,
  headers: Record<string, string> = {},
): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const url = new URL(base);
    const req = http.request(
      {
        host: url.hostname,
        port: url.port,
        method,
        path: pathname,
        headers,
        agent: false,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            text: Buffer.concat(chunks).toString('utf8'),
          }),
        );
      },
    );
    req.on('error', reject);
    req.end();
  });
}

test.before(async () => {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ['dist/server.js'], {
    cwd: root,
    env: buildChildEnv({ dataDir, port, password }),
    stdio: ['ignore', 'ignore', 'ignore'],
  });
  await waitForHealth();
});

test.after(async () => {
  if (child && child.exitCode === null) {
    child.kill('SIGTERM');
    const code = await waitForExit(child, 5000);
    if (code === null) child.kill('SIGKILL');
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('/health：GET/HEAD 200；POST…OPTIONS、TRACE、PROPFIND 一律 405 + Allow', async () => {
  const get = await request('/health', { auth: false });
  assert.equal(get.response.status, 200);
  assert.deepEqual(get.json, { status: 'ok', version: PKG_VERSION });
  assert.equal(get.response.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.equal(get.response.headers.get('cache-control'), 'no-store');
  assert.equal(get.response.headers.get('x-content-type-options'), 'nosniff');

  const head = await request('/health', { method: 'HEAD', auth: false });
  assert.equal(head.response.status, 200);
  assert.equal(head.text, '');

  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
    const rejected = await request('/health', { method, auth: false });
    assert.equal(rejected.response.status, 405, method);
    assert.equal(rejected.response.headers.get('allow'), 'GET, HEAD', method);
    assert.equal(
      rejected.response.headers.get('content-type'),
      'text/plain; charset=utf-8',
      method,
    );
    assert.equal(rejected.text, 'Method Not Allowed', method);
    assert.equal(rejected.response.headers.get('cache-control'), 'no-store', method);
  }
  for (const method of ['TRACE', 'PROPFIND']) {
    const rejected = await rawRequest('/health', method);
    assert.equal(rejected.status, 405, method);
    assert.equal(rejected.headers.allow, 'GET, HEAD', method);
    assert.equal(rejected.headers['content-type'], 'text/plain; charset=utf-8', method);
    assert.equal(rejected.text, 'Method Not Allowed', method);
  }
});

async function assertOldApiPaths() {
  for (const pathname of [
    '/api/auth/me',
    '/api/resources',
    '/api/aggregates',
    '/api/substore/overview',
    '/api/notification-channels',
    '/api/check-runs',
    '/api/mcp/servers',
    '/api/hosts',
    '/api/monitors',
    '/api/settings',
    '/api/logs/access',
    '/api/stats/traffic',
  ]) {
    const missing = await request(pathname, { auth: false });
    assert.equal(missing.response.status, 404, `${pathname} 旧管理路径必须 404`);
    assert.equal(missing.json?.error?.code, 'not_found', `${pathname} 404 JSON code`);
    assert.equal(missing.json?.error?.message, '接口不存在', `${pathname} 404 JSON 文案`);
    assert.equal(missing.response.headers.get('content-type'), 'application/json; charset=utf-8');
  }
}

async function assertOldDeckPaths() {
  // 旧 /deck 前缀不再挂载任何副本：404 纯文本，不回 200/401/JSON。
  for (const pathname of [
    '/deck/api/auth/me',
    '/deck/api/resources',
    '/deck/api/hosts',
    '/deck/api/v1/auth/me',
    '/deck/api/v1/hosts',
  ]) {
    const missing = await request(pathname, { auth: false });
    assert.equal(missing.response.status, 404, `${pathname} 旧 /deck 路径必须 404`);
    assert.equal(missing.response.headers.get('content-type'), 'text/plain; charset=utf-8');
    assert.equal(missing.response.headers.get('location'), null);
    assert.equal(missing.text, 'Not Found');
  }
}

test('管理 API 只在 /api/v1；旧 /api 404 JSON，旧 /deck/api 一律 404', async () => {
  const before = await request('/api/v1/auth/me', { auth: false });
  assert.equal(before.response.status, 200);
  assert.equal(before.json.data.authenticated, false);
  assert.equal(before.json.data.version, PKG_VERSION);

  const login = await request('/api/v1/auth/login', {
    method: 'POST',
    auth: false,
    body: { username: 'admin', password },
  });
  assert.equal(login.response.status, 200, login.text);
  cookie = login.response.headers
    .getSetCookie()
    .map((item) => item.split(';')[0])
    .join('; ');
  assert.ok(cookie, '登录必须返回会话 Cookie');

  const me = await request('/api/v1/auth/me');
  assert.equal(me.response.status, 200);
  assert.equal(me.json.data.authenticated, true);
  assert.equal(me.json.data.username, 'admin');

  await assertOldApiPaths();
  await assertOldDeckPaths();

  const logout = await request('/api/v1/auth/logout', { method: 'POST' });
  assert.equal(logout.response.status, 204);
  assert.equal(logout.text, '');
  const staleCookie = cookie;
  cookie = '';
  const reused = await fetch(`${base}/api/v1/resources`, { headers: { cookie: staleCookie } });
  assert.equal(reused.status, 401);
});

test('静态：/ index、CSP、assets；旧 /deck/ 404；/agent/** 不公开且无 SPA fallback', async () => {
  const page = await request('/', { auth: false });
  assert.equal(page.response.status, 200);
  assert.match(page.text, /<title>subdeck<\/title>/);
  assert.match(page.text, /<div id="root"><\/div>/);
  const csp = page.response.headers.get('content-security-policy') || '';
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /default-src 'self'/);
  const entry = page.text.match(/src="(\/assets\/[^"]+\.js)"/);
  assert.ok(entry, '缺少 Vite 入口 bundle');
  const asset = await request(entry[1], { auth: false });
  assert.equal(asset.response.status, 200, entry[1]);
  assert.equal(asset.response.headers.get('cache-control'), 'no-cache');
  const favicon = await request('/favicon.svg', { auth: false });
  assert.equal(favicon.response.status, 200);
  assert.match(String(favicon.response.headers.get('content-type')), /^image\/svg\+xml/);

  // 旧 /deck/ 不再有 index 副本：404 纯文本，不回 index.html。
  for (const pathname of ['/deck/', '/deck/index.html']) {
    const legacy = await request(pathname, { auth: false });
    assert.equal(legacy.response.status, 404, pathname);
    assert.equal(legacy.text.includes('<title>subdeck</title>'), false, pathname);
    assert.equal(legacy.response.headers.get('location'), null, pathname);
  }

  for (const pathname of ['/agent/install.sh', '/deck/agent/install.sh', '/deck/assets/index.js']) {
    const hidden = await request(pathname, { auth: false });
    assert.equal(hidden.response.status, 404, pathname);
  }
  const fallback = await request('/b6a-missing-route', { auth: false });
  assert.equal(fallback.response.status, 404);
  assert.equal(fallback.text, 'Not Found');
});

test('host 外部面固定在 /api/v1/host/*；旧 /api/host 与 /deck 前缀 404', async () => {
  const unauth = await request('/api/v1/host/report', {
    method: 'POST',
    auth: false,
    body: { ts: 1 },
  });
  assert.equal(unauth.response.status, 401);
  assert.deepEqual(unauth.json, { error: { message: '主机凭据无效' } });
  assert.equal(unauth.response.headers.get('content-type'), 'application/json; charset=utf-8');

  const wrongMethod = await request('/api/v1/host/report', { method: 'GET', auth: false });
  assert.equal(wrongMethod.response.status, 405);
  assert.equal(wrongMethod.response.headers.get('allow'), 'POST');
  assert.deepEqual(wrongMethod.json, { error: { message: '仅支持 POST' } });

  const agentMissing = await request('/api/v1/host/agent/9.9.9/install.sh', { auth: false });
  assert.equal(agentMissing.response.status, 404);
  assert.equal(agentMissing.text, 'Not Found');

  // 旧路径不再触达 report 业务：404（无 401/405、无 Location、不消耗限流）。
  for (const pathname of ['/api/host/report', '/deck/api/v1/host/report']) {
    const legacy = await request(pathname, { method: 'POST', auth: false, body: { ts: 1 } });
    assert.equal(legacy.response.status, 404, pathname);
    assert.equal(legacy.response.headers.get('location'), null, pathname);
  }
  const legacyLink = await request('/i/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', { auth: false });
  assert.equal(legacyLink.response.status, 404);
  assert.equal(legacyLink.text, 'Not Found');
});

test('SIGTERM 在 5 秒内以退出码 0 优雅退出', async () => {
  assert.ok(child);
  child.kill('SIGTERM');
  const code = await waitForExit(child, 5000);
  assert.equal(code, 0, '优雅退出退出码必须为 0');
});
