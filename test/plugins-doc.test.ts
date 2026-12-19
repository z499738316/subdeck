/**
 * 插件文档契约：docs/plugins.md frontmatter/索引、L1 契约摘要、官方示例条件、
 * 安全边界与 L1/L2 独立指向；与官方示例常量同源；无内部路径/敏感信息。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { officialPluginExample } from '../src/modules/plugins/official.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function frontmatter(text: string): Record<string, string> {
  const match = text.match(/^---\n([\s\S]*?)\n---/);
  assert.ok(match, '缺少 frontmatter');
  return Object.fromEntries(
    match[1]
      .split('\n')
      .map((line) => /^([\w-]+):\s*(.*)$/.exec(line))
      .filter((item): item is RegExpExecArray => item !== null)
      .map((item) => [
        item[1],
        item[2]
          .trim()
          .replace(/^\[|\]$/g, '')
          .replace(/"/g, ''),
      ]),
  );
}

test('docs/plugins.md frontmatter、唯一 canonical_for 与索引登记', () => {
  const doc = read('docs/plugins.md');
  const meta = frontmatter(doc);
  assert.equal(meta.status, 'current');
  assert.equal(meta.canonical_for, 'plugins');
  assert.ok(meta.owner && meta.updated);
  assert.match(read('docs/README.md'), /docs\/plugins\.md/);
  assert.match(read('README.md'), /docs\/plugins\.md/);
  assert.match(read('README.en.md'), /docs\/plugins\.md/);
});

test('插件文档覆盖 manifest/包限制、hook 输入输出与 5 路径映射', () => {
  const doc = read('docs/plugins.md');
  for (const needle of [
    'rules.output.transform',
    'apiVersion',
    'index.mjs',
    '16 KiB',
    '256 KiB',
    '1 MiB',
    '4 MiB',
    '最多 20 个插件',
    '最多绑定 100 个规则聚合',
    'text/plain',
    'text/yaml',
    'application/json',
    'proxy-list',
    'proxy-sing-box',
    'proxy-adguard',
    'replacerule-legado',
    'tocrule-legado',
    'If-None-Match',
    'X-SubDeck-Rules',
    'X-SubDeck-Converted',
    'api-reference.md',
  ]) {
    assert.ok(doc.includes(needle), `plugins.md 缺少：${needle}`);
  }
});

test('官方示例条件、打包说明与源码常量一致', () => {
  const doc = read('docs/plugins.md');
  const pkg = officialPluginExample();
  for (const needle of [
    pkg.manifest.id,
    pkg.manifest.name,
    pkg.manifest.version,
    pkg.manifest.description,
    'DOMAIN-SUFFIX,ads.example.com,REJECT',
    'DOMAIN-SUFFIX,track.example.com,REJECT',
    'proxy-list',
    '原样返回',
    'YAML',
    'sing-box',
    'AdGuard',
    'Legado',
  ]) {
    assert.ok(doc.includes(needle), `plugins.md 缺少官方示例内容：${needle}`);
  }
  assert.ok(doc.includes("input.format !== 'proxy-list' || input.contentType !== 'text/plain'"));
  assert.ok(doc.includes('GET /api/v1/plugins/examples/official'));
});

test('文档事实口径：试运行仅 {content, contentType?, format?}，安装/更新/启用需 acknowledgeRisk', () => {
  const zh = read('docs/plugins.md');
  assert.ok(zh.includes('试运行请求体仅 `{content, contentType?, format?}`'));
  assert.equal(zh.includes('安装/更新/试运行请求体额外允许'), false);
  const en = read('docs/en/security.md');
  assert.ok(en.includes('install, update and enable require an explicit `acknowledgeRisk: true`'));
  assert.ok(en.includes('dry-run accepts only `{content, contentType?, format?}`'));
  assert.equal(en.includes('install/update/dry-run require'), false);
});

test('L1 安全边界与 L2 独立指向、无内部路径/真实敏感信息', () => {
  const doc = read('docs/plugins.md');
  for (const needle of [
    'plugin-host.md',
    'L2 受控插件宿主',
    '不是内核级隔离或强沙箱',
    '没有签名',
    '管理员可安装任意',
    '明文保存在数据库',
    'fail-open',
    '插件源码以明文',
    'AI 助手',
    'MCP',
    'process._debugProcess',
    'process._debugEnd',
    'os.setPriority',
  ]) {
    assert.ok(doc.includes(needle), `plugins.md 缺少：${needle}`);
  }
  for (const needle of ['process._debugProcess', 'process._debugEnd', 'os.setPriority']) {
    assert.ok(read('SECURITY.md').includes(needle), `SECURITY.md 缺少：${needle}`);
    assert.ok(read('docs/en/security.md').includes(needle), `docs/en/security.md 缺少：${needle}`);
  }
  const forbiddenTokens = [
    ['fei', 'shu'].join(''),
    ['pipe', 'line'].join(''),
    ['.', 'claude'].join(''),
    ['', 'data', 'myProject', ''].join('/'),
    ['', 'opt', ''].join('/'),
    ['', 'root', ''].join('/'),
  ];
  for (const forbidden of forbiddenTokens) {
    assert.equal(doc.includes(forbidden), false, `plugins.md 不得出现内部标识`);
  }
  assert.doesNotMatch(doc, /\b\d{1,3}(?:\.\d{1,3}){3}\b/);
  assert.doesNotMatch(doc, /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
});
