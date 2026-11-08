import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  SERVICES_TABS,
  normalizeServicesSection,
  renderServicesPage,
} from '../public/js/services-page.js';

/*
 * 接入与状态（#/services/family|clients）与 MCP 新信息架构的路由级回归。
 *
 * 1.32.0 把资源层 MCP 移到「资源配置」(#/mcp)，把 MCP 聚合移到「聚合配置」
 * (#/aggregates?kind=mcp，详情 #/aggregates/mcp/<id>)；「接入与状态」只保留
 * 家庭服务与客户端接入。旧地址必须静默改写：
 *   #/services/mcp                    -> #/mcp
 *   #/services/mcp-aggregations       -> #/aggregates?kind=mcp
 *   #/services/mcp-aggregations/<id>  -> #/aggregates/mcp/<id>
 *   非法 id                            -> #/aggregates?kind=mcp + 提示
 *
 * 第一条用例按 app.js 的真实调用形态直接执行渲染器；第二条在真实 Chromium
 * 里覆盖 tab 切换、旧地址跳转、新建入口与四条主路由 × 390/820/1440 × 深浅色。
 */

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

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

test('services 渲染器只保留两个标签并接受 app.js 的位置参数调用形态', async () => {
  assert.deepEqual(
    SERVICES_TABS.map((tab) => tab.id),
    ['family', 'clients'],
    '「接入与状态」只应有家庭服务与客户端接入两个标签'
  );
  assert.equal(normalizeServicesSection('mcp'), 'family', '旧 mcp 标签应回退到家庭服务');
  assert.equal(
    normalizeServicesSection('mcp-aggregations'),
    'family',
    '旧 mcp-aggregations 标签应回退到家庭服务'
  );

  const previousDocument = globalThis.document;
  try {
    for (const tab of SERVICES_TABS) {
      const { root, stage } = fakeServicesRoot();
      globalThis.document = { title: '', querySelector: () => root };

      // app.js 的真实调用形态：第一个参数是 DOM 容器。
      const instance = await renderServicesPage(root, { section: tab.id });
      assert.ok(instance, `renderServicesPage 对 ${tab.id} 返回 null，容器未被识别`);
      assert.equal(instance.section, tab.id, `${tab.id} 的激活 tab 不正确`);
      assert.match(root.innerHTML, /接入与状态/, `${tab.id} 未渲染页面标题`);
      assert.doesNotMatch(root.innerHTML, /data-services-tab="mcp"/, '不应再出现 MCP 标签');
      assert.match(
        root.innerHTML,
        new RegExp(`data-services-tab="${tab.id}"[^>]*aria-selected="true"`),
        `${tab.id} 的 tab 未标记为选中`
      );
      assert.equal(root.innerHTML.match(/data-services-tab=/g)?.length, SERVICES_TABS.length);
      assert.equal(stage.innerHTML, '', '未连接的 stage 不应挂载子页面');
      assert.equal(globalThis.document.title, '接入与状态 · Sub-Deck');
    }

    // 兼容选择器字符串与旧的单对象形态，避免其它调用方再次回归。
    const bySelector = fakeServicesRoot();
    globalThis.document = {
      title: '',
      querySelector: (selector) => (selector === '#page' ? bySelector.root : null),
    };
    const fromSelector = await renderServicesPage('#page', { section: 'clients' });
    assert.equal(fromSelector?.section, 'clients');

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

/** 1.32.0 四条主路由：两条接入与状态 + 资源 MCP + MCP 聚合。 */
const ROUTES = [
  {
    id: 'services-family',
    hash: '#/services/family',
    title: '接入与状态 · Sub-Deck',
    h1: '接入与状态',
    nav: '[data-services-nav]',
    wait: "document.querySelector('[data-family-section]')",
  },
  {
    id: 'services-clients',
    hash: '#/services/clients',
    title: '接入与状态 · Sub-Deck',
    h1: '接入与状态',
    nav: '[data-services-nav]',
    wait: "document.querySelector('[data-clients-section]')",
  },
  {
    id: 'mcp-resources',
    hash: '#/mcp',
    title: 'MCP · Sub-Deck',
    h1: '资源配置',
    nav: '[data-resources-nav]',
    wait:
      "document.querySelector('[data-mcp-resource-host] [data-mcp-builtin]:not(.mcp-builtin-skeleton)') && document.querySelector('[data-mcp-card]') && !document.querySelector('.mcp-resource-loading')",
  },
  {
    id: 'mcp-aggregates',
    hash: '#/aggregates?kind=mcp',
    title: 'MCP 聚合 · Sub-Deck',
    h1: '聚合配置',
    nav: '[data-aggregates-nav]',
    wait:
      "document.querySelector('[data-agg-filter=\"mcp\"][aria-pressed=\"true\"]') && document.querySelector('[data-mcp-agg-card]') && !document.querySelector('.mcp-agg-loading')",
  },
];

const VIEWPORTS = [
  { width: 390, height: 844 },
  { width: 820, height: 1180 },
  { width: 1440, height: 900 },
];

test(
  'A51/A52/A53/T36/T37 新 IA 路由真实 DOM：MCP 资源、MCP 聚合、旧地址跳转与两标签接入页',
  { skip: chromePath ? false : '未找到 Chrome；设置 CHROME_BIN 后重跑', timeout: 240_000 },
  async (t) => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-services-routes-'));
    const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-services-chrome-'));
    const exceptions = [];
    const consoleErrors = [];
    const matrix = [];
    let server = null;
    let chrome = null;
    let cdp = null;
    let base = '';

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

    const freshUrl = (label, hash) => `${base}/deck/?t=${Date.now()}-${label}${hash}`;

    const readPage = () =>
      evalJs(`(() => {
        const page = document.querySelector('#page');
        const activeResourceTab = page ? page.querySelector('#filter-tabs .tab[aria-selected="true"]') : null;
        const chips = page ? [...page.querySelectorAll('[data-agg-filter]')] : [];
        const serviceTabs = page ? [...page.querySelectorAll('[data-services-tab]')] : [];
        return {
          hash: location.hash,
          title: document.title,
          h1: page && page.querySelector('h1') ? page.querySelector('h1').textContent.trim() : '',
          htmlLength: page ? page.innerHTML.length : 0,
          navActive: !!document.querySelector(${JSON.stringify(
            '.nav-item.active'
          )}),
          serviceTabs: serviceTabs.length,
          serviceTabIds: serviceTabs.map((el) => el.dataset.servicesTab),
          serviceActive:
            (page && page.querySelector('.services-tab[aria-selected="true"]')?.dataset.servicesTab) || '',
          resourceTabs: page ? page.querySelectorAll('#filter-tabs [data-tab]').length : 0,
          resourceActive: activeResourceTab ? activeResourceTab.dataset.tab : '',
          mcpTabCount:
            (page && page.querySelector('#filter-tab-mcp .tab-count')?.textContent.trim()) || '',
          resourceNavCount:
            document.querySelector('#nav-resource-count')?.textContent.trim() || '',
          aggChips: chips.length,
          aggPressed: chips
            .filter((el) => el.getAttribute('aria-pressed') === 'true')
            .map((el) => el.dataset.aggFilter),
          mcpBuiltin: !!(page && page.querySelector('[data-mcp-builtin]')),
          mcpCards: page ? page.querySelectorAll('[data-mcp-card]').length : 0,
          mcpAggCards: page ? page.querySelectorAll('[data-mcp-agg-card]').length : 0,
          theme: document.documentElement.dataset.theme,
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
          bodyText: page ? page.innerText.slice(0, 300) : '',
        };
      })()`);

    const assertRendered = async (mode, viewport, route) => {
      const info = await readPage();
      const where = `${route.id} @ ${viewport.width}px ${mode}`;
      assert.equal(info.hash, route.hash, `${where}: hash 未落到新路由`);
      assert.ok(info.htmlLength > 0, `${where}: #page 为空（整页空白回归）`);
      assert.equal(info.title, route.title, `${where}: 页面标题不正确`);
      assert.equal(info.h1, route.h1, `${where}: 页面 H1 不正确`);
      assert.equal(info.navActive, true, `${where}: 侧栏入口未高亮`);
      assert.equal(
        await evalJs(
          `document.querySelector(${JSON.stringify(route.nav)})?.classList.contains('active') === true`
        ),
        true,
        `${where}: 侧栏高亮不是 ${route.nav}`
      );
      assert.equal(info.theme, mode, `${where}: 主题未按预期应用`);
      assert.ok(
        info.scrollWidth <= info.innerWidth + 1,
        `${where}: 出现横向滚动（scrollWidth=${info.scrollWidth}, innerWidth=${info.innerWidth}）`
      );

      if (route.id.startsWith('services-')) {
        assert.equal(info.serviceTabs, 2, `${where}: 接入页应只有 2 个标签`);
        assert.deepEqual(info.serviceTabIds, ['family', 'clients'], `${where}: 标签不是家庭服务/客户端接入`);
        assert.equal(info.serviceActive, route.id.slice('services-'.length), `${where}: 激活标签不正确`);
        assert.equal(info.resourceTabs, 0, `${where}: 不应出现资源筛选标签`);
      } else if (route.id === 'mcp-resources') {
        assert.equal(info.resourceTabs, 9, `${where}: 资源页应有 9 个筛选标签`);
        assert.equal(info.resourceActive, 'mcp', `${where}: MCP 标签未选中`);
        assert.equal(info.mcpTabCount, '2', `${where}: MCP 计数应为内置 1 + 外部 1`);
        assert.equal(info.resourceNavCount, '0', `${where}: MCP 不应计入资源配置导航计数`);
        assert.equal(info.mcpBuiltin, true, `${where}: 内置 subdeck 卡片未显示`);
        assert.equal(info.mcpCards, 1, `${where}: 外部 MCP 卡片未显示`);
        assert.equal(info.serviceTabs, 0, `${where}: 资源页不应渲染接入页标签`);
      } else if (route.id === 'mcp-aggregates') {
        assert.equal(info.aggChips, 8, `${where}: 聚合页应有 8 个类型筛选`);
        assert.deepEqual(info.aggPressed, ['mcp'], `${where}: MCP 聚合筛选未选中`);
        assert.equal(info.mcpAggCards, 1, `${where}: MCP 聚合卡片未显示`);
        assert.equal(info.resourceTabs, 0, `${where}: 聚合页不应出现资源筛选标签`);
      }

      matrix.push({ mode, width: viewport.width, route: route.id, ...info });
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

      /* 测试数据：一个外部 MCP + 一个空 MCP 聚合（0 成员允许存在）。 */
      const mcpServer = await pageFetch('/deck/api/mcp/servers', {
        method: 'POST',
        body: {
          name: '路由测试 MCP',
          slug: 'route-test-mcp',
          transport: 'http',
          url: 'https://mcp.example.com/mcp',
        },
      });
      assert.equal(mcpServer.status, 201, `创建外部 MCP 失败：${mcpServer.status} ${mcpServer.text}`);
      const aggregationCreate = await pageFetch('/deck/api/mcp/aggregations', {
        method: 'POST',
        body: {
          name: '路由测试聚合',
          slug: 'route-test-agg',
          description: '空聚合路由回归',
        },
      });
      assert.equal(
        aggregationCreate.status,
        201,
        `创建 MCP 聚合失败：${aggregationCreate.status} ${aggregationCreate.text}`
      );
      const aggregationId = Number(aggregationCreate.data?.aggregation?.id || 0);
      assert.ok(aggregationId > 0, '创建 MCP 聚合后未返回 id');

      /* 侧栏入口：接入与状态仍默认家庭服务，且只有两个标签。 */
      await navigate(freshUrl('sidebar', '#/'), "document.querySelector('[data-services-nav]')");
      await evalJs("document.querySelector('[data-services-nav]').click(); true");
      await waitFor("document.querySelector('#page .services-page')", {
        label: '侧栏进入接入与状态',
      });
      await waitFor("document.querySelector('[data-family-section]')", {
        label: '侧栏进入后默认家庭服务区块',
      });
      assert.equal(await evalJs('location.hash'), '#/services/family');
      let pageInfo = await readPage();
      assert.equal(pageInfo.serviceTabs, 2, '侧栏进入后应只有两个接入标签');
      assert.equal(await evalJs("document.querySelector('[data-services-tab=\"mcp\"]') === null"), true);

      /* tab 切换：家庭服务 → 客户端接入，地址栏同步且旧区块销毁。 */
      await evalJs("document.querySelector('[data-services-tab=\"clients\"]').click(); true");
      await waitFor("document.querySelector('[data-clients-section]')", {
        label: '切换客户端接入区块',
      });
      await waitFor("document.querySelector('[data-family-section]') === null", {
        label: '切换后卸载家庭服务区块',
      });
      assert.equal(await evalJs('location.hash'), '#/services/clients');
      assert.equal(
        await evalJs(
          "document.querySelector('.services-tab[aria-selected=\"true\"]').dataset.servicesTab"
        ),
        'clients'
      );

      /* 旧地址 #/services/mcp -> #/mcp。 */
      await navigate(
        freshUrl('legacy-resource', '#/services/mcp'),
        "document.querySelector('#filter-tabs [data-tab=\"mcp\"][aria-selected=\"true\"]') && document.querySelector('[data-mcp-card]') && !document.querySelector('.mcp-resource-loading')"
      );
      assert.equal(await evalJs('location.hash'), '#/mcp');
      pageInfo = await readPage();
      assert.equal(pageInfo.title, 'MCP · Sub-Deck');
      assert.equal(pageInfo.resourceTabs, 9);
      assert.equal(pageInfo.resourceActive, 'mcp');
      assert.equal(pageInfo.mcpTabCount, '2');
      assert.equal(pageInfo.mcpBuiltin, true);
      assert.equal(pageInfo.mcpCards, 1);

      /* 旧地址 #/services/mcp-aggregations -> #/aggregates?kind=mcp。 */
      await navigate(
        freshUrl('legacy-aggregates', '#/services/mcp-aggregations'),
        "document.querySelector('[data-agg-filter=\"mcp\"][aria-pressed=\"true\"]') && document.querySelector('[data-mcp-agg-card]') && !document.querySelector('.mcp-agg-loading')"
      );
      assert.equal(await evalJs('location.hash'), '#/aggregates?kind=mcp');
      pageInfo = await readPage();
      assert.equal(pageInfo.title, 'MCP 聚合 · Sub-Deck');
      assert.deepEqual(pageInfo.aggPressed, ['mcp']);
      assert.equal(pageInfo.mcpAggCards, 1);

      /* 旧详情地址 #/services/mcp-aggregations/<id> -> #/aggregates/mcp/<id>。 */
      await navigate(
        freshUrl('legacy-detail', `#/services/mcp-aggregations/${aggregationId}`),
        "document.querySelector('[data-mcp-agg-detail] [data-mcp-agg-summary]')"
      );
      assert.equal(await evalJs('location.hash'), `#/aggregates/mcp/${aggregationId}`);
      const detail = await evalJs(`(() => {
        const section = document.querySelector('[data-mcp-agg-detail]');
        const back = section ? section.querySelector('.mcp-back-link') : null;
        return {
          title: document.title,
          backHref: back ? back.getAttribute('href') : '',
          backText: back ? back.textContent.trim() : '',
          hasKind: !!(section && section.querySelector('.kind-chip.kind-mcp')),
          hasEndpoints: !!(section && section.querySelector('[data-mcp-agg-url]')),
        };
      })()`);
      assert.equal(detail.title, '路由测试聚合 · MCP 聚合 · Sub-Deck');
      assert.equal(detail.backHref, '#/aggregates?kind=mcp');
      assert.match(detail.backText, /返回聚合配置/);
      assert.equal(detail.hasKind, true);
      assert.equal(detail.hasEndpoints, true);

      /* 非法 id：直接回列表并给出提示。 */
      await navigate(
        freshUrl('legacy-invalid', '#/services/mcp-aggregations/not-a-number'),
        "location.hash === '#/aggregates?kind=mcp' && document.querySelector('[data-testid=\"mcp-agg-notice\"]')"
      );
      assert.equal(await evalJs('location.hash'), '#/aggregates?kind=mcp');
      assert.match(
        await evalJs("document.querySelector('[data-testid=\"mcp-agg-notice\"]').innerText"),
        /MCP 聚合不存在或已删除/
      );

      /* 数值但不存在：先进入详情，404 后再回列表并提示。 */
      await navigate(
        freshUrl('legacy-missing', '#/services/mcp-aggregations/999999'),
        "location.hash === '#/aggregates?kind=mcp' && document.querySelector('[data-testid=\"mcp-agg-notice\"]')"
      );
      assert.equal(await evalJs('location.hash'), '#/aggregates?kind=mcp');
      assert.match(
        await evalJs("document.querySelector('[data-testid=\"mcp-agg-notice\"]').innerText"),
        /MCP 聚合不存在或已删除/
      );

      /* 新建入口：通用聚合弹窗里选 MCP 后打开专用编辑器。 */
      await navigate(
        freshUrl('create-entry', '#/aggregates?kind=mcp'),
        "document.querySelector('[data-agg-filter=\"mcp\"][aria-pressed=\"true\"]') && document.querySelector('[data-mcp-agg-card]')"
      );
      await evalJs("document.querySelector('#agg-create').click(); true");
      await waitFor("document.querySelector('[data-agg-kind=\"mcp\"]')", {
        label: '聚合类型选择弹窗',
      });
      await evalJs("document.querySelector('[data-agg-kind=\"mcp\"]').click(); true");
      await waitFor("document.querySelector('[data-mcp-agg-form] [data-mcp-agg-field=\"name\"]')", {
        label: 'MCP 聚合专用编辑器',
      });
      const editor = await evalJs(`(() => {
        const modal = document
          .querySelector('[data-mcp-agg-form] [data-mcp-agg-field="name"]')
          ?.closest('.modal');
        return {
          label: modal ? modal.getAttribute('aria-label') : '',
          hasGenericKind: !!document.querySelector('[data-mcp-agg-form] [name="kind"]'),
          hasEnabled: !!document.querySelector('[data-mcp-agg-field="enabled"]'),
        };
      })()`);
      assert.equal(editor.label, '新建 MCP 聚合');
      assert.equal(editor.hasGenericKind, false);
      assert.equal(editor.hasEnabled, true);
      await evalJs(
        "document.querySelector('[data-mcp-agg-form]')?.closest('.modal-overlay')?.querySelector('[data-modal-close]').click(); true"
      );
      await waitFor("document.querySelector('[data-mcp-agg-form]') === null", {
        label: '关闭 MCP 聚合编辑器',
      });

      /* 主路由矩阵：四条路由 × 3 视口 × 深浅色。 */
      consoleErrors.length = 0;
      for (const mode of ['light', 'dark']) {
        await evalJs(`localStorage.setItem('subdeck:theme', ${JSON.stringify(mode)}); true`);
        for (const viewport of VIEWPORTS) {
          await cdp.send('Emulation.setDeviceMetricsOverride', {
            width: viewport.width,
            height: viewport.height,
            deviceScaleFactor: 1,
            mobile: false,
          });
          for (const route of ROUTES) {
            await navigate(
              freshUrl(`${mode}-${viewport.width}-${route.id}`, route.hash),
              route.wait
            );
            await assertRendered(mode, viewport, route);
          }
        }
      }

      assert.equal(matrix.length, VIEWPORTS.length * 2 * ROUTES.length);
      assert.deepEqual(consoleErrors, [], `console error：${consoleErrors.join(' | ')}`);
      assert.deepEqual(exceptions, [], `未捕获异常：${exceptions.join(' | ')}`);
      t.diagnostic(
        `新 IA 路由真实 DOM 通过：${matrix.length} 个组合（${ROUTES.length} 路由 × 3 视口 × 深浅色），旧地址跳转/非法 id/专用编辑器均已覆盖，无横向滚动、无 console error`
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
