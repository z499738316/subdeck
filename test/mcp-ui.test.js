import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { builtinCardHtml, normalizeBuiltin } from '../public/js/mcp-builtin.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (name) => fs.readFileSync(path.join(root, name), 'utf8');

const mcp = read('public/js/mcp.js');
const builtin = read('public/js/mcp-builtin.js');
const ai = read('public/js/ai.js');
const app = read('public/js/app.js');
const stats = read('public/js/stats.js');
const api = read('public/js/api.js');
const css = read('public/css/app.css');

const activeBuiltin = {
  id: 0,
  builtin: true,
  name: 'subdeck',
  transport: 'http',
  url: 'https://deck.example.com/mcp',
  urlConfigured: true,
  enabled: true,
  effectiveToolCount: 18,
  readonlyToolCount: 22,
  tokenCount: 3,
  activeTokenCount: 2,
  expiredTokenCount: 1,
  revokedTokenCount: 0,
};

test('内置卡片：加载/缺失/正常/停用/无 Token/无公网地址都可如实表达', () => {
  const loading = builtinCardHtml(null, { loading: true });
  assert.match(loading, /data-mcp-builtin/);
  assert.match(loading, /aria-busy="true"/);
  assert.match(loading, /mcp-builtin-skeleton/);

  const missing = builtinCardHtml(null, { missing: true });
  assert.match(missing, /未读取到内置 MCP/);
  assert.match(missing, /1\.31\.0/);
  assert.match(missing, /data-mcp-builtin-retry/);

  const normal = builtinCardHtml(activeBuiltin);
  assert.match(normal, /Sub-Deck（内置）/);
  assert.match(normal, /内置/);
  assert.match(normal, /HTTP/);
  assert.match(normal, /运行中/);
  assert.match(normal, /https:\/\/deck\.example\.com\/mcp/);
  assert.match(normal, /有效工具 <strong>18\/22/);
  assert.match(normal, /Token 2 可用 \/ 共 3/);
  assert.match(normal, /data-mcp-builtin-toggle checked/);
  assert.match(normal, /data-mcp-builtin-tools/);
  assert.match(normal, /data-mcp-builtin-tokens/);
  assert.match(normal, /data-mcp-builtin-copy/);
  assert.match(normal, /data-mcp-builtin-copy-url/);
  assert.doesNotMatch(normal, /data-mcp-builtin-copy[^ >]*\sdisabled/);
  assert.doesNotMatch(normal, /未配置公网地址/);

  const disabled = builtinCardHtml({ ...activeBuiltin, enabled: false });
  assert.match(disabled, /已停用/);
  assert.match(disabled, /403（server_disabled）/);
  assert.match(disabled, /Token 保留，重新启用后/);
  assert.doesNotMatch(disabled, /data-mcp-builtin-toggle checked/);

  const noToken = builtinCardHtml({ ...activeBuiltin, tokenCount: 0, activeTokenCount: 0 });
  assert.match(noToken, /已启用 · 无 Token/);
  assert.match(noToken, /创建第一个 Token/);
  assert.match(noToken, /data-mcp-builtin-copy\s+disabled|disabled[^>]*>\s*.*复制配置/s);

  const expired = builtinCardHtml({
    ...activeBuiltin,
    tokenCount: 2,
    activeTokenCount: 0,
  });
  assert.match(expired, /已启用 · Token 全部失效/);
  assert.match(expired, /Token 全部失效/);
  assert.match(expired, /去 Token 管理/);

  const noUrl = builtinCardHtml({ ...activeBuiltin, url: '', urlConfigured: false });
  assert.match(noUrl, /未配置公网地址/);
  assert.match(noUrl, /data-mcp-builtin-copy-url disabled/);
  assert.match(noUrl, /data-mcp-builtin-copy disabled/);
  assert.match(noUrl, /href="#\/settings"/);

  const badTransport = builtinCardHtml({ ...activeBuiltin, transport: 'ws' });
  assert.match(badTransport, /内置传输方式异常/);
});

test('内置卡片没有删除/改名/改 URL/改 transport 入口，也不包含 Token 明文', () => {
  const html = builtinCardHtml(activeBuiltin);
  for (const forbidden of [
    'data-mcp-delete',
    'data-mcp-edit',
    'data-mcp-rename',
    'data-mcp-url',
    'data-mcp-transport',
    'data-mcp-check',
  ]) {
    assert.equal(html.includes(forbidden), false, `内置卡片不应有 ${forbidden}`);
  }
  assert.equal(html.includes('sdk_'), false);
  assert.doesNotMatch(html, /Bearer\s+[A-Za-z0-9._~+/=-]{8,}/);
  assert.equal(builtin.includes('data-mcp-builtin-delete'), false);
  assert.equal(builtin.includes('data-mcp-builtin-edit'), false);
});

test('normalizeBuiltin：固定 id/name/transport，缺省值安全', () => {
  assert.deepEqual(normalizeBuiltin(null), {
    id: 0,
    builtin: true,
    name: 'subdeck',
    transport: 'http',
    url: '',
    urlConfigured: false,
    enabled: false,
    status: '',
    effectiveToolCount: 0,
    readonlyToolCount: 0,
    tokenCount: 0,
    activeTokenCount: 0,
    expiredTokenCount: 0,
    revokedTokenCount: 0,
    toolsVersion: 0,
    lastUsedAt: '',
    notice: '',
  });
  const normalized = normalizeBuiltin({ ...activeBuiltin, url: ' https://a.example.com/mcp ' });
  assert.equal(normalized.url, 'https://a.example.com/mcp');
  assert.equal(normalized.builtin, true);
  assert.equal(normalized.id, 0);
});

test('MCP 页集成：内置卡片先于外部列表，复用外部编辑器，导出带内置占位符', () => {
  for (const hook of [
    "from './mcp-builtin.js'",
    'builtinCardHtml',
    'normalizeBuiltin',
    'openMcpToolsDialog',
    'openMcpTokensDialog',
    'data-mcp-list',
    'builtinIncluded',
    'SUBDECK_MCP_TOKEN',
  ]) {
    assert.ok(mcp.includes(hook), `mcp.js 缺少 ${hook}`);
  }
  // renderList 先拼内置卡片，再拼反馈与外部列表。
  assert.ok(mcp.includes('const builtinHtml'));
  assert.ok(mcp.indexOf('const builtinHtml') < mcp.indexOf('let externalHtml'));
  assert.ok(mcp.includes('${builtinHtml}${feedbackHtml()}${externalHtml}'));
  for (const hook of [
    'data-mcp-tools-list',
    'data-mcp-tools-summary',
    'data-mcp-tools-save',
    'data-mcp-token-create',
    'data-mcp-token-rotate',
    'data-mcp-token-revoke',
    'data-mcp-token-plain',
    'data-mcp-token-preview',
    'data-mcp-builtin-toggle',
  ]) {
    assert.ok(builtin.includes(hook), `mcp-builtin.js 缺少 ${hook}`);
  }
  // Token 明文只在创建/轮换响应中出现；关闭弹窗必须清空。
  assert.ok(builtin.includes('plain ='));
  assert.ok(builtin.includes('plaintext'));
  assert.ok(!builtin.includes('localStorage.setItem'));
  assert.ok(!builtin.includes('sessionStorage.setItem'));
  // 工具保存提交完整草稿，不是逐项立即写库。
  assert.ok(builtin.includes('categories'));
  assert.ok(builtin.includes('tools:'));
  assert.ok(builtin.includes('工具配置已保存，影响'));
  // 未保存关闭要确认。
  assert.ok(builtin.includes('放弃未保存的工具配置'));
  // 内置配置复制只用占位符。
  assert.ok(builtin.includes('builtinOnly'));
  assert.ok(builtin.includes('Token 使用占位符'));
});

test('API client：MCP 工具/Token/预览/导出方法齐全', () => {
  for (const hook of [
    'mcpTools:',
    'updateMcpTools:',
    'resetMcpTools:',
    'mcpProfiles:',
    'mcpTokens:',
    'createMcpToken:',
    'rotateMcpToken:',
    'revokeMcpToken:',
    'mcpTokenPreview:',
    'mcpTokenTools:',
  ]) {
    assert.ok(api.includes(hook), `api.js 缺少 ${hook}`);
  }
});

test('AI 页：任务选择器只在新对话显示，生成源才显示资源类型', () => {
  for (const hook of [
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
    'task: showTaskPicker ? selectedTask : \'chat\'',
  ]) {
    assert.ok(ai.includes(hook), `ai.js 缺少 ${hook}`);
  }
  assert.ok(app.includes('showTaskPicker: true'));
  assert.ok(ai.includes("selectedTask !== 'generate_source'"));
});

test('AI 页：预算提示展示已完成/未完成/建议下一步，不假装完成', () => {
  for (const hook of [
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
    assert.ok(ai.includes(hook), `ai.js 缺少 ${hook}`);
  }
  assert.ok(ai.includes("stopReason === 'legacy_fallback'"));
  assert.ok(ai.includes('err?.status === 504'));
});

test('审计展示：MCP 动作与字段有中文标签', () => {
  for (const hook of [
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
    assert.ok(stats.includes(hook), `stats.js 缺少 ${hook}`);
  }
});

test('CSS：MCP 内置卡片/工具/Token 与 AI 任务预算有移动端规则', () => {
  for (const hook of [
    '.mcp-builtin-card',
    '.mcp-builtin-head',
    '.mcp-builtin-warning',
    '.mcp-builtin-actions',
    '.mcp-tools-list',
    '.mcp-token-row',
    '.mcp-token-plain',
    '.ai-task-picker',
    '.ai-task-option',
    '.ai-budget',
    '.ai-budget-actions',
  ]) {
    assert.ok(css.includes(hook), `app.css 缺少 ${hook}`);
  }
  assert.match(css, /@media \(max-width: 640px\)[\s\S]*\.mcp-builtin/);
  assert.match(css, /@media \(max-width: 640px\)[\s\S]*\.ai-task-picker/);
});
