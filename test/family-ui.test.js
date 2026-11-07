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
    "id: 'mcp'",
    "id: 'clients'",
    "data-services-tab",
    'services-stage',
    "mountFamilySection(stage",
    "history.replaceState",
  ]) {
    assert.ok(servicesSource.includes(marker), `缺少 services-page 接线：${marker}`);
  }
  for (const marker of [
    "raw === '/services' || raw === '/services/family'",
    "raw === '/services/mcp'",
    "raw === '/services/clients'",
    "go('#/services/family')",
    'section: route.section || \'family\'',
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
    "request('/api/family/probe'",
  ]) {
    assert.ok(apiSource.includes(marker), `缺少 API 端点：${marker}`);
  }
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
  const slice = cssSource.slice(cssSource.lastIndexOf('@media (max-width: 390px)'));
  assert.ok(slice.includes('.services-tabs'));
  assert.ok(slice.includes('.family-toolbar') || slice.includes('.family-list'));
});
