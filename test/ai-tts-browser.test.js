import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

/*
 * 多 provider TTS 真实 Chrome 回归（01-requirements §4/§5、02-ui §3/§4/§8/§10）：
 * 1. 新建 TTS：五 provider 下拉、动态字段、默认值、高级折叠、Key 提示；
 * 2. provider 来回切换保留手填值、自动地址/默认值按 provider 替换；
 * 3. 保存后端点固定 audio-speech，typeConfig 带 provider 与各自默认值；
 * 4. 编辑器回显、旧 OpenAI 字段显隐、Key 小眼睛隐藏、再次保存不丢 provider；
 * 5. 390/721/1024/1440 无横向滚动、高级网格 1/2 列、深浅主题可读。
 */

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
      candidates.push(path.join(playwrightRoot, dir, 'chrome-linux64', 'chrome'));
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
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test(
  'T7 真实 Chrome：五 provider TTS 新建/回显/切换保留/响应式/Key 掩码',
  { skip: chromePath ? false : '未找到 Chrome；设置 CHROME_BIN 后重跑', timeout: 300_000 },
  async (t) => {
    const uiDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-tts-ui-'));
    const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-tts-profile-'));
    const exceptions = [];
    let server = null;
    let chrome = null;
    let cdp = null;
    let base = '';

    try {
      /*
       * 先种一个迁移失败资源：缺 provider、旧 voices/formats/strictVoices、无 Key。
       * 服务启动迁移会保留原值并标记 ttsResave，浏览器里验证打开不报错、补全后
       * 能通过编辑器保存并清除重存标记。
       */
      process.env.DATA_DIR = uiDataDir;
      const { db: seedDb, insertResource: seedInsertResource } = await import('../src/db.js');
      let failedResourceId = null;
      try {
        const seeded = seedInsertResource({
          slug: 'legacy-failed-tts',
          name: '迁移失败TTS模型',
          kind: 'ai_model',
          behavior: 'classical',
          format: 'text',
          interval: 86400,
          description: '',
          content: '',
          accessToken: '',
          enabled: true,
          aiKeyCipher: '',
          ai: {
            protocol: 'openai',
            modelType: 'tts',
            endpoints: [{ type: 'audio-speech', path: '/v1/audio/speech', method: 'POST' }],
            baseUrl: 'https://tts-resave.example.com',
            model: 'legacy-tts-model',
            auth: 'auto',
            allowPrivate: false,
            capabilities: ['text'],
            typeConfig: {
              voices: ['legacy-voice'],
              formats: ['mp3'],
              strictVoices: true,
            },
            limits: {},
          },
        });
        failedResourceId = seeded.id;
      } finally {
        seedDb.close();
      }
      assert.ok(failedResourceId, '种子资源应创建成功');

      const port = await freePort();
      base = `http://127.0.0.1:${port}`;
      server = spawn(process.execPath, ['--no-warnings', 'server.js'], {
        cwd: root,
        env: {
          ...process.env,
          DATA_DIR: uiDataDir,
          PORT: String(port),
          HOST: '127.0.0.1',
          SUB_DECK_HOLIDAY_SCHEDULER: '0',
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
      await cdp.send('Page.enable');
      await cdp.send('Runtime.enable');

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

      const setValue = (selector, value) =>
        evalJs(`(() => {
          const el = document.querySelector(${JSON.stringify(selector)});
          if (!el) throw new Error('缺少元素 ${selector}');
          el.value = ${JSON.stringify(value)};
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          return el.value;
        })()`);

      const selectProvider = (rootSelector, provider) =>
        setValue(`${rootSelector} [data-tts-provider]`, provider);

      const username = 'uitts';
      const password = 'ui-tts-password-123';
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

      /* ---------------- 1. 新建弹窗：五 provider 与动态字段 ---------------- */
      await navigate(
        `${base}/deck/?t=${Date.now()}#/ai-models`,
        "document.querySelector('#create-btn')"
      );
      await evalJs("document.querySelector('#create-btn').click(); true");
      await waitFor("document.querySelector('.modal-overlay [data-kind=\"ai_model\"]')", {
        label: '新建资源弹窗',
      });
      await evalJs("document.querySelector('.modal-overlay [data-kind=\"ai_model\"]').click(); true");
      await waitFor("document.querySelector('.modal-overlay [data-new-model-type=\"tts\"]')", {
        label: '模型类型选择器',
      });
      await evalJs(
        "document.querySelector('.modal-overlay [data-new-model-type=\"tts\"]').click(); true"
      );
      await waitFor("document.querySelector('#new-ai-tts-provider')", {
        label: 'TTS provider 下拉',
      });

      const newSnapshot = () =>
        evalJs(`(() => {
          const modal = document.querySelector('.modal-overlay');
          const fields = modal.querySelector('#new-ai-tts-provider-fields');
          const value = (id) => modal.querySelector('#' + id)?.value ?? null;
          const visible = (selector) => Boolean(modal.querySelector(selector)?.getClientRects().length);
          return {
            fieldHidden: Boolean(modal.querySelector('#new-ai-tts-endpoint')?.hidden),
            provider: value('new-ai-tts-provider'),
            options: [...(modal.querySelector('#new-ai-tts-provider')?.options || [])].map((o) => o.value),
            voice: value('new-ai-tts-default-voice'),
            format: value('new-ai-tts-format'),
            sampleRate: value('new-ai-tts-sample-rate'),
            cluster: value('new-ai-tts-cluster'),
            apiVersion: value('new-ai-tts-api-version'),
            authMode: value('new-ai-tts-auth-mode'),
            resourceId: value('new-ai-tts-resource-id'),
            protocol: value('new-ai-tts-protocol'),
            advancedOpen: Boolean(modal.querySelector('#new-ai-tts-advanced')?.open),
            advancedVisible: visible('#new-ai-tts-advanced'),
            aliasHelpVisible: visible('#new-ai-tts-alias-help'),
            useV3Visible: visible('[data-tts-use-v3-voice]'),
            lockText: modal.querySelector('#new-ai-endpoint-lock-text')?.textContent || '',
            base: value('new-ai-base-url'),
            baseHint: modal.querySelector('#new-ai-base-hint')?.textContent || '',
            warningHidden: Boolean(modal.querySelector('#new-ai-tts-host-warning')?.hidden),
            keyHint: modal.querySelector('#new-ai-key-hint')?.textContent || '',
            noAuthChecked: Boolean(modal.querySelector('#new-ai-no-auth')?.checked),
            noAuthHintHidden: Boolean(modal.querySelector('#new-ai-no-auth-hint')?.hidden),
            noAuthHint: modal.querySelector('#new-ai-no-auth-hint')?.textContent || '',
            name: value('new-name'),
            model: value('new-ai-model'),
            fieldsProvider: fields?.dataset.ttsProviderFields || '',
          };
        })()`);

      let snap = await newSnapshot();
      assert.equal(snap.fieldHidden, false, 'TTS 应显示 provider 下拉');
      assert.deepEqual(snap.options, [
        '',
        'openai',
        'azure',
        'volcengine-v1',
        'volcengine-v3',
        'minimax',
      ]);
      assert.equal(snap.provider, 'openai', '新建弹窗默认 OpenAI，可显式切换');
      assert.equal(snap.fieldsProvider, 'openai');
      assert.equal(snap.format, 'mp3');
      assert.equal(snap.sampleRate, null);
      assert.equal(snap.warningHidden, true);
      assert.equal(snap.noAuthChecked, false);

      // 选择 OpenAI：渲染格式字段，不渲染采样率。
      await selectProvider('.modal-overlay', 'openai');
      await waitFor("document.querySelector('#new-ai-tts-format')");
      snap = await newSnapshot();
      assert.equal(snap.provider, 'openai');
      assert.ok(snap.lockText.includes('/v1/audio/speech'), snap.lockText);
      assert.equal(snap.voice, '', 'OpenAI 默认音色留空');
      assert.equal(snap.format, 'mp3');
      assert.equal(snap.sampleRate, null, 'OpenAI 不渲染采样率字段');
      assert.equal(snap.warningHidden, true, 'OpenAI 空地址不显示域名警告');
      assert.equal(snap.noAuthChecked, false);
      await setValue('.modal-overlay #new-ai-base-url', '');

      // 选择火山 v3：自动填地址、默认小何 2.0、高级区默认折叠。
      await selectProvider('.modal-overlay', 'volcengine-v3');
      await waitFor("document.querySelector('#new-ai-tts-default-voice')");
      snap = await newSnapshot();
      assert.equal(snap.provider, 'volcengine-v3');
      assert.equal(snap.fieldsProvider, 'volcengine-v3');
      assert.equal(snap.base, 'https://openspeech.bytedance.com', '空地址应自动填火山地址');
      assert.equal(snap.voice, 'zh_female_xiaohe_uranus_bigtts', 'v3 默认音色应为小何 2.0');
      assert.equal(snap.format, 'mp3');
      assert.equal(snap.sampleRate, '24000');
      assert.equal(snap.resourceId, 'seed-tts-2.0');
      assert.equal(snap.authMode, 'new-console');
      assert.equal(snap.protocol, 'http-chunked');
      assert.equal(snap.advancedOpen, false, '默认值高级参数应折叠');
      assert.equal(snap.advancedVisible, true, 'v3 应有高级参数折叠区');
      assert.equal(snap.useV3Visible, true, 'v3 应显示「使用小何 2.0」');
      assert.ok(snap.lockText.includes('/api/v3/tts/unidirectional'), snap.lockText);
      assert.match(snap.keyHint, /X-Api-Key/);
      assert.equal(snap.noAuthHintHidden, false, '火山必须显示 Key 提示');
      assert.match(snap.noAuthHint, /必须填写 API Key/);
      t.diagnostic(`新建 v3 默认：${JSON.stringify(snap)}`);

      // 手填音色/地址/名称/Key 后切 Azure：地址保留、字段替换、sampleRate 消失。
      await setValue('.modal-overlay #new-name', 'UI多厂商TTS模型');
      await setValue('.modal-overlay #new-ai-model', 'seed-tts-2.0');
      await setValue('.modal-overlay #new-ai-key', 'ui-fake-volc-key');
      await setValue('.modal-overlay #new-ai-tts-default-voice', 'zh_male_ui_custom_bigtts');
      await setValue('.modal-overlay #new-ai-base-url', 'https://tts-proxy.example.com');
      await selectProvider('.modal-overlay', 'azure');
      await waitFor("document.querySelector('#new-ai-tts-api-version')");
      snap = await newSnapshot();
      assert.equal(snap.provider, 'azure');
      assert.equal(snap.base, 'https://tts-proxy.example.com', '手填地址切换 provider 不得清空');
      assert.equal(snap.voice, 'zh_male_ui_custom_bigtts', '手填音色切换 provider 不得清空');
      assert.equal(snap.sampleRate, null, 'Azure 不渲染 sampleRate');
      assert.equal(snap.apiVersion, '2024-02-15-preview');
      assert.equal(snap.advancedOpen, false);
      assert.equal(snap.warningHidden, true, 'Azure 资源域名自由填写，不显示域名警告');
      assert.ok(snap.baseHint.includes('my-resource.openai.azure.com'), snap.baseHint);
      assert.equal(snap.name, 'UI多厂商TTS模型');
      assert.equal(snap.model, 'seed-tts-2.0');

      // 切回 v3：手填值仍在，自动默认字段恢复；创建。
      await selectProvider('.modal-overlay', 'volcengine-v3');
      await waitFor("document.querySelector('#new-ai-tts-resource-id')");
      snap = await newSnapshot();
      assert.equal(snap.provider, 'volcengine-v3');
      assert.equal(snap.base, 'https://tts-proxy.example.com');
      assert.equal(snap.voice, 'zh_male_ui_custom_bigtts');
      assert.equal(snap.format, 'mp3');
      assert.equal(snap.resourceId, 'seed-tts-2.0');
      assert.equal(snap.warningHidden, false, '自定义域名切回 v3 应提示非默认域名');
      assert.equal(snap.name, 'UI多厂商TTS模型');
      assert.equal(snap.model, 'seed-tts-2.0', '切换 provider 不得清空模型');

      await evalJs("document.querySelector('.modal-overlay [data-create]').click(); true");
      let created = null;
      for (let i = 0; i < 120; i += 1) {
        const list = await pageFetch('/deck/api/resources');
        created = (list.data?.items || []).find((item) => item.name === 'UI多厂商TTS模型');
        if (created) break;
        await sleep(150);
      }
      if (!created) {
        const debug = await evalJs(`(() => {
          const modal = document.querySelector('.modal-overlay');
          return {
            modalOpen: Boolean(modal),
            error: modal?.querySelector('#new-error')?.textContent || '',
            errorHidden: Boolean(modal?.querySelector('#new-error')?.hidden),
            base: modal?.querySelector('#new-ai-base-url')?.value || '',
            name: modal?.querySelector('#new-name')?.value || '',
            provider: modal?.querySelector('#new-ai-tts-provider')?.value || '',
            toasts: [...document.querySelectorAll('.toast, [class*="toast"]')].map((el) => el.textContent),
            exceptions: ${JSON.stringify(exceptions)},
          };
        })()`);
        const list = await pageFetch('/deck/api/resources');
        assert.fail(
          `UI 新建多厂商 TTS 资源失败：${JSON.stringify(debug)}；列表 ${JSON.stringify(
            (list.data?.items || []).map((item) => item.name)
          )}`
        );
      }
      assert.equal(created.ai.modelType, 'tts');
      assert.deepEqual(created.ai.endpoints, [
        { type: 'audio-speech', path: '/api/v3/tts/unidirectional', method: 'POST' },
      ]);
      assert.equal(created.ai.typeConfig.provider, 'volcengine-v3');
      assert.equal(created.ai.typeConfig.defaultVoice, 'zh_male_ui_custom_bigtts');
      assert.equal(created.ai.typeConfig.format, 'mp3');
      assert.equal(created.ai.typeConfig.sampleRate, 24000);
      assert.equal(created.ai.typeConfig.resourceId, 'seed-tts-2.0');
      assert.equal(created.ai.typeConfig.authMode, 'new-console');
      assert.equal(created.ai.typeConfig.protocol, 'http-chunked');
      assert.equal(created.ai.typeConfig.cluster, undefined, 'v3 不应保存 v1 cluster');
      assert.equal(created.ai.typeConfig.apiVersion, undefined, 'v3 不应保存 azure apiVersion');
      assert.equal(created.ai.baseUrl.replace(/\/$/, ''), 'https://tts-proxy.example.com');
      assert.equal(created.ai.hasKey, true);
      assert.ok(!JSON.stringify(created).includes('ui-fake-volc-key'), 'API 不得回显明文 Key');

      /* ---------------- 2. 编辑器回显与切换保留 ---------------- */
      await waitFor("document.querySelector('#ai-tts-provider')", {
        label: '创建后自动打开编辑器',
      });
      await sleep(200);

      const editorSnapshot = () =>
        evalJs(`(() => {
          const page = document.querySelector('#resource-editor') || document;
          const provider = page.querySelector('#ai-tts-provider');
          const value = (selector) => page.querySelector(selector)?.value ?? null;
          const visible = (selector) => Boolean(page.querySelector(selector)?.getClientRects().length);
          const advanced = page.querySelector('#ai-tts-advanced');
          return {
            provider: provider?.value || '',
            options: [...(provider?.options || [])].map((o) => o.value),
            voice: value('#ai-type-tts-default-voice'),
            format: value('#ai-type-tts-format'),
            sampleRate: value('#ai-type-tts-sample-rate'),
            resourceId: value('#ai-type-tts-resource-id'),
            apiVersion: value('#ai-type-tts-api-version'),
            advancedOpen: Boolean(advanced?.open),
            advancedVisible: visible('#ai-tts-advanced'),
            fieldsProvider: page.querySelector('#ai-tts-provider-fields')?.dataset.ttsProviderFields || '',
            legacyVoicesVisible: visible('#ai-type-voices'),
            legacyFormatsVisible: visible('[data-tc-key="formats"]'),
            keyToggleHidden: Boolean(page.querySelector('#ai-key-toggle')?.hidden),
            keyBadge: page.querySelector('#ai-key-badge')?.textContent || '',
            keyValue: value('#ai-key') || '',
            summary: page.querySelector('#ai-type-summary')?.textContent || '',
            endpointType: [...page.querySelectorAll('[data-endpoint-index] [data-endpoint-type]')].map(
              (el) => el.value ?? el.textContent.trim()
            ),
            endpointPath: [...page.querySelectorAll('[data-endpoint-index] [data-endpoint-config]')].map(
              (el) => el.value ?? el.textContent.trim()
            ),
          };
        })()`);

      snap = await editorSnapshot();
      assert.equal(snap.provider, 'volcengine-v3');
      assert.deepEqual(snap.options, [
        '',
        'openai',
        'azure',
        'volcengine-v1',
        'volcengine-v3',
        'minimax',
      ]);
      assert.equal(snap.voice, 'zh_male_ui_custom_bigtts');
      assert.equal(snap.format, 'mp3');
      assert.equal(snap.sampleRate, '24000');
      assert.equal(snap.resourceId, 'seed-tts-2.0');
      assert.equal(snap.advancedOpen, false, '默认 Resource ID 时高级区应收起');
      assert.ok(snap.summary.includes('火山 v3'), `摘要缺少 provider 短名：${snap.summary}`);
      assert.ok(snap.summary.includes('/api/v3/tts/unidirectional'), snap.summary);
      assert.equal(snap.endpointType.length, 1);
      assert.ok(snap.endpointType[0].includes('/api/v3/tts/unidirectional'), snap.endpointType[0]);
      assert.equal(snap.keyToggleHidden, true, 'TTS 必须隐藏 Key 小眼睛');
      assert.equal(snap.keyBadge, '已配置');
      assert.equal(snap.keyValue, '', 'Key 输入框不得回显明文');

      // 切 OpenAI：统一 provider 表单，旧 voices/formats chips 不再存在。
      await selectProvider('html', 'openai');
      await waitFor("document.querySelector('#ai-type-tts-format')");
      snap = await editorSnapshot();
      assert.equal(snap.provider, 'openai');
      assert.equal(snap.legacyVoicesVisible, false, '旧音色列表不得出现');
      assert.equal(snap.legacyFormatsVisible, false, '旧格式 chips 不得出现');
      assert.equal(snap.format, 'mp3', 'OpenAI 也使用统一 format 字段');
      assert.equal(snap.sampleRate, null, 'OpenAI 不显示采样率字段');
      assert.equal(snap.keyToggleHidden, true, '切换后 Key 小眼睛仍隐藏');
      assert.equal(snap.keyValue, '');
      assert.ok(snap.summary.includes('/v1/audio/speech'), snap.summary);
      assert.equal(snap.endpointPath[0], '{"path":"/v1/audio/speech","method":"POST"}');

      // 切回 v3：手填音色与格式仍在；改字段后保存，provider 不丢。
      await selectProvider('html', 'volcengine-v3');
      await waitFor("document.querySelector('#ai-type-tts-resource-id')");
      snap = await editorSnapshot();
      assert.equal(snap.provider, 'volcengine-v3');
      assert.equal(snap.voice, 'zh_male_ui_custom_bigtts', '切回 v3 应保留手填音色');
      assert.equal(snap.format, 'mp3');
      assert.equal(snap.legacyVoicesVisible, false, 'v3 不显示旧音色列表');
      assert.equal(snap.endpointPath[0], '{"path":"/api/v3/tts/unidirectional","method":"POST"}');

      await setValue('#ai-type-tts-format', 'pcm');
      await setValue('#ai-type-tts-sample-rate', '48000');
      await evalJs("document.querySelector('#ai-save').click(); true");
      await sleep(500);
      const list = await pageFetch('/deck/api/resources');
      const saved = (list.data?.items || []).find((item) => item.id === created.id);
      assert.ok(saved, '保存后资源应仍在列表');
      assert.equal(saved.ai.typeConfig.provider, 'volcengine-v3', '保存不得丢失显式 provider');
      assert.equal(saved.ai.typeConfig.format, 'pcm');
      assert.equal(saved.ai.typeConfig.sampleRate, 48000);
      assert.equal(saved.ai.typeConfig.defaultVoice, 'zh_male_ui_custom_bigtts');
      assert.deepEqual(saved.ai.endpoints, [
        { type: 'audio-speech', path: '/api/v3/tts/unidirectional', method: 'POST' },
      ]);

      /* ---------------- 3. 390/721/1024/1440 与深浅主题 ---------------- */
      // 展开高级区，确认两列/单列与不溢出。
      await evalJs("document.querySelector('#ai-tts-advanced')?.setAttribute('open', ''); true");
      const layoutSnapshot = () =>
        evalJs(`(() => {
          const page = document.querySelector('#resource-editor') || document;
          const advanced = page.querySelector('#ai-tts-advanced');
          const grid = page.querySelector('#ai-tts-advanced .tts-advanced-grid');
          const provider = page.querySelector('#ai-tts-provider');
          const voice = page.querySelector('#ai-type-tts-default-voice');
          const gridStyle = grid ? getComputedStyle(grid) : null;
          const providerRect = provider?.getBoundingClientRect();
          return {
            innerWidth: window.innerWidth,
            scrollWidth: document.documentElement.scrollWidth,
            gridColumns: gridStyle ? gridStyle.gridTemplateColumns.split(' ').filter(Boolean).length : 0,
            advancedRight: advanced ? advanced.getBoundingClientRect().right : 0,
            providerRight: providerRect ? providerRect.right : 0,
            voiceRight: voice ? voice.getBoundingClientRect().right : 0,
            voiceColor: voice ? getComputedStyle(voice).color : '',
            bodyBg: getComputedStyle(document.body).backgroundColor,
          };
        })()`);

      const widths = [390, 721, 1024, 1440];
      for (const width of widths) {
        await cdp.send('Emulation.setDeviceMetricsOverride', {
          width,
          height: width === 390 ? 844 : 900,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await sleep(180);
        const layout = await layoutSnapshot();
        t.diagnostic(`${width} 浅色：${JSON.stringify(layout)}`);
        assert.equal(layout.innerWidth, width);
        assert.ok(
          layout.scrollWidth <= layout.innerWidth + 1,
          `${width} 页面横向滚动：${layout.scrollWidth} > ${layout.innerWidth}`
        );
        assert.ok(layout.providerRight <= width + 1, `${width} provider 下拉超出视口`);
        assert.ok(layout.voiceRight <= width + 1, `${width} 音色输入超出视口`);
        assert.ok(layout.advancedRight <= width + 1, `${width} 高级区超出视口`);
        assert.equal(layout.gridColumns, width <= 640 ? 1 : 2, `${width} 高级网格列数`);
        assert.ok(layout.voiceColor && layout.voiceColor !== 'rgba(0, 0, 0, 0)');
      }

      for (const theme of ['light', 'dark']) {
        await cdp.send('Emulation.setDeviceMetricsOverride', {
          width: 390,
          height: 844,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await evalJs(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}; true`);
        await sleep(150);
        const layout = await layoutSnapshot();
        t.diagnostic(`390 ${theme}：${JSON.stringify(layout)}`);
        assert.ok(
          layout.scrollWidth <= layout.innerWidth + 1,
          `390 ${theme} 页面横向滚动：${layout.scrollWidth}`
        );
        assert.equal(layout.gridColumns, 1, `390 ${theme} 高级字段应单列`);
        assert.ok(layout.voiceColor && layout.voiceColor !== 'rgba(0, 0, 0, 0)');
        assert.ok(layout.bodyBg && layout.bodyBg !== 'rgba(0, 0, 0, 0)');
      }

      /* ---------------- 4. 迁移失败资源：打开不报错、补全后保存恢复 ---------------- */
      await navigate(
        `${base}/deck/?t=${Date.now()}#/r/${failedResourceId}`,
        "document.querySelector('#ai-tts-provider')"
      );
      await waitFor("document.querySelector('#ai-tts-resave')", { label: '重存提示' });

      const resaveSnapshot = () =>
        evalJs(`(() => {
          const page = document.querySelector('#resource-editor') || document;
          return {
            banner: Boolean(page.querySelector('#ai-tts-resave')),
            bannerText: page.querySelector('#ai-tts-resave')?.textContent || '',
            provider: page.querySelector('#ai-tts-provider')?.value ?? null,
            base: page.querySelector('#ai-base-url')?.value ?? '',
            model: page.querySelector('#ai-model')?.value ?? '',
            key: page.querySelector('#ai-key')?.value ?? '',
            fieldsProvider: page.querySelector('#ai-tts-provider-fields')?.dataset.ttsProviderFields || '',
          };
        })()`);

      snap = await resaveSnapshot();
      assert.equal(snap.banner, true, '迁移失败资源必须显示重存提示');
      assert.match(snap.bannerText, /需要重新保存/);
      assert.equal(snap.provider, '', '缺 provider 时应显示占位而不是抛异常');
      assert.equal(snap.base, 'https://tts-resave.example.com', '必须保留原接口地址');
      assert.equal(snap.model, 'legacy-tts-model');
      assert.equal(snap.fieldsProvider, '', 'provider 缺失时不渲染专属字段');

      // 补全 provider 与 Key 后保存；旧 voices/formats/strictVoices 不得再提交。
      await setValue('#ai-tts-provider', 'openai');
      await waitFor("document.querySelector('#ai-type-tts-format')", {
        label: '选择 provider 后出现专属字段',
      });
      await setValue('#ai-key', 'ui-resave-key-123');
      await evalJs("document.querySelector('#ai-save').click(); true");

      let resaved = null;
      for (let i = 0; i < 160; i += 1) {
        const current = await pageFetch('/deck/api/resources');
        resaved = (current.data?.items || []).find((item) => item.id === failedResourceId);
        if (resaved?.ai?.ttsResave?.needed === false) break;
        await sleep(150);
      }
      if (!resaved || resaved.ai?.ttsResave?.needed !== false) {
        const debug = await evalJs(`(() => {
          const page = document.querySelector('#resource-editor') || document;
          return {
            error: page.querySelector('#ai-form-error')?.textContent || '',
            errorHidden: Boolean(page.querySelector('#ai-form-error')?.hidden),
            provider: page.querySelector('#ai-tts-provider')?.value || '',
            base: page.querySelector('#ai-base-url')?.value || '',
            hasKeyInput: Boolean(page.querySelector('#ai-key')?.value),
            saveState: page.querySelector('#ai-save-state')?.textContent || '',
            exceptions: ${JSON.stringify(exceptions)},
          };
        })()`);
        assert.fail(
          `迁移失败资源保存后仍未恢复：${JSON.stringify(debug)}；资源 ${JSON.stringify(resaved)}`
        );
      }
      assert.equal(resaved.ai.typeConfig.provider, 'openai');
      assert.equal(resaved.ai.typeConfig.voices, undefined, '不得再提交旧 voices');
      assert.equal(resaved.ai.typeConfig.formats, undefined, '不得再提交旧 formats');
      assert.equal(resaved.ai.typeConfig.strictVoices, undefined, '不得再提交 strictVoices');
      assert.equal(resaved.ai.typeConfig.speaker, undefined);
      assert.deepEqual(resaved.ai.endpoints, [
        { type: 'audio-speech', path: '/v1/audio/speech', method: 'POST' },
      ]);
      assert.equal(resaved.ai.hasKey, true, '补全后 Key 应保存成功');
      assert.equal(resaved.ai.ttsResave?.needed, false);

      // 重新打开确认重存提示消失、provider 回显、Key 不回显。
      await navigate(
        `${base}/deck/?t=${Date.now()}#/r/${failedResourceId}`,
        "document.querySelector('#ai-tts-provider')"
      );
      snap = await resaveSnapshot();
      assert.equal(snap.banner, false, '保存后重存提示必须消失');
      assert.equal(snap.provider, 'openai');
      assert.equal(snap.fieldsProvider, 'openai');
      assert.equal(snap.key, '', 'Key 输入框不得回显明文');

      assert.deepEqual(exceptions, [], `页面异常：${exceptions.join(' | ')}`);
    } finally {
      cdp?.close();
      try {
        if (chrome) process.kill(-chrome.pid, 'SIGTERM');
      } catch {
        /* ignore */
      }
      try {
        server?.kill('SIGTERM');
      } catch {
        /* ignore */
      }
      await sleep(300);
      fs.rmSync(profileDir, { recursive: true, force: true });
      fs.rmSync(uiDataDir, { recursive: true, force: true });
    }
  }
);
