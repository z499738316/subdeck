import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { cardSkeletonHtml, cardSkeletonRow } from '../public/js/card-shell.js';
import { bookSourceSkeletonHtml } from '../public/js/book-source-checks.js';
import {
  aggregateSubscriptionSelection,
  publishBadgeHtml,
  subscriptionEnabledState,
  subscriptionPublishState,
} from '../public/js/subscription-state.js';

const read = (relative) =>
  readFile(fileURLToPath(new URL(relative, import.meta.url)), 'utf8');

test('卡片骨架与真实卡片使用同一组槽位', () => {
  const html = cardSkeletonHtml();
  assert.match(html, /class="resource-card card-skeleton"/);
  for (const marker of [
    'card-top',
    'sk-chip',
    'card-title',
    'card-path',
    'card-desc',
    'card-meta',
    'card-foot',
  ]) {
    assert.ok(html.includes(marker), `骨架缺少 ${marker}`);
  }
  assert.match(html, /aria-hidden="true"/);
  assert.equal(html.match(/resource-card/g).length, 1);

  const row = cardSkeletonRow(4, 'sub-card-skeleton');
  assert.equal(row.match(/resource-card/g).length, 4);
  assert.equal(row.match(/sub-card-skeleton/g).length, 4);
  assert.equal(cardSkeletonRow(0).match(/resource-card/g).length, 1);

  // 书源页冷启动骨架：汇总条 + 与真实卡片同尺寸的 3 张骨架。
  const bookSourceSkeleton = bookSourceSkeletonHtml();
  assert.match(bookSourceSkeleton, /id="bs-summary"/);
  assert.match(bookSourceSkeleton, /id="collection-grid"/);
  assert.equal(bookSourceSkeleton.match(/resource-card card-skeleton/g).length, 3);
  assert.match(bookSourceSkeleton, /正在读取体检汇总/);
});

test('启停与发布是两个独立维度', () => {
  const activeAggregate = {
    enabled: true,
    kind: 'substore',
    subscriptions: ['main'],
  };
  const disabledAggregate = { ...activeAggregate, enabled: false };

  const cases = [
    {
      item: { name: 'main', enabled: true },
      aggregates: [activeAggregate],
      enabled: '已启用',
      published: '已发布',
    },
    {
      item: { name: 'main', enabled: true },
      aggregates: [],
      enabled: '已启用',
      published: '未发布',
    },
    {
      item: { name: 'main', enabled: false },
      aggregates: [activeAggregate],
      enabled: '已停用',
      published: '已发布',
    },
    {
      item: { name: 'main', enabled: false },
      aggregates: [disabledAggregate],
      enabled: '已停用',
      published: '未发布',
    },
  ];

  for (const item of cases) {
    const enabled = subscriptionEnabledState(item.item);
    const publish = subscriptionPublishState(item.item, item.aggregates);
    assert.equal(enabled.label, item.enabled);
    assert.equal(publish.label, item.published);
  }

  // enabled=false 不能覆盖发布徽标；独立公开链接同样参与发布判断。
  const linked = subscriptionPublishState(
    { name: 'main', enabled: false, link: { enabled: true } },
    []
  );
  assert.equal(linked.label, '已发布');
  const stoppedLink = subscriptionPublishState(
    { name: 'main', enabled: true, link: { enabled: false } },
    []
  );
  assert.equal(stoppedLink.label, '未发布');
});

test('订阅聚合选择兼容 subscriptions 与 config.subscriptions', () => {
  assert.deepEqual(
    aggregateSubscriptionSelection({ subscriptions: ['a', 2, ''] }),
    ['a', '2']
  );
  assert.deepEqual(
    aggregateSubscriptionSelection({ config: { subscriptions: ['b'] } }),
    ['b']
  );
  assert.deepEqual(aggregateSubscriptionSelection(null), []);
});

test('发布徽标输出纯文本与安全 title', () => {
  const html = publishBadgeHtml({
    published: true,
    label: '已发布',
    title: '引用 "main" <2> 个链接',
  });
  assert.match(html, /class="publish-badge on"/);
  assert.match(html, /已发布/);
  assert.match(html, /&quot;|&#34;/);
  assert.equal(html.includes('<2>'), false);
  assert.equal(publishBadgeHtml(null), '');
});

test('四个渲染入口都落到统一外壳槽位', async () => {
  const [app, health, bookSource, mcp, mcpBuiltin] = await Promise.all([
    read('../public/js/app.js'),
    read('../public/js/health.js'),
    read('../public/js/book-source-checks.js'),
    read('../public/js/mcp.js'),
    read('../public/js/mcp-builtin.js'),
  ]);

  for (const [name, source] of [
    ['health.js', health],
    ['book-source-checks.js', bookSource],
    ['mcp.js', mcp],
    ['mcp-builtin.js', mcpBuiltin],
  ]) {
    assert.ok(source.includes('card-extension'), `${name} 缺少扩展区`);
    assert.ok(source.includes('card-foot-right'), `${name} 缺少 footer 右侧操作组`);
  }
  assert.ok(app.includes('card-foot-right'), 'app.js 缺少 footer 右侧操作组');

  // 列表页冷启动：先渲染骨架，全局数据到位后只重绘当前页，不阻塞首屏。
  const bootStart = app.indexOf('async function boot()');
  const bootEnd = app.indexOf('/* 卡片聚光灯', bootStart);
  assert.ok(bootStart > 0 && bootEnd > bootStart, 'app.js 缺少 boot() 结构');
  const bootBody = app.slice(bootStart, bootEnd);
  assert.ok(bootBody.includes('void render()'), 'boot() 应先渲染页面');
  assert.ok(
    bootBody.indexOf('void render()') < bootBody.indexOf('await ensureGlobals'),
    '列表页不得在首次 render 前等待全局数据'
  );
  assert.match(bootBody, /repaintList\?\.\(\)/, '全局数据到位后应重绘列表页');
  assert.ok(app.includes('bookSourceSkeletonHtml()'), '书源页加载态应使用同尺寸骨架');

  // 代理订阅类型页：footer 左侧只放启停，发布徽标在右侧，失败原因可展开。
  assert.match(health, /data-sub-error-toggle="\$\{nameAttr\}" aria-controls="\$\{errorId\}" aria-expanded="false"/);
  assert.match(health, /data-sub-error-detail="\$\{nameAttr\}" hidden/);
  assert.match(health, /publishBadgeHtml\(publish\)/);
  assert.match(health, /cardSkeletonRow\(3, 'sub-card-skeleton'\)/);
  // 订阅元信息就绪前只显示骨架，不渲染缺少启停/编辑的半成品卡片。
  assert.match(
    health,
    /if \(!substoreLoaded && !substoreError && !subscriptions\.length\) \{\s*grid\.innerHTML = skeletonHtml\(\);/,
    '订阅页应在元信息就绪前保持骨架'
  );

  // 书源类型页：汇总条仍在网格外，卡片网格并入统一栅格。
  assert.match(bookSource, /<div class="grid resource-grid collection-grid" id="collection-grid">/);
  assert.match(bookSource, /<span class="card-ops collection-actions">/);

  // MCP 外部卡动作并进 footer；内置卡只读且不出现编辑/删除。
  assert.match(mcp, /<span class="card-ops mcp-card-actions">/);
  assert.match(mcp, /cardSkeletonRow\(4, 'mcp-card-skeleton'\)/);
  assert.match(mcpBuiltin, /class="resource-card mcp-builtin-card"/);
  assert.equal(mcpBuiltin.includes('data-mcp-builtin-edit'), false);
  assert.equal(mcpBuiltin.includes('data-mcp-builtin-delete'), false);
  assert.equal(mcpBuiltin.includes('data-mcp-direct-toggle'), false);
});

test('「全部」不渲染 MCP，订阅操作不丢失', async () => {
  const app = await read('../public/js/app.js');
  const start = app.indexOf('const renderAllGrid');
  assert.ok(start > 0);
  const end = app.indexOf('const renderGrid', start);
  const body = app.slice(start, end > start ? end : undefined);
  assert.equal(/mcp/i.test(body), false, 'renderAllGrid 不应出现 MCP');
  assert.ok(body.includes('subscriptionCardHtml'));
  assert.ok(body.includes('cardSkeletonRow'));

  for (const marker of [
    'data-sub-link',
    'data-delete-subscription',
    'data-toggle-subscription',
    'data-guide-resource',
    'data-availability',
    'data-copy-link',
  ]) {
    assert.ok(app.includes(marker), `通用卡片/订阅卡缺少 ${marker}`);
  }
});

test('CSS 使用统一栅格并移除固定高度', async () => {
  const css = await read('../public/css/app.css');

  for (const marker of [
    '.card-extension',
    '.card-foot-right',
    '.card-ops',
    '.publish-badge',
    '.card-skeleton',
  ]) {
    assert.ok(css.includes(marker), `CSS 缺少 ${marker}`);
  }

  assert.match(
    css,
    /\.grid\s*\{[^}]*grid-template-columns:\s*repeat\(auto-fill, minmax\(290px, 1fr\)\)/s
  );
  assert.match(css, /\.grid\s*\{[^}]*align-items:\s*stretch/s);
  assert.match(css, /\.grid\s*\{[^}]*gap:\s*16px/s);

  assert.doesNotMatch(
    css,
    /\.sub-card\.sub-card-compact\s*\{[^}]*height:\s*215px/s,
    '订阅卡不应保留 215px 固定高度'
  );
  assert.doesNotMatch(css, /\.sub-card\.sub-card-compact\.is-failed\s*\{[^}]*height:/s);
  assert.doesNotMatch(css, /\.collection-card\s*\{[^}]*height:\s*215px/s);
  assert.doesNotMatch(
    css,
    /\.grid\.sub-grid\s*\{[^}]*grid-template-columns:\s*repeat\(3/s
  );
  assert.doesNotMatch(
    css,
    /\.collection-grid\s*\{[^}]*grid-template-columns:\s*repeat\(3/s
  );

  assert.match(css, /@media \(max-width: 390px\)[\s\S]*?\.card-foot\s*\{[^}]*flex-direction:\s*column/s);

  // MCP 内置卡不覆盖统一外壳的圆角/内边距，641px 以上与外部卡一致。
  const cssBlock = (selector) => {
    const start = css.indexOf(selector);
    assert.ok(start >= 0, `CSS 缺少 ${selector}`);
    const open = css.indexOf('{', start);
    const close = css.indexOf('}', open);
    return css.slice(open + 1, close);
  };
  const builtin = cssBlock('.mcp-builtin-card {');
  assert.doesNotMatch(builtin, /border-radius\s*:/, '内置卡不应覆盖统一圆角');
  assert.doesNotMatch(builtin, /(^|[^-])padding\s*:/, '内置卡不应覆盖统一内边距');
  assert.match(
    css,
    /\.mcp-builtin-card\s*\{\s*padding:\s*14px;/,
    '640px 以下内置卡内边距应与统一卡片一致（14px）'
  );

  // 长 host 必须单行省略，不能把 meta 行撑成多行。
  const subHost = cssBlock('.sub-meta-line .sub-host {');
  assert.match(subHost, /white-space:\s*nowrap/);
  assert.match(subHost, /min-width:\s*0/);
  assert.match(subHost, /text-overflow:\s*ellipsis/);
  assert.match(subHost, /overflow:\s*hidden/);

  // WCAG AA：meta / 启停状态（小字号文本）在深/浅主题下都要 ≥ 4.5。
  const parseHex = (hex) => [1, 3, 5].map((index) => parseInt(hex.slice(index, index + 2), 16));
  const luminance = (hex) => {
    const [r, g, b] = parseHex(hex).map((value) => {
      const channel = value / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrastRatio = (foreground, background) => {
    const values = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
    return (values[0] + 0.05) / (values[1] + 0.05);
  };
  const themeToken = (block, name) => {
    const match = block.match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`));
    assert.ok(match, `主题缺少 --${name}`);
    return match[1];
  };
  assert.match(css, /\.card-meta\s*\{[^}]*color:\s*var\(--dim\)/s);
  assert.match(css, /\.status-btn\s*\{[^}]*color:\s*var\(--success\)/s);
  for (const [theme, selector] of [
    ['dark', ':root {'],
    ['light', ':root[data-theme="light"] {'],
  ]) {
    const tokens = cssBlock(selector);
    const background = themeToken(tokens, 'bg');
    for (const name of ['dim', 'success', 'warn', 'danger']) {
      const ratio = contrastRatio(themeToken(tokens, name), background);
      assert.ok(ratio >= 4.5, `${theme} 主题 --${name} 对比度 ${ratio.toFixed(2)} < 4.5`);
    }
  }
});
