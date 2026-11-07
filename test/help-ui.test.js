import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

const { helpButtonHtml } = await import('../public/js/ui.js');

const appSource = read('public/js/app.js');
const statsSource = read('public/js/stats.js');
const uiSource = read('public/js/ui.js');
const cssSource = read('public/css/app.css');

function sliceBetween(source, startNeedle, endNeedle) {
  const start = source.indexOf(startNeedle);
  assert.ok(start >= 0, `未找到：${startNeedle}`);
  const end = source.indexOf(endNeedle, start + startNeedle.length);
  assert.ok(end > start, `未找到结束标记：${endNeedle}`);
  return source.slice(start, end);
}

function ruleBody(source, selector) {
  const start = source.indexOf(`${selector} {`);
  assert.ok(start >= 0, `缺少 CSS 规则：${selector}`);
  const open = source.indexOf('{', start);
  const close = source.indexOf('}', open);
  return source.slice(open + 1, close);
}

test('helpButtonHtml：原生按钮、scope/testid、aria 属性与可读名称', () => {
  const html = helpButtonHtml('engine', '订阅引擎说明');
  assert.ok(html.startsWith('<button type="button" class="help-btn"'), html);
  for (const attr of [
    'data-help-scope="engine"',
    'data-testid="help-engine"',
    'aria-haspopup="dialog"',
    'aria-expanded="false"',
    'aria-controls="engine-help-dialog"',
    'title="订阅引擎说明"',
    '<span class="help-glyph" aria-hidden="true">?</span>',
    '<span class="sr-only">订阅引擎说明</span>',
  ]) {
    assert.ok(html.includes(attr), `帮助按钮缺少 ${attr}`);
  }
  assert.ok(!html.includes('aria-label='), '名称由 sr-only 文本提供，避免重复朗读');

  const escaped = helpButtonHtml('a"b', '<说明>');
  assert.ok(escaped.includes('data-help-scope="a&quot;b"'), 'scope 必须转义');
  assert.ok(escaped.includes('&lt;说明&gt;'), '可读名称必须转义');

  const custom = helpButtonHtml('ai-token', 'Token 口径说明', { testid: 'ai-token-help' });
  assert.ok(custom.includes('data-testid="ai-token-help"'), 'AI Token 触发器使用专用 testid');
  assert.ok(custom.includes('aria-controls="ai-token-help-dialog"'));
});

test('openHelpDialog：复用 mountModal，dialog id/testid、焦点与 aria 复位', () => {
  assert.match(uiSource, /export function openHelpDialog\(/);
  assert.ok(uiSource.includes('mountModal({'));
  assert.ok(uiSource.includes('trapFocus: true'));
  assert.ok(uiSource.includes('const dialogId = `${scope}-help-dialog`'));
  assert.ok(uiSource.includes('dialog.id = dialogId'));
  assert.ok(uiSource.includes("dialog.setAttribute('data-testid', dialogId)"));
  assert.ok(uiSource.includes('data-testid="${escapeHtml(scope)}-help-body"'));
  assert.ok(uiSource.includes("controller.bodyEl?.setAttribute('tabindex', '0')"));
  assert.ok(uiSource.includes("trigger.setAttribute('aria-expanded', 'true')"));
  assert.ok(uiSource.includes("trigger.setAttribute('aria-expanded', 'false')"));
  assert.ok(uiSource.includes("trigger.removeAttribute('aria-controls')"));
  assert.ok(uiSource.includes('new WeakMap()'), '再次点击同一触发按钮应可关闭');
  assert.ok(uiSource.includes('opened()'), 'toggle 关闭逻辑必须存在');
});

test('订阅引擎：五态 state、overview 拉取、recheck/manage 事件接线', () => {
  assert.ok(appSource.includes('data-engine-state="loading"'), '初始渲染必须标记 loading 态');
  for (const state of ['loading', 'ready', 'not-ready', 'unreachable', 'error']) {
    assert.ok(appSource.includes(`state: '${state}'`), `engineStatusView 缺少 ${state} 态`);
  }

  const renderSettings = sliceBetween(
    appSource,
    'async function renderSettings(page)',
    '\nexport {'
  );
  assert.ok(renderSettings.includes('api.substoreOverview()'), '渲染设置页后必须拉取订阅引擎状态');
  assert.ok(
    renderSettings.includes('engineBody.dataset.engineState = status.state'),
    '必须把状态写入 #engine-body[data-engine-state]'
  );
  assert.ok(
    renderSettings.includes('enginePill.textContent = status.pill'),
    '必须更新 #engine-pill 文案'
  );
  assert.ok(
    renderSettings.includes('enginePill.className = `status-pill ${status.pillClass}`'),
    '必须更新 pill 样式类'
  );
  assert.ok(renderSettings.includes('data-engine-recheck'), '重新检查按钮必须接线');
  assert.ok(renderSettings.includes('data-manage-subscriptions'), '管理代理订阅按钮必须接线');
  assert.ok(renderSettings.includes("go('#/subscriptions')"), '管理代理订阅必须跳转订阅页');
  assert.ok(renderSettings.includes('isConnected'), '页面卸载后不得写入过期状态');
  assert.ok(renderSettings.includes('if (seq !== engineSeq) return'), '并发请求必须丢弃过期结果');
  assert.ok(renderSettings.includes('void loadEngineStatus()'), '进入设置页必须触发一次状态读取');
});

test('设置页说明收纳：订阅引擎 / 公开地址 / 版本历史 / 备案 / 节假日', () => {
  const helpButtons = [
    ['engine', '订阅引擎说明'],
    ['public-base', '公开地址说明'],
    ['version-retention', '版本历史说明'],
    ['filing', '备案信息说明'],
    ['holiday', '中国法定节假日说明'],
  ];
  for (const [scope, label] of helpButtons) {
    assert.ok(
      appSource.includes(`helpButtonHtml('${scope}', '${label}')`),
      `缺少设置页帮助按钮 ${scope}`
    );
  }
  for (const title of helpButtons.map((item) => item[1])) {
    assert.ok(appSource.includes(`'${title}'`), `缺少帮助弹层标题 ${title}`);
  }

  for (const copy of [
    '内置转换核心，负责订阅管理与格式转换。',
    '生成公开链接时使用的站点地址。',
    '控制每份资源配置保留的版本数量与时长。',
    '每个资源至少保留最新 1 个版本；清理只删除旧版本，不影响当前内容和公开链接。',
    '保存后立即按新策略清理一次。',
    '版本历史从本功能上线后开始记录；升级前的修改不可追溯。',
    '展示在页面底部，两者都留空时只保留占位高度。',
    '表达式中的 holiday / workday 按北京时间判定；覆盖表按年份替换内置表。',
  ]) {
    assert.ok(appSource.includes(copy), `缺少帮助文案：${copy}`);
  }

  // 订阅引擎说明不再常驻在标题下。
  assert.ok(!/<\/h2>\s*<p>内置转换核心，负责订阅管理与格式转换。/.test(appSource));
  assert.equal(
    (appSource.match(/内置转换核心，负责订阅管理与格式转换。/g) || []).length,
    1,
    '订阅引擎说明只应存在于弹层文案'
  );
  // 版本历史 3 条 info 已从面板移入弹层，弹层内用 .help-list 承载。
  assert.ok(!appSource.includes('class="version-retention-notes"'));
  assert.ok(appSource.includes('<ul class="help-list">'), '版本历史弹层必须使用 .help-list');

  // 字段约束、状态、安全警告保持常驻，不得藏入弹层。
  for (const copy of [
    '10–200 的整数，默认 50。',
    '30–365 的整数，默认 180。',
    '留空：按当前访问地址自动生成（推荐）',
    '填写：强制使用该地址；必须是 http(s)，不能带查询参数、锚点或账号密码。',
    '只读，不修改任何内容。',
    '年份 2000–2100，每年最多 400 个日期，单文件 ≤64 KB。',
    '按 Asia/Shanghai（UTC+8）判定',
    '正在读取内置转换核心与代理订阅列表。',
    '内置转换核心未启动，订阅聚合暂不可用；规则与 TVBox 聚合不受影响。',
    '请查看容器日志，确认内置转换核心是否正常启动。',
    '规则与 TVBox 聚合不受影响',
    '重新检查',
  ]) {
    assert.ok(appSource.includes(copy), `常驻内容被误藏：${copy}`);
  }
});

test('AI Token：可见副标题、scope testid、帮助按钮与 6 条口径', () => {
  assert.ok(statsSource.includes('aria-describedby="ai-token-subtitle"'), '不得再指向弹层节点');
  assert.ok(statsSource.includes('id="ai-token-subtitle"'), '必须存在可见副标题锚点');
  assert.ok(
    statsSource.includes('单位：tokens；当前时间范围合计。输入为非缓存输入，与趋势、明细同口径。'),
    '可见副标题文案不得改变'
  );
  assert.ok(statsSource.includes('data-testid="ai-token-scope"'));
  assert.ok(statsSource.includes('5 项合计 = Token 总量'));
  assert.ok(
    statsSource.includes(
      "helpButtonHtml('ai-token', 'Token 口径说明', { testid: 'ai-token-help' })"
    )
  );
  assert.ok(statsSource.includes('export function aiTokenHelpHtml()'));
  assert.ok(statsSource.includes('data-help-scope="ai-token"'), '点击委托必须能命中帮助按钮');
  assert.ok(statsSource.includes('openHelpDialog({'), '统计页必须打开说明弹层');
  assert.ok(statsSource.includes('Token 统计不含 count_tokens 请求，调用次数包含。'));
  assert.ok(statsSource.includes('ai-token-zero-note'));

  const aiPanelSource = sliceBetween(statsSource, 'function aiPanel(data)', '\nexport {');
  assert.ok(
    !aiPanelSource.includes('data-testid="ai-token-notes"'),
    '口径说明不得常驻在 AI 面板 DOM'
  );

  const helpSource = sliceBetween(
    statsSource,
    'export function aiTokenHelpHtml()',
    '\n/**'
  );
  assert.equal((helpSource.match(/<li>/g) || []).length, 6, '弹层必须包含 6 条口径');
  assert.ok(helpSource.includes('data-testid="ai-token-notes"'));
  assert.ok(helpSource.includes('data-testid="ai-token-formula"'));
});

test('CSS：32px 帮助按钮、深浅色变量与 ≤720px scope 可见', () => {
  const helpBtn = ruleBody(cssSource, '.help-btn');
  assert.ok(helpBtn.includes('width: 32px;'), '.help-btn 点击区必须 32×32');
  assert.ok(helpBtn.includes('height: 32px;'));
  assert.ok(helpBtn.includes('var(--border)'));
  assert.ok(helpBtn.includes('var(--muted)'));
  assert.ok(cssSource.includes('.help-btn:hover'));
  assert.ok(cssSource.includes(".help-btn[aria-expanded='true']"));
  assert.ok(cssSource.includes('var(--accent-soft)'));
  assert.ok(cssSource.includes('.title-with-help'));
  assert.ok(cssSource.includes('.help-body'));
  assert.ok(cssSource.includes('.help-list'));
  assert.ok(cssSource.includes('.panel-heading .title-with-help .help-btn'), '设置页按钮需垂直对齐');
  assert.ok(cssSource.includes('margin: -5px 0;'));

  // ≤720px：scope 必须可见、换行到说明下方，不得再 display:none。
  assert.ok(
    !/\.ai-token-scope\s*\{[^}]*display:\s*none/.test(cssSource),
    '.ai-token-scope 不得在任何断点被隐藏'
  );
  const scopeIdx = cssSource.lastIndexOf('.ai-token-scope {');
  assert.ok(scopeIdx > 0, '缺少 .ai-token-scope 规则');
  const mobileScope = ruleBody(cssSource.slice(scopeIdx), '.ai-token-scope');
  assert.ok(mobileScope.includes('display: block;'), '≤720px 下 scope 必须可见');
  assert.ok(mobileScope.includes('flex: 1 0 100%;'), '≤720px 下 scope 必须换行占满一行');
  assert.ok(mobileScope.includes('white-space: normal;'));
  assert.ok(mobileScope.includes('text-align: left;'));
  const mediaIdx = cssSource.lastIndexOf('@media (max-width: 720px)', scopeIdx);
  assert.ok(mediaIdx > 0, 'scope 修复必须在 720 断点内');
  assert.ok(!cssSource.slice(mediaIdx, scopeIdx).includes('\n}'), 'scope 修复必须仍在 720 媒体查询内');
  assert.ok(cssSource.includes('.ai-token-head {\n    flex-wrap: wrap;'), '标题行必须允许换行');
});
