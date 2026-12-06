/**
 * W4 版本收尾（AC-V-01）：
 * - package.json / src/infra/config.js / lock / README / mcp 兜底 / CHANGELOG 当前段版本必须一致
 *   （位点一致性用例逐项拆分，失败信息点名未同步位点并提示 scripts/release.mjs）；
 * - 本地启动 server.js 后 /health 必须返回同一版本；
 * - Vite 构建产物从根路径加载（public/index.html + /assets/*），旧 /deck 入口 404。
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
import { generateSecretKey } from '../src/platform/crypto.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// 当前应用版本以 package.json 为唯一来源；其余位点由 scripts/release.mjs 同步。
const PKG_VERSION = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const escapeRe = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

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
      const response = await fetch(`${base}/api/v1/auth/me`);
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

function assetUrl(base, pathname) {
  if (pathname.startsWith('/')) return `${base}${pathname}`;
  return `${base}/${pathname.replace(/^\.\//, '')}`;
}

async function assertHealthAndFrontend(base, entry, stylesheet) {
  const health = await fetch(`${base}/health`);
  assert.equal(health.status, 200);
  assert.equal(health.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await health.json(), { status: 'ok', version: PKG_VERSION });

  const page = await fetch(`${base}/`);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /<div id="root"><\/div>/);
  // 2.6.5 品牌：构建产物的浏览器层与静态首帧同步为 subdeck，无旧品牌残留。
  assert.match(html, /<title>subdeck<\/title>/);
  assert.match(html, /<meta name="application-name" content="subdeck" \/>/);
  assert.match(html, /<meta name="description" content="subdeck：[^"]*" \/>/);
  assert.match(html, /<meta name="theme-color" content="#0a1220" \/>/);
  assert.match(html, /<link rel="icon" type="image\/svg\+xml" href="\/favicon\.svg"/);
  assert.match(html, /src="\/favicon\.svg"/);
  assert.match(html, /正在启动 subdeck/);
  assert.doesNotMatch(html, /订阅控制台|SUB-DECK|Sub-Deck/);
  assert.doesNotMatch(html, /boot-mark/);
  assert.doesNotMatch(html, /\/deck/, '根路径 index.html 不得再引用 /deck');
  assert.match(page.headers.get('content-security-policy') || '', /script-src 'self'/);

  const favicon = await fetch(`${base}/favicon.svg`);
  assert.equal(favicon.status, 200);
  assert.match(favicon.headers.get('content-type') || '', /^image\/svg\+xml/);
  assert.match(await favicon.text(), /viewBox="0 0 200 200"/);

  const script = await fetch(assetUrl(base, entry));
  assert.equal(script.status, 200, entry);
  assert.match(script.headers.get('content-type') || '', /javascript/);
  const css = await fetch(assetUrl(base, stylesheet));
  assert.equal(css.status, 200, stylesheet);
  assert.match(css.headers.get('content-type') || '', /text\/css/);

  const themeInit = await fetch(`${base}/theme-init.js`);
  assert.equal(themeInit.status, 200);
  const oldEntry = await fetch(`${base}/deck`);
  assert.equal(oldEntry.status, 404, '旧 /deck 入口不应再被提供');
  const oldApp = await fetch(`${base}/deck/js/app.js`);
  assert.equal(oldApp.status, 404, '旧前端 app.js 不应再被提供');
  const oldCss = await fetch(`${base}/deck/css/app.css`);
  assert.equal(oldCss.status, 404, '旧前端 app.css 不应再被提供');
}

async function login(base) {
  const response = await fetch(`${base}/api/v1/auth/login`, {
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
  const me = await fetch(`${base}/api/v1/auth/me`, { headers: { cookie } });
  assert.equal(me.status, 200);
  assert.equal((await me.json()).data.authenticated, true);
  const apiPaths = [
    '/api/v1/resources',
    '/api/v1/aggregates',
    '/api/v1/settings',
    '/api/v1/hosts',
    '/api/v1/mcp/servers',
    '/api/v1/monitors',
    '/api/v1/tvbox-checks/summary',
    '/api/v1/ai/usage',
    '/api/v1/settings/ai-holidays',
  ];
  for (const pathname of apiPaths) {
    const response = await fetch(`${base}${pathname}`, { headers: { cookie } });
    const text = await response.text();
    assert.equal(response.status, 200, `${pathname} 返回 ${response.status}：${text}`);
    assert.doesNotThrow(() => JSON.parse(text), `${pathname} 未返回 JSON：${text}`);
  }
}

const SYNC_HINT = '请用 node scripts/release.mjs <版本> --write 同步全部版本位点';

function syncMessage(site) {
  return `版本位点未同步：${site} 与 package.json 版本 ${PKG_VERSION} 不一致；${SYNC_HINT}`;
}

test('版本来源：src/infra/config.js 读取 package.json，server.js 无第二份字面量', async () => {
  assert.match(
    PKG_VERSION,
    /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/,
    'package.json 版本应为 semver（允许预发布/构建元数据）',
  );
  const { VERSION } = await import('../src/infra/config.js');
  assert.equal(VERSION, PKG_VERSION, 'src/infra/config.js VERSION 应等于 package.json 版本');
  const server = read('server.js');
  assert.doesNotMatch(server, /const VERSION =/, 'server.js 不得保留第二份版本字面量');
  const doc = read('docs', 'ai-model-types.md');
  assert.match(doc, /# AI 模型类型与全类型网关/, '缺少 AI 模型类型文档');
});

test('版本位点一致性：package-lock.json 根与 packages[""]', () => {
  const lock = JSON.parse(read('package-lock.json'));
  assert.equal(lock.version, PKG_VERSION, syncMessage('package-lock.json 根 version'));
  assert.equal(
    lock.packages[''].version,
    PKG_VERSION,
    syncMessage('package-lock.json packages[""].version'),
  );
});

test('版本位点一致性：README 当前版本', () => {
  const pattern = new RegExp(`当前版本：\\*\\*${escapeRe(PKG_VERSION)}\\*\\*`);
  assert.match(read('README.md'), pattern, syncMessage('README.md「当前版本：**x**」'));
});

test('版本位点一致性：mcp-server 兜底版本', () => {
  // mcp-server 的兜底版本必须同步，避免 package.json 读取失败时 MCP initialize 返回旧版本。
  const pattern = new RegExp(`packageInfo\\.version \\|\\| '${escapeRe(PKG_VERSION)}'`);
  assert.match(
    read('src', 'modules', 'mcp-server', 'core', 'constants.js'),
    pattern,
    syncMessage("src/modules/mcp-server/core/constants.js 兜底 packageInfo.version || 'x'"),
  );
});

test('版本位点一致性：CHANGELOG 当前版本段', () => {
  // 2026-11-13 文档规范化：版本历史迁至 CHANGELOG.md，README 只保留“当前版本”。
  const pattern = new RegExp(`^### ${escapeRe(PKG_VERSION)}（\\d{4}-\\d{2}-\\d{2}）$`, 'm');
  assert.match(
    read('CHANGELOG.md'),
    pattern,
    syncMessage('CHANGELOG.md 当前版本段「### x（YYYY-MM-DD）」'),
  );
});

test('CHANGELOG 保留历史版本段', () => {
  const changelog = read('CHANGELOG.md');
  // 历史版本：以下为已发布版本段，发版后必须保留且不改写。
  const history = [
    ['2.4.4', '2026-11-13'], // 历史版本
    ['2.4.3', '2026-11-13'], // 历史版本
    ['2.4.2', '2026-11-13'], // 历史版本
    ['2.4.1', '2026-11-13'], // 历史版本
    ['2.4.0', '2026-11-13'], // 历史版本
    ['2.3.2', '2026-11-12'], // 历史版本
    ['2.3.1', '2026-11-12'], // 历史版本
    ['2.3.0', '2026-11-12'], // 历史版本
    ['2.2.1', '2026-11-12'], // 历史版本
    ['2.2.0', '2026-11-12'], // 历史版本
    ['2.1.0', '2026-11-11'], // 历史版本
    ['2.0.0', '2026-11-11'], // 历史版本
    ['1.34.1', '2026-11-09'], // 历史版本
    ['1.34.0', '2026-11-09'], // 历史版本
    ['1.33.1', '2026-11-09'], // 历史版本
    ['1.33.0', '2026-11-08'], // 历史版本
    ['1.32.2', '2026-11-08'], // 历史版本
    ['1.32.1', '2026-11-08'], // 历史版本
    ['1.32.0', '2026-11-08'], // 历史版本
    ['1.30.1', '2026-11-07'], // 历史版本
  ];
  for (const [version, date] of history) {
    assert.ok(
      changelog.includes(`### ${version}（${date}）`),
      `CHANGELOG 缺少 ${version} 历史小节`,
    );
  }
});

test('本地启动后 /health 与根路径 Vite 前端入口可加载', async () => {
  const indexFile = path.join(root, 'public', 'index.html');
  assert.ok(fs.existsSync(indexFile), '缺少 public/index.html，请先运行 npm run build:web');
  const indexHtml = fs.readFileSync(indexFile, 'utf8');
  assert.match(indexHtml, /<div id="root"><\/div>/, 'index.html 缺少 React 挂载点');
  // 4.1 起前端从根路径提供：首屏脚本/样式只允许 /assets/* 或相对路径，不得出现 /deck。
  assert.doesNotMatch(indexHtml, /\/deck/, 'index.html 不得包含 /deck 前缀');
  const scriptSrcs = [...indexHtml.matchAll(/<script[^>]*\bsrc="([^"]+)"/g)].map(
    (match) => match[1],
  );
  const styleHrefs = [
    ...indexHtml.matchAll(/<link[^>]*\brel="stylesheet"[^>]*\bhref="([^"]+)"/g),
  ].map((match) => match[1]);
  assert.ok(scriptSrcs.length > 0, 'index.html 缺少 script');
  assert.ok(styleHrefs.length > 0, 'index.html 缺少 stylesheet');
  for (const ref of [...scriptSrcs, ...styleHrefs]) {
    assert.doesNotMatch(ref, /\/deck/, `index.html 资源不得含 /deck：${ref}`);
    assert.ok(
      /^(?:\.\/|\/)?assets\//.test(ref) || !ref.startsWith('/'),
      `index.html 资源只能是 /assets/* 或相对路径：${ref}`,
    );
  }
  assert.match(indexHtml, /src="(?:\.\/)?theme-init\.js"/, 'index.html 缺少 theme-init');
  const entry = scriptSrcs.find((ref) => /\.js$/.test(ref) && !ref.endsWith('theme-init.js'));
  assert.ok(entry, 'index.html 缺少 Vite 入口 bundle');
  const stylesheet = styleHrefs.find((ref) => /\.css$/.test(ref));
  assert.ok(stylesheet, 'index.html 缺少 Vite 样式 bundle');

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-w4-version-'));
  generateSecretKey(path.join(dataDir, 'secret.key'));
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  let log = '';
  let child = null;
  try {
    child = startServer(dataDir, port, (chunk) => {
      log += chunk;
    });
    await waitForReady(child, base, () => log);
    await assertHealthAndFrontend(base, entry, stylesheet);
    const cookie = await login(base);
    await assertApis(base, cookie);
  } finally {
    await stopServer(child);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
