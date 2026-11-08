import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  RULE_FORMAT_TABS,
  ruleFormatFileName,
  ruleFormatPublicLink,
} from '../public/js/rule-formats.js';
import {
  MCP_TRANSPORTS,
  mcpCheckFailureText,
  mcpExportFilename,
  mcpStatusInfo,
} from '../public/js/mcp.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const appSource = read('public/js/app.js');
const apiSource = read('public/js/api.js');
const cssSource = read('public/css/app.css');
const statsSource = read('public/js/stats.js');
const ruleFormatsSource = read('public/js/rule-formats.js');
const opmlEditorSource = read('public/js/opml-editor.js');
const mcpSource = read('public/js/mcp.js');
const mcpBuiltinSource = read('public/js/mcp-builtin.js');
const servicesPageSource = read('public/js/services-page.js');

/* ------------------------------ D12 ------------------------------ */

test('D12：四种输出格式的公开链接与下载文件名', () => {
  assert.deepEqual(
    RULE_FORMAT_TABS.map((tab) => tab.id),
    ['mihomo-text', 'mihomo-yaml', 'sing-box', 'adguard']
  );
  assert.equal(RULE_FORMAT_TABS.find((tab) => tab.id === 'sing-box').ext, 'sing-box.json');
  assert.equal(RULE_FORMAT_TABS.find((tab) => tab.id === 'adguard').ext, 'adguard.txt');

  const base = 'https://sub.example/deck';
  const publicPath = '/rules/proxy/demo.list';
  assert.equal(
    ruleFormatPublicLink({ publicBaseUrl: base, publicPath, format: 'mihomo-text' }),
    `${base}${publicPath}`,
  );
  assert.equal(
    ruleFormatPublicLink({
      publicBaseUrl: base,
      publicPath,
      format: 'mihomo-text',
      accessToken: 'tok en',
    }),
    `${base}${publicPath}?token=tok%20en`,
  );
  assert.equal(
    ruleFormatPublicLink({ publicBaseUrl: base, publicPath, format: 'mihomo-yaml' }),
    '',
    'mihomo YAML 没有独立公开路径',
  );
  assert.equal(
    ruleFormatPublicLink({
      publicBaseUrl: base,
      publicPath,
      format: 'sing-box',
      accessToken: 't1',
    }),
    `${base}/rules/proxy/demo.sing-box.json?token=t1`,
  );
  assert.equal(
    ruleFormatPublicLink({
      publicBaseUrl: base,
      publicPath,
      format: 'adguard',
      strategy: 'direct',
    }),
    `${base}/rules/proxy/demo.adguard.txt?strategy=direct`,
  );
  assert.equal(
    ruleFormatPublicLink({
      publicBaseUrl: base,
      publicPath: '/rules/proxy/demo.json',
      format: 'sing-box',
    }),
    '',
    '非 .list 路径不拼接转换链接',
  );
  assert.equal(ruleFormatPublicLink({ publicPath: '', format: 'sing-box' }), '');

  assert.equal(ruleFormatFileName({ slug: 'demo', format: 'mihomo-text' }), 'demo.list');
  assert.equal(ruleFormatFileName({ slug: 'demo', format: 'mihomo-yaml' }), 'demo.yaml');
  assert.equal(ruleFormatFileName({ slug: 'demo', format: 'sing-box' }), 'demo.sing-box.json');
  assert.equal(ruleFormatFileName({ slug: 'demo', format: 'adguard' }), 'demo.adguard.txt');
  assert.equal(ruleFormatFileName({ slug: '../a/b', format: 'sing-box' }), '.._a_b.sing-box.json');
  assert.equal(ruleFormatFileName({ format: 'unknown' }), 'rules.txt');
});

test('D12：预览弹窗展示转换/跳过统计，入口覆盖资源与聚合', () => {
  assert.match(ruleFormatsSource, /已转换 \$\{converted\} 条 \/ 跳过 \$\{skipped\} 条/);
  assert.match(ruleFormatsSource, /data-rule-format-stats/);
  assert.match(ruleFormatsSource, /rule-format-skip-line/);
  assert.match(ruleFormatsSource, /rule-format-skip-reason/);
  assert.match(ruleFormatsSource, /ruleFormatPreview/);
  assert.match(ruleFormatsSource, /MAX_SKIP_ROWS/);

  assert.match(apiSource, /ruleFormatPreview: \(params\) => request\(withQuery\('\/api\/rule-formats\/preview'/);
  assert.match(appSource, /import \{ openRuleFormats \} from '\.\/rule-formats\.js'/);
  assert.match(appSource, /id="more-formats-btn"/);
  assert.match(appSource, /data-agg-formats=/);
  assert.match(appSource, /aggregate\.kind === 'rules'/);

  for (const selector of [
    '.rule-format-tabs',
    '.rule-format-tab',
    '.rule-format-stats',
    '.rule-format-preview',
    '.rule-format-skipped',
    '.rule-format-skip',
    '.rule-format-empty-note',
  ]) {
    assert.ok(cssSource.includes(selector), `缺少样式 ${selector}`);
  }
});

/* ------------------------------ D10 ------------------------------ */

test('D10：订阅清单接入资源类型、筛选、模板与编辑器分支', () => {
  assert.match(appSource, /import \{ renderOpmlEditor \} from '\.\/opml-editor\.js'/);
  assert.match(appSource, /opml: \{[\s\S]{0,200}label: '订阅清单'/);
  assert.match(appSource, /ext: 'xml'/);
  assert.match(appSource, /opml: \(slug\) => `\/opml\/\$\{slug\}\.xml`/);
  assert.match(appSource, /opml: '#\/opml'/);
  assert.match(appSource, /\['opml', '订阅清单'\]/);
  assert.match(appSource, /selectedKind === 'opml'/);
  assert.match(appSource, /resource\.kind === 'opml'[\s\S]{0,400}renderOpmlEditor/);
  assert.match(appSource, /go\('#\/opml', \{ skipLeaveGuard: true \}\)/);

  assert.match(opmlEditorSource, /export async function renderOpmlEditor/);
  assert.match(opmlEditorSource, /data-opml-feed/);
  assert.match(opmlEditorSource, /xmlUrl/);
  assert.match(opmlEditorSource, /htmlUrl/);
  assert.match(opmlEditorSource, /category/);
  assert.match(opmlEditorSource, /const MAX_FEEDS = 500/);
  assert.match(opmlEditorSource, /feeds\.length > MAX_FEEDS/);
  assert.match(opmlEditorSource, /api\.updateResource/);
  assert.match(opmlEditorSource, /openVersionHistory/);
  assert.match(opmlEditorSource, /confirmDialog/);

  for (const selector of [
    '.opml-editor',
    '.opml-body',
    '.opml-card',
    '.opml-feed-list',
    '.opml-feed-grid',
    '.opml-public',
    '.opml-preview',
  ]) {
    assert.ok(cssSource.includes(selector), `缺少样式 ${selector}`);
  }
});

/* ------------------------------ D9 ------------------------------ */

test('D9：MCP transport 与状态/失败/导出文件名纯函数', () => {
  assert.deepEqual(MCP_TRANSPORTS, ['stdio', 'http', 'sse', 'ws']);
  assert.deepEqual(mcpStatusInfo('on'), { label: '正常', className: 'on' });
  assert.equal(mcpStatusInfo('warn').label, '警告');
  assert.equal(mcpStatusInfo('bad').label, '异常');
  assert.equal(mcpStatusInfo(undefined).label, '未检查');
  assert.equal(mcpCheckFailureText('timeout'), '连接超时');
  assert.equal(mcpCheckFailureText('target_blocked'), '目标地址被阻止（可能属于内网）');
  assert.equal(mcpCheckFailureText('unknown-code'), '');
  assert.equal(mcpExportFilename('claude'), 'subdeck-mcp-claude.json');
  assert.equal(mcpExportFilename('ccswitch'), 'subdeck-mcp-ccswitch.json');
  assert.equal(mcpExportFilename('claude', true), 'subdeck-mcp-claude-plaintext.json');
  assert.equal(mcpExportFilename('weird', true), 'subdeck-mcp-claude-plaintext.json');
});

test('D9：页面、API、审计标签与关键交互接线', () => {
  assert.match(appSource, /import \{ renderServicesPage \} from '\.\/services-page\.js'/);
  assert.match(appSource, /raw === '\/services' \|\| raw === '\/services\/family'/);
  assert.match(appSource, /path === '\/services\/mcp'/);
  assert.match(appSource, /path === '\/services\/mcp-aggregations'/);
  assert.match(appSource, /raw === '\/services\/clients'/);
  assert.match(
    appSource,
    /renderServicesPage\(page, \{[\s\S]*?section: route\.section \|\| 'family',[\s\S]*?onSessionExpired: handleSessionExpired,/
  );
  assert.match(appSource, /data-services-nav/);
  assert.match(appSource, /go\('#\/services\/family'\)/);
  assert.match(appSource, /家庭服务 · 客户端接入/);

  assert.match(servicesPageSource, /export async function renderServicesPage/);
  assert.equal(servicesPageSource.includes('mountMcpSection'), false);
  assert.equal(servicesPageSource.includes('mountMcpAggregationSection'), false);

  for (const marker of [
    "mcpServers: () => request('/api/mcp/servers')",
    'createMcpServer',
    'updateMcpServer',
    'deleteMcpServer',
    'checkMcpServer',
    "exportMcpConfig: (params) => request(withQuery('/api/mcp/export'",
    "mcpPublicUrl:",
    'mcpServerTools',
    'createMcpServerToken',
    'mcpAggregations',
  ]) {
    assert.ok(apiSource.includes(marker), `API 缺少 ${marker}`);
  }

  for (const label of [
    '新建 MCP 服务器',
    '更新 MCP 服务器',
    '删除 MCP 服务器',
    '检查 MCP 服务器',
    '导出 MCP 配置',
    '启停内置 MCP',
    '更新 MCP 工具开关',
    '创建 MCP Token',
    '轮换 MCP Token',
    '撤销 MCP Token',
    'MCP 工具调用',
    'MCP 调用被拒绝',
    'MCP 调用被限流',
  ]) {
    assert.ok(statsSource.includes(label), `审计标签缺少 ${label}`);
  }

  // 明文导出走共享弹窗：二次确认、无存储、Token 明文不导出。
  assert.match(mcpBuiltinSource, /导出明文配置？/);
  assert.match(
    mcpBuiltinSource,
    /将包含环境变量与请求头值（不包含 MCP Token）。请只发送给可信客户端，并避免截图\/转发到聊天群。/
  );
  assert.match(mcpBuiltinSource, /data-mcp-export-plaintext/);
  assert.match(mcpBuiltinSource, /data-mcp-export-preview/);
  assert.match(mcpBuiltinSource, /onSessionExpired\?\.\(\)/);
  assert.equal(mcpBuiltinSource.includes('localStorage.setItem'), false);
  assert.equal(mcpBuiltinSource.includes('sessionStorage.setItem'), false);

  for (const selector of [
    '.services-page',
    '.mcp-section',
    '.mcp-row',
    '.mcp-transport-btn',
    '.mcp-pair-row',
    '.mcp-export-option',
    '.mcp-export-warning',
    '.mcp-builtin-card',
    '.mcp-agg-card',
  ]) {
    assert.ok(cssSource.includes(selector), `缺少样式 ${selector}`);
  }
});
