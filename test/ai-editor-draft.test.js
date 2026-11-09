import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

/*
 * 1.34.1 回归：非对话模型编辑器的 draft 作用域（生产资源 181 fun-asr 报
 * `draft is not defined`）。
 *
 * 根因：renderTypeConfig() 只在 modelType === 'tts' 分支内声明
 * `const draft = typeConfigOf('tts')`；ASR/embedding/rerank/image/video/
 * moderation 走到函数末尾 `draft[field.key]` 时变量未声明，抛 ReferenceError，
 * 类型配置区为空、编辑器初始化中断。
 *
 * 本文件两层防退化：
 * 1. 静态契约（无浏览器也执行）：renderTypeConfig 内只有一处
 *    `const draft = typeConfigOf(modelType)`，位于 chat 早退之后、TTS 分支之前；
 *    TTS 分支不得再有 `typeConfigOf('tts')` 局部声明。
 * 2. 真实 Chrome：ASR 编辑器打开无异常/console.error，四字段回显、修改保存
 *    回读、连接测试成功；embedding/rerank/image/video/moderation 打开与字段
 *    渲染；embedding 保存回读与 390px 深浅色；TTS/chat 不回归。
 *
 * 缺 Chrome 时本用例直接失败（01-requirements FIX-06：新增 ASR/非对话用例
 * 不得 skip），交付环境需设置 CHROME_BIN 或安装 Playwright Chromium。
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const appJs = fs.readFileSync(new URL('../public/js/app.js', import.meta.url), 'utf8');

function sliceBetween(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  assert.notEqual(start, -1, `源码缺少 ${startMarker}`);
  const end = source.indexOf(endMarker, start + startMarker.length);
  assert.notEqual(end, -1, `源码缺少 ${endMarker}`);
  return source.slice(start, end);
}

/* ------------------------------ 静态契约 ------------------------------ */

test('renderTypeConfig：chat 早退后按 modelType 声明一次 draft，TTS 分支复用', () => {
  const body = sliceBetween(
    appJs,
    'const renderTypeConfig = () => {',
    'const renderTypeSummary = () => {'
  );

  const declarations = [...body.matchAll(/const draft = typeConfigOf\(([^)]*)\);/g)];
  assert.equal(declarations.length, 1, `renderTypeConfig 内 draft 声明应恰好一处，实际 ${declarations.length} 处`);
  assert.equal(declarations[0][1].trim(), 'modelType', 'draft 必须按当前 modelType 取，不能写死 tts');

  const chatReturn = body.indexOf("if (modelType === 'chat')");
  const ttsBranch = body.indexOf("if (modelType === 'tts')");
  assert.ok(chatReturn > -1, '缺少 chat 早退分支');
  assert.ok(ttsBranch > chatReturn, '缺少 TTS 分支或顺序异常');
  const declarationIndex = declarations[0].index;
  assert.ok(
    declarationIndex > chatReturn && declarationIndex < ttsBranch,
    'draft 声明必须在 chat 早退之后、TTS 分支之前，供 TTS 与非对话字段共用'
  );

  assert.equal(
    body.includes("typeConfigOf('tts')"),
    false,
    'TTS 分支不得再声明 typeConfigOf(\'tts\') 局部 draft'
  );
  assert.ok(body.includes('draft[field.key]'), '非对话字段必须继续使用 draft[field.key] 回显');
  assert.ok(body.includes('ttsProviderFieldsHtml(provider, draft'), 'TTS 动态字段必须复用同一 draft');
});

test('非对话类型字段 id 与 AI_TYPE_CONFIG_FIELDS 保持完整', () => {
  const expected = {
    asr: ['ai-type-languages', 'ai-type-formats', 'ai-type-diarization', 'ai-type-timestamps'],
    embedding: ['ai-type-dimensions', 'ai-type-max-input-tokens'],
    rerank: ['ai-type-max-documents'],
    image: ['ai-type-sizes', 'ai-type-max-images'],
    video: ['ai-type-durations', 'ai-type-sizes'],
    moderation: ['ai-type-categories'],
  };
  for (const [type, ids] of Object.entries(expected)) {
    assert.match(appJs, new RegExp(`\\n    ${type}: \\[`), `AI_TYPE_CONFIG_FIELDS 缺少 ${type}`);
    for (const id of ids) {
      assert.ok(appJs.includes(`id: '${id}'`), `${type} 缺少字段 ${id}`);
    }
  }
});

/* ------------------------------ 真实 Chrome ------------------------------ */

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

test(
  '真实 Chrome：ASR 与其余非对话编辑器不再 draft 未定义，TTS/chat 不回归',
  { timeout: 300_000 },
  async (t) => {
    assert.ok(
      chromePath,
      '未找到 Chrome；新增 ASR/非对话回归不允许 skip，请设置 CHROME_BIN 后重跑'
    );

    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-editor-draft-'));
    const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-editor-draft-profile-'));
    const exceptions = [];
    const consoleErrors = [];
    let mockServer = null;
    let server = null;
    let chrome = null;
    let cdp = null;
    let base = '';

    try {
      /* ---------- 1. 本地 mock 上游：ASR 连接测试返回 200 JSON ---------- */
      const mockRequests = [];
      let asrProbeCount = 0;
      mockServer = http.createServer((req, res) => {
        const chunks = [];
        req.on('data', (chunk) => chunks.push(chunk));
        req.on('end', () => {
          const url = String(req.url || '');
          mockRequests.push({
            url,
            contentType: String(req.headers['content-type'] || ''),
            bytes: Buffer.concat(chunks).length,
          });
          // 第一次 ASR 探测返回 200；第二次返回 500，用于验证连接测试失败提示。
          if (url.startsWith('/v1/audio/transcriptions')) {
            asrProbeCount += 1;
            if (asrProbeCount > 1) {
              const error = Buffer.from(JSON.stringify({ error: { message: 'mock asr failure' } }));
              res.writeHead(500, {
                'Content-Type': 'application/json',
                'Content-Length': error.length,
              });
              res.end(error);
              return;
            }
          }
          const body = Buffer.from(JSON.stringify({ text: '你好' }));
          res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': body.length });
          res.end(body);
        });
      });
      await new Promise((resolve, reject) => {
        mockServer.once('error', reject);
        mockServer.listen(0, '127.0.0.1', resolve);
      });
      const mockBase = `http://127.0.0.1:${mockServer.address().port}`;

      /* ---------- 2. 临时库种入 8 类模型 ---------- */
      process.env.DATA_DIR = dataDir;
      const { db, insertResource } = await import('../src/db.js');
      const seeded = {};
      const seedAiModel = (name, slug, modelType, endpointType, endpointPath, typeConfig, extra = {}) => {
        const resource = insertResource({
          slug,
          name,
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
            modelType,
            endpoints: [{ type: endpointType, path: endpointPath, method: 'POST' }],
            baseUrl: extra.baseUrl || 'https://models.example.com',
            model: extra.model || 'test-model',
            auth: 'none',
            allowPrivate: Boolean(extra.allowPrivate),
            capabilities: [],
            typeConfig,
            limits: {},
          },
        });
        assert.ok(resource?.id, `${name} 种子资源应创建成功`);
        return resource.id;
      };
      try {
        seeded.asr = seedAiModel(
          '编辑器草稿ASR',
          'editor-draft-asr',
          'asr',
          'audio-transcription',
          '/v1/audio/transcriptions',
          { languages: ['zh', 'en'], formats: ['mp3', 'wav'], diarization: true, timestamps: false },
          { baseUrl: mockBase, model: 'fun-asr', allowPrivate: true }
        );
        seeded.embedding = seedAiModel(
          '编辑器草稿Embedding',
          'editor-draft-embedding',
          'embedding',
          'embeddings',
          '/v1/embeddings',
          { dimensions: 1024, maxInputTokens: 8192 }
        );
        seeded.rerank = seedAiModel(
          '编辑器草稿Rerank',
          'editor-draft-rerank',
          'rerank',
          'jina-rerank',
          '/v1/rerank',
          { maxDocuments: 100 }
        );
        seeded.image = seedAiModel(
          '编辑器草稿Image',
          'editor-draft-image',
          'image',
          'image-generation',
          '/v1/images/generations',
          { sizes: ['1024x1024'], maxImages: 1 }
        );
        seeded.video = seedAiModel(
          '编辑器草稿Video',
          'editor-draft-video',
          'video',
          'openai-video',
          '/v1/videos',
          { durations: ['5'], sizes: ['1280x720'] }
        );
        seeded.moderation = seedAiModel(
          '编辑器草稿Moderation',
          'editor-draft-moderation',
          'moderation',
          'moderation',
          '/v1/moderations',
          { categories: ['hate'] }
        );
        seeded.tts = seedAiModel(
          '编辑器草稿TTS',
          'editor-draft-tts',
          'tts',
          'audio-speech',
          '/v1/audio/speech',
          { provider: 'openai', defaultVoice: 'alloy', format: 'mp3' }
        );
        seeded.chat = seedAiModel(
          '编辑器草稿Chat',
          'editor-draft-chat',
          'chat',
          'openai',
          '/v1/chat/completions',
          {}
        );
      } finally {
        db.close();
      }

      /* ---------- 3. 启动临时服务 + 真实 Chrome ---------- */
      const port = await freePort();
      base = `http://127.0.0.1:${port}`;
      server = spawn(process.execPath, ['--no-warnings', 'server.js'], {
        cwd: root,
        env: {
          ...process.env,
          DATA_DIR: dataDir,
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
      cdp.on('Runtime.consoleAPICalled', (params) => {
        if (params.type !== 'error') return;
        consoleErrors.push(
          (params.args || [])
            .map((arg) => arg.value ?? arg.description ?? arg.type ?? '')
            .join(' ')
            .trim() || 'console.error'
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

      const findResource = async (id) => {
        const list = await pageFetch('/deck/api/resources');
        return (list.data?.items || []).find((item) => item.id === id) || null;
      };

      const waitForResourceConfig = async (id, predicate, label) => {
        let found = null;
        for (let i = 0; i < 120; i += 1) {
          found = await findResource(id);
          if (found && predicate(found.ai?.typeConfig || {})) return found;
          await sleep(150);
        }
        const debug = await evalJs(`(() => ({
          formError: document.querySelector('#ai-form-error')?.textContent || '',
          formErrorHidden: Boolean(document.querySelector('#ai-form-error')?.hidden),
          saveState: document.querySelector('#ai-save-state')?.textContent || ''
        }))()`);
        assert.fail(`等待 ${label} 保存超时：${JSON.stringify(debug)}；${JSON.stringify(found?.ai?.typeConfig)}`);
      };

      const openEditor = async (id, waitSelector, label) => {
        const exceptionsBefore = exceptions.length;
        const consoleBefore = consoleErrors.length;
        await navigate(`${base}/deck/?t=${Date.now()}#/r/${id}`);
        // 编辑器渲染异常会被 app.js 的 render() try/catch 转成 toast，
        // 这里在等待字段就绪的同时优先暴露根因，避免只报超时。
        const startedAt = Date.now();
        let ready = false;
        let lastToast = '';
        while (Date.now() - startedAt < 15_000) {
          ready = await evalJs(`Boolean(${waitSelector})`);
          if (ready) break;
          lastToast = await evalJs(`(() => {
            return [...document.querySelectorAll('.toast .toast-text')]
              .map((el) => el.textContent.trim())
              .filter(Boolean)
              .join(' | ');
          })()`);
          if (/draft is not defined/.test(lastToast)) {
            assert.fail(`${label}：出现 draft is not defined（${lastToast}）`);
          }
          await sleep(100);
        }
        assert.ok(
          ready,
          `${label}：等待 ${waitSelector} 超时${lastToast ? `；页面提示：${lastToast}` : ''}`
        );
        await sleep(250);
        const html = await evalJs('document.documentElement.outerHTML');
        assert.equal(
          html.includes('draft is not defined'),
          false,
          `${label}：页面仍出现 draft is not defined`
        );
        assert.deepEqual(
          exceptions.slice(exceptionsBefore),
          [],
          `${label}：出现页面异常 ${exceptions.slice(exceptionsBefore).join(' | ')}`
        );
        assert.deepEqual(
          consoleErrors.slice(consoleBefore),
          [],
          `${label}：出现 console.error ${consoleErrors.slice(consoleBefore).join(' | ')}`
        );
        return { exceptionsBefore, consoleBefore };
      };

      /* ---------- 4. 登录 ---------- */
      const username = 'uieditor';
      const password = 'ui-editor-password-123';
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

      /* ---------- 5. ASR：打开、字段回显、修改保存、回读、连接测试 ---------- */
      await openEditor(
        seeded.asr,
        "document.querySelector('#ai-type-languages')",
        'ASR 编辑器'
      );
      const asrSnapshot = () =>
        evalJs(`(() => {
          const config = document.querySelector('#ai-type-config');
          const chip = (key) => [...document.querySelectorAll('[data-tc-format][data-tc-key="' + key + '"]')];
          return {
            title: config?.querySelector('#ai-type-config-title')?.textContent || '',
            languages: document.querySelector('#ai-type-languages')?.value ?? null,
            formatOptions: chip('formats').map((el) => el.dataset.tcFormat),
            formatOn: chip('formats').filter((el) => el.classList.contains('on')).map((el) => el.dataset.tcFormat),
            diarization: Boolean(document.querySelector('#ai-type-diarization')?.checked),
            timestamps: Boolean(document.querySelector('#ai-type-timestamps')?.checked),
            fieldIds: [
              ['languages', () => document.querySelector('#ai-type-languages')],
              ['formats', () => document.querySelector('[data-tc-key="formats"]')],
              ['diarization', () => document.querySelector('#ai-type-diarization')],
              ['timestamps', () => document.querySelector('#ai-type-timestamps')],
            ]
              .filter(([, find]) => Boolean(find()))
              .map(([key]) => key),
          };
        })()`);

      let snap = await asrSnapshot();
      assert.match(snap.title, /语音识别/, `ASR 类型配置标题异常：${snap.title}`);
      assert.deepEqual(snap.fieldIds, ['languages', 'formats', 'diarization', 'timestamps']);
      assert.equal(snap.languages, 'zh, en');
      assert.deepEqual(snap.formatOptions, ['mp3', 'wav', 'm4a', 'webm', 'ogg', 'flac']);
      assert.deepEqual(snap.formatOn, ['mp3', 'wav']);
      assert.equal(snap.diarization, true);
      assert.equal(snap.timestamps, false);

      // 非法输入：>50 项 / 单项 >64 字符必须保存前给出可读错误，且不写库。
      const tooManyLanguages = Array.from({ length: 51 }, (_, index) => `l${index}`).join(', ');
      await setValue('#ai-type-languages', tooManyLanguages);
      await evalJs("document.querySelector('#ai-save').click(); true");
      await waitFor(
        'document.querySelector("#ai-form-error") && !document.querySelector("#ai-form-error").hidden && document.querySelector("#ai-form-error").textContent.includes("最多 50 项")',
        { label: 'ASR languages 超限错误' }
      );
      await setValue('#ai-type-languages', `zh, ${'a'.repeat(65)}`);
      await evalJs("document.querySelector('#ai-save').click(); true");
      await waitFor(
        'document.querySelector("#ai-form-error") && document.querySelector("#ai-form-error").textContent.includes("每一项不能超过 64 个字符")',
        { label: 'ASR languages 单项超长错误' }
      );
      const unchangedAsr = await findResource(seeded.asr);
      assert.deepEqual(
        unchangedAsr.ai.typeConfig.languages,
        ['zh', 'en'],
        '非法 languages 不得写入资源'
      );

      // 修改：languages 追加 ja、formats 增选 m4a、两个开关反转。
      await setValue('#ai-type-languages', 'zh, en, ja');
      await evalJs("document.querySelector('[data-tc-format=\"m4a\"]').click(); true");
      await evalJs(`(() => {
        document.querySelector('#ai-type-diarization').click();
        document.querySelector('#ai-type-timestamps').click();
        return true;
      })()`);
      await evalJs("document.querySelector('#ai-save').click(); true");
      const savedAsr = await waitForResourceConfig(
        seeded.asr,
        (config) => Array.isArray(config.languages) && config.languages.includes('ja'),
        'ASR'
      );
      assert.deepEqual(savedAsr.ai.typeConfig.languages, ['zh', 'en', 'ja']);
      assert.deepEqual(
        [...savedAsr.ai.typeConfig.formats].sort(),
        ['m4a', 'mp3', 'wav'],
        'formats 增选应保存'
      );
      assert.equal(savedAsr.ai.typeConfig.diarization, false);
      assert.equal(savedAsr.ai.typeConfig.timestamps, true);
      assert.deepEqual(savedAsr.ai.endpoints, [
        { type: 'audio-transcription', path: '/v1/audio/transcriptions', method: 'POST' },
      ]);

      // 重新打开回显一致。
      await openEditor(
        seeded.asr,
        "document.querySelector('#ai-type-languages')",
        'ASR 保存后重开'
      );
      snap = await asrSnapshot();
      assert.equal(snap.languages, 'zh, en, ja');
      assert.deepEqual(snap.formatOn, ['mp3', 'wav', 'm4a']);
      assert.equal(snap.diarization, false);
      assert.equal(snap.timestamps, true);

      // 连接测试可点：真实请求经服务端打本地 mock 上游，返回 200 成功提示。
      assert.equal(
        await evalJs("document.querySelector('#ai-test').disabled"),
        false,
        'ASR 连接测试按钮不应禁用'
      );
      await evalJs("document.querySelector('#ai-test').click(); true");
      await waitFor('document.querySelector("#ai-test-result.ok")', {
        label: 'ASR 连接测试成功提示',
      });
      const asrTestText = await evalJs('document.querySelector("#ai-test-result").textContent');
      assert.match(asrTestText, /连接成功/, `ASR 连接测试提示异常：${asrTestText}`);
      const asrProbe = mockRequests.find((item) => item.url === '/v1/audio/transcriptions');
      assert.ok(asrProbe, `ASR 连接测试未打到 mock 上游：${JSON.stringify(mockRequests)}`);
      assert.match(asrProbe.contentType, /^multipart\/form-data/, asrProbe.contentType);
      assert.ok(asrProbe.bytes > 0, 'ASR 连接测试应发送探针音频');

      // 再测一次：mock 返回 500，页面显示可读错误且不崩溃（不修改表单、不写库）。
      await evalJs("document.querySelector('#ai-test').click(); true");
      await waitFor('document.querySelector("#ai-test-result.error")', {
        label: 'ASR 连接测试失败提示',
      });
      const asrErrorText = await evalJs('document.querySelector("#ai-test-result").textContent');
      assert.match(asrErrorText, /测试失败/, `ASR 连接测试失败提示异常：${asrErrorText}`);

      // 390px 与深浅色：四个字段可见、无横向滚动。
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 390,
        height: 844,
        deviceScaleFactor: 2,
        mobile: true,
      });
      await sleep(250);
      const asrResponsive = await evalJs(`(() => {
        const root = document.documentElement;
        const visible = (selector) => Boolean(document.querySelector(selector)?.getClientRects().length);
        return {
          overflow: root.scrollWidth - root.clientWidth,
          visible: [
            '#ai-type-languages',
            '[data-tc-key="formats"]',
            '#ai-type-diarization',
            '#ai-type-timestamps',
          ].every(visible),
        };
      })()`);
      assert.equal(asrResponsive.visible, true, '390px 下 ASR 四字段应全部可见');
      assert.ok(asrResponsive.overflow <= 1, `390px ASR 不应横向滚动，实际 ${asrResponsive.overflow}px`);
      for (const theme of ['light', 'dark']) {
        await evalJs(`window.__subdeckApplyTheme('${theme}'); true`);
        await sleep(120);
        const themeSnap = await evalJs(`(() => ({
          resolved: document.documentElement.dataset.theme,
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          languagesVisible: Boolean(document.querySelector('#ai-type-languages')?.getClientRects().length),
        }))()`);
        assert.equal(themeSnap.resolved, theme);
        assert.equal(themeSnap.languagesVisible, true, `${theme} 主题下 ASR 字段应可见`);
        assert.ok(themeSnap.overflow <= 1, `${theme} 主题 390px ASR 不应横向滚动`);
      }
      await cdp.send('Emulation.clearDeviceMetricsOverride');
      await sleep(120);

      /* ---------- 6. 其余非对话类型：打开与字段渲染 ---------- */
      for (const [type, selectors] of [
        ['rerank', ['#ai-type-max-documents']],
        ['image', ['#ai-type-sizes', '#ai-type-max-images']],
        ['moderation', ['#ai-type-categories']],
      ]) {
        await openEditor(
          seeded[type],
          `document.querySelector('${selectors[0]}')`,
          `${type} 编辑器`
        );
        for (const selector of selectors) {
          assert.ok(
            await evalJs(`Boolean(document.querySelector('${selector}'))`),
            `${type} 编辑器缺少 ${selector}`
          );
        }
      }

      // video：字段渲染；连接测试仅显示可读提示，不发请求、不崩溃。
      await openEditor(
        seeded.video,
        "document.querySelector('#ai-type-durations')",
        'video 编辑器'
      );
      assert.ok(await evalJs("Boolean(document.querySelector('#ai-type-sizes'))"), 'video 缺少 sizes 字段');
      await evalJs("document.querySelector('#ai-test').click(); true");
      await waitFor(
        'document.querySelector("#ai-test-result") && !document.querySelector("#ai-test-result").hidden',
        { label: 'video 连接测试提示' }
      );
      const videoTestText = await evalJs('document.querySelector("#ai-test-result").textContent');
      assert.match(videoTestText, /视频类型暂不支持连接测试/, videoTestText);
      assert.equal(
        mockRequests.some((item) => item.url.includes('video')),
        false,
        'video 连接测试不应发请求'
      );

      // embedding：修改保存回读 + 390px 深浅色无横向滚动。
      await openEditor(
        seeded.embedding,
        "document.querySelector('#ai-type-dimensions')",
        'embedding 编辑器'
      );
      const embeddingSnapshot = () =>
        evalJs(`(() => ({
          dimensions: document.querySelector('#ai-type-dimensions')?.value ?? null,
          maxInputTokens: document.querySelector('#ai-type-max-input-tokens')?.value ?? null,
        }))()`);
      let embeddingSnap = await embeddingSnapshot();
      assert.equal(embeddingSnap.dimensions, '1024');
      assert.equal(embeddingSnap.maxInputTokens, '8192');
      await setValue('#ai-type-dimensions', '768');
      await setValue('#ai-type-max-input-tokens', '4096');
      await evalJs("document.querySelector('#ai-save').click(); true");
      const savedEmbedding = await waitForResourceConfig(
        seeded.embedding,
        (config) => config.dimensions === 768 && config.maxInputTokens === 4096,
        'embedding'
      );
      assert.equal(savedEmbedding.ai.typeConfig.dimensions, 768);
      assert.equal(savedEmbedding.ai.typeConfig.maxInputTokens, 4096);
      await openEditor(
        seeded.embedding,
        "document.querySelector('#ai-type-dimensions')",
        'embedding 保存后重开'
      );
      embeddingSnap = await embeddingSnapshot();
      assert.equal(embeddingSnap.dimensions, '768', 'embedding 保存后应回显新维度');

      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 390,
        height: 844,
        deviceScaleFactor: 2,
        mobile: true,
      });
      await sleep(250);
      for (const theme of ['light', 'dark']) {
        await evalJs(`window.__subdeckApplyTheme('${theme}'); true`);
        await sleep(120);
        const themeSnap = await evalJs(`(() => ({
          resolved: document.documentElement.dataset.theme,
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          dimensionsVisible: Boolean(document.querySelector('#ai-type-dimensions')?.getClientRects().length),
          maxInputTokensVisible: Boolean(document.querySelector('#ai-type-max-input-tokens')?.getClientRects().length),
        }))()`);
        assert.equal(themeSnap.resolved, theme);
        assert.equal(themeSnap.dimensionsVisible, true, `${theme} 主题 embedding 维度字段应可见`);
        assert.equal(themeSnap.maxInputTokensVisible, true, `${theme} 主题 embedding tokens 字段应可见`);
        assert.ok(themeSnap.overflow <= 1, `${theme} 主题 390px embedding 不应横向滚动`);
      }
      await cdp.send('Emulation.clearDeviceMetricsOverride');
      await sleep(120);

      /* ---------- 7. TTS 与对话不回归 ---------- */
      await openEditor(
        seeded.tts,
        "document.querySelector('#ai-tts-provider')",
        'TTS 编辑器'
      );
      const ttsSnap = await evalJs(`(() => {
        const select = document.querySelector('#ai-tts-provider');
        return {
          provider: select?.value || '',
          options: [...(select?.options || [])].map((option) => option.value),
          voice: document.querySelector('#ai-type-tts-default-voice')?.value ?? null,
          format: document.querySelector('#ai-type-tts-format')?.value ?? null,
          fieldsProvider: document.querySelector('#ai-tts-provider-fields')?.dataset.ttsProviderFields || '',
          summary: document.querySelector('#ai-type-summary')?.textContent || '',
        };
      })()`);
      assert.equal(ttsSnap.provider, 'openai');
      assert.deepEqual(ttsSnap.options, [
        '',
        'openai',
        'azure',
        'volcengine-v1',
        'volcengine-v3',
        'minimax',
      ]);
      assert.equal(ttsSnap.fieldsProvider, 'openai');
      assert.equal(ttsSnap.voice, 'alloy');
      assert.equal(ttsSnap.format, 'mp3');
      assert.match(ttsSnap.summary, /短文本合成（你好）/, 'TTS 连接测试/试听骨架应保留');

      await openEditor(
        seeded.chat,
        "document.querySelector('#ai-type-config')",
        'chat 编辑器'
      );
      const chatSnap = await evalJs(`(() => ({
        configText: document.querySelector('#ai-type-config')?.textContent || '',
        thinkingHidden: Boolean(document.querySelector('#ai-thinking-field')?.hidden),
        hasTypeConfigFields: Boolean(document.querySelector('#ai-type-config .ai-type-config-grid')),
      }))()`);
      assert.match(chatSnap.configText, /对话类型没有专属配置/, chatSnap.configText);
      assert.equal(chatSnap.hasTypeConfigFields, false, 'chat 不应渲染非对话类型字段');
      assert.equal(chatSnap.thinkingHidden, false, 'chat 应显示思考模式字段');

      /* ---------- 8. 全程零异常、零 console.error ---------- */
      assert.deepEqual(exceptions, [], `页面出现异常：${exceptions.join(' | ')}`);
      assert.deepEqual(consoleErrors, [], `页面出现 console.error：${consoleErrors.join(' | ')}`);
      t.diagnostic(
        '真实 Chrome 通过：ASR 四字段回显/保存回读/连接测试 200/390px 深浅色；embedding 保存回读；rerank/image/video/moderation 打开；TTS/chat 不回归；异常 0、console.error 0'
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
      if (mockServer) {
        await new Promise((resolve) => {
          mockServer.close(() => resolve());
        });
      }
      fs.rmSync(dataDir, { recursive: true, force: true });
      fs.rmSync(profileDir, { recursive: true, force: true });
    }
  }
);
