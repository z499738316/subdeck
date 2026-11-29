import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { buildChildEnv } from './helpers/fixture-instance.js';

/*
 * P6 入口行为回归：server.js 收口后，健康检查、鉴权、静态资源、
 * 404 兜底与 SIGTERM 优雅退出的外部行为必须与基线一致。
 * 临时 DATA_DIR + 随机端口 + silent stdio，不读仓库 data/，不访问外网。
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-entry-behavior-'));
const password = crypto.randomBytes(18).toString('base64url');
// 当前应用版本以 package.json 为唯一来源，不在测试中写死。
const PKG_VERSION = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;

let child = null;
let base = '';
let cookie = '';

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function waitForExit(proc, timeoutMs) {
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

async function request(pathname, { method = 'GET', body, auth = true, headers = {} } = {}) {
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

test.before(async () => {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ['server.js'], {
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

test('/health：GET/HEAD 200，非 GET/HEAD 405 且带 Allow', async () => {
  const get = await request('/health', { auth: false });
  assert.equal(get.response.status, 200);
  assert.deepEqual(get.json, { status: 'ok', version: PKG_VERSION });
  assert.equal(get.response.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.equal(get.response.headers.get('cache-control'), 'no-store');
  assert.equal(get.response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(get.response.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(get.response.headers.get('x-frame-options'), 'DENY');

  const head = await request('/health', { method: 'HEAD', auth: false });
  assert.equal(head.response.status, 200);
  assert.equal(head.text, '');

  const post = await request('/health', { method: 'POST', auth: false });
  assert.equal(post.response.status, 405);
  assert.equal(post.response.headers.get('allow'), 'GET, HEAD');
  assert.equal(post.response.headers.get('content-type'), 'text/plain; charset=utf-8');
  assert.equal(post.text, 'Method Not Allowed');
});

test('未登录访问管理 API 统一 401，未知 API 404', async () => {
  const unauth = await request('/api/resources', { auth: false });
  assert.equal(unauth.response.status, 401);
  assert.deepEqual(unauth.json, { error: { message: '请先登录', code: 'unauthorized' } });
  assert.equal(unauth.response.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.equal(unauth.response.headers.get('cache-control'), 'no-store');

  const missing = await request('/api/p6-unknown', { auth: false });
  assert.equal(missing.response.status, 404);
  assert.deepEqual(missing.json, { error: { message: '接口不存在' } });
});

test('/deck 静态资源可访问且带 CSP，未命中路径回 404', async () => {
  const page = await request('/deck', { auth: false });
  assert.equal(page.response.status, 200);
  assert.match(page.text, /<title>subdeck<\/title>/);
  assert.match(page.text, /<div id="root"><\/div>/);
  // 2.6.5 品牌：新 favicon 与静态首帧引用同一构建资产（200×200 卡片 logo）。
  const favicon = await request('/deck/favicon.svg', { auth: false });
  assert.equal(favicon.response.status, 200);
  assert.match(favicon.response.headers.get('content-type') ?? '', /^image\/svg\+xml/);
  assert.match(favicon.text, /viewBox="0 0 200 200"/);
  assert.doesNotMatch(favicon.text, /viewBox="0 0 48 48"/);
  assert.match(page.text, /src="\/deck\/favicon\.svg"/);
  const csp = page.response.headers.get('content-security-policy') || '';
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /default-src 'self'/);

  const entry = page.text.match(/src="(\/deck\/assets\/[^"]+\.js)"/);
  assert.ok(entry, 'index.html 缺少 Vite 入口 bundle');
  const asset = await request(entry[1], { auth: false });
  assert.equal(asset.response.status, 200);
  assert.equal(asset.response.headers.get('cache-control'), 'no-cache');

  const missing = await request('/deck/p6-missing.js', { auth: false });
  assert.equal(missing.response.status, 404);
  assert.equal(missing.text, 'Not Found');

  const oldApp = await request('/deck/js/app.js', { auth: false });
  assert.equal(oldApp.response.status, 404);
});

test('登录 → /api/auth/me 已认证 → 登出后旧会话失效', async () => {
  const before = await request('/api/auth/me', { auth: false });
  assert.equal(before.response.status, 200);
  assert.equal(before.json.authenticated, false);
  assert.equal(before.json.version, PKG_VERSION);

  const login = await request('/api/auth/login', {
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

  const me = await request('/api/auth/me');
  assert.equal(me.response.status, 200);
  assert.equal(me.json.authenticated, true);
  assert.equal(me.json.username, 'admin');

  const logout = await request('/api/auth/logout', { method: 'POST' });
  assert.equal(logout.response.status, 200);
  assert.deepEqual(logout.json, { ok: true });

  const staleCookie = cookie;
  cookie = '';
  const reused = await fetch(`${base}/api/resources`, { headers: { cookie: staleCookie } });
  assert.equal(reused.status, 401);
  assert.deepEqual(await reused.json(), {
    error: { message: '请先登录', code: 'unauthorized' },
  });
});

test('SIGTERM 在 5 秒内以退出码 0 优雅退出', async () => {
  assert.ok(child);
  child.kill('SIGTERM');
  const code = await waitForExit(child, 5000);
  assert.equal(code, 0, '优雅退出退出码必须为 0');
});
