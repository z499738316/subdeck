import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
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
        if (message.error) {
          pending.reject(new Error(`${message.error.code}: ${message.error.message}`));
        } else {
          pending.resolve(message.result);
        }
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

function source(name, url) {
  return {
    bookSourceName: name,
    bookSourceUrl: url,
    bookSourceGroup: 'UI 测试',
    enabled: true,
    searchUrl: `${url}/search?q={{key}}`,
    ruleSearch: { bookList: '.book', name: '.name', bookUrl: 'a@href' },
    ruleBookInfo: { name: '.title' },
    ruleToc: { chapterList: '.chapter', chapterName: 'a', chapterUrl: 'a@href' },
    ruleContent: { content: '#content' },
  };
}

function collectionContent(prefix, count = 3) {
  return JSON.stringify(
    Array.from({ length: count }, (_, index) =>
      source(`${prefix} 书源 ${index + 1}`, `https://${prefix}-${index + 1}.example.com`)
    )
  );
}

function emptySummary(overrides = {}) {
  return {
    sourceTotal: 0,
    disabledSources: 0,
    probeableTotal: 0,
    passed: 0,
    suspect: 0,
    unknown: 0,
    unchecked: 0,
    expired: 0,
    parseErrorCount: 0,
    lastCheckedAt: '',
    autoEnabled: true,
    autoIntervalHours: 24,
    ...overrides,
  };
}

test(
  'AC-1..AC-6 书源合集/体检合并与代理订阅紧凑网格真实 DOM',
  {
    skip: chromePath ? false : '未找到 Chrome；设置 CHROME_BIN 后重跑',
    timeout: 300_000,
  },
  async (t) => {
    const uiDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-bs-merged-ui-'));
    const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-bs-merged-profile-'));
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

    const setViewport = async (width, height = 900) => {
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width,
        height,
        deviceScaleFactor: 1,
        mobile: width <= 719,
      });
      await sleep(150);
    };

    const closeModal = async () => {
      await evalJs(
        "document.querySelector('.modal-overlay [data-bs-modal-close], .modal-overlay [data-modal-close]')?.click(); true"
      );
      await waitFor("!document.querySelector('.modal-overlay')", {
        label: '弹窗关闭',
        timeout: 5000,
      });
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

      const username = 'uibookchecks';
      const password = 'ui-book-checks-password-123';
      const setup = await fetch(`${base}/api/auth/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      assert.equal(setup.status, 201, `初始化管理员失败：${setup.status} ${await setup.text()}`);
      await navigate(`${base}/deck/`, "Boolean(document.querySelector('#login-form'))");
      const login = await pageFetch('/deck/api/auth/login', {
        method: 'POST',
        body: { username, password },
      });
      assert.equal(login.status, 200, `登录失败：${login.status} ${login.text}`);

      const stamp = Date.now();
      const createCollection = async (key, name, content, enabled = true) => {
        const response = await pageFetch('/deck/api/resources', {
          method: 'POST',
          body: {
            kind: 'legado_book_source',
            name,
            slug: `ui-bs-${stamp}-${key}`,
            enabled,
            content,
          },
        });
        assert.equal(
          response.status,
          201,
          `创建书源合集 ${name} 失败：${response.status} ${response.text}`
        );
        return response.data.resource;
      };

      /* 创建顺序倒序：边角合集先建，正常合集后建，保证正常合集排在最前。 */
      const parseCollection = await createCollection(
        'parse',
        'UI 书源合集 · 解析失败',
        collectionContent('parse')
      );
      const emptyCollection = await createCollection(
        'empty',
        'UI 书源合集 · 空合集',
        '[]'
      );
      const disabledCollection = await createCollection(
        'disabled',
        'UI 书源合集 · 已停用',
        collectionContent('disabled', 2),
        false
      );
      const normals = [];
      for (let index = 6; index >= 1; index -= 1) {
        const key = `n${index}`;
        const resource = await createCollection(
          key,
          `UI 书源合集 ${String(index).padStart(2, '0')}`,
          collectionContent(key)
        );
        normals[index] = resource;
      }

      // 通过 API 无法写入非法内容；直接改临时库，覆盖卡片“内容无法解析”分支。
      const db = new DatabaseSync(path.join(uiDataDir, 'subdeck.db'));
      db.prepare('UPDATE resources SET content = ? WHERE id = ?').run(
        '{ this is not valid json',
        parseCollection.id
      );
      db.close();

      const now = Date.now();
      const hoursAgo = (hours) => new Date(now - hours * 3600_000).toISOString();
      const daysFromNow = (days) => new Date(now + days * 86400_000).toISOString();
      const minutesAgo = (minutes) => new Date(now - minutes * 60_000).toISOString();

      const collectionSummaries = new Map();
      collectionSummaries.set(normals[1].id, emptySummary({ sourceTotal: 3, probeableTotal: 3, passed: 3, lastCheckedAt: hoursAgo(2) }));
      collectionSummaries.set(
        normals[2].id,
        emptySummary({ sourceTotal: 3, probeableTotal: 3, passed: 2, suspect: 1, lastCheckedAt: hoursAgo(3) })
      );
      collectionSummaries.set(
        normals[3].id,
        emptySummary({ sourceTotal: 3, probeableTotal: 3, passed: 2, unknown: 1, lastCheckedAt: hoursAgo(4) })
      );
      collectionSummaries.set(
        normals[4].id,
        emptySummary({ sourceTotal: 3, probeableTotal: 3, unchecked: 3 })
      );
      collectionSummaries.set(
        normals[5].id,
        emptySummary({ sourceTotal: 3, probeableTotal: 3, passed: 3, expired: 1, lastCheckedAt: hoursAgo(30) })
      );
      collectionSummaries.set(
        normals[6].id,
        emptySummary({ sourceTotal: 3, probeableTotal: 3, passed: 3, lastCheckedAt: hoursAgo(5) })
      );
      collectionSummaries.set(
        disabledCollection.id,
        emptySummary({ sourceTotal: 2, probeableTotal: 2, unchecked: 2, lastCheckedAt: hoursAgo(72) })
      );
      collectionSummaries.set(emptyCollection.id, emptySummary({}));
      collectionSummaries.set(
        parseCollection.id,
        emptySummary({ parseErrorCount: 1, lastCheckedAt: '' })
      );

      const aggregateSummary = emptySummary({
        sourceTotal: 20,
        probeableTotal: 20,
        passed: 13,
        suspect: 1,
        unknown: 1,
        unchecked: 5,
        expired: 1,
        parseErrorCount: 1,
        enabledCollections: 8,
        lastCheckedAt: hoursAgo(2),
      });

      const collectionList = [
        normals[1],
        normals[2],
        normals[3],
        normals[4],
        normals[5],
        normals[6],
        disabledCollection,
        emptyCollection,
        parseCollection,
      ].map((resource) => ({
        id: resource.id,
        name: resource.name,
        enabled: resource.enabled !== false,
      }));

      const modalItems = [
        {
          hash: 'hash-pass',
          name: 'UI 书源 A',
          host: 'a.example.com',
          status: 'pass',
          reasonLabel: '',
          reasonCode: '',
          stage: '',
          checkedAt: hoursAgo(1),
          elapsedMs: 210,
          httpStatusL1: 200,
          httpStatusL2: 200,
          attemptsL1: 1,
          attemptsL2: 1,
          redirects: 0,
          bodyBytes: 2048,
          truncated: false,
          probeLevel: 'site',
          disabled: false,
          expired: false,
          singleLimited: false,
          collections: [{ id: normals[1].id, name: normals[1].name }],
        },
        {
          hash: 'hash-suspect',
          name: 'UI 书源 B',
          host: 'b.example.com',
          status: 'suspect',
          reasonLabel: '连接被拒绝',
          reasonCode: 'ECONNREFUSED',
          stage: 'l1',
          checkedAt: hoursAgo(1),
          elapsedMs: 300,
          httpStatusL1: 0,
          httpStatusL2: 200,
          attemptsL1: 1,
          attemptsL2: 1,
          redirects: 0,
          bodyBytes: 0,
          truncated: false,
          probeLevel: 'site',
          disabled: false,
          expired: false,
          singleLimited: false,
          collections: [{ id: normals[2].id, name: normals[2].name }],
        },
        {
          hash: 'hash-unknown',
          name: 'UI 书源 C',
          host: 'c.example.com',
          status: 'unknown',
          reasonLabel: '验证码',
          reasonCode: 'CHALLENGE',
          stage: 'l1',
          checkedAt: hoursAgo(1),
          elapsedMs: 400,
          httpStatusL1: 200,
          httpStatusL2: 0,
          attemptsL1: 1,
          attemptsL2: 1,
          redirects: 0,
          bodyBytes: 512,
          truncated: false,
          probeLevel: 'site',
          disabled: false,
          expired: false,
          singleLimited: false,
          collections: [{ id: normals[3].id, name: normals[3].name }],
        },
      ];

      const bookRun = {
        runId: 'run-ui-book-1',
        startedAt: hoursAgo(6),
        trigger: 'manual',
        scopeMode: 'all',
        scopeNames: [],
        total: 20,
        passed: 13,
        suspect: 1,
        unknown: 1,
        notStarted: 5,
        requestCount: 30,
        durationMs: 12_345,
        statusLabel: '已完成',
        cancelled: false,
        timedOut: false,
        interrupted: false,
        skippedResources: [],
      };

      const bookRunOther = {
        ...bookRun,
        runId: 'run-ui-book-2',
        startedAt: hoursAgo(20),
        scopeMode: 'selected',
        scopeNames: [normals[2].name],
        requestCount: 12,
      };

      const historyRows = [
        {
          status: 'pass',
          reasonLabel: '网络可达',
          probeLevel: 'site',
          elapsedMs: 208,
          httpStatusL1: 200,
          checkedAt: hoursAgo(1),
          trigger: 'manual',
        },
        {
          status: 'failed',
          reasonLabel: '连接被拒绝',
          probeLevel: 'site',
          elapsedMs: 5000,
          httpStatusL1: 0,
          checkedAt: hoursAgo(2),
          trigger: 'auto',
        },
      ];

      const normalMeta = [];
      const normalItems = [];
      for (let index = 1; index <= 6; index += 1) {
        const name = `ui-sub-0${index}`;
        normalMeta.push({
          name,
          displayName: `UI 订阅 0${index}`,
          remark: 'UI 回归测试',
          host: `sub0${index}.example.com`,
          source: 'remote',
          enabled: true,
          tag: index === 1 ? ['日常', '主用'] : ['日常'],
          processCount: 2,
        });
        normalItems.push({
          name,
          displayName: `UI 订阅 0${index}`,
          host: `sub0${index}.example.com`,
          source: 'remote',
          enabled: true,
          multiAddress: index === 3,
          noFlow: false,
          running: false,
          status: 'ok',
          statusLabel: '正常',
          checkState: 'ok',
          latest: {
            status: 'ok',
            checkedAt: minutesAgo(index * 10),
            httpStatus: 200,
            ttfbMs: 180 + index,
            trigger: 'auto',
          },
          lastSuccessAt: minutesAgo(index * 10),
          configChanged: false,
          ttfb: {
            recent: 180 + index,
            median: 190 + index,
            sampleCount: 5,
            sampleLimit: 10,
            medianAt: hoursAgo(1),
          },
          traffic: {
            present: true,
            used: 80 + index * 10,
            total: 200,
            percent: index === 4 ? 85 : 40 + index * 3,
            sourceAt: hoursAgo(1),
            stale: false,
          },
          expire: {
            known: true,
            value: daysFromNow(30 - index),
            daysLeft: 30 - index,
            expired: false,
            sourceAt: hoursAgo(1),
            stale: false,
            noExpiry: false,
          },
          attention:
            index === 4
              ? {
                  flowHit: true,
                  expireHit: false,
                  any: true,
                  reasons: ['流量 85% ≥ 阈值 80%'],
                }
              : { flowHit: false, expireHit: false, any: false, reasons: [] },
          rateLimit: { limited: false, nextAllowedAt: '' },
        });
      }
      const failedMeta = {
        name: 'ui-sub-07-failed',
        displayName: 'UI 订阅 07 失败',
        remark: '失败卡回归',
        host: 'failed-sub.example.com',
        source: 'remote',
        enabled: true,
        tag: ['日常'],
        processCount: 2,
      };
      const localMeta = {
        name: 'ui-sub-08-local',
        displayName: 'UI 订阅 08 本地',
        remark: '本地内容',
        host: '',
        source: 'local',
        enabled: true,
        tag: [],
        processCount: 0,
      };
      const failedItem = {
        name: failedMeta.name,
        displayName: failedMeta.displayName,
        host: failedMeta.host,
        source: 'remote',
        enabled: true,
        multiAddress: true,
        noFlow: false,
        running: false,
        status: 'failed',
        statusLabel: '失败',
        checkState: 'failed',
        latest: {
          status: 'failed',
          checkedAt: minutesAgo(5),
          httpStatus: 0,
          ttfbMs: 0,
          trigger: 'manual',
          errorKind: 'connect',
          errorCode: 'ECONNREFUSED',
        },
        lastSuccessAt: hoursAgo(48),
        configChanged: false,
        ttfb: {
          recent: 182,
          median: 179,
          sampleCount: 4,
          sampleLimit: 10,
          medianAt: hoursAgo(2),
        },
        traffic: {
          present: true,
          used: 85,
          total: 100,
          percent: 85,
          sourceAt: hoursAgo(2),
          stale: true,
        },
        expire: {
          known: true,
          value: daysFromNow(5),
          daysLeft: 5,
          expired: false,
          sourceAt: hoursAgo(2),
          stale: true,
          noExpiry: false,
        },
        attention: {
          flowHit: true,
          expireHit: true,
          any: true,
          reasons: ['流量 85% ≥ 阈值 80%', '剩余 5 天 ≤ 阈值 7 天'],
        },
        rateLimit: { limited: false, nextAllowedAt: '' },
      };
      const localItem = {
        name: localMeta.name,
        displayName: localMeta.displayName,
        host: '',
        source: 'local',
        enabled: true,
        multiAddress: false,
        noFlow: true,
        running: false,
        status: 'local',
        statusLabel: '本地',
        checkState: 'local',
        latest: null,
        lastSuccessAt: '',
        configChanged: false,
        ttfb: { recent: null, median: null, sampleCount: 0, sampleLimit: 10 },
        traffic: { present: false, used: null, total: null, percent: null },
        expire: { known: false, daysLeft: null, value: '', expired: false },
        attention: { flowHit: false, expireHit: false, any: false, reasons: [] },
        rateLimit: { limited: false, nextAllowedAt: '' },
      };

      const subscriptionOverviewBase = {
        engineReady: true,
        items: [...normalItems, localItem],
        summary: {
          total: 7,
          ok: 6,
          failed: 0,
          flowWarn: 0,
          expireWarn: 0,
          never: 0,
          local: 1,
          configChanged: 0,
          running: 0,
        },
        lastCheckedAt: minutesAgo(10),
        settings: { autoEnabled: true, intervalHours: 6, flowThreshold: 80, expireDays: 7 },
        auto: { enabled: true, intervalHours: 6, nextRunAt: hoursAgo(-1) },
        runAllLimit: { limited: false, nextAllowedAt: '' },
        activeRun: null,
        generatedAt: minutesAgo(10),
      };
      const subscriptionOverviewFailed = {
        ...subscriptionOverviewBase,
        items: [...normalItems, failedItem, localItem],
        summary: {
          ...subscriptionOverviewBase.summary,
          total: 8,
          failed: 1,
          flowWarn: 1,
          expireWarn: 1,
        },
        lastCheckedAt: minutesAgo(5),
        generatedAt: minutesAgo(5),
      };

      const fixture = {
        summaries: Object.fromEntries(collectionSummaries),
        aggregateSummary,
        collectionList,
        modalItems,
        historyRows,
        bookRun,
        bookRunOther,
        subscriptionMetasBase: [...normalMeta, localMeta],
        subscriptionMetasFailed: [...normalMeta, failedMeta, localMeta],
        subscriptionOverviewBase,
        subscriptionOverviewFailed,
        normalNames: normalItems.map((item) => item.name),
        failedName: failedMeta.name,
        localName: localMeta.name,
        normalCollectionNames: normals.slice(1).map((resource) => resource.name),
        disabledCollectionName: disabledCollection.name,
        emptyCollectionName: emptyCollection.name,
        emptyCollectionId: emptyCollection.id,
        parseCollectionName: parseCollection.name,
        failingSummaryId: normals[6].id,
      };

      const stubSource = `(() => {
        const fixture = ${JSON.stringify(fixture)};
        const originalFetch = window.fetch.bind(window);
        const phase = new URL(location.href).searchParams.get('fixture') || 'base';
        const state = {
          summaryRequests: 0,
          cardSummaryRequests: 0,
          failSummaryFor: fixture.failingSummaryId,
          allowFailingSummary: false,
          modalQueries: [],
          modalListFailures: 0,
          startRunCalls: 0,
          lastRunScope: null,
          activeRun: null,
          runPolls: 0,
          detailRequests: [],
          subscriptionDetailRequests: [],
          localDetailRequests: 0,
          subscriptionOverview: phase === 'failed'
            ? fixture.subscriptionOverviewFailed
            : fixture.subscriptionOverviewBase,
          subscriptionMetas: phase === 'failed'
            ? fixture.subscriptionMetasFailed
            : fixture.subscriptionMetasBase
        };
        window.__uiStub = state;
        const json = (body, status = 200) => new Response(JSON.stringify(body), {
          status,
          headers: { 'Content-Type': 'application/json' }
        });
        const queryItems = (params) => {
          const status = params.get('status') || 'all';
          const q = String(params.get('q') || '').trim().toLowerCase();
          let items = fixture.modalItems.slice();
          if (status !== 'all') items = items.filter((item) => item.status === status);
          if (q) {
            items = items.filter((item) =>
              (item.name + ' ' + item.host).toLowerCase().includes(q)
            );
          }
          return items;
        };
        window.fetch = async (input, init = {}) => {
          const url = typeof input === 'string' ? input : String((input && input.url) || '');
          const method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase();
          let parsed;
          try { parsed = new URL(url, location.origin); } catch { parsed = null; }
          const p = parsed ? parsed.pathname : url.replace(/^https?:\\/\\/[^/]+/, '');
          if (method === 'GET' && p === '/deck/api/book-source-checks') {
            const params = parsed.searchParams;
            const collectionId = Number(params.get('collectionId')) || 0;
            const pageSize = Number(params.get('pageSize')) || 50;
            const summary = collectionId
              ? fixture.summaries[collectionId]
              : fixture.aggregateSummary;
            if (pageSize === 1) {
              state.summaryRequests += 1;
              if (collectionId) state.cardSummaryRequests += 1;
              if (
                collectionId &&
                state.failSummaryFor === collectionId &&
                !state.allowFailingSummary
              ) {
                return json({ error: { message: '摘要模拟失败' } }, 500);
              }
              return json({
                summary,
                items: [],
                collections: fixture.collectionList,
                total: 0,
                page: 1,
                pageCount: 1,
                activeRun: null,
                rateLimit: { limited: false, nextAllowedAt: '' },
                limits: { maxResources: 200, maxRequests: 800, batchBudgetSeconds: 300 },
                lastCheckedAt: summary.lastCheckedAt
              });
            }
            if (state.modalListFailures > 0) {
              state.modalListFailures -= 1;
              return json({ error: { message: '列表模拟失败' } }, 500);
            }
            const items = collectionId === fixture.emptyCollectionId ? [] : queryItems(params);
            state.modalQueries.push({
              status: params.get('status') || 'all',
              q: params.get('q') || '',
              collectionId
            });
            return json({
              summary,
              items,
              collections: fixture.collectionList,
              total: items.length,
              page: 1,
              pageCount: 1,
              activeRun: null,
              rateLimit: { limited: false, nextAllowedAt: '' },
              limits: { maxResources: 200, maxRequests: 800, batchBudgetSeconds: 300 },
              lastCheckedAt: summary.lastCheckedAt
            });
          }
          if (method === 'GET' && p === '/deck/api/book-source-checks/runs') {
            return json({ items: [fixture.bookRun, fixture.bookRunOther] });
          }
          if (method === 'POST' && p === '/deck/api/book-source-checks/runs') {
            let scope = {};
            try {
              scope = JSON.parse(init.body || '{}').scope || {};
            } catch {
              scope = {};
            }
            state.startRunCalls += 1;
            state.lastRunScope = scope;
            state.activeRun = {
              runId: 'ui-run-' + state.startRunCalls,
              startedAt: new Date().toISOString(),
              done: 0,
              total: 3,
              passed: 0,
              suspect: 0,
              unknown: 0,
              requestCount: 0,
              finished: false,
              scopeMode: scope.mode || 'selected',
              scopeNames: [],
              notStarted: 0
            };
            return json({ run: state.activeRun }, 202);
          }
          if (method === 'GET' && p.startsWith('/deck/api/book-source-checks/runs/')) {
            state.runPolls += 1;
            return json({ run: state.activeRun });
          }
          if (method === 'GET' && p.startsWith('/deck/api/book-source-checks/')) {
            const hash = decodeURIComponent(p.slice('/deck/api/book-source-checks/'.length));
            state.detailRequests.push(hash);
            const item = fixture.modalItems.find((entry) => entry.hash === hash);
            if (!item) return json({ error: { message: '书源不存在' } }, 404);
            return json({ ...item, history: fixture.historyRows });
          }
          if (method === 'GET' && p === '/deck/api/substore/subscriptions') {
            return json({ items: state.subscriptionMetas });
          }
          if (method === 'GET' && p.startsWith('/deck/api/substore/subscriptions/')) {
            const name = decodeURIComponent(p.slice('/deck/api/substore/subscriptions/'.length));
            const meta = state.subscriptionMetas.find((entry) => entry.name === name);
            if (!meta) return json({ error: { message: '订阅不存在' } }, 404);
            return json({
              subscription: {
                ...meta,
                url: meta.source === 'local' ? '' : 'https://' + meta.host + '/subscribe/ui-test',
                hasAccessToken: false,
                process: [],
                mergeSources: ''
              }
            });
          }
          if (method === 'GET' && p === '/deck/api/subscription-checks') {
            return json(state.subscriptionOverview);
          }
          if (method === 'GET' && p.startsWith('/deck/api/subscription-checks/')) {
            const name = decodeURIComponent(p.slice('/deck/api/subscription-checks/'.length));
            state.subscriptionDetailRequests.push(name);
            if (name === fixture.localName) {
              state.localDetailRequests += 1;
              return json({ error: { message: '本地订阅不应请求体检详情' } }, 500);
            }
            const item = [...state.subscriptionOverview.items].find((entry) => entry.name === name);
            if (!item) return json({ error: { message: '订阅不存在' } }, 404);
            return json({
              engineReady: true,
              settings: { autoEnabled: true, intervalHours: 6, flowThreshold: 80, expireDays: 7 },
              item,
              history: [
                { status: 'ok', checkedAt: new Date(Date.now() - 900000).toISOString(), httpStatus: 200, ttfbMs: 188, trigger: 'auto' },
                { status: 'failed', checkedAt: new Date(Date.now() - 7200000).toISOString(), httpStatus: 0, ttfbMs: 0, trigger: 'manual', errorKind: 'connect', errorCode: 'ECONNRESET' }
              ]
            });
          }
          return originalFetch(input, init);
        };
      })();`;
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: stubSource });

      await setViewport(1440, 900);
      await navigate(
        `${base}/deck/?t=${Date.now()}#/booksources`,
        "document.querySelectorAll('.collection-grid .collection-card').length === 9"
      );

      /* AC-1：合并入口，无旧视图切换；合集才是卡片。 */
      const entry = await evalJs(`(() => ({
        viewSwitch: Boolean(document.querySelector('#book-source-view-switch, [data-book-view]')),
        pageHost: Boolean(document.querySelector('.bs-page-host #collection-grid')),
        cards: document.querySelectorAll('.collection-grid .collection-card').length,
        pageRows: document.querySelectorAll('.bs-page .bs-row').length,
        summary: Boolean(document.querySelector('#bs-summary')),
        tabs: [...document.querySelectorAll('#filter-tabs .tab')].map((el) => el.textContent.trim())
      }))()`);
      assert.equal(entry.viewSwitch, false, '书源合集/体检不应再有视图切换器');
      assert.equal(entry.pageHost, true, '合集页应挂载在 bs-page-host');
      assert.equal(entry.cards, 9);
      assert.equal(entry.pageRows, 0, '单条书源不应直接渲染为页面卡片/表格行');
      assert.equal(entry.summary, true);
      assert.ok(
        !entry.tabs.some((label) => label.startsWith('书源体检')),
        `类型页签不应再有独立书源体检入口：${entry.tabs.join(' / ')}`
      );

      /* 等待每卡摘要完成；其中 06 第一次故意失败，验证只重试该卡。 */
      await waitFor(
        "document.querySelectorAll('.collection-grid .collection-card.is-loading').length === 0",
        { label: '卡片摘要加载完成', timeout: 20_000 }
      );
      const failedSummary = await evalJs(`(() => {
        const card = document.querySelector('[data-resource-id="${normals[6].id}"]');
        return {
          text: card.innerText,
          cls: card.className,
          retry: Boolean(card.querySelector('[data-bs-card-summary-retry]')),
          otherErrors: [...document.querySelectorAll('.collection-card')]
            .filter((el) => el !== card && el.innerText.includes('结果不可读')).length,
          stub: {
            requests: window.__uiStub.summaryRequests,
            failSummaryFor: window.__uiStub.failSummaryFor
          }
        };
      })()`);
      assert.ok(
        failedSummary.text.includes('结果不可读'),
        `${failedSummary.text} :: ${JSON.stringify(failedSummary.stub)} :: ${failedSummary.cls}`
      );
      assert.equal(failedSummary.retry, true, '摘要失败卡应提供重试');
      assert.equal(failedSummary.otherErrors, 0, '摘要失败不应影响其他卡片');
      await evalJs(`(() => {
        window.__uiStub.allowFailingSummary = true;
        const retry = document.querySelector('[data-bs-card-summary-retry="${normals[6].id}"]');
        if (!retry) return false;
        retry.click();
        return true;
      })()`);
      await waitFor(
        `document.querySelector('[data-resource-id="${normals[6].id}"] .status-pill.on') !== null`,
        { label: '单卡摘要重试恢复' }
      );

      /* P1：30 秒内重新进入合并页应复用卡片摘要缓存，不重复请求。 */
      const summaryRequestsBeforeReenter = await evalJs('window.__uiStub.cardSummaryRequests');
      await evalJs("location.hash = '#/subscriptions'; true");
      await waitFor(
        "location.hash === '#/subscriptions' && document.querySelectorAll('.sub-grid .sub-card').length > 0",
        { label: '离开书源合并页', timeout: 20_000 }
      );
      await evalJs("location.hash = '#/booksources'; true");
      await waitFor(
        "document.querySelectorAll('.collection-grid .collection-card').length === 9",
        { label: '重新进入书源合并页', timeout: 20_000 }
      );
      await sleep(350);
      assert.equal(
        await evalJs('window.__uiStub.cardSummaryRequests'),
        summaryRequestsBeforeReenter,
        '30 秒内重新进入不应重复请求每卡摘要'
      );

      /* AC-3：卡片字段与状态矩阵。 */
      const cardMatrix = await evalJs(`(() => {
        const byName = (name) => [...document.querySelectorAll('.collection-card')]
          .find((card) => card.querySelector('.card-title')?.textContent.trim() === name);
        const read = (name) => {
          const card = byName(name);
          return card ? {
            text: card.innerText,
            cls: card.className,
            height: card.getBoundingClientRect().height,
            role: card.getAttribute('role'),
            tabindex: card.getAttribute('tabindex'),
            copy: Boolean(card.querySelector('[data-copy-link]')),
            toggle: Boolean(card.querySelector('[data-toggle-resource]')),
            check: Boolean(card.querySelector('[data-bs-card-check]')),
            detail: Boolean(card.querySelector('[data-bs-open-check]')),
            checkDisabled: Boolean(card.querySelector('[data-bs-card-check]')?.disabled)
          } : null;
        };
        return {
          n1: read(${JSON.stringify(normals[1].name)}),
          n2: read(${JSON.stringify(normals[2].name)}),
          n3: read(${JSON.stringify(normals[3].name)}),
          n4: read(${JSON.stringify(normals[4].name)}),
          n5: read(${JSON.stringify(normals[5].name)}),
          disabled: read(${JSON.stringify(disabledCollection.name)}),
          empty: read(${JSON.stringify(emptyCollection.name)}),
          parse: read(${JSON.stringify(parseCollection.name)})
        };
      })()`);
      assert.ok(cardMatrix.n1.text.includes(normals[1].name));
      assert.ok(cardMatrix.n1.text.includes('3 个书源'));
      assert.ok(cardMatrix.n1.text.includes('正常'));
      assert.ok(cardMatrix.n1.text.includes('体检详情'));
      assert.ok(cardMatrix.n1.text.includes('已发布'));
      assert.ok(cardMatrix.n1.text.includes('最近体检'));
      assert.equal(cardMatrix.n1.role, 'link');
      assert.equal(cardMatrix.n1.tabindex, '0');
      assert.equal(cardMatrix.n1.copy, true);
      assert.equal(cardMatrix.n1.toggle, true);
      assert.equal(cardMatrix.n1.check, true);
      assert.equal(cardMatrix.n1.detail, true);
      assert.ok(cardMatrix.n2.text.includes('有异常'), cardMatrix.n2.text);
      assert.ok(cardMatrix.n2.text.includes('疑似'));
      assert.ok(cardMatrix.n3.text.includes('未知'), cardMatrix.n3.text);
      assert.ok(cardMatrix.n4.text.includes('未体检'), cardMatrix.n4.text);
      assert.ok(cardMatrix.n5.text.includes('结果已过期'), cardMatrix.n5.text);
      assert.ok(cardMatrix.n5.text.includes('旧'), cardMatrix.n5.text);
      assert.ok(cardMatrix.disabled.text.includes('已停用'), cardMatrix.disabled.text);
      assert.ok(cardMatrix.disabled.cls.includes('is-disabled'));
      assert.ok(cardMatrix.empty.text.includes('无可体检书源'), cardMatrix.empty.text);
      assert.ok(cardMatrix.empty.cls.includes('is-empty'));
      assert.ok(cardMatrix.parse.text.includes('内容无法解析'), cardMatrix.parse.text);
      assert.ok(cardMatrix.parse.cls.includes('is-parse-error'));
      assert.equal(cardMatrix.parse.checkDisabled, true, '解析失败合集不能发起体检');

      /* AC-4 / P1：顶部汇总条。 */
      const summaryBar = await evalJs(`(() => ({
        title: document.querySelector('#bs-summary h2')?.textContent.trim(),
        auto: document.querySelector('#bs-summary > .bs-summary-head > .status-pill')?.textContent.trim(),
        chips: [...document.querySelectorAll('#bs-summary .check-chip')].map((chip) => ({
          value: chip.querySelector('strong')?.textContent.trim(),
          label: chip.querySelector('small')?.textContent.trim()
        })),
        meta: document.querySelector('#bs-summary .bs-summary-meta')?.innerText.replace(/\\s+/g, ' '),
        runDisabled: Boolean(document.querySelector('[data-bs-run-all]')?.disabled),
        detail: Boolean(document.querySelector('[data-bs-open-all]')),
        history: Boolean(document.querySelector('[data-bs-open-history]')),
        settings: Boolean(document.querySelector('[data-bs-open-settings]')),
        more: Boolean(document.querySelector('[data-bs-more-menu]'))
      }))()`);
      assert.equal(summaryBar.title, '体检汇总');
      assert.ok(summaryBar.auto.includes('自动体检 · 每 24 小时'), summaryBar.auto);
      assert.deepEqual(
        summaryBar.chips.map((chip) => chip.value),
        ['13', '1', '1', '5']
      );
      assert.deepEqual(
        summaryBar.chips.map((chip) => chip.label),
        ['通过', '疑似', '未知', '未体检']
      );
      assert.ok(summaryBar.meta.includes('可体检 20 条'), summaryBar.meta);
      assert.ok(summaryBar.meta.includes('启用合集 8 个'), summaryBar.meta);
      assert.ok(summaryBar.meta.includes('1 个合集内容无法解析'), summaryBar.meta);
      assert.equal(summaryBar.runDisabled, false);
      assert.equal(summaryBar.detail, true);
      assert.equal(summaryBar.history, true);
      assert.equal(summaryBar.settings, true);
      assert.equal(summaryBar.more, true);

      /* AC-2：1440 / 1024 / 390 的 3 / 2 / 1 列；卡片自适应高度、footer 对齐。 */
      const collectionLayout = () =>
        evalJs(`(() => {
          const cards = [...document.querySelectorAll('.collection-grid .collection-card')];
          const rects = cards.map((card) => card.getBoundingClientRect());
          const foots = cards.map((card) => card.querySelector('.card-foot')?.getBoundingClientRect());
          const rowKey = (rect) => Math.round(rect.top);
          const rows = new Map();
          rects.forEach((rect) => {
            const key = rowKey(rect);
            if (!rows.has(key)) rows.set(key, []);
            rows.get(key).push(rect);
          });
          const firstRow = [...rows.values()][0] || [];
          return {
            firstRow: firstRow.length,
            heights: rects.map((rect) => rect.height),
            rowFootSpread: [...rows.entries()].map(([top, row]) => {
              const bottoms = foots
                .filter((_, index) => rowKey(rects[index]) === top)
                .map((rect) => rect.bottom);
              return bottoms.length ? Math.max(...bottoms) - Math.min(...bottoms) : 0;
            }),
            maxRight: Math.max(...rects.map((rect) => rect.right)),
            innerHeight: window.innerHeight,
            innerWidth: window.innerWidth,
            docScrollWidth: document.documentElement.scrollWidth,
            gridScrollWidth: document.querySelector('.collection-grid').scrollWidth,
            gridClientWidth: document.querySelector('.collection-grid').clientWidth,
            widths: rects.map((rect) => rect.width)
          };
        })()`);

      const at1440 = await collectionLayout();
      assert.equal(at1440.firstRow, 3, '1440px 首行应 3 列');
      assert.ok(
        at1440.rowFootSpread.every((spread) => spread <= 1.5),
        `同排卡片 footer 应底部对齐：${at1440.rowFootSpread.join(',')}`
      );
      assert.ok(
        at1440.widths.every((width) => width >= 289),
        `统一栅格卡片宽度不得低于 290：${at1440.widths.join(',')}`
      );
      assert.ok(at1440.docScrollWidth <= at1440.innerWidth + 1, '1440px 不应横向滚动');

      await setViewport(1024, 900);
      const at1024 = await collectionLayout();
      assert.equal(at1024.firstRow, 2, '1024px 首行应 2 列');
      assert.ok(at1024.docScrollWidth <= at1024.innerWidth + 1, '1024px 不应横向滚动');

      await setViewport(390, 844);
      const at390 = await collectionLayout();
      assert.equal(at390.firstRow, 1, '390px 首行应 1 列');
      assert.ok(
        at390.maxRight <= at390.innerWidth + 1,
        `390px 合集卡超出视口：${at390.maxRight} > ${at390.innerWidth}`
      );
      assert.ok(
        at390.gridScrollWidth <= at390.gridClientWidth + 1,
        '390px 合集网格不应横向滚动'
      );
      const collectionTargets = await evalJs(`(() => {
        const buttons = [...document.querySelectorAll('.collection-card .collection-actions .btn, .collection-card .card-foot .status-btn, .collection-card .card-copy')];
        return {
          minHeight: Math.min(...buttons.map((button) => button.getBoundingClientRect().height)),
          checkHeight: document.querySelector('.collection-card [data-bs-card-check]').getBoundingClientRect().height
        };
      })()`);
      assert.ok(collectionTargets.checkHeight >= 43.5, `390px 体检按钮应 ≥44：${collectionTargets.checkHeight}`);
      assert.ok(collectionTargets.minHeight >= 39.5, `390px 操作按钮应 ≥40：${collectionTargets.minHeight}`);

      await setViewport(1440, 900);

      /* AC-5：1080 弹窗；筛选、范围切换、行内展开、无第二弹层。 */
      await evalJs(`(() => {
        const trigger = document.querySelector('[data-bs-open-check="${normals[1].id}"]');
        trigger.focus();
        trigger.click();
        return true;
      })()`);
      try {
        await waitFor(
          "Boolean(document.querySelector('.modal-overlay .bs-table')) && document.querySelectorAll('.bs-table tbody tr.bs-row').length === 3",
          { label: '合集体检弹窗加载', timeout: 20_000 }
        );
      } catch (err) {
        const debug = await evalJs(`(() => ({
          overlay: Boolean(document.querySelector('.modal-overlay')),
          table: Boolean(document.querySelector('.modal-overlay .bs-check-modal .bs-table')),
          rows: document.querySelectorAll('.bs-table tbody tr.bs-row').length,
          rowClasses: [...document.querySelectorAll('.bs-table tbody tr')].map((row) => row.className),
          text: document.querySelector('.modal-overlay')?.innerText.slice(0, 400),
          queries: window.__uiStub.modalQueries,
          summaryRequests: window.__uiStub.summaryRequests,
          exceptions: ${JSON.stringify(exceptions)}
        }))()`);
        throw new Error(`${err.message} :: ${JSON.stringify(debug)}`);
      }
      const modalBasics = await evalJs(`(() => {
        const overlay = document.querySelector('.modal-overlay');
        const modal = overlay.querySelector('.modal');
        return {
          overlays: document.querySelectorAll('.modal-overlay').length,
          width: modal.getBoundingClientRect().width,
          maxWidth: modal.style.maxWidth,
          title: overlay.querySelector('.modal-heading h2')?.textContent.trim(),
          subtitle: overlay.querySelector('.modal-heading p')?.textContent.trim(),
          viewTitle: overlay.querySelector('#bs-modal-list-title')?.textContent.trim(),
          rows: overlay.querySelectorAll('.bs-table tbody tr.bs-row').length,
          columns: [...overlay.querySelectorAll('.bs-table thead th')].map((th) => th.textContent.trim()),
          rangeActive: overlay.querySelector('.bs-range-switch .view-switch-btn.active')?.textContent.trim(),
          collectionDisabled: Boolean(overlay.querySelector('[data-bs-modal-range="collection"]')?.disabled),
          filters: [...overlay.querySelectorAll('[data-bs-status]')].map((el) => ({
            key: el.dataset.bsStatus,
            text: el.textContent.trim(),
            pressed: el.getAttribute('aria-pressed')
          })),
          pager: Boolean(overlay.querySelector('.bs-pager')),
          pagerPrevDisabled: Boolean(overlay.querySelector('[data-bs-modal-page]')?.disabled),
          settings: Boolean(overlay.querySelector('[data-bs-modal-settings]')),
          history: Boolean(overlay.querySelector('[data-bs-modal-history]'))
        };
      })()`);
      assert.equal(modalBasics.overlays, 1);
      assert.ok(modalBasics.width >= 1000, `弹窗宽度应接近 1080：${modalBasics.width}`);
      assert.equal(modalBasics.maxWidth, '1080px');
      assert.equal(modalBasics.title, `体检详情 · ${normals[1].name}`);
      assert.ok(modalBasics.subtitle.includes('通过不代表内容可用'));
      assert.equal(modalBasics.rows, 3);
      assert.equal(modalBasics.columns.length, 6, '合集范围不应有“合集”列');
      assert.deepEqual(modalBasics.columns, ['书源', 'Host', '状态', '原因', '最近体检', '操作']);
      assert.equal(modalBasics.rangeActive, '本合集');
      assert.equal(modalBasics.collectionDisabled, false);
      assert.deepEqual(
        modalBasics.filters.map((filter) => filter.key),
        ['all', 'pass', 'suspect', 'unknown', 'unchecked']
      );
      assert.equal(modalBasics.filters.find((filter) => filter.key === 'suspect').pressed, 'false');
      assert.equal(modalBasics.pager, true);

      // 状态筛选：疑似只剩 1 行；再清除。
      await evalJs("document.querySelector('[data-bs-status=\"suspect\"]').click(); true");
      await waitFor(
        "document.querySelectorAll('.modal-overlay .bs-table tbody tr.bs-row').length === 1",
        { label: '疑似筛选' }
      );
      assert.equal(
        await evalJs("document.querySelector('[data-bs-status=\"suspect\"]').getAttribute('aria-pressed')"),
        'true'
      );
      await evalJs("document.querySelector('[data-bs-modal-clear]')?.click(); true");
      await waitFor(
        "document.querySelectorAll('.modal-overlay .bs-table tbody tr.bs-row').length === 3",
        { label: '清除状态筛选' }
      );

      // 搜索：只留 B，并核实请求参数；清除后恢复。
      await evalJs(`(() => {
        const input = document.querySelector('[data-bs-modal-search]');
        input.value = 'UI 书源 B';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()`);
      await waitFor(
        "document.querySelectorAll('.modal-overlay .bs-table tbody tr.bs-row').length === 1",
        { label: '搜索过滤', timeout: 5000 }
      );
      const searched = await evalJs('window.__uiStub.modalQueries');
      assert.ok(searched.some((query) => query.q === 'UI 书源 B'), JSON.stringify(searched));
      await evalJs("document.querySelector('[data-bs-modal-clear]')?.click(); true");
      await waitFor(
        "document.querySelectorAll('.modal-overlay .bs-table tbody tr.bs-row').length === 3",
        { label: '清除搜索' }
      );

      // 行内展开：同一弹层，aria-expanded 切换，不打开抽屉。
      await evalJs("document.querySelector('.bs-row-toggle[data-bs-row-toggle=\"hash-pass\"]').click(); true");
      await waitFor(
        "Boolean(document.querySelector('.modal-overlay .bs-expand-row .bs-expand-grid'))",
        { label: '行内展开', timeout: 10_000 }
      );
      const expanded = await evalJs(`(() => ({
        overlays: document.querySelectorAll('.modal-overlay').length,
        drawers: document.querySelectorAll('.modal-overlay.drawer').length,
        expanded: document.querySelector('.bs-row-toggle[data-bs-row-toggle="hash-pass"]')?.getAttribute('aria-expanded'),
        controls: document.querySelector('.bs-row-toggle[data-bs-row-toggle="hash-pass"]')?.getAttribute('aria-controls'),
        text: document.querySelector('.bs-expand-content')?.innerText.replace(/\\s+/g, ' ')
      }))()`);
      assert.equal(expanded.overlays, 1, '行内展开不应打开第二个弹层');
      assert.equal(expanded.drawers, 0);
      assert.equal(expanded.expanded, 'true');
      assert.equal(expanded.controls, 'bs-expand-hash-pass');
      assert.ok(expanded.text.includes('站点 HTTP'), expanded.text);
      assert.ok(expanded.text.includes('最近 10 次'), expanded.text);
      await evalJs("document.querySelector('.bs-row-toggle[data-bs-row-toggle=\"hash-pass\"]').click(); true");
      await waitFor("!document.querySelector('.bs-expand-row')", { label: '收起行内详情' });
      assert.equal(
        await evalJs("document.querySelector('.bs-row-toggle[data-bs-row-toggle=\"hash-pass\"]')?.getAttribute('aria-expanded')"),
        'false'
      );

      // 范围切换到全部合集：出现“合集”列；再切回本合集。
      await evalJs("document.querySelector('[data-bs-modal-range=\"all\"]').click(); true");
      await waitFor(
        "document.querySelectorAll('.modal-overlay .bs-table thead th').length === 7",
        { label: '切换全部合集范围' }
      );
      assert.equal(
        await evalJs("document.querySelector('[data-bs-modal-range=\"all\"]').getAttribute('aria-pressed')"),
        'true'
      );
      assert.equal(
        await evalJs("document.querySelector('.modal-overlay .bs-table thead th:nth-child(3)')?.textContent.trim()"),
        '合集'
      );
      await evalJs("document.querySelector('[data-bs-modal-range=\"collection\"]').click(); true");
      await waitFor(
        "document.querySelectorAll('.modal-overlay .bs-table thead th').length === 6",
        { label: '切回本合集范围' }
      );

      // 同层历史/设置视图；标题获得焦点；不叠加第二层。
      await evalJs("document.querySelector('[data-bs-modal-history]').click(); true");
      await waitFor(
        "document.querySelector('.modal-overlay #bs-modal-view-title')?.textContent.trim() === '体检历史' && document.activeElement?.id === 'bs-modal-view-title'",
        { label: '体检历史视图聚焦', timeout: 10_000 }
      );
      let viewState = await evalJs(`(() => ({
        overlays: document.querySelectorAll('.modal-overlay').length,
        activeId: document.activeElement?.id,
        rows: document.querySelectorAll('.modal-overlay .bs-history-row').length,
        scope: document.querySelector('.modal-overlay .bs-history-scope')?.textContent.replace(/\\s+/g, ' ').trim(),
        back: Boolean(document.querySelector('[data-bs-modal-back]'))
      }))()`);
      assert.equal(viewState.overlays, 1);
      assert.equal(viewState.activeId, 'bs-modal-view-title');
      assert.equal(viewState.rows, 1, '本合集历史应过滤掉未覆盖该合集的其他批次');
      assert.ok(viewState.scope.includes('全量批次 + 含该合集的批次'), viewState.scope);
      assert.equal(viewState.back, true);

      await evalJs("document.querySelector('[data-bs-modal-back]').click(); true");
      await waitFor("Boolean(document.querySelector('.modal-overlay #bs-modal-list-title'))", {
        label: '返回体检列表'
      });

      // P1：切到“全部合集”后历史应包含全量批次与指定合集批次。
      await evalJs("document.querySelector('[data-bs-modal-range=\"all\"]').click(); true");
      await waitFor(
        "document.querySelectorAll('.modal-overlay .bs-table thead th').length === 7",
        { label: '切换到全部合集范围' }
      );
      await evalJs("document.querySelector('[data-bs-modal-history]').click(); true");
      await waitFor(
        "document.querySelector('.modal-overlay #bs-modal-view-title')?.textContent.trim() === '体检历史' && document.querySelectorAll('.modal-overlay .bs-history-row').length === 2",
        { label: '全部合集体检历史', timeout: 10_000 }
      );
      const allHistory = await evalJs(`(() => ({
        rows: document.querySelectorAll('.modal-overlay .bs-history-row').length,
        scope: document.querySelector('.modal-overlay .bs-history-scope')?.textContent.replace(/\\s+/g, ' ').trim()
      }))()`);
      assert.equal(allHistory.rows, 2);
      assert.ok(allHistory.scope.includes('范围：全部合集'), allHistory.scope);
      await evalJs("document.querySelector('[data-bs-modal-back]').click(); true");
      await waitFor("Boolean(document.querySelector('.modal-overlay #bs-modal-list-title'))", {
        label: '全部合集历史返回列表'
      });
      await evalJs("document.querySelector('[data-bs-modal-range=\"collection\"]').click(); true");
      await waitFor(
        "document.querySelectorAll('.modal-overlay .bs-table thead th').length === 6",
        { label: '恢复本合集范围' }
      );

      await evalJs("document.querySelector('[data-bs-modal-settings]').click(); true");
      await waitFor(
        "document.querySelector('.modal-overlay #bs-modal-view-title')?.textContent.trim() === '体检设置' && document.activeElement?.id === 'bs-modal-view-title'",
        { label: '体检设置视图聚焦', timeout: 10_000 }
      );
      viewState = await evalJs(`(() => ({
        overlays: document.querySelectorAll('.modal-overlay').length,
        activeId: document.activeElement?.id,
        auto: document.querySelector('#bs-check-auto')?.checked,
        interval: document.querySelector('#bs-check-interval')?.value,
        back: Boolean(document.querySelector('[data-bs-modal-back]')),
        save: Boolean(document.querySelector('[data-bs-settings-save]'))
      }))()`);
      assert.equal(viewState.overlays, 1);
      assert.equal(viewState.activeId, 'bs-modal-view-title');
      assert.equal(viewState.auto, true);
      assert.equal(viewState.interval, '24');
      assert.equal(viewState.back, true);
      assert.equal(viewState.save, true);

      // 设置改脏后关闭应二次确认；取消后仍留在设置弹层。
      await evalJs(`(() => {
        const input = document.querySelector('#bs-check-auto');
        input.checked = false;
        input.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      })()`);
      await evalJs("document.querySelector('[data-bs-modal-close]').click(); true");
      await waitFor("document.querySelectorAll('.modal-overlay').length === 2", {
        label: '未保存设置确认框'
      });
      assert.ok(
        (await evalJs("document.querySelectorAll('.modal-overlay')[1].innerText")).includes(
          '放弃未保存的体检设置'
        )
      );
      await evalJs("document.querySelectorAll('.modal-overlay')[1].querySelector('[data-cancel]').click(); true");
      await waitFor("document.querySelectorAll('.modal-overlay').length === 1", {
        label: '取消放弃修改'
      });
      await evalJs("document.querySelector('[data-bs-modal-back]').click(); true");
      await waitFor("document.querySelectorAll('.modal-overlay').length === 2", {
        label: '返回列表前确认放弃修改'
      });
      await evalJs(
        "document.querySelectorAll('.modal-overlay')[1].querySelector('[data-confirm]').click(); true"
      );
      await waitFor("Boolean(document.querySelector('.modal-overlay #bs-modal-list-title'))", {
        label: '设置返回列表'
      });
      await closeModal();
      await sleep(300);
      assert.equal(
        await evalJs("document.activeElement?.getAttribute('data-bs-open-check')"),
        String(normals[1].id),
        '关闭后焦点应回到触发卡片的“体检详情”'
      );

      /* 返工 T-02（缺陷 2）：首次读取失败且无旧数据时只显示错误 + 重试。 */
      await evalJs('window.__uiStub.modalListFailures = 1; true');
      await evalJs(`(() => {
        const trigger = document.querySelector('[data-bs-open-check="${normals[1].id}"]');
        trigger.focus();
        trigger.click();
        return true;
      })()`);
      await waitFor("Boolean(document.querySelector('.modal-overlay [data-bs-modal-retry]'))", {
        label: '首次读取失败错误态',
        timeout: 5000,
      });
      const firstFailureState = await evalJs(`(() => {
        const overlay = document.querySelector('.modal-overlay');
        return {
          errorText: overlay.querySelector('.grid-note.error')?.innerText.replace(/\\s+/g, ' ') || '',
          empty: Boolean(overlay.querySelector('.empty')),
          editEntry: Boolean(overlay.querySelector('[data-bs-modal-edit]')),
          emptyText: overlay.innerText.includes('这个合集还没有书源'),
          table: Boolean(overlay.querySelector('.bs-table')),
          overview: Boolean(overlay.querySelector('.bs-modal-overview')),
          retry: Boolean(overlay.querySelector('[data-bs-modal-retry]'))
        };
      })()`);
      assert.ok(firstFailureState.errorText.includes('书源体检结果读取失败'), firstFailureState.errorText);
      assert.equal(firstFailureState.retry, true, '首次失败应提供重试');
      assert.equal(firstFailureState.empty, false, '首次失败不应渲染空态');
      assert.equal(firstFailureState.emptyText, false, '首次失败不应显示“这个合集还没有书源”');
      assert.equal(firstFailureState.editEntry, false, '首次失败不应提供“去编辑合集”');
      assert.equal(firstFailureState.table, false, '首次失败不应渲染空表格');
      assert.equal(firstFailureState.overview, false, '首次失败不应显示 0/0/0/0 概览');

      // 重试成功后恢复列表；三种状态互斥。
      await evalJs("document.querySelector('[data-bs-modal-retry]').click(); true");
      await waitFor(
        "document.querySelectorAll('.modal-overlay .bs-table tbody tr.bs-row').length === 3",
        { label: '首次失败重试恢复', timeout: 5000 }
      );
      assert.equal(
        await evalJs("Boolean(document.querySelector('.modal-overlay .grid-note.error'))"),
        false,
        '重试成功后错误条应消失'
      );

      /* 返工 T-02（缺陷 2）：有旧数据时刷新失败保留旧数据 + 顶部提示。 */
      await evalJs('window.__uiStub.modalListFailures = 1; true');
      await evalJs("document.querySelector('[data-bs-status=\"pass\"]').click(); true");
      await waitFor(
        "Boolean(document.querySelector('.modal-overlay .grid-note.error')) && document.querySelectorAll('.modal-overlay .bs-table tbody tr.bs-row').length === 3",
        { label: '刷新失败保留旧数据', timeout: 5000 }
      );
      const refreshFailureState = await evalJs(`(() => {
        const overlay = document.querySelector('.modal-overlay');
        return {
          errorText: overlay.querySelector('.grid-note.error')?.innerText.replace(/\\s+/g, ' ') || '',
          rows: overlay.querySelectorAll('.bs-table tbody tr.bs-row').length,
          empty: Boolean(overlay.querySelector('.empty'))
        };
      })()`);
      assert.ok(
        refreshFailureState.errorText.includes('刷新失败，以下为上次结果'),
        refreshFailureState.errorText
      );
      assert.equal(refreshFailureState.rows, 3, '刷新失败应保留旧数据');
      assert.equal(refreshFailureState.empty, false, '刷新失败不应显示空态');

      await evalJs("document.querySelector('[data-bs-modal-retry]').click(); true");
      await waitFor(
        "document.querySelectorAll('.modal-overlay .bs-table tbody tr.bs-row').length === 1 && !document.querySelector('.modal-overlay .grid-note.error')",
        { label: '刷新失败重试恢复', timeout: 5000 }
      );
      await evalJs("document.querySelector('[data-bs-modal-clear]').click(); true");
      await waitFor(
        "document.querySelectorAll('.modal-overlay .bs-table tbody tr.bs-row').length === 3",
        { label: '清除筛选恢复', timeout: 5000 }
      );
      await closeModal();
      await sleep(300);
      assert.equal(
        await evalJs("document.activeElement?.getAttribute('data-bs-open-check')"),
        String(normals[1].id),
        '错误态关闭后焦点仍应回到触发按钮'
      );

      /* 返工 T-02（缺陷 2）：成功但为空仍显示空态与编辑入口。 */
      await evalJs(`(() => {
        const trigger = document.querySelector('[data-bs-open-check="${emptyCollection.id}"]');
        trigger.focus();
        trigger.click();
        return true;
      })()`);
      await waitFor("Boolean(document.querySelector('.modal-overlay .empty'))", {
        label: '空合集体检弹窗',
        timeout: 5000,
      });
      const emptyState = await evalJs(`(() => {
        const overlay = document.querySelector('.modal-overlay');
        return {
          text: overlay.innerText,
          empty: Boolean(overlay.querySelector('.empty')),
          editEntry: Boolean(overlay.querySelector('[data-bs-modal-edit]')),
          retry: Boolean(overlay.querySelector('[data-bs-modal-retry]')),
          error: Boolean(overlay.querySelector('.grid-note.error'))
        };
      })()`);
      assert.ok(emptyState.text.includes('这个合集还没有书源'), emptyState.text.slice(0, 200));
      assert.equal(emptyState.empty, true, '成功但为空应显示空态');
      assert.equal(emptyState.editEntry, true, '成功但为空应保留“去编辑合集”');
      assert.equal(emptyState.retry, false, '空态不应出现重试按钮');
      assert.equal(emptyState.error, false, '空态不应出现错误提示');
      await closeModal();
      await sleep(300);
      assert.equal(
        await evalJs("document.activeElement?.getAttribute('data-bs-open-check')"),
        String(emptyCollection.id),
        '空合集弹窗关闭后焦点应回到触发按钮'
      );

      /* 返工 T-01（缺陷 1）：体检进行中重绘替换触发按钮后，Esc 关闭仍回到同 ID 新按钮。 */
      await evalJs(`(() => {
        const trigger = document.querySelector('[data-bs-open-check="${normals[1].id}"]');
        trigger.focus();
        trigger.click();
        return true;
      })()`);
      await waitFor(
        "document.querySelectorAll('.modal-overlay .bs-table tbody tr.bs-row').length === 3",
        { label: '重开弹窗准备发起体检', timeout: 20_000 }
      );
      await evalJs(`(() => {
        window.__oldCheckTrigger = document.querySelector('[data-bs-open-check="${normals[1].id}"]');
        document.querySelector('[data-bs-modal-run]').click();
        return true;
      })()`);
      await waitFor(
        `(() => {
          const old = window.__oldCheckTrigger;
          const current = document.querySelector('[data-bs-open-check="${normals[1].id}"]');
          return Boolean(current) && old !== current && !old.isConnected &&
            Boolean(document.querySelector('.collection-card.is-checking'));
        })()`,
        { label: '体检发起后卡片重绘替换触发按钮', timeout: 5000 }
      );
      const runStubState = await evalJs(`(() => ({
        calls: window.__uiStub.startRunCalls,
        scope: window.__uiStub.lastRunScope,
        triggerCount: document.querySelectorAll('[data-bs-open-check="${normals[1].id}"]').length,
        modalOpen: Boolean(document.querySelector('.modal-overlay'))
      }))()`);
      assert.equal(runStubState.calls, 1, '弹窗内体检应调用一次发起接口');
      assert.deepEqual(runStubState.scope, { mode: 'selected', resourceIds: [normals[1].id] });
      assert.equal(runStubState.triggerCount, 1, '重绘后同 ID 触发按钮应只有一个');
      assert.equal(runStubState.modalOpen, true, '发起体检不应关闭弹窗');

      // 体检进行中会每 1.5s 轮询并 patchCard；先等至少一次轮询完成，
      // 确保后面关闭时后台轮询确实在跑，否则测不到“轮询重建抢焦点”。
      await waitFor('window.__uiStub.runPolls >= 1', {
        label: '体检进行中至少完成一次轮询',
        timeout: 6000,
      });

      // 真实键盘 Esc 关闭；等弹窗移除和焦点恢复后，焦点应落在同一合集的新按钮。
      await cdp.send('Input.dispatchKeyEvent', {
        type: 'keyDown',
        key: 'Escape',
        code: 'Escape',
        windowsVirtualKeyCode: 27,
        nativeVirtualKeyCode: 27,
      });
      await cdp.send('Input.dispatchKeyEvent', {
        type: 'keyUp',
        key: 'Escape',
        code: 'Escape',
        windowsVirtualKeyCode: 27,
        nativeVirtualKeyCode: 27,
      });
      await waitFor("!document.querySelector('.modal-overlay')", {
        label: 'Esc 关闭体检弹窗',
        timeout: 5000,
      });
      const closedAt = Date.now();
      await sleep(350);
      const escFocus = await evalJs(`(() => ({
        id: document.activeElement?.getAttribute('data-bs-open-check'),
        tag: document.activeElement?.tagName,
        connected: Boolean(document.querySelector('[data-bs-open-check="${normals[1].id}"]'))
      }))()`);
      assert.equal(
        escFocus.id,
        String(normals[1].id),
        'Esc 关闭后焦点应回到同 ID 的“体检详情”按钮'
      );
      assert.notEqual(escFocus.tag, 'BODY', 'Esc 关闭后焦点不应落到 BODY');
      assert.equal(escFocus.connected, true);

      // 关闭后必须跨过一次后台轮询：等轮询计数增加，且在关闭满 2s 后
      // 焦点仍停在同一 ID 的「体检详情」按钮上（不能被 patch 重建抢走）。
      const closePollCount = await evalJs('window.__uiStub.runPolls');
      await waitFor(`window.__uiStub.runPolls > ${closePollCount}`, {
        label: '关闭弹窗后至少发生一次体检轮询',
        timeout: 6000,
      });
      const waitUntilClosed2s = 2000 - (Date.now() - closedAt);
      if (waitUntilClosed2s > 0) await sleep(waitUntilClosed2s);
      const stableFocus = await evalJs(`(() => {
        const active = document.activeElement;
        const card = active?.closest?.('[data-collection-check-id]');
        return {
          id: active?.getAttribute('data-bs-open-check'),
          tag: active?.tagName,
          connected: Boolean(active?.isConnected),
          sameIdCount: document.querySelectorAll('[data-bs-open-check="${normals[1].id}"]').length,
          cardId: card?.getAttribute('data-collection-check-id'),
          polls: window.__uiStub.runPolls,
          overlays: document.querySelectorAll('.modal-overlay').length
        };
      })()`);
      assert.ok(
        stableFocus.polls > closePollCount,
        '关闭后应至少跨过一次体检轮询重绘'
      );
      assert.equal(
        stableFocus.id,
        String(normals[1].id),
        '关闭弹窗满 2s 且跨过一次轮询后，焦点仍应停在同 ID 的“体检详情”按钮'
      );
      assert.notEqual(stableFocus.tag, 'BODY', '轮询重绘后焦点不应落到 BODY');
      assert.equal(stableFocus.connected, true, '获得焦点的应是仍在文档中的按钮');
      assert.equal(stableFocus.sameIdCount, 1, '轮询后同 ID 触发按钮应只有一个');
      assert.equal(stableFocus.cardId, String(normals[1].id), '焦点应仍在同一合集卡片内');
      assert.equal(stableFocus.overlays, 0, '轮询不应重新打开弹窗');

      // 从顶部“体检详情”进入全部合集：合集范围按钮禁用，表格含合集列。
      await evalJs("document.querySelector('[data-bs-open-all]').click(); true");
      await waitFor(
        "document.querySelector('.modal-overlay #bs-modal-list-title') && document.querySelectorAll('.modal-overlay .bs-table tbody tr.bs-row').length === 3",
        { label: '全部合集体检弹窗', timeout: 20_000 }
      );
      const allModal = await evalJs(`(() => ({
        title: document.querySelector('.modal-overlay .modal-heading h2')?.textContent.trim(),
        columns: document.querySelectorAll('.modal-overlay .bs-table thead th').length,
        collectionDisabled: document.querySelector('[data-bs-modal-range="collection"]')?.disabled,
        rangeActive: document.querySelector('.bs-range-switch .view-switch-btn.active')?.textContent.trim()
      }))()`);
      assert.equal(allModal.title, '体检详情 · 全部合集');
      assert.equal(allModal.columns, 7);
      assert.equal(allModal.collectionDisabled, true);
      assert.equal(allModal.rangeActive, '全部合集');
      await closeModal();

      /* 旧地址不再兼容：按未知路由兜底到全部资源，无提示、无聚焦、无高亮。 */
      await navigate(
        `${base}/deck/?t=${Date.now()}-legacy#/booksources/checks`,
        "location.hash === '#/' && Boolean(document.querySelector('#filter-tabs'))"
      );
      await sleep(600);
      const legacy = await evalJs(`(() => ({
        hash: location.hash,
        activeTab: document.querySelector('#filter-tabs .tab.active')?.dataset.tab || '',
        toasts: document.querySelectorAll('.toast-text').length,
        overlays: document.querySelectorAll('.modal-overlay').length,
        summary: Boolean(document.querySelector('#bs-summary')),
        openAll: Boolean(document.querySelector('[data-bs-open-all]')),
        activeAll: document.activeElement?.hasAttribute('data-bs-open-all') || false,
        attention: document.querySelector('#bs-summary')?.classList.contains('is-attention') || false
      }))()`);
      assert.equal(legacy.hash, '#/', '旧 hash 最终规范化为 #/');
      assert.equal(legacy.activeTab, 'all', '旧 hash 落到“全部”筛选');
      assert.equal(legacy.toasts, 0, '旧 hash 不应出现迁移提示');
      assert.equal(legacy.overlays, 0, '旧 hash 不应自动打开弹窗');
      assert.equal(legacy.summary, false, '旧 hash 不应进入书源体检汇总');
      assert.equal(legacy.openAll, false, '旧 hash 不应显示“体检详情”入口');
      assert.equal(legacy.activeAll, false, '旧 hash 不应聚焦“体检详情”');
      assert.equal(legacy.attention, false, '旧 hash 不应高亮汇总条');

      // 规范地址 #/booksources 行为不变，且不再出现迁移提示。
      await navigate(
        `${base}/deck/?t=${Date.now()}-normal#/booksources`,
        "document.querySelectorAll('.collection-grid .collection-card').length === 9"
      );
      await waitFor("location.hash === '#/booksources'");
      await sleep(400);
      const canonical = await evalJs(`(() => ({
        hash: location.hash,
        toasts: document.querySelectorAll('.toast-text').length,
        summary: Boolean(document.querySelector('#bs-summary'))
      }))()`);
      assert.equal(canonical.hash, '#/booksources', '规范地址不被改写');
      assert.equal(canonical.toasts, 0, '规范地址不应出现迁移提示');
      assert.equal(canonical.summary, true, '规范地址正常展示书源体检汇总');

      /* AC-1：通知设置里的“书源体检设置”直达同层设置视图。 */
      await navigate(
        `${base}/deck/?t=${Date.now()}-settings#/settings`,
        "Boolean(document.querySelector('[data-open-book-checks]'))"
      );
      await evalJs("document.querySelector('[data-open-book-checks]').click(); true");
      await waitFor(
        "Boolean(document.querySelector('.modal-overlay #bs-check-settings-form')) && document.activeElement?.id === 'bs-modal-view-title'",
        { label: '通知设置直达书源体检设置', timeout: 20_000 }
      );
      const directSettings = await evalJs(`(() => ({
        hash: location.hash,
        overlays: document.querySelectorAll('.modal-overlay').length,
        title: document.querySelector('.modal-overlay .modal-heading h2')?.textContent.trim(),
        viewTitle: document.querySelector('.modal-overlay #bs-modal-view-title')?.textContent.trim(),
        focus: document.activeElement?.id
      }))()`);
      assert.equal(directSettings.hash, '#/booksources');
      assert.equal(directSettings.overlays, 1);
      assert.equal(directSettings.title, '体检详情 · 全部合集');
      assert.equal(directSettings.viewTitle, '体检设置');
      assert.equal(directSettings.focus, 'bs-modal-view-title');
      await closeModal();
      await sleep(350);
      assert.equal(
        await evalJs("document.activeElement?.hasAttribute('data-bs-open-settings')"),
        true,
        '通知设置进入的弹窗关闭后应回到页面“体检设置”按钮'
      );

      /* AC-6：代理订阅 1440 三列、首屏 6 卡、正常/失败卡高度。 */
      // 首屏目标针对“无全局失败告警”的正常态：先只放 6 张正常卡 + 本地卡。
      await navigate(
        `${base}/deck/?t=${Date.now()}-subs#/subscriptions`,
        "document.querySelectorAll('.sub-grid .sub-card.sub-card-compact').length === 7"
      );
      await waitFor("!document.querySelector('.sub-card-skeleton')", {
        label: '订阅页加载完成',
        timeout: 20_000
      });
      const subLayout = () =>
        evalJs(`(() => {
          const grid = document.querySelector('.grid.sub-grid');
          const cards = [...grid.querySelectorAll('.sub-card.sub-card-compact')];
          const rects = cards.map((card) => card.getBoundingClientRect());
          const foots = cards.map((card) => card.querySelector('.sub-card-foot')?.getBoundingClientRect());
          const rowKey = (rect) => Math.round(rect.top);
          const rows = new Map();
          rects.forEach((rect) => {
            const key = rowKey(rect);
            if (!rows.has(key)) rows.set(key, []);
            rows.get(key).push(rect);
          });
          const firstRow = [...rows.values()][0] || [];
          const normalNames = ${JSON.stringify(normalItems.map((item) => `ui-sub-0${item.name.slice(-1)}`))};
          const normalCards = cards.filter((card) => normalNames.includes(card.dataset.subCardName));
          const failed = cards.find((card) => card.dataset.subCardName === ${JSON.stringify(failedMeta.name)});
          const foot = failed?.querySelector('.sub-card-foot')?.getBoundingClientRect();
          return {
            cardCount: cards.length,
            firstRow: firstRow.length,
            normalHeights: normalCards.map((card) => card.getBoundingClientRect().height),
            failedHeight: failed?.getBoundingClientRect().height,
            failedBottom: failed?.getBoundingClientRect().bottom,
            failedFootBottom: foot?.bottom,
            rowFootSpread: [...rows.entries()].map(([top, row]) => {
              const bottoms = foots
                .filter((_, index) => rowKey(rects[index]) === top)
                .map((rect) => rect.bottom);
              return bottoms.length ? Math.max(...bottoms) - Math.min(...bottoms) : 0;
            }),
            innerHeight: window.innerHeight,
            innerWidth: window.innerWidth,
            docScrollWidth: document.documentElement.scrollWidth,
            gridScrollWidth: grid.scrollWidth,
            gridClientWidth: grid.clientWidth,
            cardList: Boolean(document.querySelector('.sub-card-list')),
            viewSwitch: Boolean(document.querySelector('.sub-view, .sub-view-switch')),
            geometry: (() => {
              const rect = (selector) => {
                const el = document.querySelector(selector);
                if (!el) return null;
                const r = el.getBoundingClientRect();
                return { top: Math.round(r.top), bottom: Math.round(r.bottom), height: Math.round(r.height) };
              };
              return {
                head: rect('.page-head'),
                toolbar: rect('.list-toolbar'),
                overview: rect('.sub-overview'),
                overviewHead: rect('.sub-overview .panel-head'),
                overviewBody: rect('.sub-overview-body'),
                overviewActions: rect('.sub-overview-actions'),
                overviewChips: rect('.sub-summary-chips'),
                overviewMeta: rect('.sub-overview .sub-meta'),
                overviewDisclaimer: rect('.sub-overview .sub-disclaimer'),
                grid: rect('.sub-grid'),
                firstCard: rect('.sub-card'),
                viewport: { width: innerWidth, height: innerHeight }
              };
            })()
          };
        })()`);

      const subsBase1440 = await subLayout();
      assert.equal(subsBase1440.firstRow, 3, '1440px 订阅首行应 3 列');
      assert.equal(subsBase1440.cardCount, 7, '正常态应有 6 张正常卡 + 1 张本地卡');
      assert.ok(
        subsBase1440.normalHeights.every((height) => height > 0),
        `正常卡高度应自适应内容：${subsBase1440.normalHeights}`
      );
      assert.ok(
        subsBase1440.rowFootSpread.every((spread) => spread <= 1.5),
        `同排订阅卡 footer 应底部对齐：${subsBase1440.rowFootSpread.join(',')}`
      );
      assert.ok(
        subsBase1440.docScrollWidth <= subsBase1440.innerWidth + 1,
        '1440px 订阅页不应横向滚动'
      );
      assert.equal(subsBase1440.cardList, false, '不应再使用单列 sub-card-list');
      assert.equal(subsBase1440.viewSwitch, false, '不应再使用订阅列表/体检视图切换');

      // 切换到含失败卡的数据，再验证失败卡 footer 完整可见。
      await navigate(
        `${base}/deck/?t=${Date.now()}-subs-failed&fixture=failed#/subscriptions`,
        "document.querySelectorAll('.sub-grid .sub-card.sub-card-compact').length === 8"
      );
      await waitFor("!document.querySelector('.sub-card-skeleton')", {
        label: '失败态订阅页加载完成',
        timeout: 20_000
      });
      const subs1440 = await subLayout();
      assert.equal(subs1440.firstRow, 3, '失败态 1440px 订阅首行仍应 3 列');
      assert.ok(
        subs1440.rowFootSpread.every((spread) => spread <= 1.5),
        `失败态同排订阅卡 footer 应底部对齐：${subs1440.rowFootSpread.join(',')}`
      );
      assert.ok(
        subs1440.failedFootBottom <= subs1440.failedBottom + 1,
        '失败卡操作区应完整可见'
      );

      const subCard = await evalJs(`(() => {
        const card = document.querySelector('[data-sub-card-name="ui-sub-01"]');
        const failed = document.querySelector('[data-sub-card-name="${failedMeta.name}"]');
        const failedFoot = failed.querySelector('.sub-card-foot');
        return {
          text: card.innerText,
          role: card.getAttribute('role'),
          tabindex: card.getAttribute('tabindex'),
          aria: card.getAttribute('aria-label'),
          normalFootVisible: card.querySelector('.sub-card-foot').getBoundingClientRect().bottom <= card.getBoundingClientRect().bottom + 1,
          publish: card.querySelector('.publish-badge')?.textContent.trim() || '',
          enabledPressed: card.querySelector('[data-toggle-subscription]')?.getAttribute('aria-pressed'),
          edit: Boolean(card.querySelector('.card-edit')),
          failedText: failed.innerText,
          detail: Boolean(failed.querySelector('[data-check-detail]')),
          run: Boolean(failed.querySelector('[data-check-run]')),
          link: Boolean(failed.querySelector('[data-sub-link]')),
          toggle: Boolean(failed.querySelector('[data-toggle-subscription]')),
          failedFoot: failedFoot.getBoundingClientRect().height
        };
      })()`);
      assert.ok(subCard.text.includes('UI 订阅 01'));
      assert.ok(subCard.text.includes('sub01.example.com'));
      assert.ok(subCard.text.includes('远程'));
      assert.ok(subCard.text.includes('已启用'));
      assert.ok(subCard.text.includes('正常'));
      assert.ok(subCard.text.includes('流量'));
      assert.ok(subCard.text.includes('到期'));
      assert.ok(subCard.text.includes('响应'));
      assert.ok(subCard.text.includes('体检'));
      assert.ok(subCard.text.includes('详情'));
      assert.equal(subCard.role, 'link');
      assert.equal(subCard.tabindex, '0');
      assert.equal(subCard.aria, '编辑代理订阅：UI 订阅 01');
      assert.equal(subCard.normalFootVisible, true);
      assert.ok(['已发布', '未发布'].includes(subCard.publish), `发布徽标异常：${subCard.publish}`);
      assert.equal(subCard.enabledPressed, 'true');
      assert.equal(subCard.edit, true, '类型页卡片应保留编辑入口');
      assert.ok(subCard.failedText.includes('连接被拒绝'), subCard.failedText);
      assert.ok(subCard.failedText.includes('端口未放行'), subCard.failedText);
      assert.ok(subCard.failedText.includes('（旧）'), subCard.failedText);
      assert.ok(subCard.failedText.includes('85.0%'), subCard.failedText);
      assert.ok(subCard.failedText.includes('剩 5 天'), subCard.failedText);
      assert.ok(subCard.failedText.includes('流量 85% ≥ 阈值 80%'), subCard.failedText);
      assert.equal(subCard.detail, true);
      assert.equal(subCard.run, true);
      assert.equal(subCard.link, true);
      assert.equal(subCard.toggle, true);
      assert.ok(subCard.failedFoot >= 38, `失败卡底部操作区高度异常：${subCard.failedFoot}`);

      // 失败卡详情抽屉：完整信息、操作与删除二次确认。
      await evalJs(`(() => {
        const trigger = document.querySelector('[data-check-detail="${failedMeta.name}"]');
        trigger.focus();
        trigger.click();
        return true;
      })()`);
      await waitFor("Boolean(document.querySelector('.modal-overlay.drawer .check-detail'))", {
        label: '订阅详情抽屉',
        timeout: 10_000
      });
      const drawer = await evalJs(`(() => {
        const overlay = document.querySelector('.modal-overlay.drawer');
        return {
          overlays: document.querySelectorAll('.modal-overlay').length,
          drawers: document.querySelectorAll('.modal-overlay.drawer').length,
          title: overlay.querySelector('.modal-heading h2')?.textContent.trim(),
          subtitle: overlay.querySelector('.modal-heading p')?.textContent.trim(),
          text: overlay.querySelector('.check-detail').innerText.replace(/\\s+/g, ' '),
          delete: Boolean(overlay.querySelector('[data-detail-delete]')),
          edit: Boolean(overlay.querySelector('[data-detail-edit]')),
          link: Boolean(overlay.querySelector('[data-detail-link]')),
          run: Boolean(overlay.querySelector('[data-detail-run]')),
          runDisabled: Boolean(overlay.querySelector('[data-detail-run]')?.disabled)
        };
      })()`);
      assert.equal(drawer.overlays, 1);
      assert.equal(drawer.drawers, 1);
      assert.equal(drawer.title, '订阅体检详情');
      assert.equal(drawer.subtitle, 'UI 订阅 07 失败');
      assert.ok(drawer.text.includes('连接被拒绝'));
      assert.ok(drawer.text.includes('端口未放行'));
      assert.ok(drawer.text.includes('错误码'));
      assert.ok(drawer.text.includes('ECONNREFUSED'));
      assert.ok(drawer.text.includes('最近 10 次体检'));
      assert.equal(drawer.delete, true);
      assert.equal(drawer.edit, true);
      assert.equal(drawer.link, true);
      assert.equal(drawer.run, true);
      assert.equal(drawer.runDisabled, false);

      await evalJs("document.querySelector('.modal-overlay.drawer [data-detail-delete]').click(); true");
      await waitFor("document.querySelectorAll('.modal-overlay').length === 2", {
        label: '删除确认弹窗'
      });
      const confirmText = await evalJs(
        "document.querySelectorAll('.modal-overlay')[1].innerText.replace(/\\s+/g, ' ')"
      );
      assert.ok(confirmText.includes('删除代理订阅「UI 订阅 07 失败」？'), confirmText);
      assert.ok(confirmText.includes('公开链接将失效'), confirmText);
      await evalJs(
        "document.querySelectorAll('.modal-overlay')[1].querySelector('[data-cancel]').click(); true"
      );
      await waitFor("document.querySelectorAll('.modal-overlay').length === 1", {
        label: '取消删除'
      });
      await evalJs("document.querySelector('.modal-overlay.drawer [data-modal-close]').click(); true");
      await waitFor("!document.querySelector('.modal-overlay.drawer')", {
        label: '关闭订阅详情'
      });
      await sleep(300);
      assert.equal(
        await evalJs("document.activeElement?.getAttribute('data-check-detail')"),
        failedMeta.name,
        '关闭抽屉后焦点应回到详情按钮'
      );

      // 本地订阅详情不应发起体检详情请求。
      await evalJs(`(() => {
        const trigger = document.querySelector('[data-check-detail="${localMeta.name}"]');
        trigger.focus();
        trigger.click();
        return true;
      })()`);
      await waitFor("Boolean(document.querySelector('.modal-overlay.drawer .check-detail'))", {
        label: '本地订阅详情'
      });
      const localDrawer = await evalJs(`(() => ({
        text: document.querySelector('.modal-overlay.drawer .check-detail').innerText.replace(/\\s+/g, ' '),
        run: Boolean(document.querySelector('.modal-overlay.drawer [data-detail-run]')),
        requests: window.__uiStub.localDetailRequests
      }))()`);
      assert.ok(localDrawer.text.includes('本地内容不发起体检'), localDrawer.text);
      assert.equal(localDrawer.run, false);
      assert.equal(localDrawer.requests, 0, '本地订阅不应请求体检详情 API');
      await evalJs("document.querySelector('.modal-overlay.drawer [data-modal-close]').click(); true");
      await waitFor("!document.querySelector('.modal-overlay.drawer')", {
        label: '关闭本地详情'
      });

      // 卡片键盘 Enter 进入编辑（可编辑卡片 role=link）。
      await evalJs(`(() => {
        const card = document.querySelector('[data-sub-card-name="ui-sub-01"]');
        card.focus();
        card.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        return true;
      })()`);
      await waitFor(
        "document.querySelector('.modal-overlay .modal-heading h2')?.textContent.trim() === '编辑代理订阅'",
        { label: '键盘进入订阅编辑', timeout: 10_000 }
      );
      const keyboardEdit = await evalJs(`(() => ({
        overlays: document.querySelectorAll('.modal-overlay').length,
        subtitle: document.querySelector('.modal-overlay .modal-heading p')?.textContent.trim(),
        name: document.querySelector('#sub-name')?.value
      }))()`);
      assert.equal(keyboardEdit.overlays, 1);
      assert.equal(keyboardEdit.subtitle, 'ui-sub-01');
      assert.equal(keyboardEdit.name, 'ui-sub-01');
      await closeModal();

      // 390px：单列、无横向滚动、触控目标 ≥44/40、浅色主题可读。
      await navigate(
        `${base}/deck/?t=${Date.now()}-subs-mobile&fixture=failed#/subscriptions`,
        "document.querySelectorAll('.sub-grid .sub-card.sub-card-compact').length === 8"
      );
      await setViewport(390, 844);
      const subs390 = await subLayout();
      assert.equal(subs390.firstRow, 1, '390px 订阅首行应 1 列');
      assert.ok(
        subs390.gridScrollWidth <= subs390.gridClientWidth + 1,
        '390px 订阅网格不应横向滚动'
      );
      assert.ok(
        subs390.docScrollWidth <= subs390.innerWidth + 1,
        `390px 页面不应横向滚动：${subs390.docScrollWidth} > ${subs390.innerWidth}`
      );
      const mobileTargets = await evalJs(`(() => {
        const buttons = [...document.querySelectorAll('.sub-card .sub-foot-actions .btn, .sub-card .sub-card-foot .status-btn, .sub-card .sub-head-actions .icon-btn, .sub-card .card-edit')];
        const card = document.querySelector('.sub-card.sub-card-compact');
        const foot = card.querySelector('.sub-card-foot');
        const left = foot.querySelector('.card-foot-left')?.getBoundingClientRect();
        const right = foot.querySelector('.card-foot-right')?.getBoundingClientRect();
        const edit = card.querySelector('.card-edit')?.getBoundingClientRect();
        return {
          minHeight: Math.min(...buttons.map((button) => button.getBoundingClientRect().height)),
          runHeight: document.querySelector('.sub-card [data-check-run]').getBoundingClientRect().height,
          cardsFit: [...document.querySelectorAll('.sub-card')].every((card) => card.getBoundingClientRect().right <= window.innerWidth + 1),
          footerStacked: Boolean(left && right && left.bottom <= right.top + 1),
          editVisible: Boolean(edit && edit.bottom <= card.getBoundingClientRect().bottom + 1 && edit.width > 0)
        };
      })()`);
      assert.ok(mobileTargets.runHeight >= 43.5, `390px 体检按钮应 ≥44：${mobileTargets.runHeight}`);
      assert.ok(mobileTargets.minHeight >= 39.5, `390px 其他按钮应 ≥40：${mobileTargets.minHeight}`);
      assert.equal(mobileTargets.cardsFit, true);
      assert.equal(mobileTargets.footerStacked, true, '390px footer 应纵向分行');
      assert.equal(mobileTargets.editVisible, true, '390px 编辑入口应完整可见');

      await evalJs("document.documentElement.dataset.theme = 'dark'; true");
      await sleep(150);
      const themeBefore = await evalJs(
        "getComputedStyle(document.body).backgroundColor + '|' + getComputedStyle(document.querySelector('.sub-card .card-title')).color"
      );
      await evalJs("document.documentElement.dataset.theme = 'light'; true");
      await sleep(150);
      const themeAfter = await evalJs(
        "getComputedStyle(document.body).backgroundColor + '|' + getComputedStyle(document.querySelector('.sub-card .card-title')).color"
      );
      assert.notEqual(themeAfter, themeBefore, '浅色主题应改变背景/文字颜色');
      assert.equal(
        await evalJs("document.querySelectorAll('.sub-grid .sub-card.sub-card-compact').length"),
        8,
        '浅色主题下卡片仍应完整渲染'
      );
      assert.equal(
        await evalJs("document.querySelector('.sub-card .card-title')?.textContent.trim()"),
        'UI 订阅 01'
      );
      await evalJs("document.documentElement.dataset.theme = 'dark'; true");

      // 恢复 1440 检查 1024 断点为 2 列。
      await setViewport(1024, 900);
      const subs1024 = await subLayout();
      assert.equal(subs1024.firstRow, 2, '1024px 订阅首行应 2 列');
      await cdp.send('Emulation.clearDeviceMetricsOverride');
      await sleep(100);

      assert.deepEqual(exceptions, [], `未捕获异常：${exceptions.join(' | ')}`);
      t.diagnostic(
        '真实 Chrome 通过：合并入口/旧 hash、合集 3/2/1 与卡片状态矩阵、摘要单卡重试、1080 弹窗筛选/行内展开/历史/设置、订阅 3/2/1 与高度/抽屉/390px/主题/键盘'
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
