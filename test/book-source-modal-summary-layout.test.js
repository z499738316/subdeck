import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import test from 'node:test';

/*
 * 1.28.0 回归：体检详情弹窗摘要条被纵向拉伸。
 *
 * 根因：弹窗概览 `.bs-modal-overview` 是 flex column，基础 `.check-summary`
 * 的 `flex: 1 1 360px` 在纵向容器里变成 360px 高度基准，chip 又被
 * `align-items: stretch` 拉满，列表被挤出首屏。
 *
 * 本文件包含两层防退化：
 * 1. 静态 CSS 契约（无浏览器也执行）：作用域、flex/align-items、479px 2×2。
 * 2. 真实 Chrome 几何抽查（无 Chrome 时 skip）：820/390 × dark/light 下
 *    chip 高度、概览/摘要高度、列表首行可见与横向溢出。
 */

const cssUrl = new URL('../public/css/app.css', import.meta.url);
const rawCss = fs.readFileSync(cssUrl, 'utf8');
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

function declarationMap(body) {
  const map = new Map();
  for (const part of body.split(';')) {
    const index = part.indexOf(':');
    if (index === -1) continue;
    const property = part.slice(0, index).trim().toLowerCase();
    const value = part.slice(index + 1).replace(/\s+/g, ' ').trim();
    if (property) map.set(property, value);
  }
  return map;
}

// 解析顶层规则（跳过 @media/@keyframes/@property 等 at-rule 整块）。
function topLevelRules(source) {
  const rules = new Map();
  let cursor = 0;
  while (cursor < source.length) {
    const open = source.indexOf('{', cursor);
    if (open === -1) break;
    const prelude = source.slice(cursor, open).trim();
    const close = findClosingBrace(source, open);
    assert.notEqual(close, -1, `CSS 大括号不平衡：${prelude.slice(0, 60)}`);
    if (!prelude.startsWith('@')) {
      const body = source.slice(open + 1, close);
      for (const selector of prelude.split(',')) {
        rules.set(selector.trim().replace(/\s+/g, ' '), declarationMap(body));
      }
    }
    cursor = close + 1;
  }
  return rules;
}

function mediaBody(source, condition) {
  const marker = `@media ${condition} {`;
  const start = source.indexOf(marker);
  assert.notEqual(start, -1, `缺少 @media ${condition}`);
  const open = source.indexOf('{', start);
  const close = findClosingBrace(source, open);
  assert.notEqual(close, -1, `@media ${condition} 大括号不平衡`);
  return source.slice(open + 1, close);
}

function flatRules(body) {
  const rules = new Map();
  for (const match of body.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    for (const selector of match[1].split(',')) {
      rules.set(
        selector.trim().replace(/\s+/g, ' '),
        declarationMap(match[2])
      );
    }
  }
  return rules;
}

const baseRules = topLevelRules(css);
const mobileRules = flatRules(mediaBody(css, '(max-width: 479px)'));
const mobile639Rules = flatRules(mediaBody(css, '(max-width: 639px)'));

function rule(rules, selector) {
  const declarations = rules.get(selector);
  assert.ok(declarations, `缺少规则 ${selector}`);
  return declarations;
}

/* ------------------------------ 静态契约测试 ------------------------------ */

test('基础 .check-summary 仍保留卡片页契约，未被弹窗修复污染', () => {
  const summary = rule(baseRules, '.check-summary');
  assert.equal(summary.get('display'), 'flex');
  assert.equal(summary.get('flex-wrap'), 'wrap');
  assert.equal(summary.get('gap'), '8px');
  assert.equal(summary.get('flex'), '1 1 360px', '卡片页依赖的 flex 基准必须保留');

  const chip = rule(baseRules, '.check-chip');
  assert.equal(chip.get('display'), 'inline-flex');
  assert.equal(chip.has('height'), false, '基础 chip 不应被写死高度');
  assert.equal(chip.has('min-height'), false);
  assert.equal(chip.has('align-self'), false);
  assert.equal(chip.has('white-space'), false);
});

test('弹窗概览与摘要区取消纵向 flex 基准与 stretch', () => {
  const overview = rule(baseRules, '.bs-modal-overview');
  assert.equal(overview.get('display'), 'flex');
  assert.equal(overview.get('flex-direction'), 'column');
  assert.equal(overview.get('flex'), 'none', '概览卡高度必须随内容');

  const summary = rule(baseRules, '.bs-modal-overview .check-summary');
  assert.equal(summary.get('display'), 'flex');
  assert.equal(summary.get('flex-wrap'), 'wrap');
  assert.equal(summary.get('align-items'), 'flex-start', 'chip 不得被纵向拉满');
  assert.equal(summary.get('flex'), 'none', '必须覆盖基础的 360px 高度基准');
  assert.equal(summary.get('gap'), '6px');
});

test('≤479px 弹窗摘要固定 2×2，chip 居中且作用域不泄漏', () => {
  const summary = rule(mobileRules, '.bs-modal-overview .check-summary');
  assert.equal(summary.get('display'), 'grid');
  assert.equal(summary.get('grid-template-columns'), 'repeat(2, minmax(0, 1fr))');
  assert.equal(summary.get('gap'), '6px');

  const chip = rule(mobileRules, '.bs-modal-overview .check-chip');
  assert.equal(chip.get('justify-content'), 'center');

  assert.equal(mobileRules.has('.check-summary'), false, '≤479 不得直接改基础摘要');
  assert.equal(mobileRules.has('.check-chip'), false, '≤479 不得直接改基础 chip');
});

test('新增规则限定 .bs-modal-overview 作用域且不引入内层滚动', () => {
  assert.ok(baseRules.has('.bs-modal-overview .check-summary'));

  const listBody = rule(baseRules, '.bs-modal-list-body');
  assert.equal(listBody.get('min-width'), '0');
  for (const property of ['overflow', 'overflow-y', 'overflow-x', 'max-height', 'height', 'min-height']) {
    assert.equal(listBody.has(property), false, `.bs-modal-list-body 不应出现 ${property}`);
  }
  const listBodyOccurrences = css.split('.bs-modal-list-body').length - 1;
  assert.equal(listBodyOccurrences, 1, '.bs-modal-list-body 应只有一条基础规则');

  for (const declarations of [rule(baseRules, '.bs-modal-overview'), rule(baseRules, '.bs-modal-overview .check-summary'), rule(mobileRules, '.bs-modal-overview .check-summary'), rule(mobileRules, '.bs-modal-overview .check-chip')]) {
    assert.equal(declarations.has('height'), false, 'chip/摘要区不得写死高度');
    for (const value of declarations.values()) {
      assert.doesNotMatch(value, /!important/);
    }
  }
});

test('卡片页摘要的既有移动端模式与合集健康 chip 不受影响', () => {
  const cardChips = rule(baseRules, '.bs-summary-chips .check-chip');
  assert.equal(cardChips.get('min-width'), '72px');
  assert.equal(cardChips.get('justify-content'), 'center');

  const cardGrid = rule(mobile639Rules, '.bs-summary-chips');
  assert.equal(cardGrid.get('display'), 'grid');
  assert.equal(cardGrid.get('grid-template-columns'), 'repeat(2, minmax(0, 1fr))');

  const healthChip = rule(baseRules, '.collection-health .check-chip');
  assert.equal(healthChip.get('flex'), 'none');
  assert.equal(healthChip.get('padding'), '2px 7px');
});

/* --------------------------- 真实 Chrome 几何抽查 --------------------------- */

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
    ws.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      if (!message.id) return;
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if (message.error) pending.reject(new Error(`${message.error.code}: ${message.error.message}`));
      else pending.resolve(message.result);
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

  close() {
    try {
      this.ws.close();
    } catch {
      /* ignore */
    }
  }
}

function harnessHtml() {
  const chip = (tone, count, label) =>
    `<span class="check-chip ${tone}" title="${label}"><strong>${count}</strong><small>${label}</small></span>`;
  const filters = [
    ['all', '全部', 64],
    ['pass', '通过', 25],
    ['suspect', '疑似', 7],
    ['unknown', '未知', 26],
    ['unchecked', '未体检', 6],
  ]
    .map(
      ([key, label, count]) =>
        `<button type="button" class="rule-subfilter-btn ${key === 'all' ? 'active' : ''}" aria-pressed="${key === 'all'}">${label}<span>${count}</span></button>`
    )
    .join('');
  const row = (index) => {
    const pill =
      index === 1
        ? '<span class="status-pill on">通过</span>'
        : index === 2
          ? '<span class="status-pill warn">疑似</span>'
          : index === 3
            ? '<span class="status-pill pending">未知</span>'
            : '<span class="status-pill">未体检</span>';
    return `<tr class="bs-row" data-bs-row="hash-${index}">
      <td data-label="书源"><button type="button" class="bs-name bs-row-toggle" aria-expanded="false">书源 ${index}</button></td>
      <td data-label="Host"><span class="bs-host" title="host-${index}.example.com">host-${index}.example.com</span></td>
      <td data-label="状态"><div class="bs-status-cell">${pill}</div></td>
      <td data-label="原因"><span class="check-muted">—</span></td>
      <td data-label="最近体检"><span>14 小时前</span></td>
      <td data-label="操作"><button type="button" class="btn ghost small bs-recheck">复检</button></td>
    </tr>`;
  };
  const rows = Array.from({ length: 50 }, (_, index) => row(index + 1)).join('');
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>${rawCss}</style>
</head>
<body>
<div class="modal-overlay show">
  <div class="modal" role="dialog" aria-modal="true" aria-label="体检详情" style="max-width:1080px">
    <div class="modal-head">
      <div class="modal-heading">
        <h2>体检详情 · 漫画书源合集</h2>
        <p>只检查站点与搜索地址能否连通；通过不代表内容可用。</p>
      </div>
      <button type="button" class="icon-btn" aria-label="关闭">×</button>
    </div>
    <div class="modal-body">
      <div class="bs-modal-list" id="bs-modal-list">
        <div class="bs-modal-view-head">
          <h3 class="bs-modal-view-title" id="bs-modal-list-title" tabindex="-1">书源列表</h3>
          <span class="check-muted">只显示 host 与判定结果，不展示完整地址、搜索词或请求头。</span>
        </div>
        <div class="bs-modal-overview">
          <div class="check-summary">
            ${chip('ok', 25, '通过')}
            ${chip('bad', 7, '疑似')}
            ${chip('warn', 26, '未知')}
            ${chip('', 6, '未体检')}
          </div>
          <div class="bs-summary-meta">
            <span>可体检 64 条</span>
            <span class="bs-meta-dot">·</span>
            <span>上次体检 14 小时前</span>
          </div>
          <p class="check-disclaimer">通过只代表网络可达，不代表搜索/目录/正文可用；本功能不会自动删除或停用书源。</p>
        </div>
        <div data-bs-modal-progress-slot></div>
        <div class="bs-modal-toolbar">
          <div class="view-switch bs-range-switch" role="group" aria-label="体检范围">
            <button type="button" class="view-switch-btn active" aria-pressed="true">本合集</button>
            <button type="button" class="view-switch-btn" aria-pressed="false">全部合集</button>
          </div>
          <div class="bs-status-filter" role="group" aria-label="按体检状态筛选">${filters}</div>
          <label class="search bs-modal-search">
            <input type="search" placeholder="搜索书源名或 host" aria-label="搜索书源名或 host">
          </label>
          <span class="bs-filter-summary">共 64 条 · 本页 50 条</span>
        </div>
        <div class="bs-modal-list-body">
          <div class="bs-table-wrap">
            <table class="bs-table" aria-label="书源体检列表">
              <thead><tr>
                <th scope="col">书源</th><th scope="col">Host</th><th scope="col">状态</th>
                <th scope="col">原因</th><th scope="col">最近体检</th><th scope="col">操作</th>
              </tr></thead>
              <tbody>${rows}</tbody>
            </table>
          </div>
          <footer class="logs-pager bs-pager">
            <span>共 64 条 · 本页 50 条</span>
            <div class="logs-pager-actions">
              <button type="button" class="btn ghost small" disabled>上一页</button>
              <span class="logs-page-info">第 1/2 页</span>
              <button type="button" class="btn ghost small">下一页</button>
            </div>
          </footer>
        </div>
      </div>
    </div>
    <div class="modal-foot">
      <div class="bs-modal-foot-links">
        <button type="button" class="btn ghost">体检历史</button>
        <button type="button" class="btn ghost">体检设置</button>
        <button type="button" class="btn primary">体检本合集</button>
      </div>
    </div>
  </div>
</div>
</body>
</html>`;
}

const chromePath = findChrome();

test(
  '820/390 × 深/浅色：弹窗摘要 chip 紧凑、概览随内容、列表首行可见',
  { skip: chromePath ? false : '未找到 Chrome；设置 CHROME_BIN 后重跑', timeout: 120_000 },
  async (t) => {
    const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-bs-modal-profile-'));
    let chrome = null;
    let cdp = null;
    try {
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

      await cdp.send('Page.navigate', { url: 'about:blank' });
      await sleep(300);
      const { frameTree } = await cdp.send('Page.getFrameTree');
      await cdp.send('Page.setDocumentContent', {
        frameId: frameTree.frame.id,
        html: harnessHtml(),
      });
      for (let i = 0; i < 100; i += 1) {
        if (await evalJs('document.readyState === "complete" && Boolean(document.querySelector(".bs-modal-overview"))')) break;
        await sleep(100);
      }

      const measure = () =>
        evalJs(`(() => {
          const rect = (el) => {
            if (!el) return null;
            const r = el.getBoundingClientRect();
            return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height };
          };
          const body = document.querySelector('.modal-body');
          const summary = document.querySelector('.bs-modal-overview .check-summary');
          const toolbar = document.querySelector('.bs-modal-toolbar');
          const chips = [...document.querySelectorAll('.bs-modal-overview .check-chip')];
          const rows = [...document.querySelectorAll('.bs-table tbody tr.bs-row')];
          const pager = document.querySelector('.bs-pager');
          const search = document.querySelector('.bs-modal-search');
          const initialScrollTop = body.scrollTop;
          const firstRow = rect(rows[0]);
          body.scrollTop = body.scrollHeight;
          const pagerRect = rect(pager);
          body.scrollTop = 0;
          return {
            viewport: { width: innerWidth, height: innerHeight },
            viewportMeta: document.querySelector('meta[name="viewport"]')?.content || '',
            chipCount: chips.length,
            chipTexts: chips.map((el) => el.textContent.trim()),
            chipRects: chips.map(rect),
            summary: rect(summary),
            overview: rect(document.querySelector('.bs-modal-overview')),
            toolbar: rect(toolbar),
            listBody: rect(document.querySelector('.bs-modal-list-body')),
            rowCount: rows.length,
            firstRow,
            search: rect(search),
            modalBody: {
              ...rect(body),
              scrollTop: initialScrollTop,
              scrollHeight: body.scrollHeight,
              clientHeight: body.clientHeight,
              scrollWidth: body.scrollWidth,
              clientWidth: body.clientWidth
            },
            docScrollWidth: document.documentElement.scrollWidth,
            innerWidth,
            summaryScrollWidth: summary.scrollWidth,
            summaryClientWidth: summary.clientWidth,
            toolbarScrollWidth: toolbar.scrollWidth,
            toolbarClientWidth: toolbar.clientWidth,
            pager: pagerRect,
            pagerText: pager.textContent.replace(/\\s+/g, ' ').trim()
          };
        })()`);

      const scenarios = [
        { width: 820, height: 1180, maxSummary: 48, maxOverview: 140, minSearch: 120 },
        { width: 390, height: 844, maxSummary: 96, maxOverview: 220, minSearch: 100 },
      ];

      for (const scenario of scenarios) {
        await cdp.send('Emulation.setDeviceMetricsOverride', {
          width: scenario.width,
          height: scenario.height,
          deviceScaleFactor: 1,
          mobile: scenario.width <= 719,
        });
        await sleep(200);
        for (const theme of ['dark', 'light']) {
          await evalJs(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}; true`);
          await sleep(80);
          const metrics = await measure();
          const label = `${scenario.width}px/${theme}`;
          t.diagnostic(
            `${label}: chip=${metrics.chipRects
              .map((chip) => `${chip.height.toFixed(1)}×${chip.width.toFixed(1)}`)
              .join(',')} summary=${metrics.summary.height.toFixed(1)} overview=${metrics.overview.height.toFixed(1)} listBody=${metrics.listBody.height.toFixed(1)} firstRowTop=${metrics.firstRow.top.toFixed(1)} body=${metrics.modalBody.top.toFixed(1)}–${metrics.modalBody.bottom.toFixed(1)} search=${metrics.search.width.toFixed(1)}`
          );

          assert.equal(metrics.viewport.width, scenario.width, `${label}：布局视口宽度`);
          assert.match(metrics.viewportMeta, /width=device-width/, `${label}：view 必须声明 device-width`);
          assert.equal(metrics.chipCount, 4, `${label}：应渲染 4 个状态 chip`);
          assert.deepEqual(
            metrics.chipTexts,
            ['25通过', '7疑似', '26未知', '6未体检'],
            `${label}：chip 计数文案`
          );
          for (const [index, chip] of metrics.chipRects.entries()) {
            assert.ok(
              chip.height >= 28 && chip.height <= 44,
              `${label}：第 ${index + 1} 个 chip 高度 ${chip.height.toFixed(2)}px 应在 28–44px`
            );
            assert.ok(chip.width > 0, `${label}：第 ${index + 1} 个 chip 宽度应大于 0`);
          }
          const chipHeights = metrics.chipRects.map((chip) => chip.height);
          assert.ok(
            Math.max(...chipHeights) - Math.min(...chipHeights) <= 2,
            `${label}：四个 chip 高度差应 ≤2px（${chipHeights.map((h) => h.toFixed(2)).join('/')}）`
          );

          assert.ok(
            metrics.summary.height <= scenario.maxSummary + 0.5,
            `${label}：摘要区高度 ${metrics.summary.height.toFixed(2)}px 应 ≤${scenario.maxSummary}px`
          );
          assert.ok(
            metrics.overview.height <= scenario.maxOverview + 0.5,
            `${label}：概览卡高度 ${metrics.overview.height.toFixed(2)}px 应 ≤${scenario.maxOverview}px`
          );
          assert.ok(
            metrics.overview.bottom <= metrics.toolbar.top + 1,
            `${label}：概览底边应不压工具栏`
          );
          assert.ok(
            metrics.toolbar.bottom <= metrics.listBody.top + 1,
            `${label}：工具栏底边应不压列表`
          );
          assert.ok(metrics.listBody.height > 0, `${label}：列表区高度应大于 0`);
          assert.equal(metrics.rowCount, 50, `${label}：第 1 页应渲染 50 行`);

          assert.equal(metrics.modalBody.scrollTop, 0, `${label}：打开时应停在顶部`);
          assert.ok(
            metrics.firstRow.top >= metrics.modalBody.top - 1 &&
              metrics.firstRow.top < metrics.modalBody.bottom,
            `${label}：列表首行顶部应进入弹窗可视区（row ${metrics.firstRow.top.toFixed(1)} / body ${metrics.modalBody.top.toFixed(1)}–${metrics.modalBody.bottom.toFixed(1)}）`
          );
          assert.ok(metrics.firstRow.height >= 40, `${label}：首行行高应 ≥40px`);
          assert.ok(metrics.search.width >= scenario.minSearch, `${label}：搜索框宽度应 ≥${scenario.minSearch}px`);

          assert.ok(
            metrics.modalBody.scrollWidth <= metrics.modalBody.clientWidth + 1,
            `${label}：弹窗不应横向滚动`
          );
          assert.ok(
            metrics.docScrollWidth <= metrics.innerWidth + 1,
            `${label}：页面不应横向滚动`
          );
          assert.ok(
            metrics.summaryScrollWidth <= metrics.summaryClientWidth + 1,
            `${label}：摘要区不应横向溢出`
          );
          assert.ok(
            metrics.toolbarScrollWidth <= metrics.toolbarClientWidth + 1,
            `${label}：工具栏不应横向溢出`
          );
          assert.ok(
            metrics.pager.top >= metrics.modalBody.top - 1 &&
              metrics.pager.bottom <= metrics.modalBody.bottom + 1,
            `${label}：滚到底后分页应完整可见`
          );
          assert.match(metrics.pagerText, /共 64 条 · 本页 50 条/, `${label}：分页文案`);
        }
      }
    } finally {
      cdp?.close();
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
      fs.rmSync(profileDir, { recursive: true, force: true });
    }
  }
);
