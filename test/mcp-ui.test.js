import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  buildEndpointUrl,
  builtinCardHtml,
  copyEndpointUrl,
  currentMountPrefix,
  normalizeBuiltin,
} from '../public/js/mcp-builtin.js';
import { normalizeMember } from '../public/js/mcp-aggregations.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (name) => fs.readFileSync(path.join(root, name), 'utf8');

const mcp = read('public/js/mcp.js');
const builtin = read('public/js/mcp-builtin.js');
const aggregations = read('public/js/mcp-aggregations.js');
const services = read('public/js/services-page.js');
const ai = read('public/js/ai.js');
const app = read('public/js/app.js');
const stats = read('public/js/stats.js');
const api = read('public/js/api.js');
const css = read('public/css/app.css');

const builtinFixture = {
  id: 0,
  builtin: true,
  locked: true,
  name: 'subdeck',
  slug: 'subdeck',
  transport: 'http',
  directPath: '/mcp/s/subdeck',
  aliasPath: '/mcp',
  enabled: true,
  totalToolCount: 26,
  exposedToolCount: 22,
  readonlyToolCount: 12,
  availableToolCount: 21,
  tokenCount: 3,
  activeTokenCount: 2,
  expiredToolCount: 0,
  revokedToolCount: 0,
  health: { status: 'on' },
};

function withLocation(location, fn) {
  const previous = globalThis.window;
  globalThis.window = { location };
  try {
    return fn();
  } finally {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  }
}

/** 临时替换 window / navigator / document，用于复制与降级路径。 */
async function withBrowser({ location, secure = true, clipboard = null, documentShim = null }, fn) {
  const saved = {
    window: Object.getOwnPropertyDescriptor(globalThis, 'window'),
    navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'),
    document: Object.getOwnPropertyDescriptor(globalThis, 'document'),
  };
  globalThis.window = {
    location,
    isSecureContext: secure,
    setTimeout: (callback) => {
      callback();
      return 0;
    },
  };
  Object.defineProperty(globalThis, 'navigator', {
    value: clipboard ? { clipboard } : {},
    configurable: true,
  });
  if (documentShim) globalThis.document = documentShim;
  try {
    return await fn();
  } finally {
    for (const [key, descriptor] of Object.entries(saved)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
}

test('内置卡片：锁定、双地址、四项统计、Token/健康与操作入口，无编辑删除', () => {
  const html = withLocation(
    { origin: 'https://deck.example.com', protocol: 'https:', pathname: '/admin/index.html' },
    () => builtinCardHtml(normalizeBuiltin(builtinFixture))
  );
  assert.match(html, /data-mcp-builtin/);
  assert.match(html, /data-mcp-lock/);
  assert.match(html, /内置项不可删除、改名、改 slug 或改传输方式/);
  assert.match(html, /<strong class="mcp-name">subdeck<\/strong>/);
  assert.match(html, /已启用/);
  assert.match(html, /https:\/\/deck\.example\.com\/mcp\/s\/subdeck/);
  assert.match(html, /https:\/\/deck\.example\.com\/mcp</);
  assert.equal(html.includes('/admin/mcp'), false);
  const copies = html.match(/data-mcp-copy-url/g) || [];
  assert.equal(copies.length, 2);
  assert.match(html, /data-copy-path="\/mcp\/s\/subdeck"/);
  assert.match(html, /data-copy-path="\/mcp"/);
  for (const [kind, value] of [
    ['total', '26'],
    ['exposed', '22'],
    ['readonly', '12'],
    ['available', '21'],
  ]) {
    assert.match(html, new RegExp(`data-mcp-builtin-stat="${kind}"[^>]*>[^<]*<strong>${value}</strong>`));
  }
  assert.match(html, /工具总数/);
  assert.match(html, /可暴露/);
  assert.match(html, /只读/);
  assert.match(html, /当前可用/);
  assert.match(html, /data-help-scope="mcp-builtin-count"/);
  assert.match(html, /Token 3 个（可用 2）/);
  assert.match(html, /健康 <span class="status-pill on">正常/);
  assert.match(html, /直连固定开启/);
  assert.match(html, /data-mcp-builtin-toggle checked/);
  assert.match(html, /data-mcp-builtin-tools/);
  assert.match(html, /data-mcp-builtin-tokens/);
  assert.match(html, /data-mcp-builtin-export/);
  for (const forbidden of [
    'data-mcp-builtin-edit',
    'data-mcp-builtin-delete',
    'data-mcp-builtin-rename',
    'data-mcp-direct-toggle',
    'data-mcp-edit=',
    'data-mcp-delete=',
  ]) {
    assert.equal(html.includes(forbidden), false, `内置卡片不应有 ${forbidden}`);
  }
  assert.equal(html.includes('sdk_'), false);
});

test('内置卡片：加载/缺失/停用/无 Token/无绝对地址状态可表达', () => {
  const loading = builtinCardHtml(null, { loading: true });
  assert.match(loading, /data-mcp-builtin/);
  assert.match(loading, /aria-busy="true"/);
  assert.match(loading, /mcp-builtin-skeleton/);

  const missing = builtinCardHtml(null, { missing: true, error: '读取失败' });
  assert.match(missing, /未读取到内置 MCP/);
  assert.match(missing, /读取失败/);
  assert.match(missing, /data-mcp-builtin-retry/);

  const disabled = builtinCardHtml({ ...builtinFixture, enabled: false, health: { status: 'unknown' } });
  assert.match(disabled, /已停用/);
  assert.match(disabled, /403（server_disabled）/);
  assert.match(disabled, /Token 保留，重新启用后恢复/);
  assert.doesNotMatch(disabled, /data-mcp-builtin-toggle checked/);

  const noToken = builtinCardHtml({ ...builtinFixture, tokenCount: 0, activeTokenCount: 0 });
  assert.match(noToken, /Token 0 个/);

  const relative = withLocation(
    { origin: 'null', protocol: 'file:', pathname: '/tmp/index.html' },
    () => builtinCardHtml(normalizeBuiltin(builtinFixture))
  );
  assert.match(relative, /data-mcp-url>\/mcp\/s\/subdeck</);
  assert.match(relative, /data-mcp-url>\/mcp</);
  assert.match(relative, /data-mcp-copy-url/);

  // 停用不是删除：停用卡片仍提供工具/Token/导出入口。
  for (const marker of [
    'data-mcp-builtin-tools',
    'data-mcp-builtin-tokens',
    'data-mcp-builtin-export',
  ]) {
    assert.ok(disabled.includes(marker), `停用卡片缺少 ${marker}`);
  }
});

test('normalizeBuiltin：固定 id/内置/锁定/直连，字段缺省安全且保留接口统计', () => {
  const defaults = normalizeBuiltin(null);
  assert.equal(defaults.id, 0);
  assert.equal(defaults.builtin, true);
  assert.equal(defaults.locked, true);
  assert.equal(defaults.name, 'subdeck');
  assert.equal(defaults.slug, 'subdeck');
  assert.equal(defaults.directPath, '/mcp/s/subdeck');
  assert.equal(defaults.aliasPath, '/mcp');
  assert.equal(defaults.directEnabled, true);
  assert.equal(defaults.enabled, false);
  assert.equal(defaults.totalToolCount, 0);
  assert.equal(defaults.availableToolCount, 0);
  assert.equal(defaults.tokenCount, 0);
  assert.equal(defaults.healthStatus, 'unknown');

  const normalized = normalizeBuiltin({
    ...builtinFixture,
    availableToolCount: undefined,
    effectiveToolCount: 18,
    health: { status: 'warn' },
  });
  assert.equal(normalized.name, 'subdeck');
  assert.equal(normalized.availableToolCount, 18);
  assert.equal(normalized.healthStatus, 'warn');
});

test('buildEndpointUrl：公开端点为 origin + 公开路径，管理页挂载前缀不参与', () => {
  const mounts = [
    ['/deck/', '/deck'],
    ['/deck/index.html', '/deck'],
    ['/deck', '/deck'],
    ['/', ''],
    ['/index.html', ''],
  ];
  for (const [pathname, prefix] of mounts) {
    withLocation({ origin: 'https://subdeck.gow.cc', protocol: 'https:', pathname }, () => {
      assert.equal(currentMountPrefix(), prefix, `挂载前缀识别错误：${pathname}`);
      assert.equal(
        buildEndpointUrl('/mcp/s/subdeck'),
        'https://subdeck.gow.cc/mcp/s/subdeck',
        `直连地址不应包含挂载前缀：${pathname}`
      );
      assert.equal(buildEndpointUrl('/mcp'), 'https://subdeck.gow.cc/mcp');
      assert.equal(buildEndpointUrl('/mcp/g/demo'), 'https://subdeck.gow.cc/mcp/g/demo');
    });
  }

  // origin 含端口时保留端口。
  withLocation({ origin: 'http://127.0.0.1:8788', protocol: 'http:', pathname: '/deck/' }, () => {
    assert.equal(buildEndpointUrl('/mcp/s/demo'), 'http://127.0.0.1:8788/mcp/s/demo');
  });

  // 服务端已返回绝对地址时原样使用，不二次拼装。
  withLocation({ origin: 'https://subdeck.gow.cc', protocol: 'https:', pathname: '/deck/' }, () => {
    assert.equal(
      buildEndpointUrl('https://cdn.example.com/mcp/s/demo'),
      'https://cdn.example.com/mcp/s/demo'
    );
    assert.equal(buildEndpointUrl('http://127.0.0.1:9000/mcp'), 'http://127.0.0.1:9000/mcp');
  });

  // 无 origin / 非 http(s) 时退回相对路径，不产生 //mcp。
  withLocation({ origin: 'null', protocol: 'file:', pathname: '/tmp/index.html' }, () => {
    assert.equal(buildEndpointUrl('/mcp/s/demo'), '/mcp/s/demo');
    assert.equal(buildEndpointUrl('mcp'), '/mcp');
  });
  withLocation({ origin: 'https://subdeck.gow.cc', protocol: 'https:', pathname: '/deck/' }, () => {
    assert.equal(buildEndpointUrl('//mcp'), 'https://subdeck.gow.cc/mcp');
  });

  assert.ok(builtin.includes('data-mcp-url-fallback'));
  assert.ok(builtin.includes('复制失败，请手动选择并复制'));
  assert.ok(builtin.includes('无法获取当前访问地址，已复制相对路径'));
});

test('内置卡：/deck/ 与 / 两种挂载的展示、复制路径、aria 与成功反馈一致', () => {
  for (const pathname of ['/deck/', '/']) {
    const html = withLocation(
      { origin: 'https://subdeck.gow.cc', protocol: 'https:', pathname },
      () => builtinCardHtml(normalizeBuiltin(builtinFixture))
    );
    assert.match(html, /data-mcp-url>https:\/\/subdeck\.gow\.cc\/mcp\/s\/subdeck</);
    assert.match(html, /data-mcp-url>https:\/\/subdeck\.gow\.cc\/mcp</);
    assert.equal(html.includes('/deck/mcp'), false, `${pathname} 下不应出现 /deck/mcp`);
    assert.equal(html.includes('subdeck.gow.cc/deck'), false);
    assert.match(html, /data-copy-path="\/mcp\/s\/subdeck"/);
    assert.match(html, /data-copy-path="\/mcp"/);
    assert.match(html, /data-copy-success="已复制直连地址"/);
    assert.match(html, /data-copy-success="已复制别名地址"/);
    assert.match(html, /aria-label="复制 subdeck 的直连地址"/);
    assert.match(html, /aria-label="复制 subdeck 的别名地址"/);
  }
});

test('外部资源卡/聚合卡/详情/导出/编辑器预览统一走 buildEndpointUrl，不拼挂载前缀', () => {
  assert.match(mcp, /const url = buildEndpointUrl\(item\.directPath\);/);
  assert.match(aggregations, /buildEndpointUrl\(item\.directPath\)/);
  assert.match(aggregations, /buildEndpointUrl\(aggregation\.directPath\)/);
  assert.match(mcp, /buildEndpointUrl\(`\/mcp\/s\/\$\{value\}`\)/);
  assert.match(aggregations, /buildEndpointUrl\(`\/mcp\/g\/\$\{value\}`\)/);
  assert.match(builtin, /buildEndpointUrl\(path\)/);
  assert.match(builtin, /`\/mcp\/g\/\$\{slug \|\| '<slug>'\}`/);
  assert.match(builtin, /`\/mcp\/s\/\$\{slug \|\| '<slug>'\}`/);
  const builderBody = builtin.slice(
    builtin.indexOf('export function buildEndpointUrl'),
    builtin.indexOf('export async function copyEndpointUrl')
  );
  assert.equal(builderBody.includes('currentMountPrefix'), false);
  assert.equal(builderBody.includes('/deck'), false);
});

test('复制按钮：剪贴板值/展示值/成功反馈一致，失败降级只读输入框', async () => {
  const location = { origin: 'https://subdeck.gow.cc', protocol: 'https:', pathname: '/deck/' };
  const copied = [];
  const button = { innerHTML: '<svg></svg>', textContent: '' };
  const ok = await withBrowser(
    {
      location,
      clipboard: {
        writeText: async (text) => {
          copied.push(text);
        },
      },
      documentShim: { getElementById: () => null },
    },
    () => copyEndpointUrl({ path: '/mcp/s/subdeck', button })
  );
  assert.equal(ok, true);
  assert.deepEqual(copied, ['https://subdeck.gow.cc/mcp/s/subdeck']);
  assert.equal(button.textContent, '已复制');

  // 服务端绝对地址原样复制，不在前面再拼 origin/挂载前缀。
  const absoluteCopied = [];
  const absoluteButton = { innerHTML: '', textContent: '' };
  const absoluteOk = await withBrowser(
    {
      location,
      clipboard: {
        writeText: async (text) => {
          absoluteCopied.push(text);
        },
      },
      documentShim: { getElementById: () => null },
    },
    () => copyEndpointUrl({ path: 'https://cdn.example.com/mcp/s/demo', button: absoluteButton })
  );
  assert.equal(absoluteOk, true);
  assert.deepEqual(absoluteCopied, ['https://cdn.example.com/mcp/s/demo']);

  // 复制失败：只读输入框内容与展示地址逐字符一致。
  const nodes = [];
  const container = {
    querySelector: () => null,
    appendChild: (element) => {
      nodes.push(element);
      return element;
    },
  };
  const createElement = (tag) => ({
    tagName: String(tag).toUpperCase(),
    dataset: {},
    style: {},
    value: '',
    readOnly: false,
    className: '',
    type: '',
    setAttribute(name, value) {
      this[name] = value;
    },
    select() {},
    focus() {},
    remove() {},
  });
  const failed = await withBrowser(
    {
      location,
      secure: false,
      documentShim: {
        getElementById: () => null,
        createElement,
        body: { appendChild() {} },
        execCommand: () => false,
      },
    },
    () => copyEndpointUrl({ path: '/mcp/s/subdeck', container })
  );
  assert.equal(failed, false);
  assert.equal(nodes.length, 1);
  assert.equal(nodes[0].value, 'https://subdeck.gow.cc/mcp/s/subdeck');
  assert.equal(nodes[0]['aria-label'], 'MCP 地址（复制失败，请手动复制）');
});

test('非 MCP 公开链接生成逻辑不变，不引入管理页挂载前缀', () => {
  assert.match(app, /function resourceUrl\(resource\)[\s\S]{0,200}location\.origin/);
  assert.match(app, /function aggregateUrl\(aggregate\)[\s\S]{0,200}location\.origin/);
  assert.match(app, /\$\{base\}\$\{publicPathFor\(resource\)\}\$\{token\}/);
  assert.match(app, /const publicLinkPreview = `\$\{publicPreviewBase\}\/sub\/example\.yaml`/);
  assert.equal(app.includes('currentMountPrefix'), false);
  for (const source of [app, css, ai, stats, api, services]) {
    assert.equal(source.includes('buildEndpointUrl'), false);
  }
});

test('资源层卡片与共享编辑器：状态、开关、复制、确认与错误定位', () => {
  for (const marker of [
    'data-mcp-row="${item.id}"',
    'data-mcp-endpoint-state',
    'data-mcp-direct-toggle',
    'data-mcp-toggle=',
    'data-mcp-health',
    'data-mcp-copy-url',
    'data-mcp-tools-open',
    'data-mcp-tokens-open',
    'data-mcp-error-toggle',
    'data-mcp-error-detail',
    'data-mcp-check',
    'data-mcp-edit',
    'data-mcp-export-row',
    'data-mcp-delete',
    '地址当前不可用；Token 保留，重新开启后恢复',
    '直连未开启',
    '已停用',
  ]) {
    assert.ok(mcp.includes(marker), `mcp.js 缺少 ${marker}`);
  }
  assert.ok(mcp.includes('不会影响任何 MCP 聚合'));
  assert.ok(mcp.includes('该资源的 ${item.tokenCount} 个 Token 全部失效'));
  assert.ok(mcp.includes('允许重名'));
  assert.equal(mcp.includes('不能重名'), false);
  assert.equal(mcp.includes('stdio 不启动进程，无法检查'), false);
  // 操作顺序：检查 / 编辑 / 导出 / 删除。
  const actions = mcp.slice(mcp.indexOf('mcp-row-actions'), mcp.indexOf('</div>', mcp.indexOf('mcp-row-actions')));
  const order = ['data-mcp-check', 'data-mcp-edit', 'data-mcp-export-row', 'data-mcp-delete'].map(
    (key) => actions.indexOf(key)
  );
  assert.deepEqual(order, [...order].sort((left, right) => left - right));
});

test('共享编辑器：资源/聚合两种 scope、stdlib 字段、slug 警告与二次确认', () => {
  for (const marker of [
    'data-mcp-form',
    'data-mcp-scope="${',
    '此 MCP 只属于',
    '不生成直连地址，也不会出现在资源层',
    'data-mcp-field="command"',
    'data-mcp-field="cwd"',
    'data-mcp-stdio',
    'data-mcp-pairs="env"',
    'data-mcp-field="allowPrivate"',
    'data-mcp-switch-hint',
    '允许访问内网会增加 SSRF 风险',
    'data-mcp-slug-warning',
    'data-mcp-slug-preview',
    'data-mcp-form-error',
    'data-mcp-transport-hint',
    '工具前缀：',
    '直连地址：',
    '修改直连地址？',
    '保存后旧地址',
    '保存并更换地址',
    'stdio 仅管理员可配置。',
    '不支持跨层关联字段。',
    '该命令不允许执行；不能使用 sh/bash 等 shell。',
    'cwd 必须是数据目录内的绝对路径',
  ]) {
    assert.ok(mcp.includes(marker), `mcp.js 缺少 ${marker}`);
  }
  for (const transport of ['stdio', 'http', 'sse', 'ws']) {
    assert.ok(mcp.includes(`'${transport}'`), `mcp.js 缺少传输 ${transport}`);
  }
  // 跨层字段不出现在表单控件里。
  assert.equal(mcp.includes('data-mcp-field="directEnabled"'), false);
  assert.equal(mcp.includes('resourceId'), false);
});

test('工具弹窗：按端点、聚合分组/最终名/不可用原因、未保存关闭确认', () => {
  for (const marker of [
    'data-mcp-tools-modal',
    'data-mcp-tools-notice',
    'data-mcp-tools-save',
    'data-mcp-tools-feedback',
    'data-mcp-tools-summary',
    'data-mcp-tools-list',
    'data-mcp-tools-group',
    'data-mcp-tool-final',
    'data-mcp-tool-unavailable',
    '工具配置已保存，已通知已连接客户端',
    '放弃未保存的工具配置？',
    '关闭后当前草稿会被丢弃，服务端配置不会改变。',
    '只读工具默认开启；写/提案工具不会通过端点暴露。',
    '外部 MCP 无法识别读写；新发现工具默认关闭',
    '成员停用后其工具不可用；聚合工具名始终带成员前缀。',
    '工具名始终为 <成员 slug>__<工具名>',
  ]) {
    assert.ok(builtin.includes(marker), `mcp-builtin.js 缺少 ${marker}`);
  }
  assert.ok(builtin.includes('endpointType'));
  assert.ok(builtin.includes('endpointId'));
});

test('Token 弹窗：端点归属、仅前缀、明文一次性并清空、无存储、无哈希', () => {
  for (const marker of [
    'data-mcp-token-modal',
    'data-mcp-token-prefix',
    'data-mcp-token-create',
    'data-mcp-token-rotate',
    'data-mcp-token-revoke',
    'data-mcp-token-plaintext',
    'data-mcp-token-copy',
    'data-mcp-token-profile-note',
    '此 Token 仅能访问',
    'Token 只保存哈希，明文只显示一次',
    '关闭后无法再次查看',
    '工具范围将在后续版本提供',
    '旧 Token 立即失效并断开已连接客户端',
    '调用将立即返回 401，已连接的 SSE 会断开',
  ]) {
    assert.ok(builtin.includes(marker), `mcp-builtin.js 缺少 ${marker}`);
  }
  assert.ok(builtin.includes('/mcp/s/'));
  assert.ok(builtin.includes('/mcp/g/'));
  assert.ok(builtin.includes("plain = ''"));
  assert.ok(builtin.includes('area.value = '));
  assert.ok(builtin.includes('copyText(text, { fallback: false })'));
  assert.equal(builtin.includes('localStorage.setItem'), false);
  assert.equal(builtin.includes('sessionStorage.setItem'), false);
  assert.equal(builtin.includes('token_hash'), false);
  assert.equal(builtin.includes('tokenHash'), false);
});

test('导出弹窗：按资源/聚合、占位符默认、明文确认与 403/空聚合/相对路径 warning', () => {
  for (const marker of [
    'data-mcp-export-modal',
    'data-mcp-export-warning',
    'data-mcp-export-plaintext',
    'data-mcp-export-copy',
    'data-mcp-export-download',
    '导出明文配置？',
    '将包含环境变量与请求头值（不包含 MCP Token）',
    '端点当前不可用，客户端连接会返回 403。',
    '聚合内没有启用的 MCP，仍可导出，但 tools/list 为空。',
    '无法生成绝对地址，导出将使用相对路径。',
    '已复制配置',
    'mcp-export-var-name',
    '需要设置的变量',
    '没有需要额外设置的变量。',
  ]) {
    assert.ok(builtin.includes(marker), `mcp-builtin.js 缺少 ${marker}`);
  }
  assert.equal(builtin.includes('localStorage.setItem'), false);
  assert.equal(builtin.includes('sessionStorage.setItem'), false);
});

test('聚合页：列表/详情/成员/空聚合/删除确认，工具栏无跨层入口', () => {
  for (const marker of [
    'data-mcp-agg-card',
    'data-mcp-agg-copy-url',
    'data-mcp-agg-count',
    'data-mcp-agg-health',
    'data-mcp-agg-toggle',
    'data-mcp-agg-tokens-open',
    'data-mcp-agg-open',
    'data-mcp-agg-empty',
    'data-mcp-agg-add-member',
    'data-mcp-agg-member',
    'data-mcp-agg-member-toggle',
    'data-mcp-agg-member-check',
    'data-mcp-agg-member-edit',
    'data-mcp-agg-member-delete',
    'data-mcp-agg-tools-open',
    'data-mcp-agg-export',
    'data-mcp-agg-delete',
    'data-mcp-agg-url',
    '空聚合，暂无 MCP',
    '仍可复制地址、启用和创建 Token',
    '工具名始终为 &lt;成员 slug&gt;__&lt;工具名&gt;',
    '删除聚合会同时删除',
    '此操作不可撤销',
    '该成员的工具会立即从 /mcp/g/',
  ]) {
    assert.ok(aggregations.includes(marker), `mcp-aggregations.js 缺少 ${marker}`);
  }
  assert.equal(aggregations.includes('data-mcp-agg-copy='), false);
  assert.equal(aggregations.includes('从资源选择'), false);
  assert.equal(aggregations.includes('加入聚合'), false);
  assert.ok(!services.includes("id: 'mcp-aggregations'"));
  assert.ok(!services.includes('mountMcpAggregationSection'));
  assert.ok(app.includes('#/aggregates?kind=mcp'));
  assert.ok(aggregations.includes('/mcp/g/'));
  assert.ok(app.includes('mountMcpAggregationGrid'));
  assert.ok(app.includes('mountMcpAggregationDetailSection'));
});

test('聚合成员编辑：normalizeMember 保留 allowPrivate 与表单回填字段（A44/D-03）', () => {
  const member = normalizeMember({
    id: 7,
    aggregationId: 2,
    name: '私网成员',
    slug: 'lan',
    transport: 'http',
    enabled: true,
    allowPrivate: true,
    envKeys: ['A'],
    headerKeys: ['B'],
    toolCount: 3,
  });
  assert.equal(member.allowPrivate, true);
  assert.equal(member.id, 7);
  assert.equal(member.aggregationId, 2);
  assert.equal(member.name, '私网成员');
  assert.equal(member.slug, 'lan');
  assert.equal(member.transport, 'http');
  assert.equal(member.enabled, true);
  assert.equal(member.host, '');
  assert.deepEqual(member.envKeys, ['A']);
  assert.deepEqual(member.headerKeys, ['B']);
  assert.equal(member.envCount, 1);
  assert.equal(member.headerCount, 1);
  assert.equal(member.toolCount, 3);
  for (const [key, value] of Object.entries(member)) {
    assert.notEqual(value, undefined, `normalizeMember 不应输出 undefined 字段 ${key}`);
  }

  // 字段缺失时安全降级为 false / 0 / 空数组，不下传 undefined。
  const defaults = normalizeMember(null);
  assert.equal(defaults.allowPrivate, false);
  assert.equal(defaults.enabled, false);
  assert.equal(defaults.transport, 'stdio');
  assert.equal(defaults.host, '');
  assert.deepEqual(defaults.envKeys, []);
  assert.deepEqual(defaults.headerKeys, []);
  assert.equal(defaults.envCount, 0);
  assert.equal(defaults.headerCount, 0);
  assert.equal(defaults.toolCount, 0);

  // 后端显式返回 allowPrivate=false、计数 0 时保持原值。
  const explicit = normalizeMember({
    id: 8,
    name: '公网成员',
    slug: 'wan',
    transport: 'sse',
    allowPrivate: false,
    envKeys: ['A'],
    envCount: 0,
  });
  assert.equal(explicit.allowPrivate, false);
  assert.equal(explicit.envCount, 0);
  assert.equal(explicit.headerCount, 0);

  // 成员编辑把规范化后的成员交给共享编辑器；编辑器回填读取 server.allowPrivate。
  assert.match(aggregations, /export function normalizeMember/);
  assert.match(aggregations, /allowPrivate: Boolean\(item\.allowPrivate\)/);
  assert.match(aggregations, /server: member,/);
  assert.match(mcp, /const allowPrivate = isEdit \? Boolean\(server\.allowPrivate\) : false;/);
  assert.match(mcp, /data-mcp-field="allowPrivate" \$\{allowPrivate \? 'checked' : ''\}/);
  // 保存后回填路径（检查/开关/整页加载）都经过 normalizeMember，不能丢 allowPrivate。
  assert.match(aggregations, /normalizeMember\(data\.member\)/);
  assert.match(
    aggregations,
    /normalizeMember\(data\?\.server \|\| \{ \.\.\.member, enabled: next \}\)/
  );
});

test('设置页：对外地址可选、预览来源、非法提示与唯一 warning', () => {
  for (const marker of [
    'id="public-base"',
    'id="public-preview"',
    'id="public-note"',
    'id="public-link-example"',
    'data-public-source',
    'data-public-warning="public_url_unavailable"',
    '对外地址',
    '留空：按当前访问地址自动生成（推荐）',
    '填写：强制使用该地址；必须是 http(s)，不能带查询参数、锚点或账号密码。',
    '已保存的对外地址无效，当前已回退到按访问地址生成。请修正后保存。',
    '无法生成绝对地址。复制时会使用当前访问地址；导出将使用相对路径。可在上方填写对外地址。',
    '已保存，新的公开链接将使用该地址',
    '手动配置',
    '当前访问地址',
    '相对路径',
    '当前解析',
  ]) {
    assert.ok(app.includes(marker), `app.js 缺少 ${marker}`);
  }
  assert.equal(app.includes('public_base_url_missing'), false);
  assert.equal(app.includes('publicBaseUrl_missing'), false);
  assert.equal(app.includes('未配置公网地址，Claude Code'), false);
  assert.ok(app.includes('validatePublicBaseUrl'));
  assert.ok(app.includes("if (/[?#@\\\\]/.test(text))"));
});

test('API client：资源/聚合/Token/工具/导出/公开地址方法齐全且按端点', () => {
  for (const marker of [
    'mcpServers:',
    'mcpServer:',
    'createMcpServer:',
    'updateMcpServer:',
    'deleteMcpServer:',
    'checkMcpServer:',
    'exportMcpConfig:',
    'mcpPublicUrl:',
    'mcpServerTools:',
    'updateMcpServerTools:',
    'mcpServerTokens:',
    'createMcpServerToken:',
    'mcpAggregations:',
    'mcpAggregation:',
    'createMcpAggregation:',
    'updateMcpAggregation:',
    'deleteMcpAggregation:',
    'mcpAggregationTools:',
    'updateMcpAggregationTools:',
    'mcpAggregationTokens:',
    'createMcpAggregationToken:',
    'addMcpAggregationServer:',
    'updateMcpAggregationServer:',
    'deleteMcpAggregationServer:',
    'checkMcpAggregationServer:',
    'checkMcpAggregation:',
  ]) {
    assert.ok(api.includes(marker), `api.js 缺少 ${marker}`);
  }
  assert.ok(api.includes("request('/api/mcp/aggregations')"));
  assert.ok(api.includes('/servers/${id}/tools'));
  assert.ok(api.includes('/aggregations/${id}/servers'));
});

test('AI 页：任务选择器与预算提示保持 1.31 行为（无回归）', () => {
  for (const marker of [
    'const AI_TASKS =',
    "value: 'chat'",
    "value: 'diagnose'",
    "value: 'generate_source'",
    '最多 6 轮 / 12 次工具调用',
    '最多 10 轮 / 20 次工具调用',
    '最多 16 轮 / 30 次工具调用',
    'showTaskPicker',
    'data-ai-task',
    'aria-pressed',
    'data-ai-task-hint',
    'data-ai-kind-row',
    'selectedTask =',
    "task: showTaskPicker ? selectedTask : 'chat'",
    'data-ai-budget-continue',
    'data-ai-budget-diagnose',
    'ai-budget-title',
    'ai-budget-row',
    '已完成',
    '未完成',
    '建议下一步',
    '受预算限制，本轮未完成全部计划',
    '缩小生成范围后重试',
    'STEP_ERROR_LABELS',
    '已截断',
    '超时',
    '限流',
    'tool_budget_exhausted',
  ]) {
    assert.ok(ai.includes(marker), `ai.js 缺少 ${marker}`);
  }
  assert.ok(app.includes('showTaskPicker: true'));
  assert.ok(ai.includes("selectedTask !== 'generate_source'"));
  assert.ok(ai.includes('err?.status === 504'));
  assert.ok(ai.includes("stopReason === 'legacy_fallback'"));
});

test('审计展示：MCP 动作与字段中文标签', () => {
  for (const marker of [
    'mcp.builtin_toggle',
    'mcp.tools_update',
    'mcp.token_create',
    'mcp.token_rotate',
    'mcp.token_revoke',
    'mcp.call',
    'mcp.denied',
    'mcp.rate_limited',
    'tokenPrefix',
    'oldPrefix',
    'affectedTokens',
    'listChangedSent',
    'retryAfter',
  ]) {
    assert.ok(stats.includes(marker), `stats.js 缺少 ${marker}`);
  }
});

test('CSS：MCP 新增结构、390px 与深浅主题可读性', () => {
  for (const marker of [
    '.mcp-builtin-card',
    '.mcp-builtin-stats',
    '.mcp-builtin-stat',
    '.mcp-builtin-url',
    '.mcp-lock-badge',
    '.mcp-url-fallback',
    '.mcp-agg-card',
    '.mcp-agg-empty',
    '.mcp-agg-member',
    '.mcp-tools-group',
    '.mcp-tools-tool-reason',
    '.mcp-token-plaintext',
    '.mcp-token-profile-note',
    '.mcp-export-warning',
    '.mcp-endpoint-hint',
  ]) {
    assert.ok(css.includes(marker), `app.css 缺少 ${marker}`);
  }
  assert.match(css, /@media \(max-width: 390px\)[\s\S]*\.mcp-agg/);
  assert.match(css, /@media \(max-width: 390px\)[\s\S]*\.mcp-url-fallback/);
  assert.match(css, /\.mcp-agg-card\.is-disabled/);
  assert.match(css, /overflow-wrap:\s*anywhere/);
});
