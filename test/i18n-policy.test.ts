/**
 * W4-1 i18n 方向契约：B 中文优先、英文最小集恰为三份、无翻译框架依赖。
 * 纯静态读取，不写仓库、不访问网络。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const pkg = JSON.parse(read('package.json')) as {
  version: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};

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

test('i18n 决策文档 frontmatter、索引与 README 可达', () => {
  const doc = read('docs/i18n-policy.md');
  const meta = frontmatter(doc);
  assert.equal(meta.status, 'current');
  assert.ok(meta.owner && meta.updated && meta.canonical_for);
  assert.equal(meta.canonical_for, 'i18n-policy');
  assert.match(read('docs/README.md'), /docs\/i18n-policy\.md/);
  assert.match(read('README.md'), /docs\/i18n-policy\.md/);
  assert.ok(fs.existsSync(path.join(ROOT, 'docs/i18n-policy.md')));
});

test('方向为 B 中文优先且非目标完整', () => {
  const doc = read('docs/i18n-policy.md');
  for (const needle of [
    'B 中文优先',
    '中文站长',
    '自托管',
    '不建设面向国际',
    '英文 UI',
    '错误消息',
    'i18n 框架',
    'i18next',
    'react-intl',
    '自动翻译',
    '语言切换',
    '翻译资源',
    '1–2 个页面',
    '项目所有者明确确认',
  ]) {
    assert.ok(doc.includes(needle), `i18n-policy 缺少：${needle}`);
  }
});

test('英文最小集恰为三份且既有声明与支持线一致', () => {
  const rootEnglish = fs
    .readdirSync(ROOT)
    .filter((name) => name.endsWith('.en.md'))
    .sort();
  assert.deepEqual(rootEnglish, ['README.en.md']);
  const enDocs = fs
    .readdirSync(path.join(ROOT, 'docs/en'))
    .filter((name) => name.endsWith('.md'))
    .map((name) => `docs/en/${name}`)
    .sort();
  assert.deepEqual(enDocs, ['docs/en/deployment.md', 'docs/en/security.md']);
  for (const file of ['docs/i18n-policy.md', 'docs/README.md', 'README.md']) {
    const text = read(file);
    for (const rel of ['README.en.md', 'docs/en/deployment.md', 'docs/en/security.md'])
      assert.ok(text.includes(rel), `${file} 缺少英文最小集 ${rel}`);
  }
  assert.match(read('README.en.md'), /Simplified Chinese/);
  const [major, minor] = pkg.version.split('.');
  assert.match(read('docs/en/security.md'), new RegExp(`current ${major}\\.${minor}\\.x line`));
});

test('无 i18n 框架依赖且应用 UI 未为 i18n 引入框架', () => {
  const all = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
  for (const name of Object.keys(all)) {
    assert.doesNotMatch(name, /i18next|react-intl|vue-i18n|lingui|formatjs|intl-messageformat/i);
  }
  const source = read('web/src/main.tsx');
  assert.doesNotMatch(source, /i18next|react-intl|createInstance/);
});
