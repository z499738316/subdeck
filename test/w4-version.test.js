/**
 * W4 版本收尾（AC-V-01）：
 * - package.json / server.js / public/js/app.js 两处 / README 当前版本必须一致；
 * - 本地启动 server.js 后 /health 必须返回同一版本；
 * - 登录页与前端入口静态文件可加载。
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
const EXPECTED_VERSION = '1.34.1';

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

test('版本号在 package.json / src/infra/config.js / app.js 两处 / README 中一致', async () => {
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.version, EXPECTED_VERSION, 'package.json 版本不正确');

  const { VERSION } = await import('../src/infra/config.js');
  assert.equal(VERSION, EXPECTED_VERSION, 'src/infra/config.js VERSION 不正确');
  const server = read('server.js');
  assert.doesNotMatch(server, /const VERSION =/, 'server.js 不得保留第二份版本字面量');

  const app = read('public', 'js', 'app.js');
  const appVersions = [...app.matchAll(/version(?::| =) '([^']+)'/g)].map((match) => match[1]);
  assert.ok(appVersions.includes(EXPECTED_VERSION), 'public/js/app.js 运行时版本不正确');
  assert.ok(
    appVersions.filter((value) => value === EXPECTED_VERSION).length >= 2,
    'public/js/app.js 应有两处当前版本'
  );

  const readme = read('README.md');
  assert.match(readme, /当前版本：\*\*1\.34\.1\*\*/, 'README 当前版本不正确');
  assert.match(readme, /### 1\.34\.1（2026-11-09）/, 'README 缺少 1.34.1 小节');
  assert.match(readme, /### 1\.34\.0（2026-11-09）/, 'README 缺少 1.34.0 历史小节');
  assert.match(readme, /### 1\.33\.1（2026-11-09）/, 'README 缺少 1.33.1 小节');
  assert.match(readme, /### 1\.33\.0（2026-11-08）/, 'README 缺少 1.33.0 历史小节');
  assert.match(readme, /### 1\.32\.2（2026-11-08）/, 'README 缺少 1.32.2 历史小节');
  assert.match(readme, /### 1\.32\.1（2026-11-08）/, 'README 缺少 1.32.1 历史小节');
  assert.match(readme, /### 1\.32\.0（2026-11-08）/, 'README 缺少 1.32.0 历史小节');
  assert.match(readme, /### 1\.30\.1（2026-11-07）/, 'README 缺少 1.30.1 历史小节');

  // mcp-server 的兜底版本与文档必须同步，避免 MCP initialize 返回旧版本。
  const mcpServer = read('src', 'mcp-server.js');
  assert.match(mcpServer, /packageInfo\.version \|\| '1\.34\.1'/, 'mcp-server 兜底版本不正确');
  const doc = read('docs', 'ai-model-types.md');
  assert.match(doc, /# AI 模型类型与全类型网关（1\.34\.1）/, '缺少 1.34.1 类型文档');
});

test('本地启动后 /health 与登录页、前端入口可加载', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-w4-version-'));
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  let child = null;
  let log = '';

  try {
    child = spawn(process.execPath, ['--no-warnings', 'server.js'], {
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
    child.stdout.on('data', (chunk) => {
      log += chunk;
    });
    child.stderr.on('data', (chunk) => {
      log += chunk;
    });

    const deadline = Date.now() + 30_000;
    let ready = false;
    while (Date.now() < deadline) {
      if (child.exitCode !== null) {
        throw new Error(`临时服务提前退出（${child.exitCode}）：\n${log}`);
      }
      try {
        const response = await fetch(`${base}/api/auth/me`);
        if (response.ok) {
          ready = true;
          break;
        }
      } catch {
        /* 等就绪 */
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(ready, `临时服务未就绪：\n${log}`);

    const health = await fetch(`${base}/health`);
    assert.equal(health.status, 200);
    assert.equal(health.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await health.json(), { status: 'ok', version: EXPECTED_VERSION });

    const page = await fetch(`${base}/`);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /Sub-Deck/);

    const app = await fetch(`${base}/js/app.js`);
    assert.equal(app.status, 200);
    assert.match(await app.text(), /let version = '1\.34\.1'/);

    const css = await fetch(`${base}/css/app.css`);
    assert.equal(css.status, 200);

    // ADMIN_PASSWORD 已在启动时初始化管理员；登录后验证主页面依赖的 API 均可访问。
    const login = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'w4-smoke-password-123' }),
    });
    assert.equal(login.status, 200, await login.text());
    const cookie = login.headers
      .getSetCookie()
      .map((item) => item.split(';')[0])
      .join('; ');
    assert.ok(cookie, '登录应返回会话 Cookie');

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
  } finally {
    if (child && child.exitCode === null) {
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
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
