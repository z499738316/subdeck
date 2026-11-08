import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const appSource = read('public/js/app.js');
const apiSource = read('public/js/api.js');
const editorSource = read('public/js/profile-editor.js');
const versionsSource = read('public/js/aggregate-versions.js');
const cssSource = read('public/css/app.css');

test('整包配置聚合类型、路由与卡片入口', () => {
  assert.match(appSource, /profile:\s*\{[\s\S]*?label: '整包配置'/);
  assert.match(appSource, /path: \(slug\) => `\/profile\/\$\{slug\}\.yaml`/);
  assert.match(appSource, /const profile = raw\.match\(\/\^\\\/profile\\\/\(\\d\+\)\$\/\)/);
  assert.match(appSource, /return \{ name: 'profile', id: Number\(profile\[1\]\) \}/);
  assert.match(appSource, /route\.name === 'profile'/);
  assert.match(appSource, /renderProfileEditor\(\{/);
  assert.match(appSource, /const onAggregates = route\.name === 'aggregates' \|\| route\.name === 'profile'/);
  assert.match(appSource, /aggregate\.kind === 'profile'[\s\S]{0,160}go\(`#\/profile\/\$\{aggregate\.id\}`\)/);
  assert.match(appSource, /需要访问密钥/);
  assert.match(appSource, /聚合配置有七种类型[\s\S]*?整包配置和 MCP 聚合/);
});

test('整包创建弹窗强制访问密钥并跳转独立编辑器', () => {
  assert.match(appSource, /kind === 'profile'[\s\S]{0,240}tokenCheckbox\.disabled = true/);
  assert.match(appSource, /整包配置包含订阅访问密钥，必须启用访问密钥/);
  assert.match(appSource, /renderProfileCreateFields/);
  assert.match(appSource, /result\.aggregate\.kind === 'profile'[\s\S]{0,120}go\(`#\/profile\/\$\{result\.aggregate\.id\}`/);
});

test('编辑器包含全部分区、白名单设置与版本入口', () => {
  for (const label of ['基础', '订阅', '规则集', '策略组', '设置', '最终规则', '预览']) {
    assert.ok(editorSource.includes(`'${label}'`) || editorSource.includes(`${label}:`), label);
  }
  for (const key of [
    'mixed-port',
    'allow-lan',
    'log-level',
    'ipv6',
    'unified-delay',
    'tcp-concurrent',
  ]) {
    assert.ok(editorSource.includes(`'${key}'`), key);
  }
  assert.ok(!editorSource.includes("key: 'external-controller'"));
  assert.match(editorSource, /不提供 external-controller/);
  assert.match(editorSource, /url-test/);
  assert.match(editorSource, /fallback/);
  assert.match(editorSource, /load-balance/);
  assert.match(editorSource, /openProfileVersionHistory/);
  assert.match(editorSource, /MATCH,/);
});

test('预览掩码、复制/下载二次确认且不在 DOM 写入真实密钥', () => {
  assert.match(editorSource, /token 已掩码/);
  assert.match(editorSource, /订阅 token 已替换为/);
  assert.match(editorSource, /将复制包含真实访问密钥的完整 YAML 到剪贴板/);
  assert.match(editorSource, /整包配置包含订阅访问密钥，下载后请妥善保管/);
  assert.match(editorSource, /copyText\(text, \{ fallback: false \}\)/);
  assert.match(editorSource, /text = '';/);
  assert.match(editorSource, /aggregateProfileDownload/);
  assert.ok(!editorSource.includes('${draft.accessToken}'), '真实 token 不得写入模板');
  assert.ok(!editorSource.includes('escapeHtml(draft.accessToken'), '真实 token 不得写入模板');
  assert.ok(!editorSource.includes('value="${draft.rotationToken}'), '新 token 不得写入模板');
  assert.match(apiSource, /aggregateProfilePreview/);
  assert.match(apiSource, /aggregateProfileDownload/);
  assert.match(apiSource, /aggregateProfileVersions/);
  assert.match(apiSource, /aggregateProfileVersionDiff/);
  assert.match(apiSource, /restoreAggregateProfileVersion/);
  assert.match(apiSource, /previewAggregate/);
});

test('字段级错误、409 与停用警告有对应界面状态', () => {
  assert.match(editorSource, /fieldErrorMap/);
  assert.match(editorSource, /applyFieldErrors/);
  assert.ok(editorSource.includes('groups.${index}.name'));
  assert.ok(editorSource.includes('groups.${index}.members'));
  assert.match(editorSource, /first\.startsWith\('groups'\)/);
  assert.match(editorSource, /previewState\.noMembers/);
  assert.match(editorSource, /没有可用成员，无法生成配置（409）/);
  assert.match(editorSource, /updatePreviewActions/);
  assert.match(editorSource, /已停用，生成时跳过/);
});

test('版本弹窗支持 diff 与恢复，且提示生成新版本', () => {
  assert.match(versionsSource, /renderDiff/);
  assert.match(versionsSource, /aggregateProfileVersionDiff/);
  assert.match(versionsSource, /restoreAggregateProfileVersion/);
  assert.match(versionsSource, /恢复旧版本会生成一个新版本；公开链接与访问密钥保持不变/);
  assert.match(versionsSource, /不含订阅 token 与访问密钥/);
  assert.match(versionsSource, /还没有版本记录/);
});

test('响应式断点与移动端 390 样式存在', () => {
  assert.match(cssSource, /\.profile-layout \{[\s\S]*?grid-template-columns: minmax\(0, 1\.4fr\) minmax\(0, 1fr\)/);
  assert.match(cssSource, /@media \(max-width: 1100px\)[\s\S]*?\.profile-tab-preview/);
  assert.match(cssSource, /@media \(max-width: 720px\)[\s\S]*?\.profile-sticky/);
  assert.match(cssSource, /@media \(max-width: 390px\)[\s\S]*?max-height: 40dvh/);
  assert.match(cssSource, /\.profile-yaml[\s\S]*?overflow: auto/);
  assert.match(cssSource, /profile-yaml[\s\S]*?max-height: 55vh/);
});
