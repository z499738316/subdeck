import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import test from 'node:test';

/*
 * 1.32.2 回归：AI 助手页 721–900px 头部断点盲区。
 *
 * 根因：全局 @media (max-width:900px) 把 .page-actions 设为 width:100%、按钮
 * 设为 flex:1 1 auto，而纵向头部只在 ≤720px 生效。该区间头部仍横排，操作区
 * 撑满整行后把 .page-title 压到中文 min-content（标题/说明逐字竖排），并让
 * 页面横向溢出、聊天工作区被挤扁。
 *
 * 本文件两层防退化：
 * 1. 静态 CSS 契约（无浏览器也执行）：721–900px 规则存在、全部限定在
 *    .ai-page-head/.ai-page-actions 作用域、全局 900/720 断点与 ≤720 AI 规则
 *    逐字未改、DOM 契约不变。
 * 2. 真实 Chrome 几何（无 Chrome 时 skip，与 versions.test.js 同方式）：
 *    721/768/820/900 头部/工作区阈值、390/1440 零回归 A/B、820 删除规则后
 *    缺陷可复现。
 */

const rawCss = fs.readFileSync(new URL('../public/css/app.css', import.meta.url), 'utf8');
const appJs = fs.readFileSync(new URL('../public/js/app.js', import.meta.url), 'utf8');
const aiJs = fs.readFileSync(new URL('../public/js/ai.js', import.meta.url), 'utf8');

const HEAD_MEDIA = 'screen and (min-width: 721px) and (max-width: 900px)';
const NARROW_MEDIA = '(max-width: 720px)';
const GLOBAL_WIDE_MEDIA = '(max-width: 900px)';

const css = rawCss.replace(/\/\*[\s\S]*?\*\//g, '');

/* ------------------------------ 静态 CSS 解析 ------------------------------ */

function findClosingBrace(source, open) {
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function mediaBlocks(condition) {
  const marker = `@media ${condition} {`;
  const blocks = [];
  let from = 0;
  for (;;) {
    const start = css.indexOf(marker, from);
    if (start === -1) break;
    const end = findClosingBrace(css, start);
    assert.notEqual(end, -1, `@media ${condition} 大括号不平衡`);
    blocks.push(css.slice(start, end + 1));
    from = end + 1;
  }
  return blocks;
}

function ruleMap(block) {
  const body = block.slice(block.indexOf('{') + 1, block.lastIndexOf('}'));
  const rules = new Map();
  for (const match of body.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = match[1].trim().replace(/\s+/g, ' ');
    rules.set(selector, match[2].replace(/\s+/g, ' ').trim());
  }
  return rules;
}

function declaration(block, selector) {
  const value = ruleMap(block).get(selector);
  assert.ok(value, `缺少规则 ${selector}`);
  return value;
}

function px(declarations, property) {
  const match = declarations.match(new RegExp(`(?:^|;)\\s*${property}\\s*:\\s*([\\d.]+)px`));
  assert.ok(match, `缺少 ${property} px 值：${declarations}`);
  return Number(match[1]);
}

function aiHeadBlock() {
  const blocks = mediaBlocks(HEAD_MEDIA).filter((block) => ruleMap(block).has('.ai-page-head'));
  assert.equal(blocks.length, 1, `应恰好有一个 @media ${HEAD_MEDIA} 的 AI 助手页头部规则块`);
  return blocks[0];
}

/* ------------------------------ 静态契约测试 ------------------------------ */

test('721–900px AI 助手页头部：标题单行、说明可读、按钮自然宽度', () => {
  const block = aiHeadBlock();

  const head = declaration(block, '.ai-page-head');
  assert.match(head, /flex-wrap: wrap/, '头部需允许按钮组整体换行');
  assert.match(head, /align-items: flex-start/);
  assert.match(head, /gap: 16px/);

  const title = declaration(block, '.ai-page-head .page-title');
  assert.match(title, /flex: 1 1 360px/, '标题需要明确 flex 基准，避免被压到 min-content');
  assert.ok(px(title, 'min-width') >= 300, '标题宽度下限必须 ≥300px（验收 AC-1）');
  assert.match(
    declaration(block, '.ai-page-head .page-title h1'),
    /white-space: nowrap/,
    '标题必须结构上单行，杜绝逐字竖排'
  );

  const actions = declaration(block, '.ai-page-head .ai-page-actions');
  assert.match(actions, /flex: none/, '操作区不得被拉伸');
  assert.match(actions, /flex-wrap: nowrap/, '按钮组按自然宽度单行排列');
  assert.match(actions, /width: auto/, '必须复位全局 900 断点的 width:100%');
  assert.match(actions, /margin-left: auto/, '按钮组右对齐');

  const button = declaration(block, '.ai-page-head .ai-page-actions .btn');
  assert.match(button, /flex: 0 0 auto/, '按钮不得伸缩或被均分');
  assert.match(button, /width: auto/);

  assert.doesNotMatch(block, /!important/, '新增规则不应依赖 !important');
  assert.doesNotMatch(
    block,
    /(?:^|[;{\s])(?:color|background|border|box-shadow|fill|stroke|outline)[a-z-]*\s*:/,
    '新增规则只做布局，不应包含颜色/背景/边框声明'
  );
});

test('新增 721–900px AI 规则全部限定在 .ai-page-head / .ai-page-actions 作用域', () => {
  const block = aiHeadBlock();
  for (const selector of ruleMap(block).keys()) {
    for (const part of selector.split(',')) {
      assert.ok(
        part.trim().startsWith('.ai-page-head'),
        `规则选择器越界：${part.trim()}（必须以 .ai-page-head 前缀限定）`
      );
    }
  }
  assert.match(block, /^@media screen and \(min-width: 721px\) and \(max-width: 900px\) \{/);
});

test('全局 900/720 断点与 ≤720 AI 规则未被改写', () => {
  const wide = mediaBlocks(GLOBAL_WIDE_MEDIA).find((block) => ruleMap(block).has('.page-actions'));
  assert.ok(wide, '全局 900px 断点的 .page-actions 规则不应被删除');
  assert.match(declaration(wide, '.page-actions'), /width: 100%/);
  assert.match(
    declaration(wide, '.page-actions .btn'),
    /flex: 1 1 auto/,
    '全局 900px 按钮规则必须保持原样'
  );

  const narrow = mediaBlocks(NARROW_MEDIA).find((block) => ruleMap(block).has('.page-head'));
  assert.ok(narrow, '全局 720px 纵向头部规则不应被删除');
  assert.match(declaration(narrow, '.page-head'), /flex-direction: column/);
  assert.match(declaration(narrow, '.page-actions'), /width: 100%/);

  const aiNarrow = mediaBlocks(NARROW_MEDIA).find((block) => ruleMap(block).has('.ai-page-head'));
  assert.ok(aiNarrow, '≤720px AI 助手页头部覆盖块不得删除');
  assert.match(declaration(aiNarrow, '.ai-page-head'), /gap: 12px/);
  assert.match(declaration(aiNarrow, '.ai-page-head'), /margin-bottom: 12px/);
  assert.match(declaration(aiNarrow, '.ai-page-actions'), /align-items: center/);
  assert.match(
    declaration(aiNarrow, '.page.ai-page-mode'),
    /padding: 20px 14px 14px/,
    '≤720px AI 页内边距不得改动'
  );
  assert.match(declaration(aiNarrow, '.ai-workspace'), /border-radius: 16px/);

  assert.equal(css.includes('(min-width: 720px) and (max-width: 900px)'), false);
  assert.equal(css.includes('(min-width: 721px) and (max-width: 901px)'), false);
});

test('AI 助手页 DOM 契约不变：标题/说明/三个操作元素与工作区挂载点', () => {
  assert.match(appJs, /<header class="page-head ai-page-head">/);
  assert.match(appJs, /<div class="page-title">\s*<h1>AI 助手<\/h1>\s*<p>/);
  assert.match(appJs, /<div class="page-actions ai-page-actions">/);
  assert.match(appJs, /class="status-pill \$\{configured \? 'on' : ''\}"/);
  assert.match(appJs, /id="ai-page-clear"/);
  assert.match(appJs, /id="ai-page-settings"/);
  assert.match(appJs, /page\.classList\.add\('ai-page-mode'\)/);
  assert.match(appJs, /mountAiAssistant\(page\.querySelector\('\.ai-page-mount'\)/);
  assert.match(
    aiJs,
    /screen\.className = inline \? 'ai-workspace' : 'ai-screen'/,
    'AI 工作区容器类名不得改动'
  );
  assert.match(aiJs, /<div class="ai-scroll">/);
  assert.match(aiJs, /<div class="ai-body">/);
  assert.match(aiJs, /<div class="ai-compose-wrap">/);
  assert.match(aiJs, /<div class="ai-input-wrap">/);
});

/* ------------------------------ Chrome / CDP 工具 ------------------------------ */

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

const svgIcon =
  '<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>';

/*
 * 用真实 app.css + app.js 的 AI 助手页 DOM 结构搭最小页面：
 * .shell > .main > .mobile-bar + #page.page.ai-page-mode + .app-footer。
 * 不启动服务、不读 DATA_DIR，测试只依赖样式与结构。
 */
function harnessHtml() {
  const tasks = [
    ['chat', '问答'],
    ['diagnose', '诊断'],
    ['generate_source', '生成源'],
  ]
    .map(
      ([value, label], index) =>
        `<button type="button" class="ai-task-option" data-ai-task="${value}" aria-pressed="${
          index === 0 ? 'true' : 'false'
        }">${label}</button>`
    )
    .join('');
  return `<!doctype html>
<html lang="zh-CN" data-theme="dark">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>${rawCss}</style>
<style>*,*::before,*::after{animation:none!important;transition:none!important}</style>
</head>
<body>
<div class="shell">
  <aside class="sidebar" id="sidebar">
    <div class="brand">
      <span class="brand-name">Sub-Deck</span>
      <span class="brand-version">v1.32.2</span>
    </div>
    <nav class="nav">
      <button type="button" class="nav-item active"><span class="nav-icon">${svgIcon}</span><span class="nav-text"><strong>AI 助手</strong><small>生成与修改配置</small></span></button>
    </nav>
  </aside>
  <div class="sidebar-backdrop"></div>
  <main class="main">
    <div class="mobile-bar">
      <button type="button" class="icon-btn" aria-label="打开菜单">${svgIcon}</button>
      <button type="button" class="mobile-brand"><span>Sub-Deck</span><span class="mobile-version">v1.32.2</span></button>
      <button type="button" class="icon-btn" aria-label="设置">${svgIcon}</button>
    </div>
    <div id="page" class="page ai-page-mode">
      <div class="page-inner ai-page">
        <header class="page-head ai-page-head">
          <div class="page-title">
            <h1>AI 助手</h1>
            <p>描述你需要的配置，AI 会给出完整内容，确认后创建资源。对话会自动保存在当前浏览器中。</p>
          </div>
          <div class="page-actions ai-page-actions">
            <span class="status-pill on">已配置</span>
            <button type="button" class="btn ghost" id="ai-page-clear">${svgIcon}<span>清空对话</span></button>
            <button type="button" class="btn ghost" id="ai-page-settings">${svgIcon}<span>AI 设置</span></button>
          </div>
        </header>
        <section class="ai-page-mount" aria-label="AI 对话">
          <div class="ai-workspace">
            <div class="ai-scroll">
              <div class="ai-body">
                <div class="ai-messages">
                  <div class="ai-empty">
                    <div class="ai-empty-icon">${svgIcon}</div>
                    <h3>描述你需要的配置</h3>
                    <p>粘贴视频网站或采集接口，AI 会抓取分析、生成 TVBox 源；也可以直接描述需要的配置。</p>
                  </div>
                </div>
              </div>
            </div>
            <div class="ai-compose-wrap">
              <div class="ai-compose">
                <div class="ai-task-row">
                  <span class="ai-task-title">任务</span>
                  <div class="ai-task-picker" role="group" aria-label="任务">${tasks}</div>
                  <div class="ai-task-hint">最多 6 轮 / 12 次工具调用</div>
                </div>
                <div class="ai-suggestions"></div>
                <div class="ai-input-wrap">
                  <textarea data-ai-input rows="1" placeholder="粘贴视频网站、采集接口，或询问资源、聚合、日志情况…"></textarea>
                  <button type="button" class="btn primary" data-ai-send title="发送">${svgIcon}</button>
                </div>
                <div class="ai-hint">Enter 发送 · Shift + Enter 换行 · AI 会抓取网页并探测接口，提案确认后才会写入</div>
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>
    <footer class="app-footer">Copyright © 2026 Sub-Deck · 备案信息</footer>
  </main>
</div>
</body>
</html>`;
}

const MEASURE_JS = `(() => {
  const rect = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
  };
  const overlapArea = (a, b) => {
    if (!a || !b) return 0;
    const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
    const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    return w > 0 && h > 0 ? w * h : 0;
  };
  const page = document.querySelector('#page');
  const pageStyle = getComputedStyle(page);
  const head = document.querySelector('.ai-page-head');
  const headStyle = getComputedStyle(head);
  const title = document.querySelector('.ai-page-head .page-title');
  const titleStyle = getComputedStyle(title);
  const desc = document.querySelector('.ai-page-head .page-title p');
  const h1 = document.querySelector('.ai-page-head .page-title h1');
  const range = document.createRange();
  range.selectNodeContents(h1);
  const lineRects = [...range.getClientRects()].map((r) => ({
    left: r.left,
    top: r.top,
    right: r.right,
    bottom: r.bottom,
    width: r.width,
    height: r.height,
  }));
  const actions = document.querySelector('.ai-page-actions');
  const actionsStyle = getComputedStyle(actions);
  const buttons = [...actions.querySelectorAll('.btn')];
  const pill = actions.querySelector('.status-pill');
  const workspace = document.querySelector('.ai-workspace');
  const aiBody = document.querySelector('.ai-workspace .ai-body');
  const composeWrap = document.querySelector('.ai-workspace .ai-compose-wrap');
  const inputWrap = document.querySelector('.ai-input-wrap');
  const textarea = document.querySelector('.ai-input-wrap textarea');
  textarea.focus();
  const focusable = document.activeElement === textarea;
  textarea.blur();
  const pageRect = rect(page);
  return {
    viewport: { width: innerWidth, height: innerHeight },
    docScrollWidth: document.documentElement.scrollWidth,
    page: {
      ...pageRect,
      scrollWidth: page.scrollWidth,
      clientWidth: page.clientWidth,
      paddingLeft: parseFloat(pageStyle.paddingLeft),
      paddingRight: parseFloat(pageStyle.paddingRight),
      paddingTop: parseFloat(pageStyle.paddingTop),
      paddingBottom: parseFloat(pageStyle.paddingBottom),
      contentLeft: pageRect.left + parseFloat(pageStyle.paddingLeft),
      contentRight: pageRect.right - parseFloat(pageStyle.paddingRight),
    },
    head: { ...rect(head), flexDirection: headStyle.flexDirection, flexWrap: headStyle.flexWrap },
    title: {
      ...rect(title),
      minWidth: titleStyle.minWidth,
      flexGrow: titleStyle.flexGrow,
      flexBasis: titleStyle.flexBasis,
    },
    desc: { ...rect(desc), scrollWidth: desc.scrollWidth, clientWidth: desc.clientWidth },
    h1: {
      ...rect(h1),
      lineCount: lineRects.length,
      lineRects,
      text: h1.textContent.trim(),
      fontSize: parseFloat(getComputedStyle(h1).fontSize),
    },
    actions: {
      ...rect(actions),
      flexWrap: actionsStyle.flexWrap,
      flexGrow: actionsStyle.flexGrow,
      flexShrink: actionsStyle.flexShrink,
      childCount: actions.children.length,
    },
    pill: rect(pill),
    buttons: buttons.map((button) => ({
      ...rect(button),
      text: button.textContent.trim(),
      flexGrow: getComputedStyle(button).flexGrow,
    })),
    overlapTitleActions: overlapArea(rect(title), rect(actions)),
    workspace: rect(workspace),
    aiBody: rect(aiBody),
    composeWrap: {
      ...rect(composeWrap),
      scrollWidth: composeWrap.scrollWidth,
      clientWidth: composeWrap.clientWidth,
    },
    inputWrap: rect(inputWrap),
    focusable,
  };
})()`;

const SNAPSHOT_FIELDS = [
  'head',
  'title',
  'desc',
  'actions',
  'pill',
  'workspace',
  'aiBody',
  'composeWrap',
  'inputWrap',
];

function assertRectDiff(label, before, after, tolerance) {
  for (const field of SNAPSHOT_FIELDS) {
    for (const key of ['left', 'top', 'right', 'bottom', 'width', 'height']) {
      const delta = Math.abs(after[field][key] - before[field][key]);
      assert.ok(
        delta <= tolerance,
        `${label}：${field}.${key} 差异 ${delta.toFixed(2)}px 超过 ${tolerance}px`
      );
    }
  }
  for (const [index, button] of after.buttons.entries()) {
    const beforeButton = before.buttons[index];
    for (const key of ['left', 'top', 'right', 'bottom', 'width', 'height']) {
      const delta = Math.abs(button[key] - beforeButton[key]);
      assert.ok(
        delta <= tolerance,
        `${label}：按钮 ${index + 1}.${key} 差异 ${delta.toFixed(2)}px 超过 ${tolerance}px`
      );
    }
  }
  assert.ok(
    Math.abs(after.docScrollWidth - before.docScrollWidth) <= tolerance,
    `${label}：文档 scrollWidth 差异超过 ${tolerance}px`
  );
  assert.ok(
    Math.abs(after.page.scrollWidth - before.page.scrollWidth) <= tolerance &&
      Math.abs(after.page.clientWidth - before.page.clientWidth) <= tolerance,
    `${label}：#page 滚动/可视宽度差异超过 ${tolerance}px`
  );
}

async function launchBrowser(t) {
  const chromePath = findChrome();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-head-profile-'));
  const consoleErrors = [];
  const exceptions = [];
  const debugPort = await freePort();
  const chrome = spawn(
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

  const cleanup = async () => {
    cdp?.close();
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
    fs.rmSync(profileDir, { recursive: true, force: true });
  };

  let cdp = null;
  try {
    let target = null;
    for (let i = 0; i < 200; i += 1) {
      try {
        const response = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
        if (response.ok) {
          const targets = await response.json();
          target = targets.find((item) => item.type === 'page' && item.webSocketDebuggerUrl);
          if (target) break;
        }
      } catch {
        /* 等待浏览器启动 */
      }
      await sleep(100);
      if (i === 199) throw new Error('Chrome DevTools 未就绪');
    }
    cdp = await CDP.connect(target.webSocketDebuggerUrl);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    cdp.on('Runtime.consoleAPICalled', (params) => {
      if (params.type === 'error') {
        consoleErrors.push(
          (params.args || [])
            .map((arg) => arg.value ?? arg.description ?? '')
            .join(' ')
        );
      }
    });
    cdp.on('Runtime.exceptionThrown', (params) => {
      exceptions.push(params.exceptionDetails?.exception?.description || 'exception');
    });

    const evalJs = async (expression) => {
      const result = await cdp.send('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
      });
      if (result.exceptionDetails) {
        throw new Error(
          result.exceptionDetails.exception?.description ||
            result.exceptionDetails.text ||
            'eval failed'
        );
      }
      return result.result.value;
    };

    const setViewport = async (width, height) => {
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width,
        height,
        deviceScaleFactor: 1,
        mobile: width <= 719,
      });
      await sleep(160);
    };

    const measure = async () => evalJs(MEASURE_JS);

    const loadHarness = async () => {
      await cdp.send('Page.navigate', { url: 'about:blank' });
      await sleep(120);
      const { frameTree } = await cdp.send('Page.getFrameTree');
      await cdp.send('Page.setDocumentContent', {
        frameId: frameTree.frame.id,
        html: harnessHtml(),
      });
      for (let i = 0; i < 100; i += 1) {
        if (
          await evalJs(
            'document.readyState === "complete" && Boolean(document.querySelector(".ai-page-head .ai-page-actions"))'
          )
        ) {
          await evalJs('document.fonts.ready.then(() => true)');
          return;
        }
        await sleep(50);
      }
      throw new Error('AI 助手页 harness 未就绪');
    };

    return {
      evalJs,
      setViewport,
      measure,
      loadHarness,
      consoleErrors,
      exceptions,
      cleanup,
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

const chromePath = findChrome();

/* ------------------------------ 真实 Chrome 几何 ------------------------------ */

test(
  '真实 Chrome：721/768/820/900 头部修复，390/1440 不回归',
  { skip: chromePath ? false : '未找到 Chrome；设置 CHROME_BIN 后重跑', timeout: 180_000 },
  async (t) => {
    const browser = await launchBrowser(t);
    const { evalJs, setViewport, measure, loadHarness, consoleErrors, exceptions, cleanup } = browser;
    try {
      await setViewport(820, 900);
      await loadHarness();

      const midScenarios = [
        { width: 721, height: 900 },
        { width: 768, height: 1024 },
        { width: 820, height: 900 },
        { width: 820, height: 1180 },
        { width: 900, height: 900 },
      ];

      for (const scenario of midScenarios) {
        await setViewport(scenario.width, scenario.height);
        await evalJs('document.documentElement.dataset.theme = "dark"; true');
        await sleep(80);
        const m = await measure();
        const label = `${scenario.width}×${scenario.height}/dark`;
        t.diagnostic(
          `${label}: h1=${m.h1.lineCount}行/${m.h1.width.toFixed(1)}×${m.h1.height.toFixed(1)} title=${m.title.width.toFixed(1)} desc=${m.desc.width.toFixed(1)}×${m.desc.height.toFixed(1)} actions=${m.actions.width.toFixed(1)} head=${m.head.height.toFixed(1)} workspace=${m.workspace.height.toFixed(1)} doc=${m.docScrollWidth}/${m.viewport.width}`
        );

        assert.equal(m.viewport.width, scenario.width, `${label}：布局视口宽度`);
        assert.ok(m.h1.text === 'AI 助手', `${label}：标题文案`);
        assert.equal(m.h1.lineCount, 1, `${label}：h1 必须水平单行（Range 行数 ${m.h1.lineCount}）`);
        assert.ok(
          m.h1.lineRects[0].width >= 60,
          `${label}：h1 文本宽 ${m.h1.lineRects[0].width.toFixed(1)}px 应 ≥60px`
        );
        // 24px 字号 + 继承 line-height 1.55 = 37.2px 单行行盒（产品澄清：阈值 ≤38px）。
        assert.ok(m.h1.height <= 38, `${label}：h1 高 ${m.h1.height.toFixed(1)}px 应为单行（≤38px）`);

        assert.ok(m.title.width >= 300, `${label}：标题区宽 ${m.title.width.toFixed(1)}px 应 ≥300px`);
        assert.equal(m.title.minWidth, '320px', `${label}：标题 min-width 计算值应为 320px`);
        assert.equal(m.title.flexGrow, '1', `${label}：标题应可占用剩余宽度`);
        assert.equal(m.title.flexBasis, '360px', `${label}：标题 flex-basis 应为 360px`);
        assert.ok(m.desc.width >= 300, `${label}：说明宽 ${m.desc.width.toFixed(1)}px 应 ≥300px`);
        assert.ok(m.desc.height <= 90, `${label}：说明高 ${m.desc.height.toFixed(1)}px 应 ≤90px（≤4 行）`);
        assert.ok(
          m.desc.scrollWidth <= m.desc.clientWidth + 1,
          `${label}：说明不应横向溢出（${m.desc.scrollWidth}/${m.desc.clientWidth}）`
        );

        assert.equal(m.actions.childCount, 3, `${label}：操作区应有状态 + 两个按钮`);
        assert.ok(
          m.pill.width >= 40 && m.pill.width <= 90,
          `${label}：状态胶囊宽 ${m.pill.width.toFixed(1)}px 应在 40–90px`
        );
        assert.equal(m.buttons.length, 2, `${label}：应有两个按钮`);
        for (const button of m.buttons) {
          assert.ok(
            button.width >= 70 && button.width <= 180,
            `${label}：「${button.text}」宽 ${button.width.toFixed(1)}px 应在 70–180px`
          );
          assert.ok(
            button.height >= 34 && button.height <= 44,
            `${label}：「${button.text}」高 ${button.height.toFixed(1)}px 应在 34–44px`
          );
          assert.ok(
            button.left >= -1 && button.right <= m.viewport.width + 1 && button.top >= -1,
            `${label}：「${button.text}」应完整在视口内`
          );
        }
        assert.ok(m.actions.width <= 400, `${label}：按钮组宽 ${m.actions.width.toFixed(1)}px 应 ≤400px`);
        assert.ok(
          m.actions.width < m.page.clientWidth,
          `${label}：按钮组不得被全局 900 断点撑成整行（${m.actions.width.toFixed(1)} / ${m.page.clientWidth}）`
        );
        assert.equal(m.actions.flexGrow, '0', `${label}：操作区 flex-grow 必须为 0`);
        assert.equal(m.actions.flexShrink, '0', `${label}：操作区 flex-shrink 必须为 0`);
        for (const button of m.buttons) {
          assert.equal(button.flexGrow, '0', `${label}：「${button.text}」不得被 flex-grow 拉伸`);
        }
        assert.ok(
          Math.abs(m.actions.right - m.page.contentRight) <= 8,
          `${label}：按钮组右边缘应贴内容区右侧（${m.actions.right.toFixed(1)} vs ${m.page.contentRight.toFixed(1)}）`
        );
        assert.ok(
          m.overlapTitleActions <= 0.5,
          `${label}：操作区不得覆盖标题（交集面积 ${m.overlapTitleActions.toFixed(2)}）`
        );

        assert.ok(m.head.height <= 200, `${label}：头部高 ${m.head.height.toFixed(1)}px 应 ≤200px`);
        assert.ok(
          m.head.right <= m.viewport.width + 1,
          `${label}：头部右边缘不得超出视口`
        );
        assert.ok(
          m.head.bottom <= m.workspace.top + 1,
          `${label}：头部底边不得压住聊天工作区`
        );

        assert.ok(
          m.docScrollWidth <= m.viewport.width + 1,
          `${label}：页面不应横向溢出（${m.docScrollWidth}/${m.viewport.width}）`
        );
        assert.ok(
          m.page.scrollWidth <= m.page.clientWidth + 1,
          `${label}：#page 不应横向溢出（${m.page.scrollWidth}/${m.page.clientWidth}）`
        );

        const minWorkspace = Math.max(320, scenario.height * 0.4);
        assert.ok(
          m.workspace.height >= minWorkspace,
          `${label}：工作区高 ${m.workspace.height.toFixed(1)}px 应 ≥${minWorkspace.toFixed(0)}px`
        );
        assert.ok(m.aiBody.height >= 100, `${label}：对话区高 ${m.aiBody.height.toFixed(1)}px 应 ≥100px`);
        assert.ok(
          m.inputWrap.width >= 200 && m.inputWrap.height >= 40,
          `${label}：输入区 ${m.inputWrap.width.toFixed(1)}×${m.inputWrap.height.toFixed(1)} 应 ≥200×40`
        );
        assert.ok(
          m.composeWrap.bottom <= m.workspace.bottom + 1,
          `${label}：输入区不得超出工作区`
        );
        assert.ok(
          m.composeWrap.top >= m.workspace.top - 0.5,
          `${label}：输入区顶部不得超出工作区`
        );
        assert.ok(
          m.composeWrap.bottom <= m.page.bottom + 1,
          `${label}：输入区不得被页面裁切`
        );
        assert.ok(m.focusable, `${label}：输入框应可聚焦`);
      }

      // 浅色只影响颜色；关键几何与深色差 ≤1px（721 / 820×1180 / 900）。
      for (const scenario of [
        { width: 721, height: 900 },
        { width: 820, height: 1180 },
        { width: 900, height: 900 },
      ]) {
        await setViewport(scenario.width, scenario.height);
        await evalJs('document.documentElement.dataset.theme = "dark"; true');
        await sleep(80);
        const dark = await measure();
        await evalJs('document.documentElement.dataset.theme = "light"; true');
        await sleep(80);
        const light = await measure();
        assertRectDiff(`${scenario.width}px 深/浅色`, dark, light, 1);
      }
      await evalJs('document.documentElement.dataset.theme = "dark"; true');

      // 390 竖屏：维持 ≤720 纵向头部、按钮等宽。
      await setViewport(390, 844);
      await evalJs('document.documentElement.dataset.theme = "dark"; true');
      await sleep(80);
      const narrow = await measure();
      t.diagnostic(
        `390×844/dark: head=${narrow.head.flexDirection} title=${narrow.title.width.toFixed(1)} actions=${narrow.actions.width.toFixed(1)} buttons=${narrow.buttons.map((b) => b.width.toFixed(1)).join('/')} workspace=${narrow.workspace.height.toFixed(1)}`
      );
      assert.equal(narrow.head.flexDirection, 'column', '390px：头部必须保持纵向');
      assert.equal(narrow.h1.lineCount, 1, '390px：标题单行');
      assert.ok(narrow.title.width >= 300, '390px：标题区宽度');
      assert.equal(narrow.actions.childCount, 3, '390px：三个操作元素可见');
      assert.ok(
        Math.abs(narrow.actions.width - (narrow.page.contentRight - narrow.page.contentLeft)) <= 1.5,
        '390px：操作区应整行'
      );
      const narrowWidths = narrow.buttons.map((button) => button.width);
      // 注意：≤720px 由全局 900 断点的 flex:1 1 auto 生效，AI 页两按钮宽度差
      // 约 9px（1.32.1 既有表现，非本任务引入）。本任务只允许改 721–900 规则，
      // 不改 ≤720 布局，因此这里回归断言用「两按钮都可用 + 删除新增规则零差异」，
      // 等宽由测试角色按 AC-2 与产品确认是否另开任务。
      t.diagnostic(`390px 按钮宽度：${narrowWidths.map((w) => w.toFixed(1)).join('/')}`);
      for (const button of narrow.buttons) {
        assert.ok(
          button.width >= 70 && button.width <= 180,
          `390px：「${button.text}」宽 ${button.width.toFixed(1)}px 应在 70–180px`
        );
        assert.ok(button.height >= 34 && button.height <= 44, '390px：按钮高 34–44px');
        assert.ok(
          button.left >= -1 && button.right <= narrow.viewport.width + 1,
          '390px：按钮应完整在视口内'
        );
      }
      assert.ok(
        narrow.docScrollWidth <= narrow.viewport.width + 1,
        '390px：页面不应横向溢出'
      );
      assert.ok(
        narrow.workspace.height >= Math.max(320, narrow.viewport.height * 0.4),
        `390px：工作区高 ${narrow.workspace.height.toFixed(1)}px 不足`
      );
      assert.ok(narrow.focusable, '390px：输入框应可聚焦');

      // 1440 桌面：横排、自然宽度、靠右。
      await setViewport(1440, 900);
      await sleep(80);
      const wide = await measure();
      t.diagnostic(
        `1440×900/dark: head=${wide.head.flexDirection} title=${wide.title.width.toFixed(1)} actions=${wide.actions.width.toFixed(1)} doc=${wide.docScrollWidth}/${wide.viewport.width}`
      );
      assert.equal(wide.head.flexDirection, 'row', '1440px：头部必须保持横排');
      assert.equal(wide.h1.lineCount, 1, '1440px：标题单行');
      assert.equal(wide.actions.childCount, 3, '1440px：三个操作元素可见');
      for (const button of wide.buttons) {
        assert.ok(
          button.width >= 70 && button.width <= 180,
          `1440px：「${button.text}」应为自然宽度（${button.width.toFixed(1)}px）`
        );
      }
      assert.ok(
        Math.abs(wide.actions.right - wide.page.contentRight) <= 8,
        '1440px：操作区靠右'
      );
      assert.ok(wide.docScrollWidth <= wide.viewport.width + 1, '1440px：页面不应横向溢出');
      assert.ok(
        wide.workspace.height >= Math.max(320, wide.viewport.height * 0.4),
        '1440px：工作区高度可用'
      );
      assert.ok(wide.focusable, '1440px：输入框应可聚焦');

      assert.deepEqual(consoleErrors, [], `浏览器 console error：${consoleErrors.join('\n')}`);
      assert.deepEqual(exceptions, [], `页面未捕获异常：${exceptions.join('\n')}`);
    } finally {
      await cleanup();
    }
  }
);

test(
  '真实 Chrome：390/1440 关闭新增规则几何零差异，820 删除规则可复现缺陷',
  { skip: chromePath ? false : '未找到 Chrome；设置 CHROME_BIN 后重跑', timeout: 180_000 },
  async (t) => {
    const browser = await launchBrowser(t);
    const { evalJs, setViewport, measure, loadHarness, cleanup } = browser;
    try {
      await setViewport(820, 900);
      await loadHarness();

      const deleteRule = () =>
        evalJs(`(() => {
          for (const sheet of document.styleSheets) {
            const rules = [...sheet.cssRules];
            for (let i = 0; i < rules.length; i += 1) {
              const rule = rules[i];
              if (
                rule.type === CSSRule.MEDIA_RULE &&
                rule.conditionText.replace(/\\s+/g, ' ').trim() === 'screen and (min-width: 721px) and (max-width: 900px)' &&
                rule.cssText.includes('.ai-page-head')
              ) {
                window.__aiHeadRule = { sheet, text: rule.cssText };
                sheet.deleteRule(i);
                return true;
              }
            }
          }
          return false;
        })()`);

      const restoreRule = () =>
        evalJs(`(() => {
          const saved = window.__aiHeadRule;
          if (!saved) return false;
          saved.sheet.insertRule(saved.text, saved.sheet.cssRules.length);
          window.__aiHeadRule = null;
          return true;
        })()`);

      // A/B：390 与 1440 下新增规则本不生效，删除前后几何必须完全一致（深/浅各一次）。
      for (const scenario of [
        { width: 390, height: 844 },
        { width: 1440, height: 900 },
      ]) {
        await setViewport(scenario.width, scenario.height);
        for (const theme of ['dark', 'light']) {
          await evalJs(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}; true`);
          await sleep(80);
          const before = await measure();
          assert.equal(await deleteRule(), true, `${scenario.width}px/${theme}：应能定位并删除新增规则块`);
          await sleep(120);
          const after = await measure();
          assertRectDiff(`${scenario.width}px/${theme} 关闭新增规则`, before, after, 0.5);
          assert.equal(await restoreRule(), true, `${scenario.width}px/${theme}：应能恢复新增规则块`);
          await sleep(120);
          const restored = await measure();
          assertRectDiff(`${scenario.width}px/${theme} 恢复新增规则`, before, restored, 0.5);
        }
      }

      // 因果验证：820px 删除规则后缺陷必须复现，恢复后回到修复态。
      await setViewport(820, 900);
      await sleep(80);
      const fixed = await measure();
      assert.equal(fixed.h1.lineCount, 1, '820px 修复态 h1 应单行');
      assert.equal(await deleteRule(), true, '820px：应能删除新增规则块');
      await sleep(120);
      const broken = await measure();
      t.diagnostic(
        `820px 变异验证: h1=${broken.h1.lineCount}行/${broken.h1.width.toFixed(1)} title=${broken.title.width.toFixed(1)} doc=${broken.docScrollWidth}/${broken.viewport.width}`
      );
      assert.ok(
        broken.h1.lineCount > 1 ||
          broken.title.width < 100 ||
          broken.docScrollWidth > broken.viewport.width + 1,
        '删除新增规则后应复现标题竖排或横向溢出缺陷'
      );
      assert.equal(await restoreRule(), true, '820px：应能恢复新增规则块');
      await sleep(120);
      const restored = await measure();
      assertRectDiff('820px 恢复新增规则', fixed, restored, 0.5);
      assert.equal(restored.h1.lineCount, 1, '820px 恢复后 h1 应回到单行');
    } finally {
      await cleanup();
    }
  }
);
