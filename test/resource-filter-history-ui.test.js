import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

/* ---------------------- 真实历史栈运行时（Chrome + CDP） ---------------------- */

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

const FILTER_CASES = [
  { filter: 'all', hash: '#/', tab: 'all', rule: '' },
  { filter: 'rules', hash: '#/rules', tab: 'rules', rule: 'rules' },
  { filter: 'rules:proxy', hash: '#/rules/proxy', tab: 'rules', rule: 'rules:proxy' },
  { filter: 'rules:replace', hash: '#/rules/replace', tab: 'rules', rule: 'rules:replace' },
  { filter: 'rules:toc', hash: '#/rules/toc', tab: 'rules', rule: 'rules:toc' },
  { filter: 'tvbox_json', hash: '#/tvbox', tab: 'tvbox_json', rule: '' },
  { filter: 'legado_book_source', hash: '#/booksources', tab: 'legado_book_source', rule: '' },
  { filter: 'ai_model', hash: '#/ai-models', tab: 'ai_model', rule: '' },
  { filter: 'subscriptions', hash: '#/subscriptions', tab: 'subscriptions', rule: '' },
  { filter: 'raw', hash: '#/generic', tab: 'raw', rule: '' },
];

test(
  '资源配置筛选 URL、页面内返回与历史栈真实 DOM 回归',
  { skip: chromePath ? false : '未找到 Chrome；设置 CHROME_BIN 后重跑', timeout: 300_000 },
  async (t) => {
    const uiDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-filter-routes-ui-'));
    const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-filter-routes-profile-'));
    const exceptions = [];
    const consoleErrors = [];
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
          result.exceptionDetails.exception?.description ||
          result.exceptionDetails.text ||
          'eval failed';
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

    // 带不同 query 的地址强制整页加载，用于模拟刷新/直接粘贴（清空内存来源）。
    const navigateFresh = async (hash, waitExpression) => {
      const url = `${base}/deck/?nav=${Date.now()}-${Math.random().toString(36).slice(2)}${hash || ''}`;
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

    const uiState = () =>
      evalJs(`(() => {
        const activeTab = document.querySelector('#filter-tabs .tab.active');
        const selectedTabs = Array.from(document.querySelectorAll('#filter-tabs [aria-selected="true"]'));
        const ruleGroup = document.querySelector('#rule-subfilter:not([hidden])');
        const activeRule = ruleGroup?.querySelector('[data-rule-filter].active');
        const pressed = Array.from(ruleGroup?.querySelectorAll('[aria-pressed="true"]') || []);
        const grid = document.querySelector('#resource-grid');
        const active = document.activeElement;
        return {
          hash: location.hash,
          activeTab: activeTab?.dataset.tab || '',
          selectedTabs: selectedTabs.map((el) => el.dataset.tab),
          activeRule: activeRule?.dataset.ruleFilter || '',
          pressed: pressed.map((el) => el.dataset.ruleFilter),
          gridLabelledBy: grid?.getAttribute('aria-labelledby') || '',
          focusTab: active?.dataset?.tab || '',
          focusRule: active?.dataset?.ruleFilter || '',
          hasEditor: Boolean(document.querySelector('.editor-page, .ai-model-page')),
          hasList: Boolean(document.querySelector('#filter-tabs')),
          cardCount: document.querySelectorAll('[data-resource-id]').length,
        };
      })()`);

    const navHistory = () => cdp.send('Page.getNavigationHistory');

    const assertFilterUi = async (expected, message) => {
      const snapshot = await uiState();
      assert.equal(snapshot.hash, expected.hash, `${message}: 规范 hash`);
      assert.equal(snapshot.activeTab, expected.tab, `${message}: 主 tab`);
      assert.deepEqual(snapshot.selectedTabs, [expected.tab], `${message}: aria-selected 唯一`);
      assert.equal(
        snapshot.gridLabelledBy,
        `filter-tab-${expected.tab}`,
        `${message}: tabpanel aria-labelledby`
      );
      if (expected.rule) {
        assert.equal(snapshot.activeRule, expected.rule, `${message}: 规则子类型选中`);
        assert.deepEqual(snapshot.pressed, [expected.rule], `${message}: aria-pressed 唯一`);
      } else {
        assert.equal(snapshot.activeRule, '', `${message}: 非规则筛选隐藏子类型选中`);
        assert.deepEqual(snapshot.pressed, [], `${message}: 非规则筛选无 aria-pressed`);
      }
      assert.equal(snapshot.hasEditor, false, `${message}: 应为列表页`);
      return snapshot;
    };

    try {
      const port = await freePort();
      base = `http://127.0.0.1:${port}`;
      server = spawn(process.execPath, ['--no-warnings', 'server.js'], {
        cwd: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'),
        env: {
          ...process.env,
          DATA_DIR: uiDataDir,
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
          params.exceptionDetails?.exception?.description || params.exceptionDetails?.text || 'exception'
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

      const username = 'uiroutes';
      const password = 'ui-routes-password-123';
      const setup = await fetch(`${base}/api/auth/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      assert.equal(setup.status, 201, `初始化管理员失败：${setup.status} ${await setup.text()}`);
      await navigate(`${base}/deck/`, "document.querySelector('#login-form')");
      const login = await pageFetch('/deck/api/auth/login', {
        method: 'POST',
        body: { username, password },
      });
      assert.equal(login.status, 200, `登录失败：${login.status} ${login.text}`);

      const stamp = Date.now();
      const createResource = async (payload) => {
        const response = await pageFetch('/deck/api/resources', {
          method: 'POST',
          body: { description: '', sourceUrl: '', accessToken: '', enabled: true, ...payload },
        });
        assert.equal(
          response.status,
          201,
          `创建资源 ${payload.name} 失败：${response.status} ${response.text}`
        );
        return response.data.resource;
      };

      const proxyRule = await createResource({
        kind: 'rules',
        ruleType: 'proxy',
        name: '代理规则 UI',
        slug: `ui-route-proxy-${stamp}`,
        behavior: 'classical',
        format: 'text',
        interval: 86400,
        content: 'DOMAIN-SUFFIX,a.example,PROXY\n',
      });
      const replaceRule = await createResource({
        kind: 'rules',
        ruleType: 'replace',
        name: '净化规则 UI',
        slug: `ui-route-replace-${stamp}`,
        content: JSON.stringify([{ id: 1, name: '去广告', pattern: '广告', replacement: '' }]),
      });
      await createResource({
        kind: 'rules',
        ruleType: 'toc',
        name: '目录规则 UI',
        slug: `ui-route-toc-${stamp}`,
        content: JSON.stringify([{ id: 2, name: '第 N 章', rule: '第\\S+章.*', example: '第一章' }]),
      });
      await createResource({
        kind: 'tvbox_json',
        name: 'TVBox UI',
        slug: `ui-route-tvbox-${stamp}`,
        content: JSON.stringify({ sites: [{ key: 'demo', name: '示例', type: 0, api: 'http://example.com/api' }] }),
      });
      await createResource({
        kind: 'legado_book_source',
        name: '书源 UI',
        slug: `ui-route-book-${stamp}`,
        content: JSON.stringify([
          {
            bookSourceName: '书源 A',
            bookSourceUrl: 'https://book.example.com',
            enabled: true,
            searchUrl: 'https://book.example.com/search?q={{key}}',
            ruleSearch: { bookList: '.book', name: '.name', bookUrl: 'a@href' },
            ruleBookInfo: { name: '.title' },
            ruleToc: { chapterList: '.chapter', chapterName: 'a', chapterUrl: 'a@href' },
            ruleContent: { content: '#content' },
          },
        ]),
      });
      const aiModel = await createResource({
        kind: 'ai_model',
        name: 'AI 模型 UI',
        slug: `ui-route-ai-${stamp}`,
        ai: {
          endpoints: [{ type: 'anthropic', path: 'v1/messages', method: 'POST' }],
          baseUrl: 'https://api.anthropic.com',
          model: 'claude-test',
          auth: 'none',
          thinkingPolicy: 'auto',
          allowPrivate: false,
        },
      });
      await createResource({
        kind: 'raw',
        name: '通用 UI',
        slug: `ui-route-raw-${stamp}`,
        content: 'hello\n',
      });

      await navigate(
        `${base}/deck/?t=${Date.now()}#/`,
        "document.querySelector('#filter-tabs')"
      );

      /* T-01: 10 个筛选 URL 逐个落位（含规则子类型与 ARIA） */
      for (const item of FILTER_CASES) {
        await evalJs(`location.hash = ${JSON.stringify(item.hash)}; true`);
        await waitFor(
          `location.hash === ${JSON.stringify(item.hash)} && document.querySelector('#filter-tabs .tab.active')?.dataset.tab === ${JSON.stringify(item.tab)}`
        );
        const snapshot = await assertFilterUi(item, `筛选 ${item.filter}`);
        assert.ok(snapshot.cardCount > 0 || item.filter === 'subscriptions', `${item.filter} 有卡片`);
      }

      /* 刷新列表仍保持筛选 */
      for (const item of FILTER_CASES.filter((entry) =>
        ['#/rules/replace', '#/ai-models', '#/generic'].includes(entry.hash)
      )) {
        await evalJs(`location.hash = ${JSON.stringify(item.hash)}; true`);
        await waitFor(`location.hash === ${JSON.stringify(item.hash)}`);
        await cdp.send('Page.reload', { ignoreCache: true });
        await waitFor("document.readyState === 'complete'");
        await waitFor(`document.querySelector('#filter-tabs .tab.active')?.dataset.tab === ${JSON.stringify(item.tab)}`);
        await assertFilterUi(item, `刷新 ${item.filter}`);
      }

      /* 旧 hash 不再兼容：直接打开与站内改 hash 都按未知路由落到全部资源，无提示 */
      for (const legacy of [
        '#/subscriptions/checks',
        '#/substore',
        '#/collections',
        '#/booksources/checks',
      ]) {
        await navigateFresh(legacy, "document.querySelector('#filter-tabs')");
        await waitFor("location.hash === '#/'", { label: `旧地址直接打开 ${legacy}` });
        const legacyState = await assertFilterUi(FILTER_CASES[0], `旧地址直接打开 ${legacy}`);
        assert.ok(legacyState.cardCount > 0, `${legacy} 展示全部资源`);
        assert.equal(
          await evalJs("document.querySelectorAll('.toast-text').length"),
          0,
          `${legacy} 不出现提示`
        );
        assert.equal(
          await evalJs("Boolean(document.querySelector('#bs-summary, [data-bs-open-all]'))"),
          false,
          `${legacy} 不进入书源体检汇总`
        );

        await evalJs(`location.hash = ${JSON.stringify(legacy)}; true`);
        await waitFor("location.hash === '#/'", { label: `站内切换到旧地址 ${legacy}` });
        await assertFilterUi(FILTER_CASES[0], `站内切换到旧地址 ${legacy}`);
      }

      /* 非法值规范化 */
      for (const invalid of ['#/rules/unknown', '#/rules/', '#/ai_model', '#/tvbox_json', '#/foo']) {
        await evalJs(`location.hash = ${JSON.stringify(invalid)}; true`);
        await waitFor("location.hash === '#/'");
        await assertFilterUi(FILTER_CASES[0], `非法值 ${invalid}`);
      }
      await evalJs("location.hash = '#/stats'; true");
      await waitFor("location.hash === '#/stats' && Boolean(document.querySelector('.logs-page'))");

      /* T-10 序列 A：设置 -> 资源配置 -> 切换 tab，后退回设置（tab 不产生历史） */
      await navigateFresh('#/settings', "document.querySelector('.settings-page')");
      const atSettings = await navHistory();
      await evalJs("document.querySelector('[data-resources-nav]').click(); true");
      await waitFor("location.hash === '#/' && Boolean(document.querySelector('#filter-tabs'))");
      await evalJs("document.querySelector('[data-tab=\"rules\"]').click(); true");
      await waitFor("location.hash === '#/rules'");
      await evalJs("document.querySelector('[data-rule-filter=\"rules:replace\"]').click(); true");
      await waitFor("location.hash === '#/rules/replace'");
      const atFiltered = await navHistory();
      assert.equal(atFiltered.entries.length, atSettings.entries.length + 1, '进入资源配置只 push 一次');
      assert.equal(atFiltered.currentIndex, atSettings.currentIndex + 1, 'tab 切换不新增历史');
      await assertFilterUi(FILTER_CASES.find((item) => item.filter === 'rules:replace'), 'tab 切换后');

      /* T-06/T-10 序列 B：进入编辑器 -> 页面内返回精确回子类型 -> 后退回设置，无回退环 */
      const beforeEditor = await navHistory();
      await evalJs(`document.querySelector('[data-resource-id="${replaceRule.id}"]').click(); true`);
      await waitFor(`location.hash === '#/r/${replaceRule.id}' && Boolean(document.querySelector('.editor-page'))`);
      const inEditor = await navHistory();
      assert.equal(inEditor.entries.length, beforeEditor.entries.length + 1, '打开卡片 push 一次');
      assert.equal(inEditor.currentIndex, beforeEditor.currentIndex + 1);
      assert.equal(
        await evalJs("document.querySelector('#back-btn')?.getAttribute('aria-label')"),
        '返回资源列表'
      );
      await evalJs("document.querySelector('#back-btn').click(); true");
      await waitFor("location.hash === '#/rules/replace' && Boolean(document.querySelector('#filter-tabs'))");
      const afterBack = await navHistory();
      assert.equal(afterBack.entries.length, inEditor.entries.length, '页面内返回不新增历史条目');
      assert.equal(afterBack.currentIndex, inEditor.currentIndex - 1, '页面内返回只后退一步');
      const backState = await assertFilterUi(
        FILTER_CASES.find((item) => item.filter === 'rules:replace'),
        '页面内返回'
      );
      assert.equal(backState.focusRule, 'rules:replace', '返回后焦点落到选中子类型');
      await sleep(600);
      assert.equal(await evalJs('location.hash'), '#/rules/replace', '返回后无自动跳转');
      assert.equal((await navHistory()).currentIndex, afterBack.currentIndex, '返回后历史指针稳定');
      await evalJs('history.back(); true');
      await waitFor("location.hash === '#/settings' && Boolean(document.querySelector('.settings-page'))");
      assert.equal(Boolean(await evalJs("document.querySelector('.editor-page')")), false, '不重新进入编辑器');

      /* T-07: 浏览器后退直接回筛选列表 */
      await evalJs("document.querySelector('[data-resources-nav]').click(); true");
      await waitFor("location.hash === '#/'");
      await evalJs("document.querySelector('[data-tab=\"tvbox_json\"]').click(); true");
      await waitFor("location.hash === '#/tvbox'");
      await evalJs("document.querySelector('[data-resource-id]').click(); true");
      await waitFor("Boolean(document.querySelector('.editor-page'))");
      const beforeBrowserBack = await navHistory();
      await evalJs('history.back(); true');
      await waitFor("location.hash === '#/tvbox' && Boolean(document.querySelector('#filter-tabs'))");
      const afterBrowserBack = await navHistory();
      assert.equal(afterBrowserBack.currentIndex, beforeBrowserBack.currentIndex - 1);
      await assertFilterUi(FILTER_CASES.find((item) => item.filter === 'tvbox_json'), '浏览器后退');
      await evalJs('history.forward(); true');
      await waitFor("Boolean(document.querySelector('.editor-page'))");

      /* T-09: 直接打开/刷新编辑器无来源，按资源类型兜底 push */
      await navigateFresh(`#/r/${replaceRule.id}`, "Boolean(document.querySelector('.editor-page'))");
      const directEditor = await navHistory();
      assert.equal(await evalJs("document.querySelector('#back-btn')?.getAttribute('aria-label')"), '返回资源列表');
      await evalJs("document.querySelector('#back-btn').click(); true");
      await waitFor("location.hash === '#/rules/replace' && Boolean(document.querySelector('#filter-tabs'))");
      const directBack = await navHistory();
      assert.equal(directBack.currentIndex, directEditor.currentIndex + 1, '无来源返回 push 一条列表历史');
      await assertFilterUi(FILTER_CASES.find((item) => item.filter === 'rules:replace'), '直接打开兜底');
      await evalJs('history.back(); true');
      await waitFor("Boolean(document.querySelector('.editor-page'))");

      /* AI 模型编辑器同样走记录来源/兜底 */
      await evalJs("location.hash = '#/ai-models'; true");
      await waitFor("location.hash === '#/ai-models' && Boolean(document.querySelector('#filter-tabs'))");
      await evalJs(`document.querySelector('[data-resource-id="${aiModel.id}"]').click(); true`);
      await waitFor("Boolean(document.querySelector('.ai-model-page'))");
      assert.equal(await evalJs("document.querySelector('#ai-back')?.getAttribute('aria-label')"), '返回资源列表');
      await evalJs("document.querySelector('#ai-back').click(); true");
      await waitFor("location.hash === '#/ai-models' && Boolean(document.querySelector('#filter-tabs'))");
      await assertFilterUi(FILTER_CASES.find((item) => item.filter === 'ai_model'), 'AI 模型页面内返回');

      /* T-11: 有来源时复制副本 replace 当前条目，返回仍回原筛选且不经过旧编辑器 */
      await navigateFresh('#/settings', "document.querySelector('.settings-page')");
      await evalJs("document.querySelector('[data-resources-nav]').click(); true");
      await waitFor("location.hash === '#/'");
      await evalJs("document.querySelector('[data-tab=\"rules\"]').click(); true");
      await waitFor("location.hash === '#/rules'");
      await evalJs("document.querySelector('[data-rule-filter=\"rules:replace\"]').click(); true");
      await waitFor("location.hash === '#/rules/replace'");
      await evalJs(`document.querySelector('[data-resource-id="${replaceRule.id}"]').click(); true`);
      await waitFor("Boolean(document.querySelector('.editor-page'))");
      const beforeDuplicate = await navHistory();
      await evalJs("document.querySelector('#duplicate-btn').click(); true");
      await waitFor(
        `location.hash !== '#/r/${replaceRule.id}' && /^#\\/r\\/\\d+$/.test(location.hash) && Boolean(document.querySelector('#back-btn'))`
      );
      const duplicatedHash = await evalJs('location.hash');
      // 等新编辑器渲染完成，确保 #back-btn 绑定的是新资源 id。
      await sleep(400);
      const afterDuplicate = await navHistory();
      assert.equal(afterDuplicate.entries.length, beforeDuplicate.entries.length, '副本 replace 不新增历史');
      assert.equal(afterDuplicate.currentIndex, beforeDuplicate.currentIndex);
      await evalJs("document.querySelector('#back-btn').click(); true");
      await waitFor("location.hash === '#/rules/replace' && Boolean(document.querySelector('#filter-tabs'))");
      await assertFilterUi(FILTER_CASES.find((item) => item.filter === 'rules:replace'), '副本返回');
      await evalJs('history.back(); true');
      await waitFor("location.hash === '#/settings' && Boolean(document.querySelector('.settings-page'))");
      assert.notEqual(duplicatedHash, `#/r/${replaceRule.id}`);

      /* T-12: 未保存确认取消留在编辑器，确认后回原筛选 */
      await evalJs("document.querySelector('[data-resources-nav]').click(); true");
      await waitFor("location.hash === '#/'");
      await evalJs("document.querySelector('[data-tab=\"rules\"]').click(); true");
      await waitFor("location.hash === '#/rules'");
      await evalJs("document.querySelector('[data-rule-filter=\"rules:replace\"]').click(); true");
      await waitFor("location.hash === '#/rules/replace'");
      await evalJs(`document.querySelector('[data-resource-id="${replaceRule.id}"]').click(); true`);
      await waitFor("Boolean(document.querySelector('.editor-page'))");
      await evalJs(`(() => {
        const textarea = document.querySelector('#code');
        textarea.value = textarea.value + '\\nDOMAIN-SUFFIX,unsaved.example,PROXY';
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
        window.confirm = () => false;
        return true;
      })()`);
      const beforeCancel = await navHistory();
      await evalJs("document.querySelector('#back-btn').click(); true");
      await sleep(400);
      assert.equal(await evalJs('location.hash'), `#/r/${replaceRule.id}`, '取消后留在编辑器');
      assert.equal(Boolean(await evalJs("document.querySelector('.editor-page')")), true);
      const afterCancel = await navHistory();
      assert.equal(afterCancel.currentIndex, beforeCancel.currentIndex, '取消不改变历史');
      await evalJs('window.confirm = () => true; true');
      await evalJs("document.querySelector('#back-btn').click(); true");
      await waitFor("location.hash === '#/rules/replace' && Boolean(document.querySelector('#filter-tabs'))");
      assert.equal((await navHistory()).currentIndex, beforeCancel.currentIndex - 1, '确认后只后退一步');

      /* 资源不存在：返回全部 */
      await navigateFresh('#/r/999999', "Boolean(document.querySelector('#back-notfound'))");
      await evalJs("document.querySelector('#back-notfound').click(); true");
      await waitFor("location.hash === '#/' && Boolean(document.querySelector('#filter-tabs'))");
      await assertFilterUi(FILTER_CASES[0], '资源不存在返回全部');

      /* T-14: 已在 #/ 再次点导航不新增历史，logo 同样回全部 */
      await evalJs("location.hash = '#/rules/replace'; true");
      await waitFor("location.hash === '#/rules/replace'");
      const beforeHome = await navHistory();
      await evalJs("document.querySelector('[data-resources-nav]').click(); true");
      await waitFor("location.hash === '#/' && Boolean(document.querySelector('#filter-tabs'))");
      const afterHome = await navHistory();
      assert.equal(afterHome.entries.length, beforeHome.entries.length + 1, '从筛选切回全部 push 一次');
      const atAll = await navHistory();
      await evalJs("document.querySelector('.brand-btn').click(); true");
      await sleep(300);
      const afterLogo = await navHistory();
      assert.equal(afterLogo.entries.length, atAll.entries.length, '已在 #/ 时点 logo 不新增历史');
      assert.equal(afterLogo.currentIndex, atAll.currentIndex);
      await assertFilterUi(FILTER_CASES[0], '导航回全部');

      /* 搜索词不进 URL，切 tab 清空，返回后为空 */
      await evalJs("document.querySelector('[data-tab=\"raw\"]').click(); true");
      await waitFor("location.hash === '#/generic'");
      await evalJs(`(() => { const input = document.querySelector('#search-input'); input.value = '通用'; input.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
      assert.equal(await evalJs('location.hash'), '#/generic', '搜索词不写入 URL');
      await evalJs("document.querySelector('[data-tab=\"tvbox_json\"]').click(); true");
      await waitFor("location.hash === '#/tvbox'");
      assert.equal(await evalJs("document.querySelector('#search-input').value"), '', '切 tab 清空搜索');
      await evalJs("document.querySelector('[data-tab=\"raw\"]').click(); true");
      await waitFor("location.hash === '#/generic'");
      await evalJs("document.querySelector('[data-resource-id]').click(); true");
      await waitFor("Boolean(document.querySelector('.editor-page'))");
      await evalJs("document.querySelector('#back-btn').click(); true");
      await waitFor("location.hash === '#/generic' && Boolean(document.querySelector('#filter-tabs'))");
      assert.equal(await evalJs("document.querySelector('#search-input').value"), '', '返回后搜索框为空');

      assert.deepEqual(exceptions, [], `未捕获异常：${exceptions.join(' | ')}`);
      if (consoleErrors.length) t.diagnostic(`console error（未断言）：${consoleErrors.join(' | ')}`);
      assert.ok(proxyRule.id && replaceRule.id, 'fixture 已创建');
    } finally {
      cdp?.close();
      if (chrome) {
        try {
          process.kill(-chrome.pid, 'SIGKILL');
        } catch {
          chrome.kill('SIGKILL');
        }
      }
      if (server) {
        try {
          server.kill('SIGKILL');
        } catch {
          /* ignore */
        }
      }
      fs.rmSync(uiDataDir, { recursive: true, force: true });
      fs.rmSync(profileDir, { recursive: true, force: true });
    }
  }
);
