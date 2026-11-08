import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

/* ---------------------- 真实 DOM 运行时（Chrome + CDP） ---------------------- */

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

test(
  'AC-6 聚合 AI 权重策略真实 DOM：下拉添加、排序、权重显隐与保存',
  { skip: chromePath ? false : '未找到 Chrome；设置 CHROME_BIN 后重跑', timeout: 180_000 },
  async (t) => {
    const uiDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-agg-ui-'));
    const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-agg-profile-'));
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

    const aiSnapshot = () =>
      evalJs(`(() => {
        const modal = document.querySelector('.modal-overlay');
        const strategy = modal?.querySelector('#agg-ai-strategy');
        const list = modal?.querySelector('#agg-ai-list');
        const rows = list ? Array.from(list.querySelectorAll('[data-ai-model-id]')) : [];
        const active = document.activeElement;
        const activeRow = active && active.closest ? active.closest('[data-ai-model-id]') : null;
        return {
          modalCount: document.querySelectorAll('.modal-overlay').length,
          hasSection: Boolean(modal?.querySelector('.agg-ai-section')),
          hasOrderList: Boolean(modal?.querySelector('#agg-ai-order')),
          hasOrderRow: Boolean(modal?.querySelector('.agg-ai-order-row')),
          hasCheckboxModel: Boolean(modal?.querySelector('input[type="checkbox"][data-ai-id]')),
          hasSelectEnabled: Boolean(modal?.querySelector('#agg-ai-select-enabled')),
          optionValues: strategy ? Array.from(strategy.options).map((o) => o.value) : [],
          optionTexts: strategy ? Array.from(strategy.options).map((o) => o.textContent.trim()) : [],
          strategyValue: strategy ? strategy.value : '',
          strategyDescribedBy: strategy ? strategy.getAttribute('aria-describedby') : null,
          strategyHint: modal?.querySelector('#agg-ai-strategy-hint')?.textContent || '',
          strategyNote: modal?.querySelector('#agg-ai-strategy-note')?.textContent || '',
          strategyNoteHidden: Boolean(modal?.querySelector('#agg-ai-strategy-note')?.hidden),
          failoverChecked: Boolean(modal?.querySelector('#agg-ai-failover')?.checked),
          failoverDescribedBy: modal?.querySelector('#agg-ai-failover')?.getAttribute('aria-describedby') || null,
          failoverHint: modal?.querySelector('#agg-ai-failover-hint')?.textContent || '',
          failoverNote: modal?.querySelector('#agg-ai-failover-note')?.textContent || '',
          failoverNoteHidden: Boolean(modal?.querySelector('#agg-ai-failover-note')?.hidden),
          orderHint: modal?.querySelector('#agg-ai-order-hint')?.textContent || '',
          listTag: list ? list.tagName : '',
          listFirst: Boolean(list?.classList.contains('is-first')),
          listNormal: Boolean(list?.classList.contains('is-normal')),
          listLabelledBy: list ? list.getAttribute('aria-labelledby') : null,
          rows: rows.map((row) => {
            const weightInput = row.querySelector('[data-ai-weight]');
            const weightCell = row.querySelector('.agg-ai-weight');
            const errorEl = row.querySelector('.agg-ai-weight-error');
            return {
              id: Number(row.dataset.aiModelId),
              index: row.querySelector('.agg-ai-index')?.textContent.trim() || '',
              name: row.querySelector('.agg-ai-name')?.textContent.trim() || '',
              status: row.querySelector('.agg-ai-status')?.textContent.trim() || '',
              weight: weightInput ? weightInput.value : null,
              weightLabel: weightInput ? weightInput.getAttribute('aria-label') : null,
              describedBy: weightInput ? weightInput.getAttribute('aria-describedby') : null,
              ariaInvalid: weightInput ? weightInput.getAttribute('aria-invalid') : null,
              weightDisplay: weightCell ? getComputedStyle(weightCell).display : null,
              upDisabled: Boolean(row.querySelector('[data-ai-action="up"]')?.disabled),
              downDisabled: Boolean(row.querySelector('[data-ai-action="down"]')?.disabled),
              upLabel: row.querySelector('[data-ai-action="up"]')?.getAttribute('aria-label') || '',
              downLabel: row.querySelector('[data-ai-action="down"]')?.getAttribute('aria-label') || '',
              removeLabel: row.querySelector('[data-ai-action="remove"]')?.getAttribute('aria-label') || '',
              error: errorEl && !errorEl.hidden ? errorEl.textContent.trim() : '',
              errorRole: errorEl ? errorEl.getAttribute('role') : null,
              errorDisplay: errorEl ? getComputedStyle(errorEl).display : null
            };
          }),
          addOptions: Array.from(modal?.querySelectorAll('#agg-ai-add-select option') || []).map((o) => ({
            value: o.value,
            text: o.textContent.trim(),
            disabled: o.disabled
          })),
          addSelectDisabled: Boolean(modal?.querySelector('#agg-ai-add-select')?.disabled),
          addBtnDisabled: Boolean(modal?.querySelector('#agg-ai-add-btn')?.disabled),
          addAllDisabled: Boolean(modal?.querySelector('#agg-ai-add-all')?.disabled),
          addAllTitle: modal?.querySelector('#agg-ai-add-all')?.getAttribute('title') || '',
          summaryHidden: Boolean(modal?.querySelector('#agg-ai-summary')?.hidden),
          summary: modal?.querySelector('#agg-ai-summary')?.innerText || '',
          warningHidden: Boolean(modal?.querySelector('#agg-ai-warning')?.hidden),
          warningText: modal?.querySelector('#agg-ai-warning span')?.textContent || '',
          legacyHidden: Boolean(modal?.querySelector('#agg-ai-legacy-note')?.hidden),
          overflowHidden: Boolean(modal?.querySelector('#agg-ai-overflow')?.hidden),
          liveText: modal?.querySelector('#agg-ai-live')?.textContent || '',
          liveRole: modal?.querySelector('#agg-ai-live')?.getAttribute('role') || null,
          liveAriaLive: modal?.querySelector('#agg-ai-live')?.getAttribute('aria-live') || null,
          weightHelp: modal?.querySelector('#agg-ai-weight-help')?.textContent || '',
          errorText: modal?.querySelector('#agg-error') && !modal.querySelector('#agg-error').hidden
            ? modal.querySelector('#agg-error').textContent.trim()
            : '',
          errorRole: modal?.querySelector('#agg-error')?.getAttribute('role') || null,
          active: active
            ? {
                tag: active.tagName,
                action: active.dataset?.aiAction || '',
                weight: active.dataset?.aiWeight || '',
                rowId: activeRow ? Number(activeRow.dataset.aiModelId) : 0
              }
            : null
        };
      })()`);

    const setStrategy = (value) =>
      evalJs(`(() => {
        const select = document.querySelector('#agg-ai-strategy');
        select.value = ${JSON.stringify(value)};
        select.dispatchEvent(new Event('change', { bubbles: true }));
        return select.value;
      })()`);

    const pickAdd = (id) =>
      evalJs(`(() => {
        const select = document.querySelector('#agg-ai-add-select');
        select.value = ${JSON.stringify(String(id))};
        select.dispatchEvent(new Event('change', { bubbles: true }));
        return {
          value: select.value,
          addDisabled: document.querySelector('#agg-ai-add-btn').disabled
        };
      })()`);

    const clickAction = (id, action) =>
      evalJs(`(() => {
        const button = document.querySelector('[data-ai-model-id="${id}"] [data-ai-action="${action}"]');
        if (!button || button.disabled) return false;
        button.click();
        return true;
      })()`);

    const setWeight = (id, value) =>
      evalJs(`(() => {
        const input = document.querySelector('[data-ai-weight="${id}"]');
        if (!input) return 'missing';
        if (Object.prototype.hasOwnProperty.call(input, 'value')) delete input.value;
        input.value = ${JSON.stringify(value)};
        input.dispatchEvent(new Event('change', { bubbles: true }));
        return input.value;
      })()`);

    // 原生 type=number 会把 abc 清空，这里临时覆盖 value 以便覆盖非法字符串分支。
    const setWeightRawText = (id, raw) =>
      evalJs(`(() => {
        const input = document.querySelector('[data-ai-weight="${id}"]');
        if (!input) return 'missing';
        let raw = ${JSON.stringify(raw)};
        Object.defineProperty(input, 'value', {
          configurable: true,
          get: () => raw,
          set: (next) => { raw = String(next); }
        });
        input.dispatchEvent(new Event('change', { bubbles: true }));
        return input.value;
      })()`);

    const restoreWeight = (id, value) =>
      evalJs(`(() => {
        const input = document.querySelector('[data-ai-weight="${id}"]');
        if (!input) return 'missing';
        if (Object.prototype.hasOwnProperty.call(input, 'value')) delete input.value;
        input.value = ${JSON.stringify(value)};
        input.dispatchEvent(new Event('change', { bubbles: true }));
        return input.value;
      })()`);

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

      const username = 'uiaggregate';
      const password = 'ui-aggregate-password-123';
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
      const createAiModel = async (key, { name, enabled = true, auth = 'auto', protocol, endpoint, endpointPath, model, apiKey }) => {
        const response = await pageFetch('/deck/api/resources', {
          method: 'POST',
          body: {
            kind: 'ai_model',
            name,
            slug: `ui-agg-ai-${stamp}-${key}`,
            enabled,
            ai: {
              protocol,
              endpoints: [{ type: endpoint, path: endpointPath, method: 'POST' }],
              baseUrl:
                protocol === 'anthropic' ? 'https://api.anthropic.com' : 'https://api.openai.com/v1',
              model,
              auth,
              thinkingPolicy: 'auto',
              allowPrivate: false,
              ...(apiKey ? { apiKey } : {}),
            },
          },
        });
        assert.equal(
          response.status,
          201,
          `创建 AI 模型 ${name} 失败：${response.status} ${response.text}`
        );
        return response.data.resource;
      };

      const modelA = await createAiModel('a', {
        name: '主力模型 A',
        protocol: 'anthropic',
        endpoint: 'anthropic',
        endpointPath: '/v1/messages',
        model: 'claude-sonnet-ui-a',
        apiKey: 'sk-ant-ui-test-a',
      });
      const modelB = await createAiModel('b', {
        name: '备用模型 B',
        protocol: 'openai',
        endpoint: 'openai',
        endpointPath: '/v1/chat/completions',
        model: 'gpt-ui-b',
        apiKey: 'sk-ui-test-b',
      });
      const modelC = await createAiModel('c', {
        name: '免鉴权模型 C',
        protocol: 'openai',
        endpoint: 'openai',
        endpointPath: '/v1/chat/completions',
        model: 'local-ui-c',
        auth: 'none',
      });
      const modelD = await createAiModel('d', {
        name: '停用模型 D',
        enabled: false,
        protocol: 'anthropic',
        endpoint: 'anthropic',
        endpointPath: '/v1/messages',
        model: 'claude-haiku-ui-d',
        apiKey: 'sk-ant-ui-test-d',
      });
      // 与 A 同名但停用，用于验证常规策略「同名组存在时轻提示消失」与 503 警告。
      const modelE = await createAiModel('e', {
        name: '同名停用模型 E',
        enabled: false,
        protocol: 'anthropic',
        endpoint: 'anthropic',
        endpointPath: '/v1/messages',
        model: 'claude-sonnet-ui-a',
        apiKey: 'sk-ant-ui-test-e',
      });

      const nowIso = new Date().toISOString();
      const fixture = {
        id: 987654,
        name: 'UI 权重聚合',
        slug: `ui-weighted-aggregate-${stamp}`,
        kind: 'ai',
        enabled: true,
        accessToken: 'ui-aggregate-access-token',
        revision: 1,
        createdAt: nowIso,
        updatedAt: nowIso,
        config: {
          modelIds: [modelA.id, modelB.id, 999999],
          strategy: 'random',
          failover: true,
          modelWeights: {
            [modelA.id]: 5,
            [modelB.id]: 0,
            [modelC.id]: 99,
            999999: 50,
          },
        },
        stats: {
          models: 3,
          readyModels: 2,
          strategy: 'random',
          failover: true,
        },
      };

      const stubSource = `(() => {
        const fixture = ${JSON.stringify(fixture)};
        const originalFetch = window.fetch.bind(window);
        const state = { puts: [], posts: [], failNextPut: null };
        window.__aggStub = state;
        window.fetch = async (input, init = {}) => {
          const url = typeof input === 'string' ? input : String((input && input.url) || '');
          const method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase();
          const path = url.replace(/^https?:\\/\\/[^/]+/, '');
          if (/^\\/deck\\/api\\/aggregates(\\/\\d+)?$/.test(path)) {
            if (method === 'GET') {
              return new Response(JSON.stringify({ items: [fixture], formats: [] }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' }
              });
            }
            let body = null;
            try { body = init.body ? JSON.parse(init.body) : null; } catch { body = null; }
            if (method === 'PUT') state.puts.push({ path, body });
            if (method === 'POST') state.posts.push({ path, body });
            const fail = method === 'PUT' ? state.failNextPut : null;
            if (fail) {
              state.failNextPut = null;
              return new Response(JSON.stringify({ error: { message: fail.message || '模拟保存失败' } }), {
                status: fail.status || 500,
                headers: { 'Content-Type': 'application/json' }
              });
            }
            const id = Number((path.match(/\\/(\\d+)$/) || [])[1]) || fixture.id;
            const aggregate = Object.assign({}, fixture, body || {}, {
              id,
              revision: (fixture.revision || 1) + 1,
              updatedAt: new Date().toISOString()
            });
            aggregate.stats = Object.assign({}, fixture.stats, {
              models: Array.isArray(body?.config?.modelIds)
                ? body.config.modelIds.length
                : fixture.stats.models,
              strategy: body?.config?.strategy || fixture.stats.strategy,
              failover: body?.config?.failover !== false
            });
            return new Response(JSON.stringify({ aggregate }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' }
            });
          }
          return originalFetch(input, init);
        };
      })();`;
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: stubSource });

      await navigate(
        `${base}/deck/?t=${Date.now()}#/aggregates`,
        `document.querySelector('[data-agg-id="${fixture.id}"]')`
      );
      const cardMeta = await evalJs(
        `document.querySelector('[data-agg-id="${fixture.id}"] .agg-card-meta').innerText`
      );
      assert.ok(cardMeta.includes('权重'), `旧 random 应显示为权重：${cardMeta}`);
      assert.ok(!cardMeta.includes('随机切换'), `卡片不应显示旧策略：${cardMeta}`);
      assert.ok(!cardMeta.includes('轮询'), `卡片不应显示旧策略：${cardMeta}`);

      await evalJs(`document.querySelector('[data-agg-id="${fixture.id}"]').click(); true`);
      await waitFor("document.querySelector('.modal-overlay #agg-ai-strategy')", {
        label: 'AI 聚合编辑弹窗',
        timeout: 20_000,
      });
      // mountModal 在挂载后 50ms 才执行初始聚焦；等它完成，避免与后续
      // 添加/移动后的焦点断言互相抢焦点（真实用户操作远慢于这个定时器）。
      await sleep(150);

      /* 1. 基础结构、旧配置归一化、默认权重 */
      let snap = await aiSnapshot();
      assert.equal(snap.modalCount, 1);
      assert.equal(snap.hasSection, true);
      assert.deepEqual(snap.optionValues, ['first', 'weighted', 'normal']);
      assert.deepEqual(snap.optionTexts, ['首个生效', '权重', '常规']);
      assert.equal(snap.strategyValue, 'weighted');
      assert.equal(snap.failoverChecked, true);
      assert.equal(snap.hasOrderList, false, '旧 #agg-ai-order 应删除');
      assert.equal(snap.hasOrderRow, false, '旧 .agg-ai-order-row 应删除');
      assert.equal(snap.hasCheckboxModel, false, '旧复选框模型列表应删除');
      assert.equal(snap.hasSelectEnabled, false, '旧 #agg-ai-select-enabled 应删除');
      assert.equal(snap.listTag, 'OL');
      assert.equal(snap.listLabelledBy, 'agg-ai-models-title');
      assert.deepEqual(snap.rows.map((row) => row.id), [modelA.id, modelB.id]);
      assert.equal(snap.rows[0].weight, '5');
      assert.equal(snap.rows[1].weight, '10', '越界权重应回退默认 10');
      assert.equal(snap.rows[0].upDisabled, true);
      assert.equal(snap.rows[0].downDisabled, false);
      assert.equal(snap.rows[1].upDisabled, false);
      assert.equal(snap.rows[1].downDisabled, true);
      assert.notEqual(snap.rows[0].weightDisplay, 'none');
      assert.equal(snap.rows[0].error, '');
      assert.ok(snap.summary.includes('已选 2 个'), snap.summary);
      assert.ok(snap.summary.includes('权重合计 15'), snap.summary);
      assert.equal(snap.summaryHidden, false);
      assert.equal(snap.legacyHidden, false, '权重策略应显示旧策略合并提示');
      assert.equal(snap.warningHidden, true);
      assert.equal(snap.overflowHidden, true);
      assert.equal(snap.strategyDescribedBy, 'agg-ai-strategy-hint agg-ai-strategy-note');
      assert.equal(snap.failoverDescribedBy, 'agg-ai-failover-hint agg-ai-failover-note');
      assert.equal(snap.strategyNoteHidden, true, '非常规策略不应显示补充说明');
      assert.equal(snap.failoverNoteHidden, true, '非常规策略不应显示无同名模型提示');
      assert.equal(snap.listNormal, false);
      assert.equal(snap.liveRole, 'status');
      assert.equal(snap.liveAriaLive, 'polite');
      assert.equal(snap.errorRole, 'alert');
      assert.ok(snap.rows[0].weightLabel.includes('主力模型 A'), snap.rows[0].weightLabel);
      assert.ok(snap.rows[0].upLabel.includes('主力模型 A'), snap.rows[0].upLabel);
      assert.ok(snap.rows[0].removeLabel.includes('主力模型 A'), snap.rows[0].removeLabel);
      assert.ok(snap.rows[0].describedBy.includes('agg-ai-weight-help'));
      assert.ok(snap.weightHelp.includes('权重 1–100'));
      assert.match(snap.strategyHint, /按权重随机选择/);

      /* 2. 下拉框只包含未选模型；选择后启用添加；添加得到权重 10 */
      assert.deepEqual(
        snap.addOptions.map((option) => option.value).filter(Boolean).sort(),
        [modelC.id, modelD.id, modelE.id].map(String).sort()
      );
      const optionC = snap.addOptions.find((option) => option.value === String(modelC.id));
      const optionD = snap.addOptions.find((option) => option.value === String(modelD.id));
      const optionE = snap.addOptions.find((option) => option.value === String(modelE.id));
      assert.equal(optionC.text, '免鉴权模型 C');
      assert.equal(optionD.text, '停用模型 D（已停用）');
      assert.equal(optionE.text, '同名停用模型 E（已停用）');
      assert.equal(snap.addOptions[0].text, '选择要添加的模型…');
      assert.equal(snap.addOptions[0].disabled, true);
      assert.equal(snap.addBtnDisabled, true, '未选择模型时添加按钮应禁用');
      assert.equal(snap.addAllDisabled, false);

      const picked = await pickAdd(modelC.id);
      assert.equal(picked.value, String(modelC.id));
      assert.equal(picked.addDisabled, false, '选择模型后添加按钮应启用');
      await evalJs("document.querySelector('#agg-ai-add-btn').click(); true");
      await waitFor(
        `document.querySelectorAll('#agg-ai-list [data-ai-model-id]').length === 3`,
        { label: '添加模型 C' }
      );
      snap = await aiSnapshot();
      assert.deepEqual(snap.rows.map((row) => row.id), [modelA.id, modelB.id, modelC.id]);
      assert.equal(snap.rows[2].weight, '10');
      assert.equal(snap.rows[2].error, '');
      assert.equal(snap.active.tag, 'INPUT');
      assert.equal(snap.active.weight, String(modelC.id), '添加后焦点应落到新行权重输入');
      assert.ok(snap.liveText.includes('已添加「免鉴权模型 C」，当前第 3 位'), snap.liveText);
      assert.equal(snap.addBtnDisabled, true, '添加后下拉重置，添加按钮应再次禁用');
      assert.equal(snap.addAllDisabled, true);
      assert.equal(snap.addAllTitle, '没有未添加的已启用模型');
      assert.deepEqual(
        snap.addOptions.map((option) => option.value).filter(Boolean).sort(),
        [modelD.id, modelE.id].map(String).sort()
      );
      assert.equal(snap.summary.includes('权重合计 25'), true, snap.summary);

      /* 3. 移除到下一行；再次添加全部只添加已启用模型 */
      assert.equal(await clickAction(modelC.id, 'remove'), true);
      await waitFor(
        `document.querySelectorAll('#agg-ai-list [data-ai-model-id]').length === 2`,
        { label: '移除模型 C' }
      );
      snap = await aiSnapshot();
      assert.deepEqual(snap.rows.map((row) => row.id), [modelA.id, modelB.id]);
      assert.equal(snap.active.action, 'remove');
      assert.equal(snap.active.rowId, modelB.id, '移除后焦点应落到下一行移除按钮');
      assert.ok(snap.liveText.includes('已移除「免鉴权模型 C」，当前共 2 个模型'), snap.liveText);
      assert.equal(snap.addAllDisabled, false);

      await evalJs("document.querySelector('#agg-ai-add-all').click(); true");
      await waitFor(
        `document.querySelectorAll('#agg-ai-list [data-ai-model-id]').length === 3`,
        { label: '添加全部已启用模型' }
      );
      snap = await aiSnapshot();
      assert.deepEqual(snap.rows.map((row) => row.id), [modelA.id, modelB.id, modelC.id]);
      assert.ok(!snap.rows.some((row) => row.id === modelD.id), '停用模型不应被批量添加');
      assert.equal(snap.active.weight, String(modelC.id));
      assert.ok(snap.liveText.includes('已添加 1 个已启用模型，当前共 3 个'), snap.liveText);
      assert.equal(snap.addAllDisabled, true);

      /* 4. 上移/下移、边界禁用与焦点 */
      assert.equal(await clickAction(modelC.id, 'up'), true);
      await waitFor(
        `Number(document.querySelectorAll('#agg-ai-list [data-ai-model-id]')[1].dataset.aiModelId) === ${modelC.id}`,
        { label: '模型 C 上移' }
      );
      snap = await aiSnapshot();
      assert.deepEqual(snap.rows.map((row) => row.id), [modelA.id, modelC.id, modelB.id]);
      assert.equal(snap.active.action, 'up');
      assert.equal(snap.active.rowId, modelC.id);
      assert.ok(snap.liveText.includes('「免鉴权模型 C」已上移到第 2 位'), snap.liveText);

      assert.equal(await clickAction(modelC.id, 'down'), true);
      await waitFor(
        `Number(document.querySelectorAll('#agg-ai-list [data-ai-model-id]')[2].dataset.aiModelId) === ${modelC.id}`,
        { label: '模型 C 下移' }
      );
      snap = await aiSnapshot();
      assert.deepEqual(snap.rows.map((row) => row.id), [modelA.id, modelB.id, modelC.id]);
      assert.equal(snap.rows[2].downDisabled, true, '末位下移应禁用');
      assert.equal(snap.rows[0].upDisabled, true, '首位上移应禁用');
      assert.equal(snap.active.action, 'up', '下移后焦点应回退到可用的上移按钮');
      assert.equal(snap.active.rowId, modelC.id);
      assert.ok(snap.liveText.includes('「免鉴权模型 C」已下移到第 3 位'), snap.liveText);

      /* 5. 故障转移开关保留并更新提示 */
      await evalJs("document.querySelector('#agg-ai-failover').click(); true");
      snap = await aiSnapshot();
      assert.equal(snap.failoverChecked, false);
      assert.match(snap.failoverHint, /关闭后只尝试抽中的 1 个模型/);
      assert.ok(snap.liveText.includes('故障转移已关闭'), snap.liveText);
      await evalJs("document.querySelector('#agg-ai-failover').click(); true");
      snap = await aiSnapshot();
      assert.equal(snap.failoverChecked, true);
      assert.match(snap.failoverHint, /按剩余权重继续/);

      /* 6. 首个生效隐藏权重列但保留值，切回权重恢复 */
      await setStrategy('first');
      snap = await aiSnapshot();
      assert.equal(snap.strategyValue, 'first');
      assert.equal(snap.listFirst, true);
      assert.ok(snap.rows.every((row) => row.weightDisplay === 'none'), '首个生效应隐藏权重列');
      assert.deepEqual(snap.rows.map((row) => row.weight), ['5', '10', '10']);
      assert.equal(snap.legacyHidden, true);
      assert.ok(snap.summary.includes('当前策略不使用权重（设置已保留）'), snap.summary);
      assert.match(snap.orderHint, /按此顺序/);
      assert.ok(snap.liveText.includes('已切换到首个生效策略，权重设置已保留'), snap.liveText);

      await setStrategy('weighted');
      snap = await aiSnapshot();
      assert.equal(snap.strategyValue, 'weighted');
      assert.equal(snap.listFirst, false);
      assert.ok(snap.rows.every((row) => row.weightDisplay !== 'none'));
      assert.deepEqual(snap.rows.map((row) => row.weight), ['5', '10', '10']);
      assert.equal(snap.legacyHidden, false);
      assert.ok(snap.summary.includes('权重合计 25'), snap.summary);
      assert.ok(snap.liveText.includes('已切换到权重策略，权重列已显示'), snap.liveText);

      /* 6b. 常规同样隐藏权重列但保留值；说明/无同名提示/汇总切换，切回权重恢复 */
      await setStrategy('normal');
      snap = await aiSnapshot();
      assert.equal(snap.strategyValue, 'normal');
      assert.equal(snap.listNormal, true);
      assert.equal(snap.listFirst, false);
      assert.ok(snap.rows.every((row) => row.weightDisplay === 'none'), '常规应隐藏权重列');
      assert.deepEqual(snap.rows.map((row) => row.weight), ['5', '10', '10']);
      assert.equal(snap.legacyHidden, true, '常规不应显示旧策略合并提示');
      assert.equal(snap.strategyNoteHidden, false);
      assert.equal(
        snap.strategyNote,
        '匹配区分大小写；聚合内没有该模型时按协议返回 404，同名模型存在但当前不可用会返回 503。'
      );
      assert.equal(
        snap.strategyHint,
        '按客户端请求的 model 精确匹配聚合内的同名模型资源；不会改用其他模型。'
      );
      assert.equal(snap.failoverHint, '失败时按顺序切换到下一个同名模型资源。');
      assert.equal(snap.orderHint, '顺序决定同名模型资源的故障切换优先级。');
      assert.equal(snap.failoverNoteHidden, false, '没有同名模型时应显示轻提示');
      assert.equal(snap.failoverNote, '当前没有同名模型，故障转移不会生效。');
      assert.ok(
        snap.summary.includes('常规策略按客户端 model 匹配同名模型；权重设置已保留'),
        snap.summary
      );
      assert.ok(
        snap.liveText.includes('已切换到常规策略，权重输入已隐藏，已保存的权重设置已保留'),
        snap.liveText
      );

      await setStrategy('weighted');
      snap = await aiSnapshot();
      assert.equal(snap.strategyValue, 'weighted');
      assert.equal(snap.listNormal, false);
      assert.equal(snap.listFirst, false);
      assert.ok(snap.rows.every((row) => row.weightDisplay !== 'none'));
      assert.deepEqual(snap.rows.map((row) => row.weight), ['5', '10', '10']);
      assert.equal(snap.strategyNoteHidden, true);
      assert.equal(snap.failoverNoteHidden, true);
      assert.equal(snap.legacyHidden, false);

      /* 7. 非法权重：0 / -1 / 1.5 / 101 / abc 行内错误，阻止保存并聚焦首个错误 */
      for (const invalid of ['0', '-1', '1.5', '101']) {
        const returned = await setWeight(modelA.id, invalid);
        assert.equal(returned, invalid);
        snap = await aiSnapshot();
        const rowA = snap.rows[0];
        assert.equal(rowA.error, '权重需为 1–100 的整数。', `权重 ${invalid} 应有行内错误`);
        assert.equal(rowA.errorRole, 'alert');
        assert.notEqual(rowA.errorDisplay, 'none');
        assert.equal(rowA.ariaInvalid, 'true');
        assert.ok(rowA.describedBy.includes(`agg-ai-weight-error-${modelA.id}`));
        assert.ok(snap.summary.includes('有 1 个权重待修正'), snap.summary);
        assert.ok(snap.summary.includes('权重合计 —'), snap.summary);
      }

      const rawText = await setWeightRawText(modelA.id, 'abc');
      assert.equal(rawText, 'abc');
      snap = await aiSnapshot();
      assert.equal(snap.rows[0].error, '权重需为 1–100 的整数。');

      await evalJs("document.querySelector('[data-save]').click(); true");
      await waitFor(
        "document.querySelector('#agg-error') && !document.querySelector('#agg-error').hidden",
        { label: '非法权重保存错误' }
      );
      snap = await aiSnapshot();
      assert.ok(snap.errorText.includes('有 1 个权重无效，请修正后再保存'), snap.errorText);
      assert.equal(snap.errorRole, 'alert');
      assert.equal(snap.active.tag, 'INPUT');
      assert.equal(snap.active.weight, String(modelA.id), '保存被拦截后应聚焦首个非法权重');
      const putsAfterInvalidSave = await evalJs('window.__aggStub.puts.length');
      assert.equal(putsAfterInvalidSave, 0, '非法权重不得发出保存请求');
      assert.ok(snap.liveText.includes('权重无效'), snap.liveText);

      /* 8. 清空失焦回填 10；前导零归一化 */
      assert.equal(await restoreWeight(modelA.id, '5'), '5');
      snap = await aiSnapshot();
      assert.equal(snap.rows[0].error, '');
      assert.equal(snap.rows[0].ariaInvalid, null);
      assert.equal(snap.rows[0].describedBy, 'agg-ai-weight-help');
      assert.ok(!snap.summary.includes('待修正'), snap.summary);

      assert.equal(await setWeight(modelB.id, ''), '10');
      snap = await aiSnapshot();
      assert.equal(snap.rows[1].weight, '10');
      assert.equal(snap.rows[1].error, '');
      assert.equal(await setWeight(modelB.id, '007'), '7');
      snap = await aiSnapshot();
      assert.equal(snap.rows[1].weight, '7');

      /* 9. 首个生效下隐藏权重非法：保存时自动切回权重并聚焦错误 */
      await setStrategy('first');
      await setWeight(modelA.id, '0');
      await evalJs("document.querySelector('[data-save]').click(); true");
      await waitFor(
        `document.querySelector('#agg-ai-strategy').value === 'weighted' &&
         document.querySelector('#agg-error') && !document.querySelector('#agg-error').hidden`,
        { label: '隐藏权重非法时自动切回权重' }
      );
      snap = await aiSnapshot();
      assert.equal(snap.strategyValue, 'weighted');
      assert.equal(snap.listFirst, false);
      assert.equal(snap.rows[0].error, '权重需为 1–100 的整数。');
      assert.equal(snap.active.weight, String(modelA.id));
      assert.equal(await evalJs('window.__aggStub.puts.length'), 0);
      assert.equal(await restoreWeight(modelA.id, '5'), '5');

      /* 10. 保存失败保留弹窗与输入；成功保存权重全量整数 */
      assert.equal(await setWeight(modelA.id, '5'), '5');
      assert.equal(await setWeight(modelB.id, '15'), '15');
      assert.equal(await setWeight(modelC.id, '80'), '80');
      snap = await aiSnapshot();
      assert.deepEqual(snap.rows.map((row) => row.weight), ['5', '15', '80']);
      assert.ok(snap.summary.includes('权重合计 100'), snap.summary);

      await evalJs(
        "window.__aggStub.failNextPut = { status: 500, message: '模拟保存失败' }; true"
      );
      await evalJs("document.querySelector('[data-save]').click(); true");
      await waitFor(
        `document.querySelector('#agg-error') &&
         !document.querySelector('#agg-error').hidden &&
         document.querySelector('#agg-error').textContent.includes('模拟保存失败')`,
        { label: '保存失败错误提示' }
      );
      await waitFor("document.querySelector('[data-save]') && !document.querySelector('[data-save]').disabled", {
        label: '保存失败后按钮恢复',
      });
      snap = await aiSnapshot();
      assert.equal(snap.modalCount, 1, '保存失败应保留弹窗');
      assert.equal(snap.errorRole, 'alert');
      assert.equal(snap.rows.length, 3);
      assert.deepEqual(snap.rows.map((row) => row.weight), ['5', '15', '80']);
      assert.equal(snap.strategyValue, 'weighted');
      assert.equal(await evalJs('window.__aggStub.puts.length'), 1);

      await evalJs("document.querySelector('[data-save]').click(); true");
      await waitFor(
        `document.querySelectorAll('.modal-overlay').length === 0 &&
         window.__aggStub.puts.length === 2`,
        { label: '保存成功并关闭弹窗' }
      );
      const saved = await evalJs('window.__aggStub.puts[1]');
      assert.equal(saved.body.kind, 'ai');
      assert.equal(saved.body.config.strategy, 'weighted');
      assert.equal(saved.body.config.failover, true);
      assert.deepEqual(saved.body.config.modelIds, [modelA.id, modelB.id, modelC.id]);
      assert.deepEqual(
        Object.keys(saved.body.config.modelWeights).sort(),
        [modelA.id, modelB.id, modelC.id].map(String).sort()
      );
      assert.deepEqual(saved.body.config.modelWeights, {
        [String(modelA.id)]: 5,
        [String(modelB.id)]: 15,
        [String(modelC.id)]: 80,
      });
      assert.ok(
        Object.values(saved.body.config.modelWeights).every(
          (value) => Number.isInteger(value) && value >= 1 && value <= 100
        ),
        '保存的权重必须是 1–100 整数'
      );
      assert.ok(!JSON.stringify(saved.body).includes('sk-ant-ui-test'), '保存载荷不得包含 API Key');

      /* 11. 重新打开回显保存后的权重与策略 */
      await waitFor(`document.querySelector('[data-agg-id="${fixture.id}"]')`, {
        label: '保存后聚合卡片重新渲染',
      });
      await evalJs(`document.querySelector('[data-agg-id="${fixture.id}"]').click(); true`);
      await waitFor("document.querySelector('.modal-overlay #agg-ai-strategy')", {
        label: '重新打开 AI 聚合编辑器',
      });
      await sleep(150);
      snap = await aiSnapshot();
      assert.equal(snap.strategyValue, 'weighted');
      assert.equal(snap.failoverChecked, true);
      assert.deepEqual(snap.rows.map((row) => row.id), [modelA.id, modelB.id, modelC.id]);
      assert.deepEqual(snap.rows.map((row) => row.weight), ['5', '15', '80']);

      /* 12. 390px：无横向滚动，权重 64×40、操作按钮 40×40 */
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 390,
        height: 844,
        deviceScaleFactor: 1,
        mobile: true,
      });
      await sleep(300);
      const viewport = await evalJs(`(() => {
        const modalBody = document.querySelector('.modal-overlay .modal-body');
        const section = document.querySelector('.agg-ai-section');
        const list = document.querySelector('#agg-ai-list');
        const addRow = document.querySelector('#agg-ai-add-row');
        const weights = Array.from(document.querySelectorAll('#agg-ai-list .agg-ai-weight-input'));
        const actions = Array.from(document.querySelectorAll('#agg-ai-list [data-ai-action]'));
        const rects = Array.from(section?.querySelectorAll('*') || [])
          .map((el) => el.getBoundingClientRect())
          .filter((rect) => rect.width > 0 && rect.height > 0);
        return {
          innerWidth: window.innerWidth,
          docScrollWidth: document.documentElement.scrollWidth,
          bodyScrollWidth: document.body.scrollWidth,
          modalScrollWidth: modalBody ? modalBody.scrollWidth : 0,
          modalClientWidth: modalBody ? modalBody.clientWidth : 0,
          sectionScrollWidth: section ? section.scrollWidth : 0,
          sectionClientWidth: section ? section.clientWidth : 0,
          listScrollWidth: list ? list.scrollWidth : 0,
          listClientWidth: list ? list.clientWidth : 0,
          addRowScrollWidth: addRow ? addRow.scrollWidth : 0,
          addRowClientWidth: addRow ? addRow.clientWidth : 0,
          maxRight: rects.length ? Math.max(...rects.map((rect) => rect.right)) : 0,
          minWeightWidth: weights.length ? Math.min(...weights.map((el) => el.getBoundingClientRect().width)) : 0,
          minWeightHeight: weights.length ? Math.min(...weights.map((el) => el.getBoundingClientRect().height)) : 0,
          minActionWidth: actions.length ? Math.min(...actions.map((el) => el.getBoundingClientRect().width)) : 0,
          minActionHeight: actions.length ? Math.min(...actions.map((el) => el.getBoundingClientRect().height)) : 0,
          addButtonHeight: document.querySelector('#agg-ai-add-btn')?.getBoundingClientRect().height || 0,
          contentWidth: section ? section.getBoundingClientRect().width : 0
        };
      })()`);
      assert.equal(viewport.innerWidth, 390);
      assert.ok(
        viewport.docScrollWidth <= viewport.innerWidth,
        `390px 页面横向滚动：${viewport.docScrollWidth} > ${viewport.innerWidth}`
      );
      assert.ok(
        viewport.modalScrollWidth <= viewport.modalClientWidth + 1,
        `390px 弹窗横向滚动：${viewport.modalScrollWidth} > ${viewport.modalClientWidth}`
      );
      assert.ok(
        viewport.sectionScrollWidth <= viewport.sectionClientWidth + 1,
        `390px AI 编辑区横向滚动：${viewport.sectionScrollWidth} > ${viewport.sectionClientWidth}`
      );
      assert.ok(
        viewport.listScrollWidth <= viewport.listClientWidth + 1,
        `390px 模型列表横向滚动：${viewport.listScrollWidth} > ${viewport.listClientWidth}`
      );
      assert.ok(
        viewport.addRowScrollWidth <= viewport.addRowClientWidth + 1,
        `390px 添加行横向滚动：${viewport.addRowScrollWidth} > ${viewport.addRowClientWidth}`
      );
      assert.ok(
        viewport.maxRight <= viewport.innerWidth + 1,
        `390px AI 编辑区元素超出视口：${viewport.maxRight} > ${viewport.innerWidth}`
      );
      assert.ok(viewport.minWeightWidth >= 63.5, `390px 权重输入宽度不足：${viewport.minWeightWidth}`);
      assert.ok(viewport.minWeightHeight >= 39.5, `390px 权重输入高度不足：${viewport.minWeightHeight}`);
      assert.ok(viewport.minActionWidth >= 39.5, `390px 操作按钮宽度不足：${viewport.minActionWidth}`);
      assert.ok(viewport.minActionHeight >= 39.5, `390px 操作按钮高度不足：${viewport.minActionHeight}`);
      assert.ok(viewport.addButtonHeight >= 39.5, `390px 添加按钮高度不足：${viewport.addButtonHeight}`);
      await cdp.send('Emulation.clearDeviceMetricsOverride');
      await sleep(100);

      /* 13. 全部移除后的空状态 */
      for (const model of [modelA, modelB, modelC]) {
        assert.equal(await clickAction(model.id, 'remove'), true);
      }
      await waitFor(
        "document.querySelector('#agg-ai-list') && document.querySelector('#agg-ai-list').querySelectorAll('[data-ai-model-id]').length === 0",
        { label: '全部模型移除' }
      );
      snap = await aiSnapshot();
      assert.equal(snap.rows.length, 0);
      assert.ok(snap.summaryHidden, '空状态应隐藏权重合计');
      assert.equal(snap.addAllDisabled, false);
      const emptyText = await evalJs(
        "document.querySelector('#agg-ai-list').innerText.replace(/\\s+/g, ' ')"
      );
      assert.ok(emptyText.includes('还没有选择模型'), emptyText);
      const focusIsAddSelect = await evalJs(
        "document.activeElement && document.activeElement.id === 'agg-ai-add-select'"
      );
      assert.equal(focusIsAddSelect, true, '移除最后一行后焦点应落到添加下拉框');

      /* 14. 常规策略：操作可用、权重隐藏保留、无同名提示、503 警告、跳过权重校验保存 */
      await evalJs("document.querySelector('#agg-ai-add-all').click(); true");
      await waitFor(
        "document.querySelectorAll('#agg-ai-list [data-ai-model-id]').length === 3",
        { label: '常规策略前重新添加全部已启用模型' }
      );
      assert.equal(await setWeight(modelA.id, '20'), '20');
      assert.equal(await setWeight(modelB.id, '30'), '30');
      assert.equal(await setWeight(modelC.id, '80'), '80');
      const weightById = (snapshot) =>
        Object.fromEntries(snapshot.rows.map((row) => [row.id, row.weight]));
      const expectedWeights = {
        [modelA.id]: '20',
        [modelB.id]: '30',
        [modelC.id]: '80',
      };
      snap = await aiSnapshot();
      assert.deepEqual(weightById(snap), expectedWeights);

      await setStrategy('normal');
      snap = await aiSnapshot();
      assert.equal(snap.strategyValue, 'normal');
      assert.equal(snap.listNormal, true);
      assert.ok(snap.rows.every((row) => row.weightDisplay === 'none'));
      assert.deepEqual(weightById(snap), expectedWeights);
      assert.equal(snap.strategyNoteHidden, false);
      assert.equal(snap.failoverNoteHidden, false);
      assert.ok(snap.summary.includes('已选 3 个'), snap.summary);
      assert.ok(snap.summary.includes('可用 3 个'), snap.summary);

      // 常规下排序按钮仍可用：下移首行后再上移恢复原顺序。
      const firstId = snap.rows[0].id;
      const secondId = snap.rows[1].id;
      assert.equal(await clickAction(firstId, 'down'), true);
      await waitFor(
        `Number(document.querySelectorAll('#agg-ai-list [data-ai-model-id]')[1].dataset.aiModelId) === ${firstId}`,
        { label: '常规策略下首行下移' }
      );
      snap = await aiSnapshot();
      assert.deepEqual(snap.rows.slice(0, 2).map((row) => row.id), [secondId, firstId]);
      assert.equal(await clickAction(firstId, 'up'), true);
      await waitFor(
        `Number(document.querySelectorAll('#agg-ai-list [data-ai-model-id]')[0].dataset.aiModelId) === ${firstId}`,
        { label: '常规策略下移回首行' }
      );

      // 选中与 A 同名但停用的 E：同名组存在时轻提示消失，并追加 503 警告。
      const pickedE = await pickAdd(modelE.id);
      assert.equal(pickedE.value, String(modelE.id));
      await evalJs("document.querySelector('#agg-ai-add-btn').click(); true");
      await waitFor(
        "document.querySelectorAll('#agg-ai-list [data-ai-model-id]').length === 4",
        { label: '常规策略下添加同名停用模型 E' }
      );
      snap = await aiSnapshot();
      assert.equal(snap.failoverNoteHidden, true, '存在同名组时轻提示应消失');
      assert.equal(snap.warningHidden, true, '仍有可用模型时不应显示警告');
      assert.ok(snap.rows.every((row) => row.weightDisplay === 'none'));

      assert.equal(await clickAction(modelE.id, 'remove'), true);
      await waitFor(
        "document.querySelectorAll('#agg-ai-list [data-ai-model-id]').length === 3",
        { label: '常规策略下移除模型 E' }
      );
      snap = await aiSnapshot();
      assert.equal(snap.failoverNoteHidden, false);
      assert.equal(snap.warningHidden, true);

      // 全部选中模型不可用：现有警告追加 503 文案，但允许保存。
      await pickAdd(modelE.id);
      await evalJs("document.querySelector('#agg-ai-add-btn').click(); true");
      await waitFor(
        "document.querySelectorAll('#agg-ai-list [data-ai-model-id]').length === 4",
        { label: '常规策略下重新添加停用模型 E' }
      );
      for (const id of [modelA.id, modelB.id, modelC.id]) {
        assert.equal(await clickAction(id, 'remove'), true);
      }
      await waitFor(
        "document.querySelectorAll('#agg-ai-list [data-ai-model-id]').length === 1",
        { label: '常规策略下只保留停用模型 E' }
      );
      snap = await aiSnapshot();
      assert.equal(snap.warningHidden, false, '全部不可用时必须显示警告');
      assert.equal(snap.warningText, '，网关会拒绝请求；请启用模型或补充 API Key。常规策略下请求会返回 503。');
      assert.ok(snap.summary.includes('可用 0 个'), snap.summary);
      assert.equal(snap.addAllDisabled, false);

      assert.equal(await clickAction(modelE.id, 'remove'), true);
      await waitFor(
        "document.querySelectorAll('#agg-ai-list [data-ai-model-id]').length === 0",
        { label: '常规策略下移除模型 E 清空列表' }
      );
      await evalJs("document.querySelector('#agg-ai-add-all').click(); true");
      await waitFor(
        "document.querySelectorAll('#agg-ai-list [data-ai-model-id]').length === 3",
        { label: '警告检查后重新添加全部已启用模型' }
      );
      assert.equal(await setWeight(modelA.id, '20'), '20');
      assert.equal(await setWeight(modelB.id, '30'), '30');
      assert.equal(await setWeight(modelC.id, '80'), '80');
      snap = await aiSnapshot();
      assert.deepEqual(weightById(snap), expectedWeights);

      // 故障转移开关在常规下仍生效；无同名提示只在开启时显示。
      await evalJs("document.querySelector('#agg-ai-failover').click(); true");
      snap = await aiSnapshot();
      assert.equal(snap.failoverChecked, false);
      assert.equal(snap.failoverNoteHidden, true);
      assert.equal(snap.failoverHint, '只使用第一个可用的同名模型资源，失败直接返回。');
      assert.ok(snap.liveText.includes('故障转移已关闭'), snap.liveText);
      await evalJs("document.querySelector('#agg-ai-failover').click(); true");
      snap = await aiSnapshot();
      assert.equal(snap.failoverChecked, true);
      assert.equal(snap.failoverNoteHidden, false);

      // 切回权重验证 20 / 30 / 80 未丢失，再切回常规保存。
      await setStrategy('weighted');
      snap = await aiSnapshot();
      assert.equal(snap.strategyValue, 'weighted');
      assert.equal(snap.listNormal, false);
      assert.deepEqual(weightById(snap), expectedWeights);
      assert.ok(snap.rows.every((row) => row.error === ''));
      await setStrategy('normal');
      snap = await aiSnapshot();
      assert.equal(snap.strategyValue, 'normal');
      assert.ok(snap.rows.every((row) => row.weightDisplay === 'none'));

      await evalJs("document.querySelector('[data-save]').click(); true");
      await waitFor(
        `document.querySelectorAll('.modal-overlay').length === 0 &&
         window.__aggStub.puts.length === 3`,
        { label: '常规策略保存成功并关闭弹窗' }
      );
      const normalSaved = await evalJs('window.__aggStub.puts[2]');
      assert.equal(normalSaved.body.config.strategy, 'normal');
      assert.equal(normalSaved.body.config.failover, true);
      assert.deepEqual(
        [...normalSaved.body.config.modelIds].sort((a, b) => a - b),
        [modelA.id, modelB.id, modelC.id].sort((a, b) => a - b)
      );
      assert.deepEqual(normalSaved.body.config.modelWeights, {
        [String(modelA.id)]: 20,
        [String(modelB.id)]: 30,
        [String(modelC.id)]: 80,
      });

      // 列表卡片与网关信息弹窗展示常规策略。
      await waitFor(`document.querySelector('[data-agg-id="${fixture.id}"]')`, {
        label: '常规保存后聚合卡片重新渲染',
      });
      const normalCardMeta = await evalJs(
        `document.querySelector('[data-agg-id="${fixture.id}"] .agg-card-meta').innerText`
      );
      assert.ok(normalCardMeta.includes('常规'), normalCardMeta);
      assert.ok(normalCardMeta.includes('故障转移'), normalCardMeta);

      await evalJs(`document.querySelector('[data-agg-copy="${fixture.id}"]').click(); true`);
      await waitFor(
        "document.querySelector('.modal-overlay') && document.querySelector('.modal-overlay').innerText.includes('AI 网关接入信息')",
        { label: '常规策略网关信息弹窗' }
      );
      const gatewayText = await evalJs(
        "document.querySelector('.modal-overlay').innerText.replace(/\\s+/g, ' ')"
      );
      assert.ok(gatewayText.includes('常规'), gatewayText);
      assert.ok(gatewayText.includes('同名模型间切换'), gatewayText);
      assert.ok(gatewayText.includes('可路由的模型'), gatewayText);
      assert.ok(
        gatewayText.includes('客户端请求的 model 决定使用哪个模型；失败时只在同名模型资源之间切换。'),
        gatewayText
      );
      assert.ok(gatewayText.includes('请求聚合外的 model 会按协议返回 404'), gatewayText);
      await evalJs("document.querySelector('.modal-overlay [data-close]').click(); true");
      await waitFor("document.querySelectorAll('.modal-overlay').length === 0", {
        label: '关闭网关信息弹窗',
      });

      // 重新打开编辑器仍为常规，权重隐藏且为保存后的值。
      await evalJs(`document.querySelector('[data-agg-id="${fixture.id}"]').click(); true`);
      await waitFor("document.querySelector('.modal-overlay #agg-ai-strategy')", {
        label: '重新打开常规聚合编辑器',
      });
      await sleep(150);
      snap = await aiSnapshot();
      assert.equal(snap.strategyValue, 'normal');
      assert.equal(snap.listNormal, true);
      assert.deepEqual(weightById(snap), expectedWeights);
      assert.ok(snap.rows.every((row) => row.weightDisplay === 'none'));
      assert.ok(snap.summary.includes('常规策略按客户端 model 匹配同名模型'), snap.summary);

      // 切回权重确认保存值可继续编辑；常规下隐藏的非法权重不显示、不阻塞、不进入汇总。
      await setStrategy('weighted');
      snap = await aiSnapshot();
      assert.deepEqual(weightById(snap), expectedWeights);
      assert.equal(await setWeight(modelA.id, '0'), '0');
      await setStrategy('normal');
      snap = await aiSnapshot();
      const rowA = snap.rows.find((row) => row.id === modelA.id);
      assert.equal(rowA.error, '权重需为 1–100 的整数。');
      assert.equal(rowA.errorDisplay, 'none', '常规下权重错误应被隐藏');
      assert.ok(snap.summary.includes('常规策略按客户端 model 匹配同名模型'), snap.summary);
      assert.ok(!snap.summary.includes('待修正'), snap.summary);

      await evalJs("document.querySelector('[data-save]').click(); true");
      await waitFor(
        `document.querySelectorAll('.modal-overlay').length === 0 &&
         window.__aggStub.puts.length === 4`,
        { label: '隐藏非法权重下常规策略仍保存成功' }
      );
      const fallbackSaved = await evalJs('window.__aggStub.puts[3]');
      assert.equal(fallbackSaved.body.config.strategy, 'normal');
      assert.deepEqual(fallbackSaved.body.config.modelWeights, {
        [String(modelA.id)]: 10,
        [String(modelB.id)]: 30,
        [String(modelC.id)]: 80,
      });

      await waitFor(`document.querySelector('[data-agg-id="${fixture.id}"]')`, {
        label: '隐藏非法权重保存后卡片渲染',
      });
      await evalJs(`document.querySelector('[data-agg-id="${fixture.id}"]').click(); true`);
      await waitFor("document.querySelector('.modal-overlay #agg-ai-strategy')", {
        label: '再次打开常规编辑器验证 fallback 权重',
      });
      await sleep(150);
      snap = await aiSnapshot();
      assert.equal(snap.strategyValue, 'normal');
      assert.deepEqual(weightById(snap), {
        [modelA.id]: '10',
        [modelB.id]: '30',
        [modelC.id]: '80',
      });
      assert.ok(snap.rows.every((row) => row.weightDisplay === 'none'));
      await evalJs("document.querySelector('.modal-overlay [data-cancel]').click(); true");
      await waitFor("document.querySelectorAll('.modal-overlay').length === 0", {
        label: '关闭常规聚合编辑器',
      });

      assert.deepEqual(exceptions, [], `未捕获异常：${exceptions.join(' | ')}`);
      t.diagnostic(
        `真实 Chrome 通过：旧 random 归一化、下拉添加/全部添加、排序、权重显隐、非法权重、保存失败重试、390px 无横向滚动、常规三态/同名提示/跳过权重校验保存`
      );
      if (consoleErrors.length) {
        t.diagnostic(`console error（未断言）：${consoleErrors.join(' | ')}`);
      }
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
      fs.rmSync(uiDataDir, { recursive: true, force: true });
      fs.rmSync(profileDir, { recursive: true, force: true });
    }
  }
);
