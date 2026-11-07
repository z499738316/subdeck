import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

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
  'AI Token 分类统计真实 DOM：五卡/趋势/明细/筛选/范围切换/状态/响应式',
  { skip: chromePath ? false : '未找到 Chrome；设置 CHROME_BIN 后重跑', timeout: 180_000 },
  async (t) => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-token-ui-'));
    const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-token-profile-'));
    const exceptions = [];
    const consoleErrors = [];
    const networkUrls = [];
    let server = null;
    let chrome = null;
    let cdp = null;
    let logChild = null;
    let base = '';
    let fetchMode = 'pass';
    const pausedRequests = [];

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

    const waitFor = async (expression, { timeout = 20_000, label = expression } = {}) => {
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

    const cardValues = () =>
      evalJs(`(() => {
        const cards = Array.from(document.querySelectorAll('[data-testid^="ai-token-"][data-token]'));
        const grid = document.querySelector('[data-testid="ai-token-cards"]');
        return {
          values: cards.map((card) => ({
            token: card.dataset.token,
            testid: card.getAttribute('data-testid'),
            value: Number(card.querySelector('[data-value]').dataset.value),
            visible: card.querySelector('.ai-token-value').textContent.trim(),
            text: card.innerText.replace(/\\s+/g, ' ').trim(),
            width: card.getBoundingClientRect().width,
            top: card.getBoundingClientRect().top
          })),
          gridColumns: grid ? getComputedStyle(grid).gridTemplateColumns.split(' ').length : 0,
          gridRect: grid ? { left: grid.getBoundingClientRect().left, right: grid.getBoundingClientRect().right, width: grid.getBoundingClientRect().width, top: grid.getBoundingClientRect().top } : null,
          totalRect: cards[0] ? { left: cards[0].getBoundingClientRect().left, right: cards[0].getBoundingClientRect().right } : null,
          subtitle: document.querySelector('[data-testid="ai-token-subtitle"]')?.textContent.trim() || '',
          subtitleVisible: (() => {
            const el = document.querySelector('[data-testid="ai-token-subtitle"]');
            return Boolean(el && el.getClientRects().length > 0 && getComputedStyle(el).display !== 'none');
          })(),
          describedBy: document.querySelector('.ai-token-section')?.getAttribute('aria-describedby') || '',
          scope: document.querySelector('[data-testid="ai-token-scope"]')?.textContent.trim() || '',
          scopeDisplay: (() => {
            const el = document.querySelector('[data-testid="ai-token-scope"]');
            return el ? getComputedStyle(el).display : 'missing';
          })(),
          scopeVisible: (() => {
            const el = document.querySelector('[data-testid="ai-token-scope"]');
            if (!el) return false;
            const rect = el.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0 && getComputedStyle(el).display !== 'none';
          })(),
          live: document.querySelector('[data-testid="ai-token-live"]')?.textContent.trim() || '',
          cardsHtml: grid ? grid.innerText : '',
          opsHeading: document.querySelector('.ai-ops-section h2')?.textContent.trim() || '',
          opsCards: document.querySelectorAll('.ai-ops-grid .logs-stat').length
        };
      })()`);

    const openTokenHelp = async () => {
      await evalJs(
        "document.querySelector('[data-testid=\"ai-token-help\"]')?.click(); true"
      );
      await waitFor(
        "Boolean(document.querySelector('[data-testid=\"ai-token-help-dialog\"] [data-testid=\"ai-token-notes\"]'))",
        { label: 'Token 口径弹层打开' }
      );
    };

    const helpSnapshot = () =>
      evalJs(`(() => {
        const dialog = document.querySelector('[data-testid="ai-token-help-dialog"]');
        const trigger = document.querySelector('[data-testid="ai-token-help"]');
        return {
          dialog: Boolean(dialog),
          role: dialog?.getAttribute('role') || '',
          label: dialog?.getAttribute('aria-label') || '',
          formula: dialog?.querySelector('[data-testid="ai-token-formula"]')?.textContent.trim() || '',
          notes: dialog?.querySelector('[data-testid="ai-token-notes"]')?.innerText.replace(/\\s+/g, ' ').trim() || '',
          liCount: dialog?.querySelectorAll('[data-testid="ai-token-notes"] li').length || 0,
          expanded: trigger?.getAttribute('aria-expanded') || '',
          controls: trigger?.getAttribute('aria-controls') || '',
          activeInside: Boolean(dialog && dialog.contains(document.activeElement))
        };
      })()`);

    const closeTokenHelp = async () => {
      await evalJs(
        "document.querySelector('[data-testid=\"ai-token-help-dialog\"] [data-modal-close]')?.click(); true"
      );
      await waitFor("!document.querySelector('[data-testid=\"ai-token-help-dialog\"]')", {
        label: 'Token 口径弹层关闭',
      });
    };

    const trendSnapshot = () =>
      evalJs(`(() => {
        const card = document.querySelector('[data-testid="ai-token-trend"]');
        const table = document.querySelector('[data-testid="ai-token-trend-table"]');
        const rows = table ? Array.from(table.querySelectorAll('tbody tr')).map((tr) =>
          Array.from(tr.children).map((td) => td.textContent.trim())
        ) : [];
        const columns = Array.from(document.querySelectorAll('.ai-token-chart .viz-col')).map((col) => ({
          tip: col.getAttribute('data-tip'),
          key: col.getAttribute('data-viz-key'),
          height: col.querySelector('.viz-bar').style.height,
          aria: col.getAttribute('aria-label')
        }));
        return {
          exists: Boolean(card),
          summary: document.querySelector('[data-testid="ai-token-trend-summary"]')?.textContent.trim() || '',
          headers: table ? Array.from(table.querySelectorAll('thead th')).map((th) => th.textContent.trim()) : [],
          rows,
          columns,
          footnote: card?.querySelector('.ai-token-chart-note')?.textContent.trim() || ''
        };
      })()`);

    const detailSnapshot = () =>
      evalJs(`(() => {
        const table = document.querySelector('[data-testid="ai-groups-table"]');
        const rows = table ? Array.from(table.querySelectorAll('tbody tr[data-model]')).map((tr) => {
          const inputCell = tr.querySelector('td[data-label="输入（非缓存）"]');
          const cacheCell = tr.querySelector('td[data-label="缓存读取 / 写入"]');
          const cacheStyle = cacheCell ? getComputedStyle(cacheCell) : null;
          return {
            model: tr.dataset.model,
            input: inputCell?.querySelector('span')?.textContent.trim() || '',
            raw: inputCell?.querySelector('.ai-raw-input')?.textContent.trim() || '',
            output: tr.querySelector('td[data-label="输出"]')?.textContent.trim() || '',
            cache: cacheCell?.innerText.replace(/\\s+/g, ' ').trim() || '',
            cacheVisible: Boolean(cacheStyle && cacheStyle.display !== 'none' && cacheCell.getBoundingClientRect().width > 0 && cacheCell.getBoundingClientRect().height > 0),
            cacheTitle: cacheCell?.getAttribute('title') || ''
          };
        }) : [];
        return {
          exists: Boolean(table),
          headers: table ? Array.from(table.querySelectorAll('thead th')).map((th) => th.textContent.trim()) : [],
          count: document.querySelector('[data-ai-groups-count]')?.textContent.trim() || '',
          rows,
          emptyText: document.querySelector('.ai-groups-empty')?.innerText.replace(/\\s+/g, ' ').trim() || ''
        };
      })()`);

    try {
      const port = await freePort();
      base = `http://127.0.0.1:${port}`;
      server = spawn(process.execPath, ['--no-warnings', 'server.js'], {
        cwd: root,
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
      cdp.on('Network.requestWillBeSent', (params) => {
        networkUrls.push(params.request?.url || '');
      });
      cdp.on('Fetch.requestPaused', (params) => {
        if (fetchMode === 'fail') {
          cdp.send('Fetch.failRequest', {
            requestId: params.requestId,
            errorReason: 'Failed',
          });
          return;
        }
        if (fetchMode === 'hold') {
          pausedRequests.push(params.requestId);
          return;
        }
        cdp.send('Fetch.continueRequest', { requestId: params.requestId });
      });
      await cdp.send('Page.enable');
      await cdp.send('Runtime.enable');
      await cdp.send('Network.enable');
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 1440,
        height: 900,
        deviceScaleFactor: 1,
        mobile: false,
      });

      const username = 'uitoken';
      const password = 'ui-token-password-123';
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

      const logsUrl = pathToFileURL(path.join(root, 'src', 'logs.js')).href;
      const dbUrl = pathToFileURL(path.join(root, 'src', 'db.js')).href;
      const logScript = `
import { recordAccessLog, flushAccessLogs } from ${JSON.stringify(logsUrl)};
import { db } from ${JSON.stringify(dbUrl)};
const now = Date.now();
const rows = [
  {
    createdAt: new Date(now - 3_600_000).toISOString(),
    model: 't16-anthropic',
    path: '/v1/messages',
    inputTokens: 100,
    outputTokens: 50,
    detail: { protocol: 'anthropic', upstream_resource: 't16-channel', cache: { read_tokens: 200, creation_tokens: 30 } }
  },
  {
    createdAt: new Date(now - 3 * 86_400_000).toISOString(),
    model: 't16-openai',
    path: '/v1/chat/completions',
    inputTokens: 300,
    outputTokens: 40,
    detail: { protocol: 'openai', upstream_resource: 't16-channel', cache: { read_tokens: 200 } }
  },
  {
    createdAt: new Date(now - 2 * 86_400_000).toISOString(),
    model: 't16-anthropic-b',
    path: '/v1/messages',
    inputTokens: 10,
    outputTokens: 5,
    detail: { protocol: 'anthropic', upstream_resource: 't16-channel' }
  },
  {
    createdAt: new Date(now - 3_600_000).toISOString(),
    model: 't16-anthropic',
    path: '/v1/messages/count_tokens',
    inputTokens: 999,
    outputTokens: 0,
    detail: { protocol: 'anthropic', upstream_resource: 't16-channel' }
  }
];
for (const row of rows) {
  recordAccessLog({
    ...row,
    kind: 'ai',
    targetType: 'aggregate',
    targetId: 1,
    targetName: 'T16 聚合',
    slug: 't16',
    method: 'POST',
    status: 200,
    bytes: 128,
    durationMs: 120,
    firstByteMs: 100,
    isStream: false
  });
}
const written = flushAccessLogs();
db.close();
console.log(JSON.stringify({ written }));
`;
      logChild = spawn(
        process.execPath,
        ['--no-warnings', '--input-type=module', '-e', logScript],
        {
          cwd: root,
          env: { ...process.env, DATA_DIR: dataDir },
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
      assert.match(logResult.out, /"written":4/, `访问日志未落库：${logResult.out}`);

      /* 1. 首次加载：挂起统计请求，验证 loading 态；放行后验证 24h 五卡 380/100/50/200/30。 */
      fetchMode = 'hold';
      await cdp.send('Fetch.enable', {
        patterns: [{ urlPattern: '*api/stats/traffic*', requestStage: 'Request' }],
      });
      await navigate(
        `${base}/deck/?t=${Date.now()}-token#/logs`,
        "document.querySelector('[data-logs-tab=\"ai\"]')"
      );
      await evalJs("document.querySelector('[data-logs-tab=\"ai\"]').click(); true");
      await waitFor("Boolean(document.querySelector('#logs-panel .logs-loading'))", {
        label: 'AI 面板加载态',
        timeout: 15_000,
      });
      assert.ok(
        (await evalJs("document.querySelector('#logs-panel').innerText")).includes('正在读取日志'),
        '加载中应显示现有 loading 态'
      );
      fetchMode = 'pass';
      for (const requestId of pausedRequests.splice(0)) {
        await cdp.send('Fetch.continueRequest', { requestId });
      }
      await waitFor(
        "document.querySelector('[data-testid=\"ai-token-total\"] [data-value]')?.dataset.value === '380'",
        { label: '24h 总量卡片 380', timeout: 25_000 }
      );

      let cards = await cardValues();
      assert.deepEqual(
        cards.values.map((item) => item.value),
        [380, 100, 50, 200, 30],
        '24h 五卡必须是总量/输入/输出/缓存读/缓存写'
      );
      assert.deepEqual(
        cards.values.map((item) => item.token),
        ['total', 'input', 'output', 'cacheRead', 'cacheWrite']
      );
      assert.equal(cards.values[1].visible, '100');
      assert.match(cards.values[1].text, /非缓存/);
      assert.equal(
        cards.subtitle,
        '单位：tokens；当前时间范围合计。输入为非缓存输入，与趋势、明细同口径。'
      );
      assert.ok(cards.subtitleVisible, '单位/时间范围副标题必须常驻可见');
      assert.equal(cards.describedBy, 'ai-token-subtitle', 'aria-describedby 必须指向可见副标题');
      assert.equal(cards.scope, '5 项合计 = Token 总量');
      assert.ok(cards.scopeVisible, '5 项合计默认必须可见');
      assert.equal(
        await evalJs("Boolean(document.querySelector('[data-testid=\"ai-token-notes\"]'))"),
        false,
        '口径说明默认不得常驻在页面 DOM'
      );

      /* 公式与口径收进弹层：点击问号后逐字核对，关闭后 aria 状态复位且焦点回触发按钮。 */
      await openTokenHelp();
      const help = await helpSnapshot();
      assert.ok(help.dialog, '点击问号应打开 Token 口径弹层');
      assert.equal(help.role, 'dialog');
      assert.equal(help.label, 'Token 口径说明');
      assert.equal(
        help.formula,
        'Token 总量 = 输入（非缓存）+ 输出 + 缓存读取 + 缓存写入'
      );
      assert.equal(help.liCount, 6, '口径弹层必须包含 6 条列表');
      for (const copy of [
        'Anthropic 的 input_tokens 不含缓存',
        'OpenAI 的原始输入包含缓存命中，展示时已扣除',
        '单列统计，不重复计入输入',
        'OpenAI 不上报，按 0 计',
        '不代表费用',
        '历史记录未采集缓存明细',
        '不含 count_tokens 请求，调用次数包含',
      ]) {
        assert.ok(help.notes.includes(copy), `口径弹层缺少文案：${copy}`);
      }
      assert.equal(help.expanded, 'true');
      assert.equal(help.controls, 'ai-token-help-dialog');
      assert.ok(help.activeInside, '打开后焦点应进入弹层');
      await closeTokenHelp();
      assert.equal(
        await evalJs(
          "document.querySelector('[data-testid=\"ai-token-help\"]')?.getAttribute('aria-expanded')"
        ),
        'false',
        '关闭后 aria-expanded 必须复位'
      );
      assert.equal(
        await evalJs(
          "document.querySelector('[data-testid=\"ai-token-help\"]')?.hasAttribute('aria-controls')"
        ),
        false,
        '关闭后必须移除 aria-controls'
      );
      assert.equal(
        await evalJs(
          "document.activeElement === document.querySelector('[data-testid=\"ai-token-help\"]')"
        ),
        true,
        '关闭后焦点必须回到问号按钮'
      );
      assert.equal(cards.opsHeading, '调用指标');
      assert.equal(cards.opsCards, 4);
      assert.match(cards.live, /总量 380/);
      assert.ok(!cards.cardsHtml.includes('540'), '不能出现 OpenAI 缓存重复的 540');
      assert.ok(!cards.cardsHtml.includes('500'), '不能出现 500');

      /* API 契约：登录态 /api/stats/traffic 的 tokens.total 与 series 四项同口径。 */
      const api24 = await pageFetch('/api/stats/traffic?range=24h');
      assert.equal(api24.status, 200);
      assert.deepEqual(api24.data.ai.tokens, {
        input: 100,
        billableInput: 100,
        output: 50,
        cacheRead: 200,
        cacheWrite: 30,
        total: 380,
      });
      const api7d = await pageFetch('/api/stats/traffic?range=7d');
      assert.equal(api7d.status, 200);
      assert.deepEqual(api7d.data.ai.tokens, {
        input: 410,
        billableInput: 210,
        output: 95,
        cacheRead: 400,
        cacheWrite: 30,
        total: 735,
      });
      assert.equal(
        api7d.data.ai.series.reduce((sum, point) => sum + point.total, 0),
        735,
        'API 趋势桶合计必须等于 tokens.total'
      );
      for (const point of api7d.data.ai.series) {
        assert.equal(
          point.total,
          point.input + point.output + point.cacheRead + point.cacheWrite,
          `API 桶 ${point.label} 的 total 必须等于四项之和`
        );
      }

      /* 2. 切 7d：五卡 735/210/95/400/30，趋势与明细同口径，焦点保留。 */
      await evalJs(
        `(() => {
          const button = document.querySelector('[data-range="7d"][data-scope="ai"]');
          button.focus();
          button.click();
          return true;
        })()`
      );
      await waitFor(
        "document.querySelector('[data-testid=\"ai-token-total\"] [data-value]')?.dataset.value === '735'",
        { label: '7d 总量卡片 735' }
      );
      assert.equal(
        await evalJs("document.activeElement?.dataset?.range || ''"),
        '7d',
        '范围切换重绘后焦点应保留在 7d 按钮'
      );
      cards = await cardValues();
      assert.deepEqual(
        cards.values.map((item) => item.value),
        [735, 210, 95, 400, 30],
        '7d 五卡必须为 735/210/95/400/30'
      );
      assert.match(cards.live, /总量 735/);
      assert.equal(cards.gridColumns, 5, '≥1101px 桌面必须 5 列一行');

      let trend = await trendSnapshot();
      assert.ok(trend.exists, '7d 应渲染趋势卡');
      assert.equal(
        trend.summary,
        '合计 735 · 输入 210 · 输出 95 · 缓存读取 400 · 缓存写入 30'
      );
      assert.deepEqual(trend.headers, [
        '时间',
        '输入（非缓存）',
        '输出',
        '缓存读取',
        '缓存写入',
        '合计',
      ]);
      const bucketTotals = trend.rows.map((row) => Number(row[5].replace(/,/g, '')));
      assert.equal(
        bucketTotals.reduce((sum, value) => sum + value, 0),
        735,
        '趋势所有桶合计必须等于卡片总量'
      );
      for (const row of trend.rows) {
        const nums = row.slice(1).map((value) => Number(value.replace(/,/g, '')));
        assert.equal(
          nums[4],
          nums[0] + nums[1] + nums[2] + nums[3],
          `时间桶 ${row[0]} 的合计必须等于四项之和`
        );
      }
      assert.ok(trend.columns.length >= 1, '趋势柱必须存在');
      assert.ok(
        trend.columns.every((column) => /缓存读取 \d+ · 缓存写入 \d+/.test(column.tip || '')),
        '悬停提示必须含缓存读取与缓存写入'
      );
      assert.ok(
        trend.columns.some((column) => /合计 380/.test(column.tip || '')),
        '悬停提示必须含四项合计'
      );
      assert.ok(trend.footnote.includes('缓存读取 / 写入单列'));

      let detail = await detailSnapshot();
      assert.ok(detail.exists, '7d 应渲染渠道·模型明细');
      assert.equal(detail.headers.length, 10);
      assert.deepEqual(
        detail.headers,
        [
          '渠道',
          '模型',
          '请求',
          '输入（非缓存）',
          '输出',
          '缓存读取 / 写入',
          '预估费用',
          '失败',
          '平均首字',
          '流式',
        ]
      );
      assert.equal(detail.count, '3 组');
      const rows = new Map(detail.rows.map((row) => [row.model, row]));
      assert.equal(rows.size, 3, '7d 明细应有 3 行');
      assert.equal(rows.get('t16-anthropic').input, '100');
      assert.match(rows.get('t16-anthropic').raw, /原始输入 100/);
      assert.equal(rows.get('t16-anthropic').cache, '读 200 写 30');
      assert.equal(rows.get('t16-anthropic').output, '50');
      assert.equal(rows.get('t16-openai').input, '100');
      assert.equal(
        rows.get('t16-openai').raw,
        '原始输入 300 = 输入 100 + 缓存读 200'
      );
      assert.equal(rows.get('t16-openai').cache, '读 200 写 0');
      assert.equal(rows.get('t16-anthropic-b').input, '10');
      assert.equal(rows.get('t16-anthropic-b').cache, '读 0 写 0');
      assert.ok(
        detail.rows.every((row) => row.cacheVisible),
        '桌面端缓存读取 / 写入必须直接可见，不能只在 title'
      );
      assert.ok(
        detail.rows.every((row) => row.cacheTitle === ''),
        '缓存数值不应只存在于 title'
      );
      const detailSum = detail.rows.reduce((sum, row) => {
        const cacheRead = Number(/读 (\d+)/.exec(row.cache)?.[1] || 0);
        const cacheWrite = Number(/写 (\d+)/.exec(row.cache)?.[1] || 0);
        return sum + Number(row.input) + Number(row.output) + cacheRead + cacheWrite;
      }, 0);
      assert.equal(detailSum, 735, '明细三行四项之和必须等于卡片总量');

      /* 3. 范围切换：24h 380、30d 735，五卡与趋势一起更新，无旧值残留。 */
      for (const [range, expected] of [
        ['24h', [380, 100, 50, 200, 30]],
        ['30d', [735, 210, 95, 400, 30]],
      ]) {
        await evalJs(
          `(() => {
            const button = document.querySelector('[data-range="${range}"][data-scope="ai"]');
            button.focus();
            button.click();
            return true;
          })()`
        );
        await waitFor(
          `document.querySelector('[data-testid="ai-token-total"] [data-value]')?.dataset.value === '${expected[0]}'`,
          { label: `${range} 总量 ${expected[0]}` }
        );
        const switched = await cardValues();
        assert.deepEqual(
          switched.values.map((item) => item.value),
          expected,
          `${range} 五卡必须整体更新`
        );
        const summary = await evalJs(
          "document.querySelector('[data-testid=\"ai-token-trend-summary\"]')?.textContent.trim() || ''"
        );
        assert.ok(
          summary.startsWith(`合计 ${expected[0]} · 输入 ${expected[1]}`),
          `${range} 趋势汇总必须与卡片同步：${summary}`
        );
      }
      await evalJs(
        `(() => {
          const button = document.querySelector('[data-range="7d"][data-scope="ai"]');
          button.focus();
          button.click();
          return true;
        })()`
      );
      await waitFor(
        "document.querySelector('[data-testid=\"ai-token-total\"] [data-value]')?.dataset.value === '735'",
        { label: '回到 7d 735' }
      );
      /* 30d 与 7d 数值相同，等本轮请求与重绘真正结束再验证「筛选只重绘明细」。 */
      await sleep(400);
      await waitFor(
        "document.querySelector('#logs-panel')?.getAttribute('aria-busy') === 'false'",
        { label: '7d 重绘完成' }
      );

      /* 4. 筛选只重绘明细：卡片/趋势 DOM 与数值不变；筛选无行时仍保持窗口合计。 */
      await evalJs(
        `(() => {
          window.__t16Card = document.querySelector('[data-testid="ai-token-total"]');
          window.__t16Trend = document.querySelector('[data-testid="ai-token-trend"]');
          const select = document.querySelector('[data-filter="ai-combo"]');
          const option = Array.from(select.options).find((item) => item.textContent.includes('t16-openai'));
          select.value = option.value;
          select.dispatchEvent(new Event('change', { bubbles: true }));
          return true;
        })()`
      );
      await waitFor("document.querySelectorAll('[data-testid=\"ai-groups-table\"] tbody tr[data-model]').length === 1", {
        label: '筛选后仅 1 行明细',
      });
      detail = await detailSnapshot();
      assert.equal(detail.rows[0].model, 't16-openai');
      assert.equal(detail.count, '筛选后 1 / 3 组');
      assert.match(
        await evalJs("document.querySelector('[data-ai-filter-note]')?.textContent || ''"),
        /只影响本表/
      );
      assert.deepEqual(
        (await cardValues()).values.map((item) => item.value),
        [735, 210, 95, 400, 30],
        '筛选不得改变卡片'
      );
      assert.equal(
        (await trendSnapshot()).summary,
        '合计 735 · 输入 210 · 输出 95 · 缓存读取 400 · 缓存写入 30',
        '筛选不得改变趋势'
      );
      assert.equal(
        await evalJs(
          'window.__t16Card === document.querySelector(\'[data-testid="ai-token-total"]\') && window.__t16Trend === document.querySelector(\'[data-testid="ai-token-trend"]\')'
        ),
        true,
        '筛选不得重绘卡片与趋势 DOM'
      );

      await evalJs(
        `(() => {
          const select = document.querySelector('[data-filter="ai-combo"]');
          select.value = '';
          select.dispatchEvent(new Event('change', { bubbles: true }));
          return true;
        })()`
      );
      await waitFor("document.querySelectorAll('[data-testid=\"ai-groups-table\"] tbody tr[data-model]').length === 3", {
        label: '清除筛选恢复 3 行',
      });

      /* 5. 刷新：加载期间不清空，完成后数值与焦点保持。 */
      await evalJs(
        `(() => {
          const column = document.querySelector('.ai-token-chart .viz-col');
          column.focus();
          document.querySelector('[data-refresh]').click();
          return true;
        })()`
      );
      await sleep(150);
      assert.ok(
        await evalJs("Boolean(document.querySelector('[data-testid=\"ai-token-total\"]'))"),
        '刷新期间不得清空卡片'
      );
      await waitFor(
        "document.querySelector('[data-testid=\"ai-token-total\"] [data-value]')?.dataset.value === '735' && document.querySelector('[data-testid=\"ai-token-live\"]')?.textContent.includes('总量 735')",
        { label: '刷新完成后 735' }
      );
      assert.equal(
        await evalJs("document.activeElement?.dataset?.vizKey || ''"),
        (await evalJs("document.querySelector('.ai-token-chart .viz-col')?.dataset.vizKey || ''")),
        '刷新后趋势柱焦点应恢复'
      );

      /* 6. 错误态与重试：统计接口失败显示加载失败，重试后恢复五卡。 */
      fetchMode = 'fail';
      await evalJs("document.querySelector('[data-refresh]').click(); true");
      await waitFor(
        "document.querySelector('#logs-panel .logs-empty h2')?.textContent.trim() === '加载失败'",
        { label: '统计接口失败错误态' }
      );
      assert.ok(
        await evalJs("Boolean(document.querySelector('[data-retry]'))"),
        '错误态应提供重试按钮'
      );
      fetchMode = 'pass';
      await evalJs("document.querySelector('[data-retry]').click(); true");
      await waitFor(
        "document.querySelector('[data-testid=\"ai-token-total\"] [data-value]')?.dataset.value === '735'",
        { label: '重试后恢复 735' }
      );

      /* 7. 响应式：1440 一行 5 张；820 3+2；390 两列且总量通栏；深浅色均无横向滚动、数值不截断。 */
      const assertNoTruncation = async (label) => {
        const truncation = await evalJs(`(() => {
          const out = [];
          for (const value of document.querySelectorAll('[data-testid="ai-token-cards"] .ai-token-value')) {
            const style = getComputedStyle(value);
            if (value.scrollWidth > value.clientWidth + 1 || style.textOverflow === 'ellipsis') {
              out.push(value.textContent.trim());
            }
          }
          return out;
        })()`);
        assert.deepEqual(truncation, [], `${label} token 数值被截断`);
      };
      const assertNoPageScroll = async (label) => {
        const layout = await evalJs(`(() => {
          const page = document.querySelector('.logs-page');
          const rect = page.getBoundingClientRect();
          return {
            innerWidth: window.innerWidth,
            scrollWidth: document.documentElement.scrollWidth,
            pageRight: rect.right,
            pageScrollWidth: page.scrollWidth,
            pageClientWidth: page.clientWidth
          };
        })()`);
        assert.ok(
          layout.scrollWidth <= layout.innerWidth,
          `${label} 页面横向滚动：${layout.scrollWidth} > ${layout.innerWidth}`
        );
        assert.ok(layout.pageRight <= layout.innerWidth + 0.5, `${label} 页面内容超出视口`);
        assert.ok(
          layout.pageScrollWidth <= layout.pageClientWidth + 1,
          `${label} 统计页内部横向滚动：${layout.pageScrollWidth} > ${layout.pageClientWidth}`
        );
      };

      const setViewport = async (width, height, mobile) => {
        await cdp.send('Emulation.setDeviceMetricsOverride', {
          width,
          height,
          deviceScaleFactor: 1,
          mobile,
        });
        await sleep(250);
      };

      await setViewport(1440, 900, false);
      for (const theme of ['light', 'dark']) {
        await evalJs(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}; true`);
        await sleep(120);
        await assertNoPageScroll(`1440 ${theme}`);
        await assertNoTruncation(`1440 ${theme}`);
        cards = await cardValues();
        assert.equal(cards.gridColumns, 5, `1440 ${theme} 应 5 列`);
        const tops = [...new Set(cards.values.map((item) => Math.round(item.top)))];
        assert.equal(tops.length, 1, `1440 ${theme} 五张卡必须同一行`);
        assert.deepEqual(
          cards.values.map((item) => item.value),
          [735, 210, 95, 400, 30]
        );
        t.diagnostic(`1440 ${theme} 五卡宽度：${JSON.stringify(cards.values.map((item) => Math.round(item.width)))}`);
      }

      await setViewport(820, 900, true);
      for (const theme of ['light', 'dark']) {
        await evalJs(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}; true`);
        await sleep(120);
        await assertNoPageScroll(`820 ${theme}`);
        await assertNoTruncation(`820 ${theme}`);
        cards = await cardValues();
        assert.equal(cards.gridColumns, 3, `820 ${theme} 应 3 列`);
        const rowsByTop = new Map();
        for (const item of cards.values) {
          const key = Math.round(item.top);
          rowsByTop.set(key, (rowsByTop.get(key) || 0) + 1);
        }
        assert.deepEqual(
          [...rowsByTop.values()].sort((a, b) => b - a),
          [3, 2],
          `820 ${theme} 应 3+2 两行`
        );
      }

      await setViewport(390, 844, true);
      for (const theme of ['light', 'dark']) {
        await evalJs(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}; true`);
        await sleep(120);
        await assertNoPageScroll(`390 ${theme}`);
        await assertNoTruncation(`390 ${theme}`);
        cards = await cardValues();
        assert.equal(cards.gridColumns, 2, `390 ${theme} 应 2 列`);
        assert.equal(
          cards.scope,
          '5 项合计 = Token 总量',
          `390 ${theme} 5 项合计文案不得改变`
        );
        assert.notEqual(cards.scopeDisplay, 'none', `390 ${theme} 5 项合计不得 display:none`);
        assert.ok(cards.scopeVisible, `390 ${theme} 5 项合计必须可见`);
        assert.ok(cards.subtitleVisible, `390 ${theme} 单位/时间范围副标题必须可见`);
        assert.ok(
          cards.totalRect.left <= cards.gridRect.left + 1 &&
            cards.totalRect.right >= cards.gridRect.right - 1,
          `390 ${theme} 总量卡应独占整行`
        );
        const byToken = new Map(cards.values.map((item) => [item.token, item]));
        assert.ok(
          byToken.get('cacheRead').top > byToken.get('total').top,
          `390 ${theme} 总量卡应独占第一行`
        );
        assert.ok(
          Math.abs(byToken.get('input').top - byToken.get('output').top) <= 1 &&
            Math.abs(byToken.get('cacheRead').top - byToken.get('cacheWrite').top) <= 1,
          `390 ${theme} 其余四项应 2×2`
        );
        assert.deepEqual(
          cards.values.map((item) => item.value),
          [735, 210, 95, 400, 30]
        );
        const trends = await trendSnapshot();
        assert.ok(trends.exists, `390 ${theme} 趋势卡应仍可见`);
        assert.ok(trends.summary.includes('合计 735'), `390 ${theme} 趋势汇总应可见`);
        assert.equal(
          await evalJs("document.querySelectorAll('.ai-ops-grid .logs-stat').length"),
          4,
          `390 ${theme} 调用指标四卡应仍可见`
        );
      }
      await cdp.send('Emulation.clearDeviceMetricsOverride');

      const externalRequests = networkUrls.filter(
        (url) => /^https?:/i.test(url) && !url.startsWith(base)
      );
      assert.deepEqual(externalRequests, [], `统计页不得发起外部请求：${externalRequests.join(' | ')}`);
      assert.deepEqual(exceptions, [], `未捕获异常：${exceptions.join(' | ')}`);
      const unexpectedConsole = consoleErrors.filter(
        (message) =>
          !/Failed to load resource|ERR_FAILED|net::ERR|Failed to fetch/.test(message)
      );
      assert.deepEqual(unexpectedConsole, [], `console error：${unexpectedConsole.join(' | ')}`);
      t.diagnostic(
        '真实 Chrome 通过：loading/错误重试、24h/7d/30d 五卡、趋势六列表、明细等式与缓存单列、筛选只重绘 tbody、刷新焦点、1440/820/390 深浅色无滚动'
      );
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
      }
      if (server) {
        try {
          server.kill('SIGKILL');
        } catch {
          /* ignore */
        }
      }
      fs.rmSync(dataDir, { recursive: true, force: true });
      fs.rmSync(profileDir, { recursive: true, force: true });
    }
  }
);
