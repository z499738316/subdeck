import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  maskTemplateUrl,
  summarizeTvboxChecks,
  tvboxElapsedText,
} from '../public/js/tvbox-checks.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const moduleSource = read('public/js/tvbox-checks.js');
const apiSource = read('public/js/api.js');
const appSource = read('public/js/app.js');
const cssSource = read('public/css/app.css');

test('TVBox 模板 URL 掩码只保留 protocol/host/path', () => {
  assert.equal(
    maskTemplateUrl('https://epg.example/a/{name}.xml?token=secret&sign=1'),
    'https://epg.example/a/%7Bname%7D.xml?****'
  );
  assert.equal(maskTemplateUrl('https://logo.example/a.png'), 'https://logo.example/a.png');
  assert.equal(maskTemplateUrl('http://user:pass@logo.example/a.png?x=1'), 'http://logo.example/a.png?****');
  assert.equal(maskTemplateUrl('not a url?token=x'), 'not a url');
  assert.equal(maskTemplateUrl(''), '');
});

test('耗时文案覆盖毫秒、秒与分钟', () => {
  assert.equal(tvboxElapsedText(0), '0 ms');
  assert.equal(tvboxElapsedText(980), '980 ms');
  assert.equal(tvboxElapsedText(1234), '1.2 s');
  assert.equal(tvboxElapsedText(65_000), '1 分 5 秒');
  assert.equal(tvboxElapsedText(undefined), '0 ms');
});

test('体检结果汇总只含状态与原因，不包含 URL', () => {
  const checks = [
    {
      status: 'pass',
      statusLabel: '通过',
      reasonCode: '',
      reasonLabel: '',
      targetName: 'CCTV1',
      host: 'live.example',
      url: 'https://live.example/secret.m3u8?token=abc',
    },
    { status: 'suspect', reasonCode: 'http_404', reasonLabel: 'HTTP 404' },
    { status: 'suspect', reasonCode: 'http_404', reasonLabel: 'HTTP 404' },
    { status: 'unknown', reasonCode: 'timeout', reasonLabel: '请求超时' },
    { status: 'unknown', reasonCode: 'weird', reasonLabel: '' },
  ];
  const summary = summarizeTvboxChecks(checks);
  assert.equal(summary.total, 5);
  assert.equal(summary.pass, 1);
  assert.equal(summary.suspect, 2);
  assert.equal(summary.unknown, 2);
  assert.deepEqual(summary.reasons, [
    { code: 'http_404', label: 'HTTP 404', count: 2 },
    { code: 'timeout', label: '请求超时', count: 1 },
    { code: 'weird', label: 'weird', count: 1 },
  ]);
  const text = JSON.stringify(summary);
  assert.ok(!text.includes('https://'));
  assert.ok(!text.includes('token='));
  assert.ok(!text.includes('live.example'));
});

test('API 客户端包含体检与模板端点', () => {
  for (const marker of [
    "tvboxCheckSummary: () => request('/api/tvbox-checks/summary')",
    "request(withQuery('/api/tvbox-checks/runs', { limit }))",
    '`/api/tvbox-checks/runs/${encodeURIComponent(runId)}`',
    "request('/api/tvbox-checks/runs', { method: 'POST', body: data || {} })",
    'cancelTvboxCheckRun',
    '`/api/resources/${id}/tvbox-templates`',
    '`/api/resources/${id}/tvbox-templates/preview`',
  ]) {
    assert.ok(apiSource.includes(marker), `缺少 API 端点：${marker}`);
  }
});

test('资源列表、编辑器与聚合卡都接入 TVBox 体检入口', () => {
  for (const marker of [
    'id="tvbox-check-root"',
    'mountTvboxCheckPanel(tvboxCheckRoot',
    'applyTvboxCheckSearch(state.search)',
    'id="tvbox-tools-btn"',
    'openTvboxTemplateDialog(resource',
    'data-agg-check="${aggregate.id}"',
    'data-tvbox-aggregate-check',
    'openTvboxCheckOverview({ onSessionExpired: handleSessionExpired })',
  ]) {
    assert.ok(appSource.includes(marker), `缺少 app.js 接线：${marker}`);
  }
  assert.ok(
    appSource.includes("else if (isTvbox()) applyTvboxCheckSearch(state.search)"),
    '搜索应同步到体检面板'
  );
});

test('体检模块具备三态、轮询、取消与详情标签页', () => {
  for (const marker of [
    'const POLL_MS = 2000',
    "document.visibilityState === 'hidden'",
    'cancelTvboxCheckRun(activeRun.runId)',
    "['overview', '概览']",
    "['targets', `目标 ${counts.targets}`]",
    "['live', `直播解析 ${counts.live}`]",
    "['templates', `模板 ${counts.templates}`]",
    "['history', '历史']",
    '多仓索引只输出子 URL，模板不会修改子仓内容',
    '自动体检未开启',
    '仅请求 HTTP 首段，不下载视频',
  ]) {
    assert.ok(moduleSource.includes(marker), `缺少体检交互：${marker}`);
  }
  assert.match(moduleSource, /maskTemplateUrl\(item\.epgTemplate\)/);
  assert.match(moduleSource, /maskTemplateUrl\(item\.logoTemplate\)/);
  assert.ok(!moduleSource.includes('document.cookie'));
  assert.ok(!moduleSource.includes('localStorage'));
});

test('体检面板样式按 390px 与深/浅色变量实现', () => {
  const marker = 'W2-D4 · TVBox 体检';
  const index = cssSource.indexOf(marker);
  assert.ok(index > 0, '缺少 W2-D4 样式段');
  // 只截取 W2-D4 自己的样式段，避免后续新增样式段的颜色/断点污染本断言。
  const nextSection = cssSource.indexOf('W2-D12 / D10 / D9', index);
  const scoped = cssSource.slice(index, nextSection > index ? nextSection : undefined);
  for (const markerClass of [
    '.tvbox-check-host',
    '.tvc-panel-actions',
    '.tvc-summary',
    '.tvc-tabs',
    '.tvc-target-table',
    '.tvc-template-fields',
    '.tvc-live-card',
    '.tvc-reason-bars',
    '.tvc-preview-box',
    '@media (max-width: 900px)',
    '@media (max-width: 640px)',
  ]) {
    assert.ok(scoped.includes(markerClass), `缺少样式：${markerClass}`);
  }
  assert.match(scoped, /min-height:\s*44px/, '移动端按钮应有 44px 触控高度');
  assert.equal(
    scoped.match(/#[0-9a-fA-F]{3,8}\b/g),
    null,
    'W2-D4 样式应使用主题变量，不写死颜色'
  );
  assert.ok(appSource.includes('tvbox-check-host'), '资源列表应挂载体检面板');
});
