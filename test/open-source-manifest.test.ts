import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { globToRegExp, loadManifest, scanTree } from '../scripts/public-check.ts';

/*
 * B8 公开树清单契约：唯一清单结构、排除集、允许项必须带理由。
 * 只读静态断言，不构建公开树、不访问网络。
 */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
type ManifestExclusion = { pattern: string; reason?: string };
const manifest = loadManifest();
const excludes = manifest.exclude;
assert.ok(excludes, '清单必须包含 exclude 规则');
const allowlist = manifest.allowlist;
assert.ok(allowlist, '清单必须包含 allowlist');
const allowlistPaths = allowlist.paths;
assert.ok(allowlistPaths, '清单必须包含 allowlist.paths');
const forbiddenPaths = allowlistPaths.forbidden;
assert.ok(forbiddenPaths, '清单必须包含 allowlist.paths.forbidden');
const internalExclude = excludes.find((entry: ManifestExclusion) =>
  entry.reason?.includes('内部 AI 流水线'),
);
assert.ok(internalExclude, '缺少内部 AI 流水线排除');
const internalPrefix = internalExclude.pattern.replace(/\/\*\*$/, '');

test('manifest：版本、include 与内部/历史排除集', () => {
  assert.equal(manifest.version, 1);
  assert.deepEqual(manifest.include, ['**']);
  const patterns = excludes.map((entry: ManifestExclusion) => entry.pattern);
  for (const required of ['docs/archive/**'])
    assert.ok(patterns.includes(required), `缺少排除 ${required}`);
  assert.equal(new Set(patterns).size, patterns.length, '排除集不得重复');
  for (const entry of excludes) assert.ok(entry.reason?.trim(), `${entry.pattern} 缺少理由`);
});

test('manifest：排除集 glob 命中内部路径且不误伤公开文件', () => {
  const exclude: RegExp[] = excludes.map((entry: ManifestExclusion) => globToRegExp(entry.pattern));
  const excluded = [
    `${internalPrefix}/pipeline/x/03-dev.md`,
    '01-requirements.md',
    '02-ui.md',
    '03-dev.md',
    '04-test.md',
    '05-deploy.md',
    'docs/archive/old.md',
    'tools/feishu-pipeline.ts',
    'tools/feishu-pipeline-metrics.ts',
    'scripts/check-pipeline-artifacts.ts',
    'test/pipeline-gates.test.ts',
    'test/check-pipeline-artifacts.test.ts',
  ];
  for (const file of excluded)
    assert.ok(
      exclude.some((re) => re.test(file)),
      `${file} 应排除`,
    );
  const kept = [
    'README.md',
    'docs/usage.md',
    'docs/en/deployment.md',
    'scripts/open-source-manifest.json',
    'test/open-source-manifest.test.ts',
    '.github/workflows/ci.yml',
  ];
  for (const file of kept) assert.ok(!exclude.some((re) => re.test(file)), `${file} 不应排除`);
});

test('manifest：allowlist host/ip/secret 每条都带理由且无重复', () => {
  for (const key of ['hosts', 'ips', 'secretAllowPatterns']) {
    const entries: unknown = allowlist[key];
    assert.ok(Array.isArray(entries) && entries.length > 0, `${key} 不能为空`);
    for (const entry of entries) {
      assert.ok(entry.pattern?.trim(), `${key} 条目缺少 pattern`);
      assert.ok(entry.reason?.trim(), `${key} ${entry.pattern} 缺少理由`);
    }
    const patterns = entries.map((entry) => entry.pattern);
    assert.equal(new Set(patterns).size, patterns.length, `${key} 不得重复`);
  }
  assert.ok(forbiddenPaths.length > 0);
  for (const entry of forbiddenPaths)
    assert.ok(entry.pattern && entry.reason, 'forbidden path 需要 pattern/reason');
});

test('manifest：不得包含真实生产域名/私网段/个人邮箱', () => {
  const text = fs.readFileSync(path.join(root, 'scripts/open-source-manifest.json'), 'utf8');
  assert.doesNotMatch(text, /\b(?:10|172\.(?:1[6-9]|2\d|3[01])|192\.168)\.\d+\.\d+\.\d+\b/);
  assert.doesNotMatch(text, /@(?!example\.(?:com|test))[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
});

test('manifest：不得含真实内部路径，且清单原文扫描 0 命中', () => {
  const text = fs.readFileSync(path.join(root, 'scripts/open-source-manifest.json'), 'utf8');
  for (const value of [
    ['', 'data', 'myProject'].join('/'),
    ['', 'var', 'lib', 'subdeck'].join('/'),
    ['', 'etc', 'feishu-claude'].join('/'),
  ])
    assert.ok(!text.includes(value), `manifest 不得包含真实内部路径：${value}`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-manifest-scan-'));
  try {
    fs.mkdirSync(path.join(dir, 'scripts'));
    fs.writeFileSync(path.join(dir, 'scripts/open-source-manifest.json'), text);
    assert.deepEqual(scanTree(dir, manifest).hits, [], '清单自身必须 0 命中');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const source = fs.readFileSync(path.join(root, 'scripts/lib/public-scan.ts'), 'utf8');
  assert.doesNotMatch(source, /SKIP_SCAN/, '扫描器不得跳过清单文件');
});

test('public:check 源码使用唯一清单与 docs:check', () => {
  const source = fs.readFileSync(path.join(root, 'scripts/public-check.ts'), 'utf8');
  assert.match(source, /scripts['"],\s*['"]open-source-manifest\.json/);
  assert.match(source, /checkDocs\(/);
  assert.match(source, /scanned=\$\{scanned\} hits=\$\{hits\.length\}/);
  assert.match(source, /git['"],\s*\[?'ls-files'/);
});
