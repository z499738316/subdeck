import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

/*
 * AC-01 / AC-09 / AC-38 真实 DOM 回归（Chrome + CDP）：
 * 1. 新建 AI 模型弹窗的 8 个类型卡片必须可点击；点击后 aria-checked、
 *    端点锁定、模型 placeholder、端点配置同步，并且不产生 pageerror；
 *    再用 UI 真正创建一个 embedding 资源。
 * 2. 聚合弹窗的 7 个场景按钮必须可点击；点击后 aria-checked、场景提示、
 *    模型过滤与不兼容警告同步，并能保存场景 + 模型后回显。
 *
 * 这两个缺陷的旧用例只断言源码字符串，1112/1112 全绿仍漏掉了真实运行时的
 * dataset 键名不匹配。这里用真实 Chrome DOM 点击复现。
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

const MODEL_TYPES = ['chat', 'embedding', 'rerank', 'tts', 'asr', 'image', 'video', 'moderation'];
const TYPE_UI = {
  chat: { path: '/v1/messages', placeholder: '例如：claude-sonnet-5' },
  embedding: { path: '/v1/embeddings', placeholder: '例如：bge-m3' },
  rerank: { path: '/v1/rerank', placeholder: '例如：bge-reranker-v2-m3' },
  tts: { path: '/v1/audio/speech', placeholder: '例如：qwen3-tts-flash' },
  asr: { path: '/v1/audio/transcriptions', placeholder: '例如：fun-asr' },
  image: { path: '/v1/images/generations', placeholder: '例如：gpt-image-1' },
  video: { path: '/v1/videos', placeholder: '例如：sora-2' },
  moderation: { path: '/v1/moderations', placeholder: '例如：omni-moderation-latest' },
};
const SCENES = ['chat', 'embedding', 'rerank', 'speech', 'image', 'video', 'moderation'];
const SCENE_LABEL = {
  chat: '对话网关',
  embedding: '向量网关',
  rerank: '重排网关',
  speech: '语音网关',
  image: '图像网关',
  video: '视频网关',
  moderation: '审核网关',
};

const MODEL_SEEDS = {
  chat: { modelType: 'chat', protocol: 'anthropic', endpoint: 'anthropic', path: '/v1/messages', model: 'claude-sonnet-5' },
  embedding: { modelType: 'embedding', protocol: 'openai', endpoint: 'embeddings', path: '/v1/embeddings', model: 'bge-m3' },
  rerank: { modelType: 'rerank', protocol: 'openai', endpoint: 'jina-rerank', path: '/v1/rerank', model: 'bge-reranker-v2-m3' },
  tts: { modelType: 'tts', protocol: 'openai', endpoint: 'audio-speech', path: '/v1/audio/speech', model: 'qwen3-tts-flash', typeConfig: { provider: 'openai' } },
  asr: { modelType: 'asr', protocol: 'openai', endpoint: 'audio-transcription', path: '/v1/audio/transcriptions', model: 'fun-asr' },
  image: { modelType: 'image', protocol: 'openai', endpoint: 'image-generation', path: '/v1/images/generations', model: 'gpt-image-1' },
  video: { modelType: 'video', protocol: 'openai', endpoint: 'openai-video', path: '/v1/videos', model: 'sora-2' },
  moderation: { modelType: 'moderation', protocol: 'openai', endpoint: 'moderation', path: '/v1/moderations', model: 'omni-moderation-latest' },
};

test(
  'AC-01/AC-09/AC-38 真实 DOM：8 类新建与 7 场景聚合可点击、可保存',
  { skip: chromePath ? false : '未找到 Chrome；设置 CHROME_BIN 后重跑', timeout: 240_000 },
  async (t) => {
    const uiDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-types-browser-'));
    const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-types-profile-'));
    const exceptions = [];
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

    const typeCardSnapshot = () =>
      evalJs(`(() => {
        const modal = document.querySelector('.modal-overlay');
        const cards = [...modal.querySelectorAll('[data-new-model-type]')];
        const lock = modal.querySelector('#new-ai-endpoint-lock');
        const chatField = modal.querySelector('#new-ai-endpoint-type-field');
        const rows = [...modal.querySelectorAll('#new-ai-endpoint-list [data-endpoint-index]')]
          .filter((row) => row.getClientRects().length > 0);
        return {
          count: cards.length,
          checked: cards
            .filter((el) => el.getAttribute('aria-checked') === 'true')
            .map((el) => el.dataset.newModelType),
          lockHidden: Boolean(lock?.hidden),
          lockText: modal.querySelector('#new-ai-endpoint-lock-text')?.textContent || '',
          chatFieldHidden: Boolean(chatField?.hidden),
          endpointRows: rows.length,
          configValue: rows[0]?.querySelector('[data-endpoint-config]')?.value || '',
          modelPlaceholder: modal.querySelector('#new-ai-model')?.placeholder || '',
        };
      })()`);

    const sceneSnapshot = () =>
      evalJs(`(() => {
        const modal = document.querySelector('.modal-overlay');
        const buttons = [...modal.querySelectorAll('[data-ai-scene]')];
        const warning = modal.querySelector('#agg-ai-scene-warning');
        const select = modal.querySelector('#agg-ai-add-select');
        return {
          count: buttons.length,
          checked: buttons
            .filter((el) => el.getAttribute('aria-checked') === 'true')
            .map((el) => el.dataset.aiScene),
          hint: modal.querySelector('#agg-ai-scene-hint')?.textContent || '',
          warningHidden: Boolean(warning?.hidden),
          warningText: warning?.textContent || '',
          options: select
            ? [...select.options].map((option) => ({
                value: option.value,
                text: option.textContent,
                disabled: option.disabled,
              }))
            : [],
          rowIds: [...modal.querySelectorAll('[data-ai-model-id]')].map((el) =>
            Number(el.dataset.aiModelId)
          ),
        };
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

      const username = 'uitypes';
      const password = 'ui-types-password-123';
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

      // 准备 8 个类型的模型 + 语音场景聚合（tts + asr）。
      const stamp = Date.now();
      const models = {};
      for (const type of MODEL_TYPES) {
        const seed = MODEL_SEEDS[type];
        const response = await pageFetch('/deck/api/resources', {
          method: 'POST',
          body: {
            kind: 'ai_model',
            name: `UI类型-${type}`,
            slug: `ui-type-${type}-${stamp}`,
            enabled: true,
            ai: {
              protocol: seed.protocol,
              endpoints: [{ type: seed.endpoint, path: seed.path, method: 'POST' }],
              baseUrl: 'https://api.example.com',
              model: seed.model,
              modelType: seed.modelType,
              capabilities: [],
              typeConfig: seed.typeConfig || {},
              limits: {},
              auth: 'auto',
              apiKey: `ui-fake-key-${type}`,
              allowPrivate: false,
            },
          },
        });
        assert.equal(response.status, 201, `创建 ${type} 模型失败：${response.status} ${response.text}`);
        models[type] = response.data.resource;
      }
      const aggregateCreate = await pageFetch('/deck/api/aggregates', {
        method: 'POST',
        body: {
          name: 'UI场景聚合',
          slug: `ui-scene-agg-${stamp}`,
          kind: 'ai',
          enabled: true,
          accessToken: 'ui-scene-token-123',
          config: {
            modelIds: [models.tts.id, models.asr.id],
            scene: 'speech',
            strategy: 'normal',
            failover: false,
          },
        },
      });
      assert.equal(
        aggregateCreate.status,
        201,
        `创建场景聚合失败：${aggregateCreate.status} ${aggregateCreate.text}`
      );
      const aggregate = aggregateCreate.data.aggregate;

      /* ---------------- 1. 新建 AI 模型弹窗：8 类类型卡 ---------------- */
      await navigate(
        `${base}/deck/?t=${Date.now()}#/ai-models`,
        "document.querySelector('#create-btn')"
      );
      await evalJs("document.querySelector('#create-btn').click(); true");
      await waitFor("document.querySelector('.modal-overlay [data-kind=\"ai_model\"]')", {
        label: '新建资源弹窗',
      });
      await evalJs("document.querySelector('.modal-overlay [data-kind=\"ai_model\"]').click(); true");
      await waitFor("document.querySelector('.modal-overlay #new-ai-model-type')", {
        label: '模型类型选择器',
      });
      await sleep(120);

      let snap = await typeCardSnapshot();
      assert.equal(snap.count, 8, '应有 8 个模型类型卡片');
      assert.deepEqual(snap.checked, ['chat'], '默认选中对话类型');

      for (const type of MODEL_TYPES) {
        await evalJs(
          `document.querySelector('.modal-overlay [data-new-model-type="${type}"]').click(); true`
        );
        await sleep(80);
        snap = await typeCardSnapshot();
        assert.deepEqual(snap.checked, [type], `点击 ${type} 后 aria-checked 应为 true`);
        assert.equal(
          snap.modelPlaceholder,
          TYPE_UI[type].placeholder,
          `${type} 的模型 placeholder 未同步`
        );
        if (type === 'chat') {
          assert.equal(snap.lockHidden, true, '对话类型不应显示端点锁定说明');
          assert.equal(snap.chatFieldHidden, false, '对话类型应显示端点列表');
          assert.equal(snap.endpointRows, 1, '对话类型默认应有 1 行端点');
          assert.ok(
            snap.configValue.includes(TYPE_UI[type].path),
            `${type} 的端点配置应包含 ${TYPE_UI[type].path}，实际 ${snap.configValue}`
          );
        } else {
          assert.equal(snap.lockHidden, false, `${type} 应显示端点锁定说明`);
          assert.equal(snap.chatFieldHidden, true, `${type} 应隐藏对话端点列表`);
          assert.equal(snap.endpointRows, 0, `${type} 不应渲染对话端点行`);
          assert.ok(
            snap.lockText.includes(TYPE_UI[type].path),
            `${type} 端点锁定文案应包含 ${TYPE_UI[type].path}`
          );
        }
      }
      assert.deepEqual(exceptions, [], `类型切换出现页面异常：${exceptions.join(' | ')}`);

      // 用 UI 真正创建一个 embedding 资源，证明非对话类型可新建。
      await evalJs(
        `document.querySelector('.modal-overlay [data-new-model-type="embedding"]').click(); true`
      );
      await sleep(80);
      await evalJs(`(() => {
        const set = (selector, value) => {
          const el = document.querySelector(selector);
          el.value = value;
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        };
        set('.modal-overlay #new-name', 'UI 新建向量模型');
        set('.modal-overlay #new-ai-model', 'ui-embedding-model');
        set('.modal-overlay #new-ai-base-url', 'https://api.example.com');
        set('.modal-overlay #new-ai-key', 'ui-fake-key-created-embedding');
        return true;
      })()`);
      await evalJs("document.querySelector('.modal-overlay [data-create]').click(); true");
      let created = null;
      for (let i = 0; i < 100; i += 1) {
        const list = await pageFetch('/deck/api/resources');
        created = (list.data?.items || []).find((item) => item.name === 'UI 新建向量模型');
        if (created) break;
        await sleep(150);
      }
      assert.ok(created, 'UI 新建 embedding 资源失败：资源列表中没有该模型');
      assert.equal(created.ai.modelType, 'embedding');
      assert.deepEqual(created.ai.endpoints, [
        { type: 'embeddings', path: '/v1/embeddings', method: 'POST' },
      ]);
      assert.equal(created.ai.model, 'ui-embedding-model');
      assert.deepEqual(exceptions, [], `新建 embedding 出现页面异常：${exceptions.join(' | ')}`);

      /* ---------------- 2. 聚合弹窗：7 个场景 ---------------- */
      await navigate(
        `${base}/deck/?t=${Date.now()}#/aggregates?kind=ai`,
        `document.querySelector('[data-agg-id="${aggregate.id}"]')`
      );
      await evalJs(`document.querySelector('[data-agg-id="${aggregate.id}"]').click(); true`);
      await waitFor("document.querySelector('.modal-overlay #agg-ai-scene')", {
        label: 'AI 聚合编辑弹窗',
      });
      await sleep(200);

      snap = await sceneSnapshot();
      assert.equal(snap.count, 7, '应有 7 个网关场景');
      assert.deepEqual(snap.checked, ['speech'], '旧聚合应回显 speech 场景');

      let imageSnap = null;
      for (const scene of SCENES) {
        await evalJs(
          `document.querySelector('.modal-overlay [data-ai-scene="${scene}"]').click(); true`
        );
        await sleep(100);
        snap = await sceneSnapshot();
        assert.deepEqual(snap.checked, [scene], `点击 ${scene} 后 aria-checked 应为 true`);
        assert.ok(
          snap.hint.includes(SCENE_LABEL[scene]),
          `${scene} 场景提示应包含「${SCENE_LABEL[scene]}」，实际 ${snap.hint}`
        );
        if (scene === 'speech') {
          assert.equal(snap.warningHidden, true, '语音场景下 tts/asr 兼容，不应有警告');
        } else {
          assert.equal(snap.warningHidden, false, `${scene} 场景应提示 2 个不兼容模型`);
          assert.match(snap.warningText, /有 2 个模型与当前场景不兼容，请移除后再保存。/);
        }
        if (scene === 'image') imageSnap = snap;
      }

      // 图像场景的模型过滤：图像模型可选，其他类型显示不兼容且不可选。
      assert.ok(imageSnap, '未采集到图像场景快照');
      assert.ok(
        imageSnap.options.some(
          (option) => option.value === String(models.image.id) && !option.disabled
        ),
        `图像场景应能选择图像模型，实际选项 ${JSON.stringify(imageSnap.options)}`
      );
      assert.ok(
        imageSnap.options.some(
          (option) => option.disabled && option.text.includes('不兼容：视频')
        ),
        '图像场景应把视频模型标为不兼容并禁用'
      );
      // 回到图像场景继续编辑。
      await evalJs(
        `document.querySelector('.modal-overlay [data-ai-scene="image"]').click(); true`
      );
      await sleep(100);

      // 切到图像场景：移除语音模型，加入图像模型后保存。
      const removeRow = async (id) => {
        await evalJs(`(() => {
          const button = document.querySelector(
            '.modal-overlay [data-ai-model-id="${id}"] [data-ai-action="remove"]'
          );
          if (!button) return false;
          button.click();
          return true;
        })()`);
        await sleep(100);
      };
      await removeRow(models.tts.id);
      await removeRow(models.asr.id);
      await waitFor(
        `document.querySelectorAll('.modal-overlay [data-ai-model-id]').length === 0`,
        { label: '移除不兼容语音模型' }
      );
      snap = await sceneSnapshot();
      assert.equal(snap.warningHidden, true, '移除不兼容模型后警告应消失');

      await evalJs(`(() => {
        const select = document.querySelector('.modal-overlay #agg-ai-add-select');
        select.value = '${models.image.id}';
        select.dispatchEvent(new Event('change', { bubbles: true }));
        const add = document.querySelector('.modal-overlay #agg-ai-add-btn');
        if (!add || add.disabled) return false;
        add.click();
        return true;
      })()`);
      await waitFor(
        `Boolean(document.querySelector('.modal-overlay [data-ai-model-id="${models.image.id}"]'))`,
        { label: '加入图像模型' }
      );
      await evalJs("document.querySelector('.modal-overlay [data-save]').click(); true");
      await waitFor('document.querySelectorAll(\'.modal-overlay\').length === 0', {
        timeout: 20_000,
        label: '聚合保存后弹窗关闭',
      });

      const saved = await pageFetch(`/deck/api/aggregates/${aggregate.id}`);
      assert.equal(saved.status, 200, saved.text);
      const savedConfig = saved.data.aggregate.config;
      assert.equal(savedConfig.scene, 'image', '保存后场景应为 image');
      assert.deepEqual(savedConfig.modelIds, [models.image.id], '保存后模型应为图像模型');

      // 重新打开回显。
      await waitFor(`document.querySelector('[data-agg-id="${aggregate.id}"]')`, {
        label: '聚合卡片重新渲染',
      });
      await evalJs(`document.querySelector('[data-agg-id="${aggregate.id}"]').click(); true`);
      await waitFor("document.querySelector('.modal-overlay #agg-ai-scene')", {
        label: '再次打开聚合弹窗',
      });
      await sleep(150);
      snap = await sceneSnapshot();
      assert.deepEqual(snap.checked, ['image'], '重新打开应回显 image 场景');
      assert.deepEqual(snap.rowIds, [models.image.id], '重新打开应回显图像模型');

      assert.deepEqual(exceptions, [], `聚合场景操作出现页面异常：${exceptions.join(' | ')}`);

      /* -------- 3. 新建对话模型：多端点添加/删除/校验/创建/回显 -------- */
      const endpointSnapshot = () =>
        evalJs(`(() => {
          const modal = document.querySelector('.modal-overlay');
          const rows = [...modal.querySelectorAll('#new-ai-endpoint-list [data-endpoint-index]')];
          return {
            rowCount: rows.length,
            types: rows.map((row) => row.querySelector('[data-endpoint-type]')?.value || ''),
            configs: rows.map((row) => row.querySelector('[data-endpoint-config]')?.value || ''),
            typeErrors: rows.map(
              (row) => row.querySelector('[data-endpoint-type-error]')?.textContent || ''
            ),
            configErrors: rows.map(
              (row) => row.querySelector('[data-endpoint-config-error]')?.textContent || ''
            ),
            invalidRows: rows.map((row) => row.classList.contains('invalid')),
            removeDisabled: rows.map((row) =>
              Boolean(row.querySelector('[data-endpoint-remove]')?.disabled)
            ),
            createError: modal.querySelector('#new-error')?.hidden
              ? ''
              : modal.querySelector('#new-error')?.textContent || '',
          };
        })()`);
      const addEndpoint = async (type) => {
        await evalJs(
          "document.querySelector('.modal-overlay #new-ai-endpoint-add summary').click(); true"
        );
        await evalJs(
          `document.querySelector('.modal-overlay [data-add-endpoint-type="${type}"]').click(); true`
        );
        await sleep(100);
      };
      const setEndpointType = async (index, value) => {
        await evalJs(`(() => {
          const input = document.querySelector('.modal-overlay #new-ai-endpoint-list [data-endpoint-index="${index}"] [data-endpoint-type]');
          input.value = ${JSON.stringify(value)};
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.dispatchEvent(new Event('change', { bubbles: true }));
          return true;
        })()`);
        await sleep(100);
      };
      const setEndpointConfig = async (index, value) => {
        await evalJs(`(() => {
          const input = document.querySelector('.modal-overlay #new-ai-endpoint-list [data-endpoint-index="${index}"] [data-endpoint-config]');
          input.value = ${JSON.stringify(value)};
          input.dispatchEvent(new Event('input', { bubbles: true }));
          return true;
        })()`);
        await sleep(100);
      };

      await navigate(
        `${base}/deck/?t=${Date.now()}#/ai-models`,
        "document.querySelector('#create-btn')"
      );
      await evalJs("document.querySelector('#create-btn').click(); true");
      await waitFor("document.querySelector('.modal-overlay [data-kind=\"ai_model\"]')", {
        label: '新建资源弹窗（多端点）',
      });
      await evalJs("document.querySelector('.modal-overlay [data-kind=\"ai_model\"]').click(); true");
      await waitFor(
        "document.querySelector('.modal-overlay #new-ai-endpoint-list [data-endpoint-index=\"0\"]')",
        { label: '对话端点列表' }
      );
      await sleep(150);
      // 先填名称，后续点击「创建」才能走到端点校验分支。
      await evalJs(`(() => {
        const el = document.querySelector('.modal-overlay #new-name');
        el.value = 'UI 多端点对话模型';
        el.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()`);

      let eps = await endpointSnapshot();
      assert.equal(eps.rowCount, 1, '对话类型默认应有 1 个端点');
      assert.deepEqual(eps.types, ['anthropic'], '默认端点类型应为 anthropic');
      assert.ok(eps.configs[0].includes('/v1/messages'), '默认端点路径应为 /v1/messages');
      assert.deepEqual(eps.removeDisabled, [true], '仅剩 1 行时删除按钮必须禁用');

      await addEndpoint('openai');
      await addEndpoint('openai-response');
      eps = await endpointSnapshot();
      assert.equal(eps.rowCount, 3, '应能添加 3 个端点');
      assert.deepEqual(eps.types, ['anthropic', 'openai', 'openai-response']);
      assert.ok(eps.configs[2].includes('/v1/responses'), 'openai-response 默认路径应同步');

      // 删除中间一行，只提交剩余 2 个端点。
      await evalJs(
        "document.querySelector('.modal-overlay #new-ai-endpoint-list [data-endpoint-index=\"1\"] [data-endpoint-remove]').click(); true"
      );
      await sleep(100);
      eps = await endpointSnapshot();
      assert.equal(eps.rowCount, 2, '删除中间端点后应剩 2 行');
      assert.deepEqual(eps.types, ['anthropic', 'openai-response']);

      // 第二行改回 openai，配置应回到该类型默认路径。
      await setEndpointType(1, 'openai');
      eps = await endpointSnapshot();
      assert.deepEqual(eps.types, ['anthropic', 'openai']);
      assert.ok(eps.configs[1].includes('/v1/chat/completions'));

      // 重复类型阻止提交。
      await setEndpointType(1, 'anthropic');
      eps = await endpointSnapshot();
      assert.ok(eps.typeErrors[1].includes('已存在'), `重复类型应提示，实际 ${eps.typeErrors[1]}`);
      assert.equal(eps.invalidRows[1], true, '重复类型行应标记 invalid');
      await evalJs("document.querySelector('.modal-overlay [data-create]').click(); true");
      await sleep(200);
      eps = await endpointSnapshot();
      assert.match(eps.createError, /端点 2 类型：该端点类型已存在/);
      assert.equal(
        (await pageFetch('/deck/api/resources')).data.items.filter(
          (item) => item.name === 'UI 多端点对话模型'
        ).length,
        0,
        '重复端点不应创建资源'
      );

      // 非法 JSON 阻止提交。
      await setEndpointType(1, 'openai');
      await setEndpointConfig(1, '{');
      eps = await endpointSnapshot();
      assert.ok(eps.configErrors[1].includes('合法 JSON'), `非法 JSON 应提示，实际 ${eps.configErrors[1]}`);
      await evalJs("document.querySelector('.modal-overlay [data-create]').click(); true");
      await sleep(200);
      eps = await endpointSnapshot();
      assert.match(eps.createError, /端点 2 配置：端点配置必须是合法 JSON/);

      // 深/浅主题下端点输入与错误文字都应可读。
      const themeReadability = await evalJs(`(() => {
        const root = document.documentElement;
        const read = () => {
          const input = document.querySelector('#new-ai-endpoint-list [data-endpoint-config]');
          const error = document.querySelector('.modal-overlay #new-error');
          const modal = document.querySelector('.modal-overlay .modal');
          return {
            inputColor: getComputedStyle(input).color,
            inputBg: getComputedStyle(input).backgroundColor,
            errorColor: getComputedStyle(error).color,
            errorBg: getComputedStyle(modal).backgroundColor,
          };
        };
        const light = read();
        root.setAttribute('data-theme', 'dark');
        const dark = read();
        root.removeAttribute('data-theme');
        return { light, dark };
      })()`);
      for (const [mode, themeSnap] of Object.entries(themeReadability)) {
        assert.notEqual(
          themeSnap.inputColor,
          themeSnap.inputBg,
          `${mode} 主题端点输入文字与背景应有区分`
        );
        assert.notEqual(
          themeSnap.errorColor,
          'rgba(0, 0, 0, 0)',
          `${mode} 主题错误文字应可见`
        );
        assert.notEqual(
          themeSnap.errorColor,
          themeSnap.errorBg,
          `${mode} 主题错误文字与弹窗背景应有区分`
        );
      }

      // path 带协议同样阻止提交。
      await setEndpointConfig(
        1,
        '{"path":"https://evil.example/v1/chat/completions","method":"POST"}'
      );
      eps = await endpointSnapshot();
      assert.ok(
        eps.configErrors[1].includes('不能包含协议'),
        `path 带协议应提示，实际 ${eps.configErrors[1]}`
      );

      // 缺 path 与非法类型字符也要定位到第二行。
      await setEndpointConfig(1, '{"method":"POST"}');
      eps = await endpointSnapshot();
      assert.ok(
        eps.configErrors[1].includes('缺少 path'),
        `缺 path 应提示，实际 ${eps.configErrors[1]}`
      );
      await setEndpointType(1, 'openai bad');
      eps = await endpointSnapshot();
      assert.ok(
        eps.typeErrors[1].includes('只能包含字母'),
        `非法类型字符应提示，实际 ${eps.typeErrors[1]}`
      );
      await setEndpointType(1, 'openai');

      // 修正后错误消失，填写其余字段并创建。
      await setEndpointConfig(1, '{"path":"/v1/chat/completions","method":"POST"}');
      eps = await endpointSnapshot();
      assert.equal(eps.typeErrors[1], '');
      assert.equal(eps.configErrors[1], '');

      // 390px 移动端：端点行、添加菜单与删除按钮可用，且页面无横向滚动。
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 390,
        height: 844,
        deviceScaleFactor: 1,
        mobile: true,
      });
      await sleep(150);
      await evalJs(
        "document.querySelector('.modal-overlay #new-ai-endpoint-add summary').click(); true"
      );
      await sleep(100);
      const mobileSnap = await evalJs(`(() => {
        const root = document.documentElement;
        return {
          overflow: root.scrollWidth - root.clientWidth,
          customOptionVisible: Boolean(
            document.querySelector('.modal-overlay [data-add-endpoint-custom]')?.getClientRects().length
          ),
          removeVisible: Boolean(
            document.querySelector('.modal-overlay #new-ai-endpoint-list [data-endpoint-index="0"] [data-endpoint-remove]')?.getClientRects().length
          ),
          rowVisible: Boolean(
            document.querySelector('.modal-overlay #new-ai-endpoint-list [data-endpoint-index="1"] [data-endpoint-config]')?.getClientRects().length
          ),
        };
      })()`);
      await evalJs(
        "document.querySelector('.modal-overlay #new-ai-endpoint-add summary').click(); true"
      );
      await cdp.send('Emulation.clearDeviceMetricsOverride');
      await sleep(100);
      assert.ok(mobileSnap.overflow <= 1, `390px 不应出现横向滚动，实际溢出 ${mobileSnap.overflow}px`);
      assert.equal(mobileSnap.customOptionVisible, true, '390px 下「自定义类型」菜单项应可见');
      assert.equal(mobileSnap.removeVisible, true, '390px 下删除按钮应可见');
      assert.equal(mobileSnap.rowVisible, true, '390px 下第二行端点配置应可见');
      await evalJs(`(() => {
        const set = (selector, value) => {
          const el = document.querySelector(selector);
          el.value = value;
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        };
        set('.modal-overlay #new-name', 'UI 多端点对话模型');
        set('.modal-overlay #new-ai-model', 'ui-multi-model');
        set('.modal-overlay #new-ai-base-url', 'https://api.example.com');
        set('.modal-overlay #new-ai-key', 'ui-fake-key-created-multi');
        return true;
      })()`);
      await evalJs("document.querySelector('.modal-overlay [data-create]').click(); true");
      let multi = null;
      for (let i = 0; i < 100; i += 1) {
        const list = await pageFetch('/deck/api/resources');
        multi = (list.data?.items || []).find((item) => item.name === 'UI 多端点对话模型');
        if (multi) break;
        await sleep(150);
      }
      assert.ok(multi, 'UI 多端点创建失败：资源列表中没有该模型');
      assert.deepEqual(
        multi.ai.endpoints,
        [
          { type: 'anthropic', path: '/v1/messages', method: 'POST' },
          { type: 'openai', path: '/v1/chat/completions', method: 'POST' },
        ],
        '创建请求应携带两个端点'
      );

      // 创建后编辑器完整回显，刷新后仍一致。
      const editorEndpoints = () =>
        evalJs(`(() => {
          const rows = [...document.querySelectorAll('#ai-endpoint-list [data-endpoint-index]')];
          return rows.map((row) => ({
            type: row.querySelector('[data-endpoint-type]')?.value || '',
            config: row.querySelector('[data-endpoint-config]')?.value || '',
          }));
        })()`);
      await waitFor(
        'document.querySelectorAll("#ai-endpoint-list [data-endpoint-index]").length === 2',
        { label: '编辑页回显两个端点' }
      );
      await sleep(150);
      let echoed = await editorEndpoints();
      assert.deepEqual(echoed.map((item) => item.type), ['anthropic', 'openai']);
      assert.ok(echoed[0].config.includes('/v1/messages'));
      assert.ok(echoed[1].config.includes('/v1/chat/completions'));

      await navigate(
        `${base}/deck/?t=${Date.now()}#/r/${multi.id}`,
        'document.querySelectorAll("#ai-endpoint-list [data-endpoint-index]").length === 2'
      );
      await sleep(150);
      echoed = await editorEndpoints();
      assert.deepEqual(echoed.map((item) => item.type), ['anthropic', 'openai'], '刷新后端点回显应一致');

      assert.deepEqual(
        exceptions,
        [],
        `多端点创建/回显出现页面异常：${exceptions.join(' | ')}`
      );
      t.diagnostic('真实 Chrome 通过：8 类新建弹窗点击、UI 创建 embedding、7 场景切换/过滤/保存回显');
      t.diagnostic('真实 Chrome 通过：新建对话模型添加/删除/校验端点、创建并回显两个端点');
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
