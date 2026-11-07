import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  clientDaysLabel,
  clientFreshnessInfo,
  clientGuideTabLabel,
  clientStatusInfo,
  normalizeClientDays,
} from '../public/js/client-guide.js';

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

const moduleSource = read('public/js/client-guide.js');
const servicesSource = read('public/js/services-page.js');
const appSource = read('public/js/app.js');
const apiSource = read('public/js/api.js');
const cssSource = read('public/css/app.css');

test('D7 客户端 tab、状态与统计范围文案', () => {
  assert.equal(clientGuideTabLabel('mihomo'), 'mihomo / Nikki');
  assert.equal(clientGuideTabLabel('legado'), 'Legado');
  assert.equal(clientGuideTabLabel('claude'), 'Claude Code / CC Switch');
  assert.equal(clientGuideTabLabel('nope'), '');

  assert.equal(clientStatusInfo('ok').label, '正常');
  assert.equal(clientStatusInfo('auth').label, '需登录');
  assert.equal(clientStatusInfo('error').label, '异常');
  assert.equal(clientStatusInfo('weird').label, '未知');

  assert.equal(clientDaysLabel(7), '近 7 天');
  assert.equal(clientDaysLabel(30), '近 30 天');
  assert.equal(normalizeClientDays(30), 30);
  assert.equal(normalizeClientDays('7'), 7);
  assert.equal(normalizeClientDays(90), 7);
  assert.equal(normalizeClientDays(undefined), 7);

  const now = Date.now();
  assert.equal(clientFreshnessInfo({}).label, '从未拉取');
  assert.equal(clientFreshnessInfo({ requestCount: 0 }).className, 'pending');
  assert.equal(
    clientFreshnessInfo({
      requestCount: 3,
      latestAt: new Date(now - 60_000).toISOString(),
      lastStatus: 200,
    }).label,
    '24h 活跃'
  );
  assert.equal(
    clientFreshnessInfo({
      requestCount: 3,
      latestAt: new Date(now - 3 * 24 * 3600 * 1000).toISOString(),
      lastStatus: 200,
    }).label,
    '7 天内活跃'
  );
  assert.equal(
    clientFreshnessInfo({
      requestCount: 3,
      latestAt: new Date(now - 20 * 24 * 3600 * 1000).toISOString(),
      lastStatus: 200,
    }).label,
    '超过 7 天未拉取'
  );
  assert.equal(
    clientFreshnessInfo({
      requestCount: 3,
      latestAt: new Date(now - 60_000).toISOString(),
      lastStatus: 401,
    }).label,
    '最近拉取失败'
  );
});

test('D7 资源卡 / 聚合卡有接入入口并打开向导', () => {
  for (const marker of [
    'data-guide-resource',
    'data-guide-aggregate',
    'openClientGuide({',
    "go('#/services/family')",
    "raw === '/services/clients'",
    'section: route.section || \'family\'',
  ]) {
    assert.ok(appSource.includes(marker), `缺少 app.js 接线：${marker}`);
  }
  assert.ok(servicesSource.includes("mountClientsSection(stage"));
  assert.ok(servicesSource.includes("id: 'clients'"));
});

test('D7 向导只渲染掩码，复制值一次性进入剪贴板后清空', () => {
  assert.ok(moduleSource.includes('escapeHtml(guide.maskedUrl || \'—\')'));
  assert.ok(moduleSource.includes('escapeHtml('));
  assert.ok(moduleSource.includes('copyText(value, { fallback: false })'));
  assert.ok(moduleSource.includes('value = \'\''));
  assert.ok(!/\$\{\s*value\s*\}/.test(moduleSource), '模板不能插值复制值');
  assert.ok(!/\$\{[^}]*\.token\s*\}/.test(moduleSource), '模板不能插值 token 字段');
  assert.ok(!moduleSource.includes('localStorage.'));
  assert.ok(!moduleSource.includes('sessionStorage'));
  assert.ok(!moduleSource.includes('console.log'));
  assert.ok(!moduleSource.includes('document.title'));

  for (const marker of [
    "data-guide-tab",
    "data-guide-copy=\"link\"",
    "data-guide-copy=\"token\"",
    "data-guide-copy=\"snippet\"",
    'data-guide-address',
    'data-guide-snippet',
    'guide-privacy',
    '不会写入页面、浏览器存储或日志',
  ]) {
    assert.ok(moduleSource.includes(marker), `缺少向导交互：${marker}`);
  }
});

test('D7 客户端状态表展示家族 / 最近 / 请求数 / 状态 / 目标类型', () => {
  for (const marker of [
    'data-clients-days="${days}"',
    'data-clients-retry',
    'data-clients-go-resources',
    'data-client-label',
    'data-label-reset',
    '恢复默认',
    'logs-table mobile-cards clients-table',
    'clientFreshnessInfo(item)',
    '从未拉取',
    '24h 活跃',
    '超过 7 天未拉取',
    '最近拉取失败',
    '不会新增埋点',
    '不记录 IP、完整 UA 或设备指纹',
  ]) {
    assert.ok(moduleSource.includes(marker), `缺少客户端状态交互：${marker}`);
  }
  assert.ok(!moduleSource.includes('userAgent'));
  assert.ok(!moduleSource.includes('user_agent'));
});

test('D7 API 客户端包含向导、一次性复制、状态与标签端点', () => {
  for (const marker of [
    "request(withQuery('/api/clients/status'",
    "request('/api/clients/labels'",
    "request('/api/clients/labels', { method: 'PUT'",
    "request(withQuery('/api/clients/guide'",
    "request('/api/clients/guide/copy'",
  ]) {
    assert.ok(apiSource.includes(marker), `缺少 API 端点：${marker}`);
  }
});

test('D7 向导与状态页有 390px / 深色浅色样式', () => {
  for (const marker of [
    '.guide-tabs',
    '.guide-panel',
    '.guide-address',
    '.guide-snippet',
    '.clients-table',
    '.clients-privacy',
    '.clients-summary',
  ]) {
    assert.ok(cssSource.includes(marker), `缺少样式：${marker}`);
  }
  const narrowBlocks = mediaBlocks(cssSource);
  assert.ok(
    narrowBlocks.some((block) => block.includes('.guide-tabs') || block.includes('.guide-')),
    '390px 媒体块必须包含向导样式'
  );
  assert.ok(
    narrowBlocks.some((block) => block.includes('.clients-')),
    '390px 媒体块必须包含客户端状态样式'
  );
});
