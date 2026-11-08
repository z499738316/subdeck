import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  familyCheckAllCountdownText,
  familyCheckErrorMessage,
  familyElapsedText,
  familyHostLabel,
  familyIntervalText,
  familyStatusLabel,
} from '../public/js/family.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

/**
 * 提取所有指定媒体块的正文（按花括号配平）。
 * 1.32.0 起 app.css 末尾还有其它 390px 块，不能只取最后一个。
 */
function mediaBlocks(source, query = '@media (max-width: 390px)') {
  const blocks = [];
  let index = source.indexOf(query);
  while (index >= 0) {
    const open = source.indexOf('{', index + query.length);
    assert.ok(open >= 0, `媒体块缺少左花括号：${query}`);
    let depth = 0;
    let close = -1;
    for (let cursor = open; cursor < source.length; cursor += 1) {
      if (source[cursor] === '{') depth += 1;
      else if (source[cursor] === '}') {
        depth -= 1;
        if (depth === 0) {
          close = cursor;
          break;
        }
      }
    }
    assert.ok(close > open, `媒体块未闭合：${query}`);
    blocks.push(source.slice(open + 1, close));
    index = source.indexOf(query, close + 1);
  }
  assert.ok(blocks.length > 0, `未找到媒体块：${query}`);
  return blocks;
}

const moduleSource = read('public/js/family.js');
const servicesSource = read('public/js/services-page.js');
const appSource = read('public/js/app.js');
const apiSource = read('public/js/api.js');
const cssSource = read('public/css/app.css');

test('D11 状态、耗时、间隔与主机掩码文案', () => {
  assert.equal(familyStatusLabel('online'), '在线');
  assert.equal(familyStatusLabel('auth'), '需登录');
  assert.equal(familyStatusLabel('error'), '异常');
  assert.equal(familyStatusLabel('offline'), '离线');
  assert.equal(familyStatusLabel('unknown'), '未检查');
  assert.equal(familyStatusLabel('weird'), '未检查');

  assert.equal(familyElapsedText(0), '');
  assert.equal(familyElapsedText(980), '980 ms');
  assert.equal(familyElapsedText(1234), '1.2 s');
  assert.equal(familyElapsedText(65_000), '65 s');

  assert.equal(familyIntervalText(3600), '1 小时');
  assert.equal(familyIntervalText(300), '5 分钟');
  assert.equal(familyIntervalText(90), '90 秒');

  assert.equal(familyCheckAllCountdownText(60), '全部检查（60s）');
  assert.equal(familyCheckAllCountdownText(0), '全部检查');

  assert.equal(familyHostLabel('nas.home:5000'), 'nas.home:5000/****');
  assert.equal(familyHostLabel(''), '地址未设置');

  assert.equal(familyCheckErrorMessage('timeout'), '连接超时');
  assert.equal(familyCheckErrorMessage('redirect_blocked'), '重定向目标被阻止（内网或云元数据）');
  assert.equal(familyCheckErrorMessage('target_blocked'), '目标地址被阻止（内网或云元数据）');
  assert.equal(familyCheckErrorMessage('nope'), '');
});

test('D11 接入与状态包含家庭服务 tab，路由与侧栏可直达', () => {
  for (const marker of [
    "id: 'family'",
    "id: 'clients'",
    "data-services-tab",
    'services-stage',
    "mountFamilySection(stage",
    "history.replaceState",
  ]) {
    assert.ok(servicesSource.includes(marker), `缺少 services-page 接线：${marker}`);
  }
  assert.ok(!servicesSource.includes("id: 'mcp'"), '接入与状态不应再包含 MCP 标签');
  assert.ok(
    !servicesSource.includes('mcp-aggregations'),
    '接入与状态不应再包含 MCP 聚合标签'
  );
  for (const marker of [
    "raw === '/services' || raw === '/services/family'",
    "raw === '/services/clients'",
    "path === '/services/mcp'",
    "path === '/services/mcp-aggregations'",
    "go('#/services/family')",
    "section: route.section || 'family'",
  ]) {
    assert.ok(appSource.includes(marker), `缺少 app.js 路由：${marker}`);
  }
});

test('D11 列表只渲染 host/****，token 一次性复制后立即清空', () => {
  assert.ok(moduleSource.includes('escapeHtml(familyHostLabel(item.host))'));
  assert.ok(moduleSource.includes("copyText(token, { fallback: false })"));
  assert.ok(moduleSource.includes('token = \'\''));
  assert.ok(moduleSource.includes('data-family-page-token'));
  assert.ok(!/\$\{\s*token\s*\}/.test(moduleSource), '模板不能插值明文 token');
  assert.ok(!/\$\{[^}]*\.token\s*\}/.test(moduleSource), '模板不能插值接口 token 字段');
  assert.ok(!moduleSource.includes('localStorage.'), '不能把 token 写入 localStorage');
  assert.ok(!moduleSource.includes('localStorage['));
  assert.ok(!moduleSource.includes('sessionStorage'));
  assert.ok(!moduleSource.includes('console.log'));

  for (const marker of [
    'data-family-probe',
    'data-family-check-all',
    'data-family-create',
    'data-family-history',
    'data-family-page-rotate',
    'data-family-page-link',
    'data-family-page-preview',
    '169.254.169.254',
    'data-family-field="allowPrivate"',
    '只读 GET',
    '最近 100 条',
  ]) {
    assert.ok(moduleSource.includes(marker), `缺少家庭服务交互：${marker}`);
  }
});

test('D11 API 客户端包含家庭服务、状态页与探测开关端点', () => {
  for (const marker of [
    "request('/api/family/services')",
    '`/api/family/services/${id}`',
    '`/api/family/services/${id}/check`',
    '`/api/family/services/${id}/checks`',
    "request('/api/family/status')",
    "request('/api/family/check-all'",
    "request('/api/family/status-page'",
    "request('/api/family/status-page/link'",
    "request('/api/family/status-page/clear'",
    "request('/api/family/probe'",
  ]) {
    assert.ok(apiSource.includes(marker), `缺少 API 端点：${marker}`);
  }
});

test('1.30.1 状态页 token 清除入口、二次确认与安全边界', () => {
  for (const marker of [
    'data-family-page-clear-token',
    'data-testid="family-page-clear-token"',
    "'family-token-clear-dialog'",
    'data-testid="family-token-clear-consequences"',
    'data-testid="family-token-clear-cancel"',
    'data-testid="family-token-clear-confirm"',
    'data-testid="family-token-clear-error"',
    'data-testid="family-token-status"',
    'data-testid="family-page-token-empty-hint"',
    'data-testid="family-page-token-safety"',
    'data-testid="family-token-field"',
    'data-testid="family-page-token"',
    'data-testid="family-page-rotate"',
    '清除访问密钥？',
    '清除并停用',
    '正在清除…',
    '数据库备份中的旧密文不会随本次清除删除。',
    'token 只在启用或轮换时显示一次，页面不会回显明文。停用只关闭公开访问并保留 token；清除会删除 token 并停用状态页，旧链接无法恢复。',
    '尚未生成；启用状态页时会生成新 token。',
    '访问密钥已清除，公开状态页已停用。重新启用时会生成新 token。',
  ]) {
    assert.ok(moduleSource.includes(marker), `缺少 token 清除 UI：${marker}`);
  }

  for (const consequence of [
    '将永久删除已保存的访问密钥。',
    '公开状态页会同时停用。',
    '旧公开链接立即失效，页面内无法恢复。',
    '家庭服务、检查历史和其他公开链接不受影响。',
    '重新启用时会生成新的 token，旧 token 不会恢复。',
  ]) {
    assert.ok(moduleSource.includes(consequence), `缺少清除后果文案：${consequence}`);
  }

  assert.ok(
    moduleSource.includes(
      '清除失败：${reason}。请重试；如仍失败，请刷新页面确认当前状态。'
    ),
    '失败提示必须按 UI 方案给出安全化错误与刷新指引'
  );
  assert.ok(
    moduleSource.includes(
      'config.hasToken ? \'\' : \' disabled aria-describedby="family-page-token-empty-hint"\''
    ),
    '无 token 时轮换按钮必须禁用并用空态提示说明原因'
  );
  assert.ok(
    moduleSource.includes('if (data?.statusPage)'),
    '清除成功后必须用响应中的脱敏配置更新状态'
  );
  const clearSource = moduleSource.slice(
    moduleSource.indexOf('async function clearStatusPageToken'),
    moduleSource.indexOf('/* ---------------------------- 编辑器')
  );
  assert.ok(clearSource.length > 0, '缺少 clearStatusPageToken 实现');
  assert.ok(
    !/data\??\.token/.test(clearSource),
    '清除流程不得读取或渲染响应中的 token 字段'
  );
  assert.ok(
    /querySelector\('\[data-testid="family-token-field"\]'\)/.test(moduleSource),
    '清除成功后焦点应回到 token 字段容器'
  );

  for (const marker of [
    '.family-token-field',
    '.family-token-field:focus-visible',
    '.family-token-empty-hint',
    '.family-token-safety',
    '.family-token-danger',
  ]) {
    assert.ok(cssSource.includes(marker), `缺少 token 清除样式：${marker}`);
  }
  assert.match(
    cssSource,
    /@media \(max-width: 390px\) \{\s*\.family-token-danger \.btn \{[^}]*flex: 1 1 100%[^}]*min-height: 40px/,
    '390px 清除按钮必须整行且满足触控高度'
  );
});

test('D11 390px 与深浅色样式存在，状态色不只靠文字', () => {
  for (const marker of [
    '.services-tabs',
    '.services-tab.is-active',
    '.family-status.online',
    '.family-status.auth',
    '.family-status.error',
    '.family-status.offline',
    '.family-status.unknown',
    '.family-page-panel',
    '.family-history',
  ]) {
    assert.ok(cssSource.includes(marker), `缺少样式：${marker}`);
  }
  const narrowBlocks = mediaBlocks(cssSource);
  assert.ok(
    narrowBlocks.some((block) => block.includes('.services-tabs')),
    '390px 媒体块必须包含 services tabs 样式'
  );
  assert.ok(
    narrowBlocks.some((block) => block.includes('.family-toolbar') || block.includes('.family-list')),
    '390px 媒体块必须包含家庭服务列表/工具栏样式'
  );
});
