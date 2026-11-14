/**
 * W4 版本收尾（AC-V-01）：
 * - package.json / src/infra/config.js / README 当前版本必须一致；
 * - 本地启动 server.js 后 /health 必须返回同一版本；
 * - Vite 构建产物（public/index.html + /deck/assets/*）可加载，旧前端入口 404。
 *
 * 使用临时 DATA_DIR 与随机端口，不触碰仓库 data/。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXPECTED_VERSION = '2.5.0';

function read(...parts) {
  return fs.readFileSync(path.join(root, ...parts), 'utf8');
}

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

function startServer(dataDir, port, onLog) {
  const child = spawn(process.execPath, ['--no-warnings', 'server.js'], {
    cwd: root,
    env: {
      ...process.env,
      DATA_DIR: dataDir,
      PORT: String(port),
      HOST: '127.0.0.1',
      SUBSTORE_EMBEDDED: 'false',
      SUB_DECK_HOLIDAY_SCHEDULER: '0',
      ADMIN_PASSWORD: 'w4-smoke-password-123',
      PROXY_SECRET: '',
      PROXY_SOCKET: '',
      TRUST_PROXY: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  child.stdout.on('data', onLog);
  child.stderr.on('data', onLog);
  return child;
}

async function waitForReady(child, base, logText) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`临时服务提前退出（${child.exitCode}）：\n${logText()}`);
    }
    try {
      const response = await fetch(`${base}/api/auth/me`);
      if (response.ok) return;
    } catch {
      /* 等就绪 */
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`临时服务未就绪：\n${logText()}`);
}

async function stopServer(child) {
  if (!child || child.exitCode !== null) return;
  child.kill('SIGTERM');
  await new Promise((resolve) => {
    const timer = setTimeout(resolve, 3000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
  if (child.exitCode === null) child.kill('SIGKILL');
}

async function assertHealthAndFrontend(base, entry, stylesheet) {
  const health = await fetch(`${base}/health`);
  assert.equal(health.status, 200);
  assert.equal(health.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await health.json(), { status: 'ok', version: EXPECTED_VERSION });

  const page = await fetch(`${base}/deck`);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /<div id="root"><\/div>/);
  assert.match(page.headers.get('content-security-policy') || '', /script-src 'self'/);

  const script = await fetch(`${base}${entry}`);
  assert.equal(script.status, 200, entry);
  assert.match(script.headers.get('content-type') || '', /javascript/);
  const css = await fetch(`${base}${stylesheet}`);
  assert.equal(css.status, 200, stylesheet);
  assert.match(css.headers.get('content-type') || '', /text\/css/);

  const themeInit = await fetch(`${base}/deck/theme-init.js`);
  assert.equal(themeInit.status, 200);
  const oldApp = await fetch(`${base}/deck/js/app.js`);
  assert.equal(oldApp.status, 404, '旧前端 app.js 不应再被提供');
  const oldCss = await fetch(`${base}/deck/css/app.css`);
  assert.equal(oldCss.status, 404, '旧前端 app.css 不应再被提供');
}

async function login(base) {
  const response = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'w4-smoke-password-123' }),
  });
  assert.equal(response.status, 200, await response.text());
  const cookie = response.headers
    .getSetCookie()
    .map((item) => item.split(';')[0])
    .join('; ');
  assert.ok(cookie, '登录应返回会话 Cookie');
  return cookie;
}

async function assertApis(base, cookie) {
  const me = await fetch(`${base}/api/auth/me`, { headers: { cookie } });
  assert.equal(me.status, 200);
  assert.equal((await me.json()).authenticated, true);
  const apiPaths = [
    '/api/resources',
    '/api/aggregates',
    '/api/settings',
    '/api/family/services',
    '/api/mcp/servers',
    '/api/clients/status',
    '/api/tvbox-checks/summary',
    '/api/ai/usage',
    '/api/settings/ai-holidays',
  ];
  for (const pathname of apiPaths) {
    const response = await fetch(`${base}${pathname}`, { headers: { cookie } });
    const text = await response.text();
    assert.equal(response.status, 200, `${pathname} 返回 ${response.status}：${text}`);
    assert.doesNotThrow(() => JSON.parse(text), `${pathname} 未返回 JSON：${text}`);
  }
}

test('版本号在 package.json / src/infra/config.js / README / CHANGELOG 中一致', async () => {
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.version, EXPECTED_VERSION, 'package.json 版本不正确');

  const { VERSION } = await import('../src/infra/config.js');
  assert.equal(VERSION, EXPECTED_VERSION, 'src/infra/config.js VERSION 不正确');
  const server = read('server.js');
  assert.doesNotMatch(server, /const VERSION =/, 'server.js 不得保留第二份版本字面量');

  const readme = read('README.md');
  assert.match(readme, /当前版本：\*\*2\.5\.0\*\*/, 'README 当前版本不正确');
  // 2026-11-13 文档规范化：版本历史迁至 CHANGELOG.md，README 只保留“当前版本”。
  const changelog = read('CHANGELOG.md');
  assert.match(changelog, /### 2\.5\.0（2026-11-14）/, 'CHANGELOG 缺少 2.5.0 发布小节');
  assert.match(changelog, /### 2\.4\.4（2026-11-13）/, 'CHANGELOG 缺少 2.4.4 发布小节');
  assert.match(changelog, /### 2\.4\.3（2026-11-13）/, 'CHANGELOG 缺少 2.4.3 发布小节');
  assert.match(changelog, /### 2\.4\.2（2026-11-13）/, 'CHANGELOG 缺少 2.4.2 发布小节');
  assert.match(changelog, /### 2\.4\.1（2026-11-13）/, 'CHANGELOG 缺少 2.4.1 发布小节');
  assert.match(changelog, /### 2\.4\.0（2026-11-13）/, 'CHANGELOG 缺少 2.4.0 发布小节');
  assert.match(changelog, /### 2\.3\.2（2026-11-12）/, 'CHANGELOG 缺少 2.3.2 发布小节');
  assert.match(changelog, /### 2\.3\.1（2026-11-12）/, 'CHANGELOG 缺少 2.3.1 发布小节');
  assert.match(changelog, /### 2\.3\.0（2026-11-12）/, 'CHANGELOG 缺少 2.3.0 发布小节');
  assert.match(changelog, /### 2\.2\.1（2026-11-12）/, 'CHANGELOG 缺少 2.2.1 发布小节');
  assert.match(changelog, /### 2\.2\.0（2026-11-12）/, 'CHANGELOG 缺少 2.2.0 发布小节');
  assert.match(changelog, /### 2\.1\.0（2026-11-11）/, 'CHANGELOG 缺少 2.1.0 发布小节');
  assert.match(changelog, /### 2\.0\.0（2026-11-11）/, 'CHANGELOG 缺少 2.0.0 发布小节');
  assert.match(changelog, /### 1\.34\.1（2026-11-09）/, 'CHANGELOG 缺少 1.34.1 历史小节');
  assert.match(changelog, /### 1\.34\.0（2026-11-09）/, 'CHANGELOG 缺少 1.34.0 历史小节');
  assert.match(changelog, /### 1\.33\.1（2026-11-09）/, 'CHANGELOG 缺少 1.33.1 小节');
  assert.match(changelog, /### 1\.33\.0（2026-11-08）/, 'CHANGELOG 缺少 1.33.0 历史小节');
  assert.match(changelog, /### 1\.32\.2（2026-11-08）/, 'CHANGELOG 缺少 1.32.2 历史小节');
  assert.match(changelog, /### 1\.32\.1（2026-11-08）/, 'CHANGELOG 缺少 1.32.1 历史小节');
  assert.match(changelog, /### 1\.32\.0（2026-11-08）/, 'CHANGELOG 缺少 1.32.0 历史小节');
  assert.match(changelog, /### 1\.30\.1（2026-11-07）/, 'CHANGELOG 缺少 1.30.1 历史小节');

  // mcp-server 的兜底版本与文档必须同步，避免 MCP initialize 返回旧版本。
  const mcpServer = read('src', 'mcp-server.js');
  assert.match(mcpServer, /packageInfo\.version \|\| '2\.5\.0'/, 'mcp-server 兜底版本不正确');
  const doc = read('docs', 'ai-model-types.md');
  assert.match(doc, /# AI 模型类型与全类型网关/, '缺少 AI 模型类型文档');
});

test('本地启动后 /health 与 Vite 前端入口可加载', async () => {
  const indexFile = path.join(root, 'public', 'index.html');
  assert.ok(fs.existsSync(indexFile), '缺少 public/index.html，请先运行 npm run build:web');
  const indexHtml = fs.readFileSync(indexFile, 'utf8');
  assert.match(indexHtml, /<div id="root"><\/div>/, 'index.html 缺少 React 挂载点');
  assert.match(indexHtml, /\/deck\/theme-init\.js/, 'index.html 缺少 theme-init');
  const entry = indexHtml.match(/src="(\/deck\/assets\/[^"]+\.js)"/);
  assert.ok(entry, 'index.html 缺少 Vite 入口 bundle');
  const stylesheet = indexHtml.match(/href="(\/deck\/assets\/[^"]+\.css)"/);
  assert.ok(stylesheet, 'index.html 缺少 Vite 样式 bundle');

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-w4-version-'));
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  let log = '';
  let child = null;
  try {
    child = startServer(dataDir, port, (chunk) => {
      log += chunk;
    });
    await waitForReady(child, base, () => log);
    await assertHealthAndFrontend(base, entry[1], stylesheet[1]);
    const cookie = await login(base);
    await assertApis(base, cookie);
  } finally {
    await stopServer(child);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
