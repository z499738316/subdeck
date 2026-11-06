import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const appSource = fs.readFileSync(path.join(root, 'public/js/app.js'), 'utf8');
const apiSource = fs.readFileSync(path.join(root, 'public/js/api.js'), 'utf8');

/** 取 copySubscriptionLink + openSubscriptionFormats 两个相邻函数的源码。 */
function subscriptionFormatSection() {
  const start = appSource.indexOf('function copySubscriptionLink(');
  const end = appSource.indexOf('\nfunction parseProcessText(', start);
  assert.ok(start >= 0 && end > start, '找不到复制订阅链接相关函数');
  return {
    start,
    entry: appSource.slice(start, appSource.indexOf('function openSubscriptionFormats(', start)),
    section: appSource.slice(start, end),
  };
}

test('api.copySubscriptionLink 支持可选 target/options，不传时保持无 body 旧调用', async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url, options });
    return {
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      json: async () => ({ url: 'https://example.invalid/sub/x.yaml' }),
    };
  };
  try {
    const { api } = await import('../public/js/api.js');
    await api.copySubscriptionLink('订阅 A');
    await api.copySubscriptionLink('订阅 A', {
      target: 'singbox',
      includeUnsupportedProxy: true,
      prettyYaml: false,
      noFlow: true,
    });
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.equal(calls.length, 2);
  const expectedPath = `/deck/api/substore/subscriptions/${encodeURIComponent('订阅 A')}/link`;
  assert.equal(calls[0].url, expectedPath);
  assert.equal(calls[0].options.method, 'POST');
  assert.equal(calls[0].options.body, undefined, '旧调用不应发送 body');
  assert.equal(calls[0].options.headers['Content-Type'], undefined);

  assert.equal(calls[1].url, expectedPath);
  assert.equal(calls[1].options.method, 'POST');
  assert.deepEqual(JSON.parse(calls[1].options.body), {
    target: 'singbox',
    includeUnsupportedProxy: true,
    prettyYaml: false,
    noFlow: true,
  });
  assert.equal(calls[1].options.headers['Content-Type'], 'application/json');
});

test('格式入口不再直接请求/复制默认链接，打开弹窗不调用 /link', () => {
  const { entry, section } = subscriptionFormatSection();
  assert.match(entry, /openSubscriptionFormats\(item, button\)/, '入口应打开格式列表');
  assert.equal(entry.includes('api.copySubscriptionLink'), false, '打开列表前不得请求复制接口');
  assert.equal(entry.includes('copyText('), false, '打开列表前不得写入剪贴板');

  const clickIndex = section.indexOf("addEventListener('click'");
  const requestIndex = section.indexOf('api.copySubscriptionLink(');
  assert.ok(clickIndex >= 0, '复制按钮应有 click 监听');
  assert.ok(requestIndex > clickIndex, '只有点击格式复制按钮时才请求 /link');
});

test('格式弹窗复用现有行/选项结构，默认 mihomo 且无预览入口', () => {
  const { section } = subscriptionFormatSection();
  assert.match(section, /aggregateFormats\(\)/, '格式列表来自 state.aggregateFormats（含空时 mihomo 降级）');
  assert.match(section, /format\.id === 'mihomo'/, 'mihomo 行需要默认标记');
  assert.match(section, /mini-badge">默认</, 'mihomo 行展示“默认”');
  assert.match(section, /class="format-row"/, '复用 format-row 样式');
  assert.match(section, /class="format-options"/, '复用 format-options 样式');
  assert.match(section, /data-sub-format-copy=/, '每行只有复制链接操作');
  for (const option of ['includeUnsupportedProxy', 'prettyYaml', 'noFlow']) {
    assert.ok(section.includes(`data-format-option="${option}"`), `缺少选项 ${option}`);
  }
  assert.equal(section.includes('data-format-preview'), false, '不应恢复预览按钮');
  assert.equal(section.includes('previewAggregateFormat'), false, '不应调用预览逻辑');
  assert.equal(section.includes('预览'), false, '弹窗不应出现预览入口');
});

test('复制请求携带 target 与当前选项，响应 URL 只写剪贴板', () => {
  const { section } = subscriptionFormatSection();
  assert.match(section, /api\.copySubscriptionLink\(item\.name,\s*{/, '请求应携带格式参数');
  assert.match(section, /target:\s*format\.id/, '请求应携带规范格式 id');
  for (const option of ['includeUnsupportedProxy', 'prettyYaml', 'noFlow']) {
    assert.ok(
      section.includes(`${option}: options.${option}`),
      `请求应携带当前 ${option} 状态`
    );
  }
  assert.match(section, /copyText\(url,\s*{\s*fallback:\s*false\s*}\)/, '严格走系统剪贴板，不回落 DOM');
  assert.equal(/\$\{url\}/.test(section), false, '任何提示/模板都不应拼接完整 URL');
  assert.equal(section.includes('手动复制'), false, '失败提示不应引导手动复制 URL');
  assert.equal(section.includes('innerHTML'), false, '完整 URL 不得写入 DOM');
  assert.equal(section.includes('localStorage'), false);
  assert.equal(section.includes('sessionStorage'), false);
  assert.equal(section.includes('console.'), false, '完整 URL 不得写入 console');
});

test('复制失败错误提示覆盖 401/403/404/400 且不含 URL', () => {
  const { section } = subscriptionFormatSection();
  assert.match(section, /err\.status === 401/);
  assert.match(section, /err\.status === 403/);
  assert.match(section, /err\.status === 404/);
  assert.match(section, /err\.status === 400/);
  assert.match(section, /订阅不存在，可能已被删除/);
  assert.equal(section.includes('err.message || 复制失败，请检查浏览器剪贴板权限后重试'), false,
    '未知错误不得回显可能含 URL 的原始消息');
});

test('api.js copySubscriptionLink 保留可选 data 形参', () => {
  assert.match(apiSource, /copySubscriptionLink:\s*\(name,\s*data\)\s*=>/);
});
