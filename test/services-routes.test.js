import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { SERVICES_TABS, renderServicesPage } from '../public/js/services-page.js';

/*
 * 接入与状态（#/services/family|mcp|mcp-aggregations|clients）路由级回归。
 *
 * 背景：1.30.0 验收发现 app.js 以 `renderServicesPage(page, { ... })` 调用，
 * 而渲染器曾按 `({ page, ... })` 解构第一个参数，导致三个路由整页空白。
 * 这里不再只做源码正则：第一条用例按 app.js 的真实调用形态直接执行渲染器，
 * 第二条用例在真实 Chromium 里通过 app.js 路由加载四个页面，覆盖
 * 390/820/1440 × 深浅色、tab 切换与 console error。
 */

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** 1.32.0 四个一级标签各自的页面标题。 */
const TAB_TITLES = {
  family: '接入与状态 · Sub-Deck',
  mcp: 'MCP 服务 · Sub-Deck',
  'mcp-aggregations': 'MCP 聚合 · Sub-Deck',
  clients: '接入与状态 · Sub-Deck',
};

/* ---------------------- 调用约定（无浏览器也能跑） ---------------------- */

function fakeServicesRoot() {
  const stage = { isConnected: false, innerHTML: '' };
  const tabs = {
    addEventListener() {},
    querySelectorAll: () => [],
  };
  const root = {
    innerHTML: '',
    querySelector(selector) {
      if (selector === '.services-tabs') return tabs;
      if (selector === '[data-services-stage]') return stage;
      return null;
    },
  };
  return { root, stage };
}

test('services 渲染器接受 app.js 的位置参数调用形态（回归：整页空白）', async () => {
  const previousDocument = globalThis.document;
  try {
    for (const tab of SERVICES_TABS) {
      const { root, stage } = fakeServicesRoot();
      globalThis.document = { title: '', querySelector: () => root };

      // app.js:1187 的真实调用形态：第一个参数是 DOM 容器。
      const instance = await renderServicesPage(root, { section: tab.id });
      assert.ok(instance, `renderServicesPage 对 ${tab.id} 返回 null，容器未被识别`);
      assert.equal(instance.section, tab.id, `${tab.id} 的激活 tab 不正确`);
      assert.match(root.innerHTML, /接入与状态/, `${tab.id} 未渲染页面标题`);
      assert.match(
        root.innerHTML,
        new RegExp(`data-services-tab="${tab.id}"[^>]*aria-selected="true"`),
        `${tab.id} 的 tab 未标记为选中`
      );
      assert.equal(root.innerHTML.match(/data-services-tab=/g)?.length, SERVICES_TABS.length);
      assert.equal(stage.innerHTML, '', '未连接的 stage 不应挂载子页面');
      assert.equal(
        globalThis.document.title,
        TAB_TITLES[tab.id],
        `${tab.id} 的页面标题不正确`
      );
    }

    // 兼容选择器字符串与旧的单对象形态，避免其它调用方再次回归。
    const bySelector = fakeServicesRoot();
    globalThis.document = {
      title: '',
      querySelector: (selector) => (selector === '#page' ? bySelector.root : null),
    };
    const fromSelector = await renderServicesPage('#page', { section: 'mcp' });
    assert.equal(fromSelector?.section, 'mcp');

    const legacy = fakeServicesRoot();
    globalThis.document = { title: '', querySelector: () => legacy.root };
    const fromObject = await renderServicesPage({ page: legacy.root, section: 'clients' });
    assert.equal(fromObject?.section, 'clients');
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});

/* ---------------------- 真实浏览器 + CDP 工具 ---------------------- */

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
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

function which(name) {
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, name);
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      /* 继续查找 */
    }
  }
  return null;
}

function findChrome() {
  const candidates = [process.env.CHROME_BIN, process.env.CHROME_PATH].filter(Boolean);
  const playwrightRoot = path.join(os.homedir(), '.cache', 'ms-playwright');
  try {
    for (const dir of fs.readdirSync(playwrightRoot)) {
      candidates.push(
        path.join(playwrightRoot, dir, 'chrome-headless-shell-linux64', 'chrome-headless-shell')
      );
      candidates.push(path.join(playwrightRoot, dir, 'chrome-linux', 'chrome'));
    }
  } catch {
    /* 未安装 playwright 浏览器 */
  }
  for (const name of [
    'chromium',
    'chromium-browser',
    'google-chrome',
    'google-chrome-stable',
    'chrome-headless-shell',
  ]) {
    const found = which(name);
    if (found) candidates.push(found);
  }
  return (
    candidates.find((candidate) => {
      try {
        return fs.statSync(candidate).isFile();
      } catch {
        return false;
      }
    }) || null
  );
}

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    ws.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      if (message.id) {
        const pending = this.pending.get(message.id);
        if (!pending) return;
        this.pending.delete(message.id);
        if (message.error) pending.reject(new Error(`${message.error.code}: ${message.error.message}`));
        else pending.resolve(message.result);
        return;
      }
      for (const listener of this.listeners.get(message.method) || []) listener(message.params);
    });
  }

  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', () => reject(new Error('CDP websocket error')), { once: true });
    });
    return new CDP(ws);
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  on(method, handler) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(handler);
  }

  close() {
    try {
      this.ws.close();
    } catch {
      /* ignore */
    }
  }
}

const chromePath = findChrome();

const SECTIONS = [
  { id: 'family', marker: '[data-family-section]' },
  { id: 'mcp', marker: '[data-mcp-section]' },
  { id: 'mcp-aggregations', marker: '[data-mcp-agg-section]' },
  { id: 'clients', marker: '[data-clients-section]' },
];

const VIEWPORTS = [
  { width: 390, height: 844 },
  { width: 820, height: 1180 },
  { width: 1440, height: 900 },
];

test(
  'AC-D11-05/AC-D7-05/AC-D9 services 路由真实 DOM：四个路由 × 390/820/1440 × 深浅色',
  { skip: chromePath ? false : '未找到 Chrome；设置 CHROME_BIN 后重跑', timeout: 180_000 },
  async (t) => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-services-routes-'));
    const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-services-chrome-'));
    const exceptions = [];
    const consoleErrors = [];
    let server = null;
    let chrome = null;
    let cdp = null;
    let base = '';
    const matrix = [];

    const evalJs = async (expression) => {
      const result = await cdp.send('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
        userGesture: true,
      });
      if (result.exceptionDetails) {
        const description =
          result.exceptionDetails.exception?.description || result.exceptionDetails.text || 'eval failed';
        throw new Error(`EVAL: ${description}`);
      }
      return result.result.value;
    };

    const waitFor = async (expression, { timeout = 15_000, label = expression } = {}) => {
      const started = Date.now();
      let lastError = null;
      while (Date.now() - started < timeout) {
        try {
          if (await evalJs(expression)) return;
        } catch (err) {
          lastError = err;
        }
        await sleep(100);
      }
      const details = exceptions.length ? `；页面异常：${exceptions.join(' | ')}` : '';
      throw new Error(
        `等待超时：${label}${lastError ? `（${lastError.message}）` : ''}${details}`
      );
    };

    const navigate = async (url, waitExpression) => {
      await cdp.send('Page.navigate', { url });
      await waitFor('document.readyState === "complete"', {
        timeout: 20_000,
        label: 'readyState complete',
      });
      if (waitExpression) await waitFor(waitExpression, { label: waitExpression });
    };

    const pageFetch = (pathname, options = {}) =>
      evalJs(`(async () => {
        const res = await fetch(${JSON.stringify(pathname)}, {
          method: ${JSON.stringify(options.method || 'GET')},
          headers: ${JSON.stringify(options.body ? { 'Content-Type': 'application/json' } : {})},
          body: ${options.body ? JSON.stringify(JSON.stringify(options.body)) : 'undefined'}
        });
        const text = await res.text();
        let data = null;
        try { data = text ? JSON.parse(text) : null; } catch { data = null; }
        return { status: res.status, data, text };
      })()`);

    const servicesHash = (section) => `#/services/${section}`;

    const assertRendered = async (mode, viewport, section) => {
      const info = await evalJs(`(() => {
        const page = document.querySelector('#page');
        const active = page ? page.querySelector('.services-tab[aria-selected="true"]') : null;
        const stage = page ? page.querySelector('[data-services-stage]') : null;
        return {
          hash: location.hash,
          h1: page && page.querySelector('h1') ? page.querySelector('h1').textContent.trim() : '',
          htmlLength: page ? page.innerHTML.length : 0,
          tabs: page ? page.querySelectorAll('.services-tab').length : 0,
          activeTab: active ? active.dataset.servicesTab : '',
          stage: !!stage,
          section: !!(page && page.querySelector(${JSON.stringify(section.marker)})),
          theme: document.documentElement.dataset.theme,
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
          bodyText: page ? page.innerText.slice(0, 300) : ''
        };
      })()`);
      const where = `${section.id} @ ${viewport.width}px ${mode}`;
      assert.equal(info.hash, servicesHash(section.id), `${where}: hash 未落到 services 路由`);
      assert.ok(info.htmlLength > 0, `${where}: #page 为空（整页空白回归）`);
      assert.equal(info.h1, '接入与状态', `${where}: 页面标题缺失`);
      assert.equal(info.tabs, SERVICES_TABS.length, `${where}: tab 数量应为 ${SERVICES_TABS.length}`);
      assert.equal(info.activeTab, section.id, `${where}: 激活 tab 不正确`);
      assert.equal(info.stage, true, `${where}: services-stage 缺失`);
      assert.equal(info.section, true, `${where}: ${section.id} 区块未挂载`);
      assert.equal(info.theme, mode, `${where}: 主题未按预期应用`);
      assert.ok(
        info.scrollWidth <= info.innerWidth + 1,
        `${where}: 出现横向滚动（scrollWidth=${info.scrollWidth}, innerWidth=${info.innerWidth}）`
      );
      matrix.push({ mode, width: viewport.width, section: section.id, ...info });
      return info;
    };

    try {
      const port = await freePort();
      base = `http://127.0.0.1:${port}`;
      server = spawn(process.execPath, ['--no-warnings', 'server.js'], {
        cwd: rootDir,
        env: {
          ...process.env,
          DATA_DIR: dataDir,
          PORT: String(port),
          HOST: '127.0.0.1',
          SUBSTORE_EMBEDDED: 'false',
          ADMIN_PASSWORD: '',
          AI_THINKING_MODE: 'off',
          PROXY_SECRET: '',
        },
        stdio: ['ignore', 'ignore', 'pipe'],
        windowsHide: true,
      });
      let serverError = '';
      server.stderr.on('data', (chunk) => {
        serverError += chunk;
      });
      for (let i = 0; i < 300; i += 1) {
        try {
          const response = await fetch(`${base}/health`);
          if (response.ok) break;
        } catch {
          /* 等待启动 */
        }
        if (server.exitCode !== null) throw new Error(`临时服务提前退出：${serverError}`);
        await sleep(100);
        if (i === 299) throw new Error(`临时服务未就绪：${serverError}`);
      }

      const debugPort = await freePort();
      chrome = spawn(
        chromePath,
        [
          '--headless',
          '--no-sandbox',
          '--disable-gpu',
          '--disable-dev-shm-usage',
          '--no-proxy-server',
          '--no-first-run',
          '--no-default-browser-check',
          `--remote-debugging-port=${debugPort}`,
          `--user-data-dir=${profileDir}`,
          'about:blank',
        ],
        { detached: true, stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true }
      );
      let targets = null;
      for (let i = 0; i < 200; i += 1) {
        try {
          const response = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
          if (response.ok) {
            targets = await response.json();
            if (targets.some((item) => item.type === 'page' && item.webSocketDebuggerUrl)) break;
          }
        } catch {
          /* 等待浏览器启动 */
        }
        await sleep(100);
        if (i === 199) throw new Error('Chrome DevTools 未就绪');
      }
      const target = targets.find((item) => item.type === 'page' && item.webSocketDebuggerUrl);
      assert.ok(target, 'Chrome 没有可用的页面 target');
      cdp = await CDP.connect(target.webSocketDebuggerUrl);
      cdp.on('Runtime.exceptionThrown', (params) => {
        exceptions.push(
          params.exceptionDetails?.exception?.description ||
            params.exceptionDetails?.text ||
            'exception'
        );
      });
      cdp.on('Runtime.consoleAPICalled', (params) => {
        if (params.type !== 'error') return;
        consoleErrors.push(
          (params.args || []).map((arg) => arg.value ?? arg.description ?? arg.type).join(' ')
        );
      });
      await cdp.send('Page.enable');
      await cdp.send('Runtime.enable');

      const setup = await fetch(`${base}/api/auth/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: 'uiservicestest',
          password: 'ui-services-password-123',
        }),
      });
      assert.equal(setup.status, 201, `初始化管理员失败：${setup.status} ${await setup.text()}`);
      await navigate(`${base}/deck/`, "document.querySelector('#login-form')");
      const login = await pageFetch('/deck/api/auth/login', {
        method: 'POST',
        body: { username: 'uiservicestest', password: 'ui-services-password-123' },
      });
      assert.equal(login.status, 200, `登录失败：${login.status} ${login.text}`);

      /* 侧栏入口：「接入与状态」可直达家庭服务。 */
      await navigate(`${base}/deck/?t=${Date.now()}#/`, "document.querySelector('[data-services-nav]')");
      await evalJs("document.querySelector('[data-services-nav]').click(); true");
      await waitFor("document.querySelector('#page .services-page')", {
        label: '侧栏进入接入与状态',
      });
      await waitFor("document.querySelector('[data-family-section]')", {
        label: '侧栏进入后默认家庭服务区块',
      });
      assert.equal(await evalJs('location.hash'), '#/services/family');

      /* tab 切换：家庭服务 → MCP → 客户端接入，地址栏同步且旧区块销毁。 */
      await evalJs("document.querySelector('[data-services-tab=\"mcp\"]').click(); true");
      await waitFor("document.querySelector('[data-mcp-section]')", { label: '切换 MCP 区块' });
      await waitFor("document.querySelector('[data-family-section]') === null", {
        label: '切换后卸载家庭服务区块',
      });
      assert.equal(await evalJs('location.hash'), '#/services/mcp');
      assert.equal(
        await evalJs(
          "document.querySelector('.services-tab[aria-selected=\"true\"]').dataset.servicesTab"
        ),
        'mcp'
      );

      await evalJs("document.querySelector('[data-services-tab=\"clients\"]').click(); true");
      await waitFor("document.querySelector('[data-clients-section]')", {
        label: '切换客户端接入区块',
      });
      await waitFor("document.querySelector('[data-mcp-section]') === null", {
        label: '切换后卸载 MCP 区块',
      });
      assert.equal(await evalJs('location.hash'), '#/services/clients');

      await evalJs(
        "document.querySelector('[data-services-tab=\"mcp-aggregations\"]').click(); true"
      );
      await waitFor("document.querySelector('[data-mcp-agg-section]')", {
        label: '切换 MCP 聚合区块',
      });
      await waitFor("document.querySelector('[data-clients-section]') === null", {
        label: '切换后卸载客户端接入区块',
      });
      assert.equal(await evalJs('location.hash'), '#/services/mcp-aggregations');

      await evalJs("document.querySelector('[data-services-tab=\"family\"]').click(); true");
      await waitFor("document.querySelector('[data-family-section]')", {
        label: '切回家庭服务区块',
      });
      assert.equal(await evalJs('location.hash'), '#/services/family');

      /* 路由矩阵：直接打开四个路由。 */
      for (const mode of ['light', 'dark']) {
        await evalJs(`localStorage.setItem('subdeck:theme', ${JSON.stringify(mode)}); true`);
        for (const viewport of VIEWPORTS) {
          await cdp.send('Emulation.setDeviceMetricsOverride', {
            width: viewport.width,
            height: viewport.height,
            deviceScaleFactor: 1,
            mobile: false,
          });
          for (const section of SECTIONS) {
            await navigate(
              `${base}/deck/?t=${Date.now()}-${mode}-${viewport.width}-${section.id}${servicesHash(section.id)}`,
              "document.querySelector('#page .services-page')"
            );
            await waitFor(`document.querySelector(${JSON.stringify(section.marker)})`, {
              label: `${section.id} 区块挂载 @ ${viewport.width} ${mode}`,
            });
            await assertRendered(mode, viewport, section);
          }
        }
      }

      assert.equal(matrix.length, VIEWPORTS.length * 2 * SECTIONS.length);
      assert.deepEqual(consoleErrors, [], `console error：${consoleErrors.join(' | ')}`);
      assert.deepEqual(exceptions, [], `未捕获异常：${exceptions.join(' | ')}`);
      t.diagnostic(
        `services 路由真实 DOM 通过：${matrix.length} 个组合（${SECTIONS.length} 路由 × 3 视口 × 深浅色），无横向滚动、无 console error`
      );
    } finally {
      if (cdp) cdp.close();
      if (chrome) {
        try {
          process.kill(-chrome.pid, 'SIGKILL');
        } catch {
          try {
            chrome.kill('SIGKILL');
          } catch {
            /* ignore */
          }
        }
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, 3000);
          chrome.once('exit', () => {
            clearTimeout(timer);
            resolve();
          });
        });
      }
      if (server) {
        server.kill('SIGTERM');
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, 5000);
          server.once('exit', () => {
            clearTimeout(timer);
            resolve();
          });
        });
      }
      fs.rmSync(dataDir, { recursive: true, force: true });
      fs.rmSync(profileDir, { recursive: true, force: true });
    }
  }
);
