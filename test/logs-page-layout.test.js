import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const css = fs.readFileSync(new URL('../public/css/app.css', import.meta.url), 'utf8');
const statsJs = fs.readFileSync(new URL('../public/js/stats.js', import.meta.url), 'utf8');

const HEAD_MEDIA = '(min-width: 721px) and (max-width: 900px)';
const NARROW_MEDIA = '(max-width: 720px)';
const MID_MEDIA = '(min-width: 901px) and (max-width: 1100px)';

function stripComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, '');
}

function findClosingBrace(source, start) {
  let depth = 0;
  for (let i = source.indexOf('{', start); i < source.length; i += 1) {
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

// 将媒体查询块拆成 { 选择器: 声明 } 映射；块内均为扁平规则。
function ruleMap(block) {
  const clean = stripComments(block);
  const body = clean.slice(clean.indexOf('{') + 1, clean.lastIndexOf('}'));
  const rules = new Map();
  for (const match of body.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = match[1].trim().replace(/\s+/g, ' ');
    const declarations = match[2].replace(/\s+/g, ' ').trim();
    rules.set(selector, declarations);
  }
  return rules;
}

function declaration(block, selector) {
  const declarations = ruleMap(block).get(selector);
  assert.ok(declarations, `缺少规则 ${selector}`);
  return declarations;
}

test('721–900px 日志页头部：标题保底、按钮自然宽度且按断点生效', () => {
  const blocks = mediaBlocks(HEAD_MEDIA);
  assert.equal(blocks.length, 1, `应恰好有一个 @media ${HEAD_MEDIA} 日志页覆盖块`);
  const block = blocks[0];

  assert.match(
    declaration(block, '.logs-page .page-head'),
    /flex-wrap: wrap/,
    '头部需允许按钮组在标题被压到 320px 以下时整体换行'
  );
  const title = declaration(block, '.logs-page .page-title');
  assert.match(title, /flex: 1 1 360px/);
  assert.match(title, /min-width: 320px/);
  assert.match(declaration(block, '.logs-page .page-title h1'), /white-space: nowrap/);

  const actions = declaration(block, '.logs-page .page-actions');
  assert.match(actions, /flex: none/, '操作区不得被拉伸');
  assert.match(actions, /width: auto/, '必须复位全局 900 断点的 width:100%');
  assert.match(actions, /margin-left: auto/, '按钮组右对齐');
  assert.match(actions, /flex-wrap: nowrap/, '按钮组在自然宽度下不换行');

  const button = declaration(block, '.logs-page .page-actions .btn');
  assert.match(button, /flex: 0 0 auto/, '按钮不得伸缩或被均分');
  assert.match(button, /width: auto/);

  const tabs = declaration(block, '.logs-page .logs-tabs');
  assert.match(tabs, /width: max-content/);
  assert.match(tabs, /max-width: 100%/);
  assert.match(tabs, /flex-wrap: wrap/);
  assert.doesNotMatch(tabs, /overflow-x/, '标签栏只允许换行，不允许横向滚动');
  const tab = declaration(block, '.logs-page .logs-tabs .tab');
  assert.match(tab, /flex: 0 0 auto/);
  assert.match(tab, /height: 40px/);

  assert.doesNotMatch(block, /!important/, '不应依赖 !important');
});

test('新增日志页响应式规则全部限定在 .logs-page 作用域', () => {
  const logsNarrowBlock = mediaBlocks(NARROW_MEDIA).find((block) =>
    ruleMap(block).has('.logs-page .page-actions .btn')
  );
  assert.ok(logsNarrowBlock, '缺少 ≤720px 日志页按钮等宽覆盖块');
  for (const block of [mediaBlocks(HEAD_MEDIA)[0], logsNarrowBlock]) {
    for (const selector of ruleMap(block).keys()) {
      for (const part of selector.split(',')) {
        assert.ok(
          part.trim().startsWith('.logs-page '),
          `规则选择器越界：${part.trim()}（必须带 .logs-page 前缀）`
        );
      }
    }
  }
});

test('901–1100px 日志页头部：区间独占、标题不换行、按钮不拉伸', () => {
  const blocks = mediaBlocks(MID_MEDIA);
  assert.equal(blocks.length, 1, `应恰好有一个 @media ${MID_MEDIA} 日志页覆盖块`);
  const block = blocks[0];

  const head = declaration(block, '.logs-page .page-head');
  assert.match(head, /flex-wrap: wrap/);
  assert.match(head, /align-items: flex-start/);
  assert.match(head, /gap: 16px/);
  const title = declaration(block, '.logs-page .page-title');
  assert.match(title, /flex: 1 1 380px/);
  assert.match(title, /min-width: 320px/);
  assert.match(declaration(block, '.logs-page .page-title h1'), /white-space: nowrap/);

  const actions = declaration(block, '.logs-page .page-actions');
  assert.match(actions, /flex: none/);
  assert.match(actions, /width: auto/);
  assert.match(actions, /margin-left: auto/);
  assert.match(actions, /flex-wrap: nowrap/);
  const button = declaration(block, '.logs-page .page-actions .btn');
  assert.match(button, /flex: 0 0 auto/);
  assert.match(button, /width: auto/);

  const tabs = declaration(block, '.logs-page .logs-tabs');
  assert.match(tabs, /width: max-content/);
  assert.match(tabs, /max-width: 100%/);
  assert.match(tabs, /flex-wrap: wrap/);
  assert.match(tabs, /row-gap: 4px/);
  const tab = declaration(block, '.logs-page .logs-tabs .tab');
  assert.match(tab, /flex: 0 0 auto/);
  assert.match(tab, /height: 40px/);

  assert.doesNotMatch(block, /!important/);
  for (const selector of ruleMap(block).keys()) {
    for (const part of selector.split(',')) {
      assert.ok(
        part.trim().startsWith('.logs-page '),
        `901–1100 规则选择器越界：${part.trim()}`
      );
    }
  }
});

test('901–1100 区间不覆盖 390/900/1101 的既有断点', () => {
  // 新规则只在 901–1100 生效；1101 以上不新增日志页覆盖，390/900 由
  // 既有 ≤720 / ≤900 块负责，不能出现交集或重复定义。
  assert.equal(css.includes('(min-width: 1101px)'), false);
  assert.equal(css.includes('(min-width: 390px) and (max-width: 1100px)'), false);
  assert.equal(mediaBlocks(MID_MEDIA).length, 1);

  const mid = mediaBlocks(MID_MEDIA)[0];
  const narrow = mediaBlocks(NARROW_MEDIA).filter((block) =>
    ruleMap(block).has('.logs-page .page-actions .btn')
  );
  const head = mediaBlocks(HEAD_MEDIA);
  assert.equal(narrow.length, 1);
  assert.equal(head.length, 1);
  // 三个区间都有各自的日志页按钮覆盖；区间条件互不重叠。
  assert.match(
    declaration(narrow[0], '.logs-page .page-actions .btn'),
    /flex: 1 1 0/,
    '≤720 仍保持两按钮等宽'
  );
  for (const block of [head[0], mid]) {
    assert.match(
      declaration(block, '.logs-page .page-actions .btn'),
      /flex: 0 0 auto/,
      '721–1100 按钮不得被拉伸'
    );
  }
});

test('≤720px 日志页两按钮严格等宽，纵向头部与五等分标签保持原样', () => {
  const narrowBlocks = mediaBlocks(NARROW_MEDIA);
  assert.ok(narrowBlocks.length >= 2, '应存在全局 720 断点与日志页 720 覆盖块');

  const logsBlocks = narrowBlocks.filter((block) =>
    ruleMap(block).has('.logs-page .page-actions .btn')
  );
  assert.equal(logsBlocks.length, 1, '≤720px 日志页按钮覆盖块应恰好一个');
  assert.match(
    declaration(logsBlocks[0], '.logs-page .page-actions .btn'),
    /flex: 1 1 0/,
    'flex-basis 0 才能让两按钮等宽'
  );

  const globalBlock = narrowBlocks.find((block) =>
    ruleMap(block).has('.page-head')
  );
  assert.ok(globalBlock, '全局 720 断点纵向头部规则不应被删除');
  assert.match(declaration(globalBlock, '.page-head'), /flex-direction: column/);
  assert.match(declaration(globalBlock, '.page-actions'), /width: 100%/);

  const tabsBlock = narrowBlocks.find((block) => {
    const tab = ruleMap(block).get('.logs-tabs .tab');
    return tab && tab.includes('flex: 1 1 0');
  });
  assert.ok(tabsBlock, '720px 标签栏五等分规则不应被删除');
});

test('全局 900px 断点仍保持原样，日志页覆盖不污染其他页面', () => {
  const blocks = mediaBlocks('(max-width: 900px)');
  const globalBlock = blocks.find((block) => ruleMap(block).has('.page-actions'));
  assert.ok(globalBlock, '全局 900 断点的 .page-actions 规则不应被删除');
  assert.match(declaration(globalBlock, '.page-actions'), /width: 100%/);
  assert.match(declaration(globalBlock, '.page-actions .btn'), /flex: 1 1 auto/);

  // 日志页新增断点使用经典区间写法，与 720 断点严格互补。
  assert.equal(css.includes('@media (721px <= width'), false);
});

test('标签栏注释与 DOM 契约：5 项标签、tablist/tab 角色不变', () => {
  assert.match(css, /统计页标签：5 项/);
  assert.doesNotMatch(css, /统计页标签：4 项/);

  assert.match(statsJs, /role="tablist"/);
  assert.match(statsJs, /data-logs-tab="\$\{key\}" role="tab" aria-selected="\$\{view\.tab === key\}"/);
  assert.match(
    statsJs,
    /const tabs = \[\s*\['traffic', '流量统计', 'chart'\],\s*\['ai', 'AI 消耗', 'sparkles'\],\s*\['access', '访问日志', 'list'\],\s*\['audit', '操作日志', 'scroll'\],\s*\['notify', '通知记录', 'send'\],\s*\];/,
    '日志页标签必须保持 5 项及既有顺序'
  );
});
