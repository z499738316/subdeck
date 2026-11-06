import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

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
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test(
  'AI 模型按请求计费真实 DOM：两组布局、五态、错误、开关、保存回显、390px 与统计口径',
  { skip: chromePath ? false : '未找到 Chrome；设置 CHROME_BIN 后重跑', timeout: 180_000 },
  async (t) => {
    const uiDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-pricing-ui-'));
    const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-pricing-profile-'));
    const exceptions = [];
    const consoleErrors = [];
    let server = null;
    let chrome = null;
    let cdp = null;
    let logChild = null;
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

    const billingSnapshot = () =>
      evalJs(`(() => {
        const q = (selector) => document.querySelector(selector);
        const request = q('#ai-price-request');
        const requestError = q('#ai-price-request-error');
        const state = q('#ai-billing-state');
        const tokenGroup = q('.billing-token-group');
        const requestGroup = q('.billing-request-group');
        const suffix = q('.billing-request-field .input-suffix > span');
        const note = q('.billing-request-note');
        const formula = q('.billing-formula');
        const topError = q('#ai-billing-error');
        const rect = (el) => {
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { width: r.width, height: r.height, left: r.left, right: r.right, top: r.top };
        };
        const values = ['#ai-price-input', '#ai-price-output', '#ai-price-cache-write', '#ai-price-cache-read']
          .map((selector) => q(selector)?.value ?? null);
        return {
          headings: Array.from(document.querySelectorAll('.billing-price-heading')).map((el) => el.textContent.trim()),
          tokenHeading: q('#ai-billing-token-heading')?.textContent.trim() || '',
          requestHeading: q('#ai-billing-request-heading')?.textContent.trim() || '',
          tokenGroupRole: tokenGroup?.getAttribute('role') || null,
          tokenGroupLabelledBy: tokenGroup?.getAttribute('aria-labelledby') || null,
          requestGroupRole: requestGroup?.getAttribute('role') || null,
          requestGroupLabelledBy: requestGroup?.getAttribute('aria-labelledby') || null,
          tokenInputCount: document.querySelectorAll('.billing-price-grid [data-billing-field]').length,
          requestExists: Boolean(request),
          requestType: request?.getAttribute('type') || null,
          requestInputMode: request?.getAttribute('inputmode') || null,
          requestAutocomplete: request?.getAttribute('autocomplete') || null,
          requestSpellcheck: request?.getAttribute('spellcheck') || null,
          requestEnterKeyHint: request?.getAttribute('enterkeyhint') || null,
          requestDescribedBy: request?.getAttribute('aria-describedby') || null,
          requestValue: request ? request.value : null,
          requestDisabled: request ? request.disabled : null,
          requestAriaInvalid: request ? request.getAttribute('aria-invalid') : null,
          requestError: requestError && !requestError.hidden ? requestError.textContent.trim() : '',
          requestErrorHidden: requestError ? requestError.hidden : null,
          suffixText: suffix?.textContent.trim() || '',
          suffixWhiteSpace: suffix ? getComputedStyle(suffix).whiteSpace : null,
          requestRect: rect(request),
          suffixRect: rect(suffix),
          hint: q('#ai-price-request-hint')?.textContent.trim() || '',
          note: note ? note.textContent.replace(/\\s+/g, ' ').trim() : '',
          formula: formula ? formula.textContent.replace(/\\s+/g, ' ').trim() : '',
          stateText: state?.textContent.trim() || '',
          stateClass: state?.className || '',
          stateRole: state?.getAttribute('role') || null,
          stateAriaLive: state?.getAttribute('aria-live') || null,
          stateAriaAtomic: state?.getAttribute('aria-atomic') || null,
          topErrorHidden: topError ? topError.hidden : null,
          topError: topError && !topError.hidden ? topError.textContent.trim() : '',
          topErrorRole: topError?.getAttribute('role') || null,
          multiplierValue: q('#ai-multiplier') ? q('#ai-multiplier').value : null,
          multiplierDisabled: q('#ai-multiplier') ? q('#ai-multiplier').disabled : null,
          multiplierSuffix: q('.billing-multiplier-field .input-suffix > span')?.textContent.trim() || '',
          allBillingDisabled: Array.from(document.querySelectorAll('[data-billing-field]')).every((el) => el.disabled),
          enabledChecked: q('#ai-billing-enabled') ? q('#ai-billing-enabled').checked : null,
          tokenValues: values
        };
      })()`);

    const setBillingValue = (selector, value, { blur = false } = {}) =>
      evalJs(`(() => {
        const input = document.querySelector(${JSON.stringify(selector)});
        if (!input) return 'missing';
        input.value = ${JSON.stringify(value)};
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
        ${blur ? "input.dispatchEvent(new Event('blur'));" : ''}
        return input.value;
      })()`);

    const toggleBilling = () =>
      evalJs(`(() => {
        const input = document.querySelector('#ai-billing-enabled');
        input.click();
        return input.checked;
      })()`);

    const readPricing = (id) =>
      evalJs(`(async () => {
        const res = await fetch('/deck/api/resources/${id}', { cache: 'no-store' });
        const data = await res.json();
        return data.resource.ai.pricing;
      })()`);

    try {
      const port = await freePort();
      base = `http://127.0.0.1:${port}`;
      server = spawn(process.execPath, ['--no-warnings', 'server.js'], {
        cwd: root,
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

      const username = 'uipricing';
      const password = 'ui-pricing-password-123';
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
      const created = await pageFetch('/deck/api/resources', {
        method: 'POST',
        body: {
          name: 'UI 请求计费模型',
          slug: `ui-pricing-model-${stamp}`,
          kind: 'ai_model',
          enabled: true,
          ai: {
            protocol: 'openai',
            endpoints: [{ type: 'openai', path: '/v1/chat/completions', method: 'POST' }],
            baseUrl: 'https://example.com',
            model: 'ui-pricing-model',
            auth: 'none',
            thinkingPolicy: 'auto',
            allowPrivate: false,
          },
        },
      });
      assert.equal(
        created.status,
        201,
        `创建 AI 模型失败：${created.status} ${created.text}`
      );
      const resourceId = created.data.resource.id;
      assert.ok(resourceId > 0);
      assert.deepEqual(
        {
          request: created.data.resource.ai.pricing?.request,
          configured: created.data.resource.ai.pricing?.configured,
        },
        { request: 0, configured: false },
        '新资源请求价默认 0 且计费未启用'
      );

      await navigate(
        `${base}/deck/?t=${stamp}#/r/${resourceId}`,
        "document.querySelector('#ai-price-request')"
      );

      /* 1. 桌面结构：两组标题、请求字段与后缀、公式、倍率 */
      let snap = await billingSnapshot();
      assert.deepEqual(snap.headings, [
        '按 token 计费（元 / 百万 tokens）',
        '按请求计费（元 / 次）',
      ]);
      assert.equal(snap.tokenHeading, '按 token 计费（元 / 百万 tokens）');
      assert.equal(snap.requestHeading, '按请求计费（元 / 次）');
      assert.equal(snap.tokenGroupRole, 'group');
      assert.equal(snap.tokenGroupLabelledBy, 'ai-billing-token-heading');
      assert.equal(snap.requestGroupRole, 'group');
      assert.equal(snap.requestGroupLabelledBy, 'ai-billing-request-heading');
      assert.equal(snap.tokenInputCount, 4);
      assert.equal(snap.requestExists, true);
      assert.equal(snap.requestType, 'text');
      assert.equal(snap.requestInputMode, 'decimal');
      assert.equal(snap.requestAutocomplete, 'off');
      assert.equal(snap.requestSpellcheck, 'false');
      assert.equal(snap.requestEnterKeyHint, 'next');
      assert.equal(
        snap.requestDescribedBy,
        'ai-price-request-hint ai-price-request-error'
      );
      assert.equal(snap.suffixText, '元/次');
      assert.equal(snap.suffixWhiteSpace, 'nowrap');
      assert.equal(snap.hint, '只计成功完成的推理请求；留空按 0。');
      assert.match(snap.note, /仅按请求计费时，把上方四项 token 价格设为 0/);
      assert.equal(
        snap.formula,
        '预估费用 =（token 费用 + 计费请求数 × 每次请求价格）× 统一倍率。'
      );
      assert.equal(snap.multiplierSuffix, '×');
      assert.notEqual(snap.requestRect?.width, 0, '请求价格输入应可见');
      assert.equal(snap.stateRole, 'status');
      assert.equal(snap.stateAriaLive, 'polite');
      assert.equal(snap.stateAriaAtomic, 'true');
      assert.equal(snap.topErrorRole, 'alert');

      /* 2. 未启用态：字段禁用、值保留为 0/1 */
      assert.equal(snap.enabledChecked, false);
      assert.equal(snap.stateText, '未启用 · AI 消耗显示「未配置」');
      assert.match(snap.stateClass, /off/);
      assert.equal(snap.requestDisabled, true);
      assert.equal(snap.multiplierDisabled, true);
      assert.equal(snap.allBillingDisabled, true);
      assert.equal(snap.requestValue, '0');
      assert.equal(snap.multiplierValue, '1');
      assert.deepEqual(snap.tokenValues, ['0', '0', '0', '0']);
      assert.equal(snap.requestErrorHidden, true);
      assert.equal(snap.topErrorHidden, true);

      /* 3. 五态：免费 / 输入有误 / 免费 / 倍率 0 / 正常估算 */
      assert.equal(await toggleBilling(), true);
      snap = await billingSnapshot();
      assert.equal(snap.requestDisabled, false);
      assert.equal(snap.multiplierDisabled, false);
      assert.equal(snap.allBillingDisabled, false);
      assert.equal(snap.stateText, '已启用 · 免费（¥0.00）');
      assert.match(snap.stateClass, /success/);

      await setBillingValue('#ai-price-request', '-1', { blur: true });
      snap = await billingSnapshot();
      assert.equal(snap.stateText, '已启用 · 输入有误，保存前请修正');
      assert.match(snap.stateClass, /danger/);
      assert.equal(snap.requestError, '每次请求价格不能为负数');
      assert.equal(snap.requestAriaInvalid, 'true');

      await setBillingValue('#ai-price-request', '0');
      snap = await billingSnapshot();
      assert.equal(snap.stateText, '已启用 · 免费（¥0.00）');
      assert.match(snap.stateClass, /success/);
      assert.equal(snap.requestError, '');
      assert.equal(snap.requestErrorHidden, true);

      await setBillingValue('#ai-price-request', '0.5');
      await setBillingValue('#ai-multiplier', '0');
      snap = await billingSnapshot();
      assert.equal(snap.stateText, '已启用 · 倍率为 0，预估费用恒为 ¥0.00');
      assert.match(snap.stateClass, /muted/);

      await setBillingValue('#ai-multiplier', '1');
      snap = await billingSnapshot();
      assert.equal(snap.stateText, '已启用 · 按当前价格估算');
      assert.match(snap.stateClass, /success/);
      assert.equal(snap.requestError, '');

      /* 4. 请求价错误文案：均以「每次请求价格」开头 */
      const invalidCases = [
        ['1e3', '每次请求价格不支持科学计数法'],
        ['1,000', '每次请求价格请输入半角数字，例如 2 或 0.5'],
        ['0.1234567', '每次请求价格最多 6 位小数'],
        ['1000000.1', '每次请求价格不能超过 1,000,000'],
      ];
      for (const [value, expected] of invalidCases) {
        await setBillingValue('#ai-price-request', value, { blur: true });
        snap = await billingSnapshot();
        assert.equal(snap.requestError, expected, `输入 ${value} 的错误文案`);
        assert.equal(snap.requestAriaInvalid, 'true', `输入 ${value} 应标记 aria-invalid`);
        assert.equal(snap.stateText, '已启用 · 输入有误，保存前请修正');
      }
      await setBillingValue('#ai-price-request', '0.5', { blur: true });
      snap = await billingSnapshot();
      assert.equal(snap.requestError, '');
      assert.equal(snap.requestAriaInvalid, 'false');
      assert.equal(snap.stateText, '已启用 · 按当前价格估算');

      /* 5. 开关关闭/开启：输入禁用但值不丢 */
      assert.equal(await toggleBilling(), false);
      snap = await billingSnapshot();
      assert.equal(snap.stateText, '未启用 · AI 消耗显示「未配置」');
      assert.equal(snap.requestDisabled, true);
      assert.equal(snap.allBillingDisabled, true);
      assert.equal(snap.requestValue, '0.5');
      assert.equal(snap.multiplierValue, '1');
      assert.equal(snap.requestErrorHidden, true);
      assert.equal(snap.topErrorHidden, true);

      assert.equal(await toggleBilling(), true);
      snap = await billingSnapshot();
      assert.equal(snap.requestDisabled, false);
      assert.equal(snap.requestValue, '0.5');
      assert.equal(snap.multiplierValue, '1');
      assert.equal(snap.stateText, '已启用 · 按当前价格估算');

      /* 6. 服务端 400：顶部提示、字段同步、aria-invalid 与聚焦，输入不被清空 */
      await evalJs(`(() => {
        window.__pricingOriginalFetch = window.fetch;
        window.fetch = async (input, init = {}) => {
          const url = String(input);
          const method = String((init && init.method) || 'GET').toUpperCase();
          if (method === 'PUT' && /\\/deck\\/api\\/resources\\/\\d+$/.test(url)) {
            return new Response(JSON.stringify({
              error: { message: '计费输入有误', errors: ['每次请求价格不能为负数'] }
            }), {
              status: 400,
              headers: { 'Content-Type': 'application/json' }
            });
          }
          return window.__pricingOriginalFetch(input, init);
        };
        return true;
      })()`);
      await evalJs("document.querySelector('#ai-save').click(); true");
      await waitFor(
        "document.querySelector('#ai-billing-error') && !document.querySelector('#ai-billing-error').hidden",
        { label: '服务端计费错误' }
      );
      await waitFor("!document.querySelector('#ai-save').disabled", {
        label: '保存失败后按钮恢复',
      });
      snap = await billingSnapshot();
      assert.equal(snap.topError, '每次请求价格不能为负数');
      assert.equal(snap.requestError, '每次请求价格不能为负数');
      assert.equal(snap.requestAriaInvalid, 'true');
      assert.equal(snap.requestValue, '0.5', '服务端错误不应清空用户输入');
      assert.equal(
        await evalJs('document.activeElement && document.activeElement.id'),
        'ai-price-request',
        '服务端计费错误应聚焦对应字段'
      );
      await evalJs(`(() => {
        window.fetch = window.__pricingOriginalFetch;
        delete window.__pricingOriginalFetch;
        return true;
      })()`);

      /* 7. 保存 0.5 → API 回读 → 刷新回显 */
      assert.equal(await setBillingValue('#ai-price-request', '0.5'), '0.5');
      assert.equal(await setBillingValue('#ai-multiplier', '1'), '1');
      await evalJs("document.querySelector('#ai-save').click(); true");
      let pricing = null;
      const saveDeadline = Date.now() + 20_000;
      while (Date.now() < saveDeadline) {
        try {
          pricing = await readPricing(resourceId);
          if (pricing && pricing.request === 0.5 && pricing.configured === true) break;
        } catch {
          /* 保存仍在进行 */
        }
        await sleep(150);
      }
      assert.ok(
        pricing && pricing.request === 0.5 && pricing.configured === true,
        `保存后 API 回读失败：${JSON.stringify(pricing)}`
      );
      assert.equal(pricing.input, 0);
      assert.equal(pricing.multiplier, 1);

      await navigate(
        `${base}/deck/?t=${Date.now()}-reload#/r/${resourceId}`,
        "document.querySelector('#ai-price-request')"
      );
      snap = await billingSnapshot();
      assert.equal(snap.requestValue, '0.5', '刷新后请求价应回显保存值');
      assert.equal(snap.enabledChecked, true);
      assert.equal(snap.requestDisabled, false);
      assert.equal(snap.requestErrorHidden, true);
      assert.equal(snap.stateText, '已启用 · 按当前价格估算');

      /* 8. 统计费用提示：写入一条可归属的成功推理日志 */
      const logsUrl = pathToFileURL(path.join(root, 'src', 'logs.js')).href;
      const dbUrl = pathToFileURL(path.join(root, 'src', 'db.js')).href;
      const logScript = `
import { recordAccessLog, flushAccessLogs } from ${JSON.stringify(logsUrl)};
import { db } from ${JSON.stringify(dbUrl)};
recordAccessLog({
  kind: 'ai',
  targetType: 'aggregate',
  targetId: 1,
  targetName: 'UI 计费聚合',
  slug: 'ui-pricing',
  method: 'POST',
  path: '/cc/ui-pricing/v1/chat/completions',
  status: 200,
  bytes: 128,
  durationMs: 12,
  model: 'ui-pricing-model',
  inputTokens: 100,
  outputTokens: 50,
  detail: { resource_id: ${resourceId}, modelName: 'ui-pricing-model' },
});
const written = flushAccessLogs();
db.close();
console.log(JSON.stringify({ written }));
`;
      logChild = spawn(
        process.execPath,
        ['--no-warnings', '--input-type=module', '-e', logScript],
        {
          cwd: root,
          env: { ...process.env, DATA_DIR: uiDataDir },
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        }
      );
      const logResult = await new Promise((resolve) => {
        let out = '';
        let err = '';
        logChild.stdout.on('data', (chunk) => {
          out += chunk;
        });
        logChild.stderr.on('data', (chunk) => {
          err += chunk;
        });
        logChild.on('exit', (code) => resolve({ code, out, err }));
      });
      logChild = null;
      assert.equal(logResult.code, 0, `写入访问日志失败：${logResult.err}`);
      assert.match(logResult.out, /"written":1/, `访问日志未落库：${logResult.out}`);

      await navigate(
        `${base}/deck/?t=${Date.now()}-stats#/logs`,
        "document.querySelector('[data-logs-tab=\"ai\"]')"
      );
      await evalJs("document.querySelector('[data-logs-tab=\"ai\"]').click(); true");
      await waitFor("document.querySelector('.ai-cost-card')", {
        label: 'AI 消耗费用卡片',
        timeout: 20_000,
      });
      await waitFor(
        "document.querySelector('.ai-groups-table tbody tr') && document.querySelector('.ai-groups-table tbody tr td')",
        { label: '渠道明细行', timeout: 20_000 }
      );
      const stats = await evalJs(`(() => {
        const card = document.querySelector('.ai-cost-card');
        const meta = document.querySelector('.ai-cost-meta');
        const headers = Array.from(document.querySelectorAll('.ai-groups-table thead th')).map((th) => th.textContent.trim());
        return {
          pricingState: card ? card.getAttribute('data-pricing-state') : null,
          cardText: card ? card.innerText.replace(/\\s+/g, ' ').trim() : '',
          amount: document.querySelector('.ai-cost-value')?.getAttribute('data-amount') || '',
          metaText: meta ? meta.innerText.replace(/\\s+/g, ' ').trim() : '',
          metaSmallCount: meta ? meta.querySelectorAll('small').length : 0,
          headerCount: headers.length,
          headers,
          rowCount: document.querySelectorAll('.ai-groups-table tbody tr').length,
          rowText: document.querySelector('.ai-groups-table tbody tr')?.innerText.replace(/\\s+/g, ' ').trim() || '',
          costCellTitle: document.querySelector('.ai-cost-cell')?.getAttribute('title') || '',
          costCellCount: document.querySelectorAll('.ai-cost-cell').length,
        };
      })()`);
      assert.equal(stats.pricingState, 'estimated');
      assert.equal(stats.amount, '0.5', `预估费用应含 1 次 × 0.5，实际 ${stats.amount}`);
      assert.ok(
        stats.metaText.includes('按当前价格估算 · 含 token 与请求费'),
        `费用口径缺失：${stats.metaText}`
      );
      assert.ok(
        stats.metaText.includes('请求列包含失败与 Token 计数；费用只计成功推理请求。'),
        `费用口径小字缺失：${stats.metaText}`
      );
      assert.ok(stats.cardText.includes('¥0.50'), `费用卡片应显示 ¥0.50：${stats.cardText}`);
      assert.equal(stats.headerCount, 9, `明细表应保持 9 列，实际 ${stats.headers.join('|')}`);
      assert.deepEqual(stats.headers, [
        '渠道',
        '模型',
        '请求',
        '输入 tokens',
        '输出 tokens',
        '预估费用',
        '失败',
        '平均首字',
        '流式',
      ]);
      assert.ok(!stats.headers.includes('请求费'), '不应新增请求费列');
      assert.ok(!stats.headers.includes('计费请求数'), '不应新增计费请求数列');
      assert.equal(stats.rowCount, 1);
      assert.ok(stats.rowText.includes('UI 请求计费模型'), `渠道归属错误：${stats.rowText}`);
      assert.ok(stats.rowText.includes('ui-pricing-model'), `模型列错误：${stats.rowText}`);
      assert.equal(stats.costCellCount, 1);
      assert.equal(stats.costCellTitle, '含 token 与请求费');

      /* 9. 390×844 与 360px：无横向滚动、字段与后缀可见、深浅色 */
      await navigate(
        `${base}/deck/?t=${Date.now()}-mobile#/r/${resourceId}`,
        "document.querySelector('#ai-price-request')"
      );
      const mobileSnapshot = () =>
        evalJs(`(() => {
          const rect = (el) => {
            if (!el) return null;
            const r = el.getBoundingClientRect();
            return { width: r.width, height: r.height, left: r.left, right: r.right };
          };
          const request = document.querySelector('#ai-price-request');
          const suffix = document.querySelector('.billing-request-field .input-suffix > span');
          const panel = document.querySelector('.ai-pricing-panel');
          const rects = Array.from(panel ? panel.querySelectorAll('*') : [])
            .map((el) => el.getBoundingClientRect())
            .filter((r) => r.width > 0 && r.height > 0);
          return {
            innerWidth: window.innerWidth,
            scrollWidth: document.documentElement.scrollWidth,
            bodyScrollWidth: document.body.scrollWidth,
            panelScrollWidth: panel ? panel.scrollWidth : 0,
            panelClientWidth: panel ? panel.clientWidth : 0,
            maxRight: rects.length ? Math.max(...rects.map((r) => r.right)) : 0,
            request: rect(request),
            suffix: rect(suffix),
            suffixText: suffix ? suffix.textContent.trim() : '',
            suffixWhiteSpace: suffix ? getComputedStyle(suffix).whiteSpace : '',
            requestHeight: request ? request.getBoundingClientRect().height : 0,
            requestDisabled: request ? request.disabled : null,
            multiplier: rect(document.querySelector('#ai-multiplier')),
            tokenWidths: Array.from(document.querySelectorAll('.billing-price-grid input')).map(
              (el) => el.getBoundingClientRect().width
            )
          };
        })()`);

      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 390,
        height: 844,
        deviceScaleFactor: 1,
        mobile: true,
      });
      await sleep(300);
      let mobile = await mobileSnapshot();
      assert.equal(mobile.innerWidth, 390);
      assert.ok(
        mobile.scrollWidth <= mobile.innerWidth,
        `390px 页面横向滚动：${mobile.scrollWidth} > ${mobile.innerWidth}`
      );
      assert.ok(
        mobile.maxRight <= mobile.innerWidth + 1,
        `390px 计费面板元素超出视口：${mobile.maxRight} > ${mobile.innerWidth}`
      );
      assert.ok(mobile.request && mobile.request.width > 100, '390px 请求输入不可见');
      assert.ok(mobile.request.right <= mobile.innerWidth + 1, '390px 请求输入超出视口');
      assert.ok(mobile.suffix && mobile.suffix.width > 0, '390px 元/次 后缀不可见');
      assert.equal(mobile.suffixText, '元/次');
      assert.equal(mobile.suffixWhiteSpace, 'nowrap');
      assert.ok(mobile.suffix.right <= mobile.innerWidth + 1, '390px 元/次 后缀超出视口');
      assert.ok(mobile.requestHeight >= 39.5, `390px 请求输入高度不足：${mobile.requestHeight}`);
      assert.ok(
        Math.min(...mobile.tokenWidths) > 200,
        `390px token 输入应单列全宽：${mobile.tokenWidths.join(',')}`
      );
      assert.ok(mobile.multiplier && mobile.multiplier.width > 200, '390px 倍率应取消 240px 限宽');

      for (const theme of ['light', 'dark']) {
        await evalJs(
          `document.documentElement.dataset.theme = ${JSON.stringify(theme)}; true`
        );
        await sleep(150);
        mobile = await mobileSnapshot();
        assert.ok(
          mobile.scrollWidth <= mobile.innerWidth,
          `${theme} 主题 390px 横向滚动：${mobile.scrollWidth} > ${mobile.innerWidth}`
        );
        assert.ok(mobile.suffix && mobile.suffix.width > 0, `${theme} 主题后缀不可见`);
      }

      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 360,
        height: 800,
        deviceScaleFactor: 1,
        mobile: true,
      });
      await sleep(300);
      mobile = await mobileSnapshot();
      assert.equal(mobile.innerWidth, 360);
      assert.ok(
        mobile.scrollWidth <= mobile.innerWidth,
        `360px 页面横向滚动：${mobile.scrollWidth} > ${mobile.innerWidth}`
      );
      assert.ok(
        mobile.maxRight <= mobile.innerWidth + 1,
        `360px 计费面板元素超出视口：${mobile.maxRight} > ${mobile.innerWidth}`
      );
      assert.ok(mobile.request && mobile.request.width > 80, '360px 请求输入不可见');
      assert.equal(mobile.suffixText, '元/次');
      await cdp.send('Emulation.clearDeviceMetricsOverride');
      await sleep(100);

      assert.deepEqual(exceptions, [], `未捕获异常：${exceptions.join(' | ')}`);
      t.diagnostic(
        '真实 Chrome 通过：两组布局、五态、四类错误文案、开关保留、保存/刷新回显、统计含请求费提示与 9 列、390/360px 深浅色无横向滚动'
      );
      if (consoleErrors.length) {
        t.diagnostic(`console error（未断言）：${consoleErrors.join(' | ')}`);
      }
    } finally {
      if (cdp) cdp.close();
      if (logChild) {
        try {
          logChild.kill('SIGKILL');
        } catch {
          /* ignore */
        }
      }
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
