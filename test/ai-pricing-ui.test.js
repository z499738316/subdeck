import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

/* ---------------------- 静态契约 ---------------------- */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** 取出所有同条件的 @media 块内容（按大括号配对，避免跨块误匹配）。 */
function cssMediaBlocks(css, condition) {
  const marker = `@media (${condition})`;
  const blocks = [];
  let index = 0;
  while ((index = css.indexOf(marker, index)) !== -1) {
    const open = css.indexOf('{', index);
    if (open === -1) break;
    let depth = 0;
    let end = open;
    for (; end < css.length; end += 1) {
      if (css[end] === '{') depth += 1;
      else if (css[end] === '}') {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    blocks.push(css.slice(open + 1, end));
    index = end + 1;
  }
  return blocks;
}

test('三种计费 UI 静态契约：模式、试算、节假日入口与版本标签', () => {
  const app = fs.readFileSync(path.join(root, 'public/js/app.js'), 'utf8');
  const stats = fs.readFileSync(path.join(root, 'public/js/stats.js'), 'utf8');
  const versions = fs.readFileSync(path.join(root, 'public/js/versions.js'), 'utf8');
  const versionBackend = fs.readFileSync(path.join(root, 'src/versions.js'), 'utf8');
  const api = fs.readFileSync(path.join(root, 'public/js/api.js'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'public/css/app.css'), 'utf8');

  for (const hook of [
    'id="ai-billing-mode"',
    'value="usage"',
    'value="per_request"',
    'value="expression"',
    'id="ai-pricing-expression"',
    'id="ai-expression-counter"',
    'id="ai-expression-error"',
    'id="ai-expression-help"',
    'id="ai-trial-run"',
    'id="ai-trial-result"',
    'data-billing-modes="usage per_request"',
    'data-mode-panel="usage"',
    'data-mode-panel="per_request"',
    'data-mode-panel="expression"',
    'id="holiday-json"',
    'id="holiday-save"',
    'id="holiday-reset"',
    'data-ai-pricing-mode=',
    '填写密钥、令牌或其他隐私信息',
  ]) {
    assert.ok(app.includes(hook), `app.js 缺少 ${hook}`);
  }
  for (const hook of [
    'data-pricing-state',
    'ai-mode-chip',
    'ai-billable-input',
    '表达式 · 逐条请求求值后汇总',
    'holidayDataMissingYears',
    'costPartial',
  ]) {
    assert.ok(stats.includes(hook), `stats.js 缺少 ${hook}`);
  }
  assert.ok(versions.includes("'ai.pricing.mode': '计费方式'"));
  assert.ok(versions.includes("'ai.pricing.expression': '计费表达式'"));
  assert.ok(versionBackend.includes('该版本早于表达式计费'));
  assert.ok(api.includes('previewAiPricing'));
  assert.ok(api.includes('aiHolidays'));
  assert.ok(api.includes('saveAiHolidays'));
  assert.ok(api.includes('resetAiHolidays'));
  assert.match(css, /\.billing-group\.is-off\s*\{/);
  assert.match(css, /\.billing-mode-option/);
  assert.match(css, /\.billing-trial/);
  assert.match(css, /\.holiday-json/);
  assert.match(
    css,
    /@media screen and \(min-width: 721px\) and \(max-width: 900px\)[\s\S]*?\.ai-model-page \.ai-editor-actions\s*\{[^}]*width:\s*auto/,
    '721–900px 必须在 AI 编辑器作用域内复位操作区宽度'
  );
  assert.ok(
    cssMediaBlocks(css, 'max-width: 900px').some((block) =>
      /\.billing-trial-actions \.btn\s*,\s*\.billing-example\s*\{[^}]*min-height:\s*44px/.test(block)
    ),
    '≤900px 试算按钮与示例 chip 必须在 max-width:900px 内设置 min-height:44px'
  );
});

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
  'AI 模型三种计费真实 DOM：模式切换、表达式试算与错误、保存回显、节假日、列表与统计',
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

    const snapshot = () =>
      evalJs(`(() => {
        const q = (selector) => document.querySelector(selector);
        const modes = Array.from(document.querySelectorAll('input[name="ai-billing-mode"]')).map((input) => ({
          value: input.value,
          checked: input.checked,
          label: input.closest('.billing-mode-option')?.innerText.replace(/\\s+/g, ' ').trim() || ''
        }));
        const panels = {};
        for (const panel of document.querySelectorAll('[data-mode-panel]')) {
          panels[panel.dataset.modePanel] = { hidden: panel.hidden, text: panel.innerText.replace(/\\s+/g, ' ').trim() };
        }
        const state = q('#ai-billing-state');
        const expression = q('#ai-pricing-expression');
        const expressionError = q('#ai-expression-error');
        const trialResult = q('#ai-trial-result');
        return {
          modes,
          panels,
          requestHidden: q('.billing-request-group')?.hidden,
          requestHeading: q('#ai-billing-request-heading')?.textContent.trim() || '',
          requestLabel: q('#ai-price-request-label')?.textContent.trim() || '',
          requestNote: q('#ai-billing-request-note')?.textContent.trim() || '',
          stateText: state?.textContent.trim() || '',
          stateClass: state?.className || '',
          enabled: q('#ai-billing-enabled')?.checked,
          expressionValue: expression?.value || '',
          expressionDisabled: expression?.disabled,
          expressionAriaInvalid: expression?.getAttribute('aria-invalid'),
          counter: q('#ai-expression-counter')?.textContent.trim() || '',
          counterOver: q('#ai-expression-counter')?.classList.contains('over'),
          expressionErrorHidden: expressionError?.hidden,
          expressionErrorText: expressionError ? expressionError.innerText.replace(/\\s+/g, ' ').trim() : '',
          expressionErrorMarks: Array.from(expressionError?.querySelectorAll('mark') || []).map((el) => el.textContent),
          expressionHelpTableRows: document.querySelectorAll('.billing-variable-table tbody tr').length,
          exampleButtons: document.querySelectorAll('[data-expression-example]').length,
          trialDisabled: q('#ai-trial-run')?.disabled,
          trialResultHidden: trialResult?.hidden,
          trialResultText: trialResult ? trialResult.innerText.replace(/\\s+/g, ' ').trim() : '',
          offHintHidden: q('#ai-expression-off-hint')?.hidden,
          groupsOff: Array.from(document.querySelectorAll('.billing-group')).map((el) => el.classList.contains('is-off')),
          topErrorHidden: q('#ai-billing-error')?.hidden,
          topErrorText: q('#ai-billing-error') ? q('#ai-billing-error').innerText.replace(/\\s+/g, ' ').trim() : ''
        };
      })()`);

    const setValue = (selector, value, event = 'input') =>
      evalJs(`(() => {
        const input = document.querySelector(${JSON.stringify(selector)});
        if (!input) return 'missing';
        input.value = ${JSON.stringify(value)};
        input.dispatchEvent(new Event(${JSON.stringify(event)}, { bubbles: true }));
        return input.value;
      })()`);

    const setMode = (mode) =>
      evalJs(`(() => {
        const input = document.querySelector('input[name="ai-billing-mode"][value=${JSON.stringify(
          mode
        )}]');
        input.click();
        return input.checked;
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

    const waitPricing = async (id, predicate, label) => {
      const deadline = Date.now() + 20_000;
      let pricing = null;
      while (Date.now() < deadline) {
        try {
          pricing = await readPricing(id);
          if (predicate(pricing)) return pricing;
        } catch {
          /* 保存仍在进行 */
        }
        await sleep(150);
      }
      throw new Error(`保存后 API 回读失败：${label} ${JSON.stringify(pricing)}`);
    };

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
          name: 'UI 三模式模型',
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
      assert.equal(created.data.resource.ai.pricing?.mode, 'usage');
      assert.equal(created.data.resource.ai.pricing?.expression, '');
      assert.equal(created.data.resource.ai.pricing?.configured, false);

      await navigate(
        `${base}/deck/?t=${stamp}#/r/${resourceId}`,
        "document.querySelector('#ai-billing-mode')"
      );

      /* 1. 默认按量、未启用：三种卡片、面板显隐、表达式可编辑、试算禁用 */
      let snap = await snapshot();
      assert.deepEqual(snap.modes.map((item) => item.value), [
        'usage',
        'per_request',
        'expression',
      ]);
      assert.deepEqual(snap.modes.map((item) => item.checked), [true, false, false]);
      assert.match(snap.modes[0].label, /按量/);
      assert.match(snap.modes[1].label, /按次/);
      assert.match(snap.modes[2].label, /表达式/);
      assert.equal(snap.panels.usage.hidden, false);
      assert.equal(snap.panels.per_request.hidden, true);
      assert.equal(snap.panels.expression.hidden, true);
      assert.equal(snap.requestHidden, false);
      assert.equal(snap.enabled, false);
      assert.match(snap.stateText, /未启用/);
      assert.match(snap.stateClass, /off/);
      assert.equal(snap.expressionDisabled, false, '未启用时表达式仍可编辑');
      assert.equal(snap.trialDisabled, true);
      assert.equal(snap.expressionHelpTableRows, 13);
      assert.equal(snap.exampleButtons, 4);
      assert.equal(snap.expressionErrorHidden, true);
      assert.ok(snap.groupsOff.every(Boolean), '未启用时计费组应带 is-off 视觉态');
      assert.equal(snap.topErrorHidden, true);

      /* 2. 启用按量：状态、字段与保存回读 */
      assert.equal(await toggleBilling(), true);
      snap = await snapshot();
      assert.match(snap.stateText, /按量 · 免费/);
      assert.ok(snap.groupsOff.every((off) => off === false));
      await setValue('#ai-price-input', '1');
      await setValue('#ai-price-output', '2');
      await setValue('#ai-price-request', '0.5');
      snap = await snapshot();
      assert.match(snap.stateText, /按量 · 预估费用按当前价格回算/);
      await evalJs("document.querySelector('#ai-save').click(); true");
      let pricing = await waitPricing(
        resourceId,
        (item) => item.configured === true && item.input === 1,
        '按量启用'
      );
      assert.equal(pricing.mode, 'usage');
      assert.equal(pricing.request, 0.5);

      /* 3. 按次：只提交请求价，标题/提示切换，token 值保留 */
      assert.equal(await setMode('per_request'), true);
      snap = await snapshot();
      assert.equal(snap.panels.usage.hidden, true);
      assert.equal(snap.panels.per_request.hidden, false);
      assert.equal(snap.panels.expression.hidden, true);
      assert.equal(snap.requestHidden, false);
      assert.equal(snap.requestHeading, '每次请求价格（元/次）');
      assert.equal(snap.requestLabel, '每次请求价格');
      assert.match(snap.requestNote, /不叠加/);
      assert.match(snap.stateText, /按次/);
      await setValue('#ai-price-request', '0.25');
      snap = await snapshot();
      assert.match(snap.stateText, /每次 ¥0.25/);
      await evalJs("document.querySelector('#ai-save').click(); true");
      pricing = await waitPricing(
        resourceId,
        (item) => item.mode === 'per_request' && item.request === 0.25,
        '按次保存'
      );
      assert.equal(pricing.input, 1, '按次保存不得清空未提交的 token 价');
      assert.equal(pricing.multiplier, 1);

      /* 4. 表达式：面板/提示/试算禁用；关闭计费仍可编辑表达式 */
      assert.equal(await setMode('expression'), true);
      snap = await snapshot();
      assert.equal(snap.panels.usage.hidden, true);
      assert.equal(snap.panels.per_request.hidden, true);
      assert.equal(snap.panels.expression.hidden, false);
      assert.equal(snap.requestHidden, true);
      assert.match(snap.stateText, /表达式 · 请先填写表达式/);
      assert.equal(snap.expressionDisabled, false);
      assert.equal(snap.trialDisabled, true);
      assert.equal(snap.offHintHidden, true);
      assert.equal(await toggleBilling(), false);
      snap = await snapshot();
      assert.match(snap.stateText, /未启用/);
      assert.equal(snap.offHintHidden, false);
      assert.equal(snap.expressionDisabled, false);
      assert.equal(snap.trialDisabled, true);
      assert.equal(await toggleBilling(), true);
      snap = await snapshot();
      assert.equal(snap.offHintHidden, true);
      assert.match(snap.stateText, /请先填写表达式/);

      /* 5. 示例 → 试算成功：费用、档位、节假日/工作日、变量与 2028 提示 */
      await evalJs("document.querySelector('[data-expression-example=\"peak\"]').click(); true");
      await waitFor("document.querySelector('#ai-expression-counter').textContent.trim() !== '0 / 2,000'", {
        label: '示例填充',
      });
      snap = await snapshot();
      assert.match(snap.expressionValue, /tier\("peak"/);
      assert.match(snap.counter, /\/ 2,000/);
      assert.equal(snap.counterOver, false);
      assert.equal(snap.trialDisabled, false);
      await setValue('#ai-trial-time-preset', '2026-01-05 09:00', 'change');
      assert.equal(
        await evalJs("document.querySelector('#ai-trial-time').value"),
        '2026-01-05 09:00'
      );
      await evalJs("document.querySelector('#ai-trial-run').click(); true");
      await waitFor(
        "!document.querySelector('#ai-trial-result').hidden && Boolean(document.querySelector('.billing-trial-cost'))",
        { label: '试算结果', timeout: 20_000 }
      );
      snap = await snapshot();
      assert.match(snap.trialResultText, /¥0\.006 \/ 次/);
      assert.match(snap.trialResultText, /档位 peak/);
      assert.match(snap.trialResultText, /北京时间 2026-01-05 09:00（周一）/);
      assert.match(snap.trialResultText, /节假日 否/);
      assert.match(snap.trialResultText, /工作日 是/);
      assert.match(snap.trialResultText, /p=0\.001 c=0\.0005/);
      assert.doesNotMatch(
        snap.trialResultText,
        /2028 年节假日数据缺失/,
        '2026 试算不应带出内部样例的 2028 缺失年份 warning'
      );
      assert.match(snap.stateText, /表达式 · 试算 ¥0\.006\/次/);

      /* 只有样例时间实际使用 2028 时才显示缺失年份 warning。 */
      await setValue('#ai-trial-time', '2028-01-03 10:00');
      await evalJs("document.querySelector('#ai-trial-run').click(); true");
      await waitFor(
        "!document.querySelector('#ai-trial-result').hidden && document.querySelector('#ai-trial-result').innerText.includes('2028 年节假日数据缺失')",
        { label: '2028 缺失年份试算', timeout: 20_000 }
      );
      snap = await snapshot();
      assert.match(snap.trialResultText, /2028 年节假日数据缺失/);
      assert.match(snap.trialResultText, /北京时间 2028-01-03 10:00（周一）/);

      /* 6. 非法表达式试算：错误文案、行列、片段高亮、aria-invalid */
      await setValue('#ai-pricing-expression', 'foo + 1');
      await evalJs("document.querySelector('#ai-trial-run').click(); true");
      await waitFor(
        "!document.querySelector('#ai-expression-error').hidden",
        { label: '表达式试算错误', timeout: 20_000 }
      );
      snap = await snapshot();
      assert.match(snap.expressionErrorText, /未知变量 `foo`/);
      assert.match(snap.expressionErrorText, /第 1 行第 1 列/);
      assert.deepEqual(snap.expressionErrorMarks, ['foo']);
      assert.equal(snap.expressionAriaInvalid, 'true');
      assert.match(snap.stateText, /试算失败，请修正/);
      assert.match(snap.topErrorText, /未知变量/);

      /* 7. 节假日表达式：春节样例命中 holiday，非节假日走 normal */
      const holidayExpression = 'holiday ? tier("holiday", fixed(1)) : tier("normal", fixed(2))';
      await setValue('#ai-pricing-expression', holidayExpression);
      await setValue('#ai-trial-time-preset', '2026-02-17 10:00', 'change');
      assert.equal(await evalJs("document.querySelector('#ai-trial-time').value"), '2026-02-17 10:00');
      await evalJs("document.querySelector('#ai-trial-run').click(); true");
      await waitFor(
        "document.querySelector('.billing-trial-cost') && /¥1/.test(document.querySelector('.billing-trial-cost').textContent)",
        { label: '春节试算', timeout: 20_000 }
      );
      snap = await snapshot();
      assert.match(snap.trialResultText, /节假日 是/);
      assert.match(snap.trialResultText, /工作日 否/);

      /* 8. 保存表达式模式；服务端错误定位；再保存固定价供统计使用 */
      await evalJs("document.querySelector('#ai-save').click(); true");
      pricing = await waitPricing(
        resourceId,
        (item) => item.mode === 'expression' && item.expression === holidayExpression,
        '表达式保存'
      );
      assert.equal(pricing.input, 1);
      assert.equal(pricing.request, 0.25);

      await setValue('#ai-pricing-expression', 'p.toString()');
      await evalJs("document.querySelector('#ai-save').click(); true");
      await waitFor(
        "window.__saveDone === true || (document.querySelector('#ai-expression-error') && !document.querySelector('#ai-expression-error').hidden && /属性访问/.test(document.querySelector('#ai-expression-error').innerText))",
        { label: '服务端表达式错误定位', timeout: 20_000 }
      );
      snap = await snapshot();
      assert.match(snap.expressionErrorText, /不支持属性访问/);
      assert.equal(snap.expressionAriaInvalid, 'true');
      assert.match(snap.stateText, /试算失败|请修正/);
      assert.equal(await evalJs("document.querySelector('#ai-pricing-expression').value"), 'p.toString()');

      const flatExpression = 'tier("flat", fixed(0.5))';
      await setValue('#ai-pricing-expression', flatExpression);
      await evalJs("document.querySelector('#ai-save').click(); true");
      pricing = await waitPricing(
        resourceId,
        (item) => item.expression === flatExpression,
        '固定价表达式保存'
      );
      assert.equal(pricing.mode, 'expression');

      /* 保存响应不得携带保存校验内部 2028 样例产生的 warning */
      const savedExpression = await pageFetch(`/deck/api/resources/${resourceId}`, {
        method: 'PUT',
        body: { ai: { pricing: { mode: 'expression', expression: flatExpression } } },
      });
      assert.equal(savedExpression.status, 200, savedExpression.text);
      assert.deepEqual(
        savedExpression.data.warnings || [],
        [],
        '保存表达式模型不应返回内部 2028 样例 warning'
      );
      t.diagnostic(
        `保存表达式模型 warnings：${JSON.stringify(savedExpression.data.warnings || [])}`
      );

      /* 9. 刷新回显、390px 深浅色、列表徽标 */
      await navigate(
        `${base}/deck/?t=${Date.now()}-reload#/r/${resourceId}`,
        "document.querySelector('#ai-pricing-expression')"
      );
      snap = await snapshot();
      assert.equal(snap.modes.find((item) => item.value === 'expression').checked, true);
      assert.equal(snap.enabled, true);
      assert.equal(snap.panels.expression.hidden, false);
      assert.equal(snap.expressionValue, flatExpression);
      assert.match(snap.stateText, /表达式/);

      const mobileSnapshot = () =>
        evalJs(`(() => {
          const q = (selector) => document.querySelector(selector);
          const rect = (el) => {
            if (!el) return null;
            const r = el.getBoundingClientRect();
            return { width: r.width, height: r.height, left: r.left, right: r.right };
          };
          const panel = q('.ai-pricing-panel');
          const elements = Array.from(panel ? panel.querySelectorAll('*') : [])
            .map((el) => el.getBoundingClientRect())
            .filter((r) => r.width > 0 && r.height > 0);
          const touchHeight = (selector) => {
            const item = rect(q(selector));
            return item ? item.height : 0;
          };
          return {
            innerWidth: window.innerWidth,
            scrollWidth: document.documentElement.scrollWidth,
            maxRight: elements.length ? Math.max(...elements.map((r) => r.right)) : 0,
            textarea: rect(q('#ai-pricing-expression')),
            modeCards: Array.from(document.querySelectorAll('.billing-mode-option')).map(rect),
            touch: {
              helpSummary: touchHeight('#ai-expression-help summary'),
              trialInput: touchHeight('#ai-trial-input'),
              trialOutput: touchHeight('#ai-trial-output'),
              trialCacheRead: touchHeight('#ai-trial-cache-read'),
              trialCacheWrite: touchHeight('#ai-trial-cache-write'),
              trialTime: touchHeight('#ai-trial-time'),
              trialPreset: touchHeight('#ai-trial-time-preset'),
              trialRun: touchHeight('#ai-trial-run'),
              save: touchHeight('#ai-save')
            },
            examples: Array.from(document.querySelectorAll('.billing-example')).map(
              (el) => rect(el)?.height ?? 0
            ),
            state: q('#ai-billing-state')?.textContent.trim() || ''
          };
        })()`);
      const assertTouchTargets = (view, label) => {
        for (const [name, height] of Object.entries(view.touch)) {
          assert.ok(height >= 44, `${label} ${name} 触控高度 ${height}px < 44px`);
        }
        assert.equal(view.examples.length, 4, `${label} 应有 4 个示例 chip`);
        view.examples.forEach((height, index) => {
          assert.ok(height >= 44, `${label} 示例 chip[${index}] 高度 ${height}px < 44px`);
        });
      };
      const layoutSnapshot = () =>
        evalJs(`(() => {
          const q = (selector) => document.querySelector(selector);
          const rect = (el) => {
            if (!el) return null;
            const r = el.getBoundingClientRect();
            return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
          };
          const page = q('#page');
          return {
            innerWidth: window.innerWidth,
            pageClientWidth: page ? page.clientWidth : 0,
            pageScrollWidth: page ? page.scrollWidth : 0,
            docScrollWidth: document.documentElement.scrollWidth,
            save: rect(q('#ai-save')),
            delete: rect(q('#ai-delete')),
            title: rect(q('.ai-model-head .page-title')),
            actions: rect(q('.ai-editor-actions'))
          };
        })()`);
      const rectsOverlap = (a, b) =>
        Boolean(
          a && b && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
        );
      const assertNoHorizontalScroll = (view, label) => {
        assert.ok(
          view.pageScrollWidth <= view.pageClientWidth,
          `${label} #page 横向滚动：${view.pageScrollWidth} > ${view.pageClientWidth}`
        );
        assert.ok(
          view.docScrollWidth <= view.innerWidth,
          `${label} 文档横向滚动：${view.docScrollWidth} > ${view.innerWidth}`
        );
      };
      const assertPageLayout = (view, label) => {
        assertNoHorizontalScroll(view, label);
        for (const [name, item] of [['#ai-save', view.save], ['#ai-delete', view.delete]]) {
          assert.ok(item, `${label} 缺少 ${name}`);
          assert.ok(item.left >= -0.5, `${label} ${name} 左侧被裁切：left=${item.left}`);
          assert.ok(
            item.right <= view.innerWidth + 0.5,
            `${label} ${name} 右侧被裁切：right=${item.right} > ${view.innerWidth}`
          );
        }
        assert.ok(!rectsOverlap(view.save, view.delete), `${label} 保存/删除按钮重叠`);
        assert.ok(
          view.actions && view.actions.right <= view.innerWidth + 0.5,
          `${label} 操作区超出视口`
        );
        if (view.title && view.actions) {
          assert.ok(!rectsOverlap(view.title, view.actions), `${label} 标题与操作区重叠`);
        }
      };
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 820,
        height: 900,
        deviceScaleFactor: 1,
        mobile: true,
      });
      await sleep(300);
      for (const theme of ['light', 'dark']) {
        await evalJs(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}; true`);
        await sleep(150);
        const wide = await mobileSnapshot();
        assert.equal(wide.innerWidth, 820);
        assert.ok(
          wide.scrollWidth <= wide.innerWidth,
          `${theme} 主题 820px 横向滚动：${wide.scrollWidth} > ${wide.innerWidth}`
        );
        assertTouchTargets(wide, `${theme} 主题 820px`);
        t.diagnostic(`820 ${theme} 触控高度：${JSON.stringify(wide.touch)}`);
      }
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
        `390px 横向滚动：${mobile.scrollWidth} > ${mobile.innerWidth}`
      );
      assert.ok(mobile.maxRight <= mobile.innerWidth + 1, '390px 计费面板元素超出视口');
      assert.ok(mobile.textarea && mobile.textarea.width > 300, '390px 表达式输入不可见');
      assert.ok(
        mobile.modeCards.every((card) => card && card.width > 300),
        '390px 计费方式卡片应单列'
      );
      assertTouchTargets(mobile, '390px');
      for (const theme of ['light', 'dark']) {
        await evalJs(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}; true`);
        await sleep(150);
        mobile = await mobileSnapshot();
        assert.ok(
          mobile.scrollWidth <= mobile.innerWidth,
          `${theme} 主题 390px 横向滚动：${mobile.scrollWidth} > ${mobile.innerWidth}`
        );
        assert.ok(mobile.textarea && mobile.textarea.width > 300, `${theme} 主题表达式输入不可见`);
        assertTouchTargets(mobile, `${theme} 主题 390px`);
        const layout = await layoutSnapshot();
        assertPageLayout(layout, `${theme} 主题 390px`);
        t.diagnostic(
          `${theme} 390 触控高度：${JSON.stringify(mobile.touch)} 示例 chip：${JSON.stringify(mobile.examples)}`
        );
        t.diagnostic(`${theme} 390 页面布局：${JSON.stringify(layout)}`);
      }

      /* 9b. 721 / 820 / 900：AI 编辑器头部断点盲区不得横向滚动、按钮不得被裁切 */
      for (const width of [721, 820, 900]) {
        await cdp.send('Emulation.setDeviceMetricsOverride', {
          width,
          height: 900,
          deviceScaleFactor: 1,
          mobile: true,
        });
        await sleep(300);
        for (const theme of ['light', 'dark']) {
          await evalJs(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}; true`);
          await sleep(150);
          const layout = await layoutSnapshot();
          assert.equal(layout.innerWidth, width);
          assertPageLayout(layout, `${theme} 主题 ${width}px`);
          t.diagnostic(`${width} ${theme} 页面布局：${JSON.stringify(layout)}`);
          const touch = await mobileSnapshot();
          assertTouchTargets(touch, `${theme} 主题 ${width}px`);
          t.diagnostic(`${width} ${theme} 触控高度：${JSON.stringify(touch.touch)} 示例 chip：${JSON.stringify(touch.examples)}`);
        }
      }

      /* 9b-2. >900px 桌面：≤900px 触控补齐不得外溢（记录基线，不做 ≥44 断言） */
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 1280,
        height: 900,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await sleep(300);
      for (const theme of ['light', 'dark']) {
        await evalJs(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}; true`);
        await sleep(150);
        const desktop = await mobileSnapshot();
        assert.equal(desktop.innerWidth, 1280);
        assert.ok(
          desktop.scrollWidth <= desktop.innerWidth,
          `${theme} 主题 1280px 横向滚动：${desktop.scrollWidth} > ${desktop.innerWidth}`
        );
        t.diagnostic(
          `1280 ${theme} 桌面基线：试算按钮 ${desktop.touch.trialRun}px，示例 chip ${JSON.stringify(desktop.examples)}`
        );
      }

      /* 9c. 抽查其他使用 .page-head 的页面在 820px 不受影响 */
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 820,
        height: 900,
        deviceScaleFactor: 1,
        mobile: true,
      });
      await sleep(300);
      for (const [hash, selector, label] of [
        ['#/logs', '.logs-page', '统计与日志'],
        ['#/', '.resource-page-head', '资源配置列表'],
        ['#/settings', '.settings-page', '设置'],
      ]) {
        await navigate(
          `${base}/deck/?t=${Date.now()}-${label}#${hash.slice(1)}`,
          `document.querySelector(${JSON.stringify(selector)})`
        );
        await sleep(400);
        const layout = await layoutSnapshot();
        assertNoHorizontalScroll(layout, `820px ${label}`);
        t.diagnostic(`820 ${label} 页面布局：${JSON.stringify(layout)}`);
      }
      await cdp.send('Emulation.clearDeviceMetricsOverride');
      await sleep(100);

      await navigate(
        `${base}/deck/?t=${Date.now()}-home#/`,
        `document.querySelector('[data-resource-id="${resourceId}"]')`
      );
      const badge = await evalJs(`(() => {
        const card = document.querySelector('[data-resource-id="${resourceId}"]');
        return {
          mode: card?.getAttribute('data-ai-pricing-mode') || '',
          badge: card?.querySelector('.ai-pricing-badge')?.textContent.trim() || ''
        };
      })()`);
      assert.equal(badge.mode, 'expression');
      assert.equal(badge.badge, '表达式计费');

      /* 10. 统计：表达式渠道 chip、总费用口径、计费输入/缓存小字 */
      const logsUrl = pathToFileURL(path.join(root, 'src', 'logs.js')).href;
      const dbUrl = pathToFileURL(path.join(root, 'src', 'db.js')).href;
      const logScript = `
import { recordAccessLog, flushAccessLogs } from ${JSON.stringify(logsUrl)};
import { db } from ${JSON.stringify(dbUrl)};
recordAccessLog({
  kind: 'ai',
  targetType: 'aggregate',
  targetId: 1,
  targetName: 'UI 表达式聚合',
  slug: 'ui-pricing',
  method: 'POST',
  path: '/cc/ui-pricing/v1/chat/completions',
  status: 200,
  bytes: 128,
  durationMs: 12,
  model: 'ui-pricing-model',
  inputTokens: 100,
  outputTokens: 50,
  detail: {
    resource_id: ${resourceId},
    modelName: 'ui-pricing-model',
    protocol: 'openai',
    cache: { read_tokens: 20, creation_tokens: 10 }
  },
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
      await waitFor("document.querySelector('.ai-cost-card') && document.querySelector('.ai-groups-table tbody tr')", {
        label: 'AI 费用卡片与明细',
        timeout: 20_000,
      });
      const stats = await evalJs(`(() => {
        const card = document.querySelector('.ai-cost-card');
        const row = document.querySelector('.ai-groups-table tbody tr');
        return {
          pricingState: card?.getAttribute('data-pricing-state') || '',
          amount: document.querySelector('.ai-cost-value')?.getAttribute('data-amount') || '',
          cardText: card ? card.innerText.replace(/\\s+/g, ' ').trim() : '',
          metaText: document.querySelector('.ai-cost-meta')?.innerText.replace(/\\s+/g, ' ').trim() || '',
          statusText: document.querySelector('.ai-cost-status')?.textContent.trim() || '',
          modeChip: document.querySelector('.ai-mode-chip')?.textContent.trim() || '',
          rowText: row ? row.innerText.replace(/\\s+/g, ' ').trim() : '',
          inputCell: row ? row.querySelector('td[data-label="输入（非缓存）"]')?.innerText.replace(/\\s+/g, ' ').trim() : '',
          cacheCell: row ? row.querySelector('td[data-label="缓存读取 / 写入"]')?.innerText.replace(/\\s+/g, ' ').trim() : '',
          costTitle: row?.querySelector('.ai-cost-cell')?.getAttribute('title') || '',
          headers: Array.from(document.querySelectorAll('.ai-groups-table thead th')).map((th) => th.textContent.trim())
        };
      })()`);
      assert.equal(stats.pricingState, 'estimated');
      assert.equal(stats.amount, '0.5');
      assert.ok(stats.cardText.includes('¥0.50'), `总费用应显示 ¥0.50：${stats.cardText}`);
      assert.equal(stats.modeChip, '表达式');
      assert.match(stats.metaText, /表达式 · 逐条请求求值后汇总/);
      assert.match(stats.metaText, /按当前配置估算，不代表上游账单/);
      assert.match(stats.statusText, /表达式/);
      assert.match(stats.inputCell, /原始输入 100/);
      assert.match(stats.inputCell, /输入 80/);
      assert.match(stats.inputCell, /缓存读 20/);
      assert.match(stats.cacheCell, /读 20/);
      assert.match(stats.cacheCell, /写 10/);
      assert.equal(stats.costTitle, '表达式：逐条求值汇总');
      assert.equal(stats.headers.length, 10);

      /* 11. 设置页节假日卡片：读取、保存覆盖、非法 JSON 不覆盖、恢复内置 */
      await navigate(
        `${base}/deck/?t=${Date.now()}-settings#/settings`,
        "document.querySelector('#holiday-json')"
      );
      await waitFor(
        "document.querySelector('#holiday-json') && !document.querySelector('#holiday-json').disabled && document.querySelector('#holiday-status').textContent.trim() !== '读取中'",
        { label: '节假日数据加载', timeout: 20_000 }
      );
      let holiday = await evalJs(`(() => ({
        status: document.querySelector('#holiday-status').textContent.trim(),
        builtinYears: document.querySelector('#holiday-builtin-years').textContent.trim(),
        builtinVersion: document.querySelector('#holiday-builtin-version').textContent.trim(),
        source: document.querySelector('#holiday-source').textContent.trim(),
        overrideYears: document.querySelector('#holiday-override-years').textContent.trim(),
        resetDisabled: document.querySelector('#holiday-reset').disabled,
        json: document.querySelector('#holiday-json').value
      }))()`);
      assert.equal(holiday.status, '内置');
      assert.equal(holiday.builtinYears, '2026–2027');
      assert.equal(holiday.builtinVersion, 'builtin-2026-2027.1');
      assert.equal(holiday.source, '国务院办公厅');
      assert.equal(holiday.overrideYears, '未覆盖');
      assert.equal(holiday.resetDisabled, true);
      assert.equal(holiday.json, '');

      /* 10b. 390px 节假日按钮触控高度 ≥44px（深浅色） */
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 390,
        height: 844,
        deviceScaleFactor: 1,
        mobile: true,
      });
      await sleep(300);
      for (const theme of ['light', 'dark']) {
        await evalJs(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}; true`);
        await sleep(150);
        const holidayTouch = await evalJs(`(() => {
          const measure = (selector) => {
            const rect = document.querySelector(selector).getBoundingClientRect();
            return { width: rect.width, height: rect.height };
          };
          return {
            save: measure('#holiday-save'),
            reset: measure('#holiday-reset'),
            innerWidth: window.innerWidth,
            scrollWidth: document.documentElement.scrollWidth
          };
        })()`);
        assert.ok(holidayTouch.save.height >= 44, `${theme} 主题节假日保存按钮 ${holidayTouch.save.height}px < 44px`);
        assert.ok(holidayTouch.reset.height >= 44, `${theme} 主题节假日恢复按钮 ${holidayTouch.reset.height}px < 44px`);
        assert.ok(
          holidayTouch.scrollWidth <= holidayTouch.innerWidth,
          `${theme} 主题 390px 设置页横向滚动：${holidayTouch.scrollWidth} > ${holidayTouch.innerWidth}`
        );
        t.diagnostic(`${theme} 390 节假日按钮：${JSON.stringify(holidayTouch)}`);
      }
      await cdp.send('Emulation.clearDeviceMetricsOverride');
      await sleep(100);

      const customJson = JSON.stringify({
        version: 'custom-2028.1',
        source: '国务院办公厅',
        years: {
          2028: {
            holidays: ['2028-01-01', '2028-01-02'],
            workdays: ['2028-01-03'],
          },
        },
      });
      await setValue('#holiday-json', customJson);
      await evalJs("document.querySelector('#holiday-save').click(); true");
      await waitFor(
        "document.querySelector('#holiday-status').textContent.includes('已覆盖')",
        { label: '节假日保存', timeout: 20_000 }
      );
      holiday = await evalJs(`(() => ({
        status: document.querySelector('#holiday-status').textContent.trim(),
        overrideYears: document.querySelector('#holiday-override-years').textContent.trim(),
        resetDisabled: document.querySelector('#holiday-reset').disabled,
        source: document.querySelector('#holiday-source').textContent.trim()
      }))()`);
      assert.equal(holiday.status, '已覆盖 2028');
      assert.equal(holiday.overrideYears, '2028');
      assert.equal(holiday.resetDisabled, false);
      assert.match(holiday.source, /自定义/);

      await setValue('#holiday-json', '{bad json');
      await evalJs("document.querySelector('#holiday-save').click(); true");
      await waitFor(
        "!document.querySelector('#holiday-errors').hidden",
        { label: '节假日非法 JSON 提示' }
      );
      const invalidHoliday = await evalJs(`(() => ({
        status: document.querySelector('#holiday-status').textContent.trim(),
        error: document.querySelector('#holiday-errors').innerText.replace(/\\s+/g, ' ').trim()
      }))()`);
      assert.equal(invalidHoliday.status, '已覆盖 2028');
      assert.match(invalidHoliday.error, /JSON 格式错误/);

      await evalJs("document.querySelector('#holiday-reset').click(); true");
      await waitFor("document.querySelector('[data-confirm]')", { label: '恢复内置确认框' });
      await evalJs("document.querySelector('[data-confirm]').click(); true");
      await waitFor(
        "document.querySelector('#holiday-status').textContent.trim() === '内置'",
        { label: '恢复内置完成', timeout: 20_000 }
      );
      holiday = await evalJs(`(() => ({
        status: document.querySelector('#holiday-status').textContent.trim(),
        overrideYears: document.querySelector('#holiday-override-years').textContent.trim(),
        resetDisabled: document.querySelector('#holiday-reset').disabled,
        json: document.querySelector('#holiday-json').value
      }))()`);
      assert.equal(holiday.status, '内置');
      assert.equal(holiday.overrideYears, '未覆盖');
      assert.equal(holiday.resetDisabled, true);
      assert.equal(holiday.json, '');

      assert.deepEqual(exceptions, [], `未捕获异常：${exceptions.join(' | ')}`);
      t.diagnostic(
        '真实 Chrome 通过：三模式切换/仅提交当前字段、表达式示例/试算/错误定位、保存与服务端错误、390px 深浅色、列表徽标、统计口径、节假日保存/非法/恢复内置'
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
