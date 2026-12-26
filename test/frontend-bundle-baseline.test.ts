/*
 * W3-4/F16 首屏 bundle 基线与库归属检查：真实构建产物（需先 npm run build:web）+
 * 临时目录夹具覆盖库泄漏、体积回退、显式 --update、CLI 退出码与重复运行稳定性。
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { analyzeBundle, detectLibraries } from '../scripts/lib/bundle-graph.ts';
import {
  BASELINE_RELATIVE_PATH,
  buildSnapshot,
  readBaseline,
  runBundleCheck,
} from '../scripts/lib/bundle-baseline.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const script = path.join(root, 'scripts', 'check-bundle-baseline.ts');

function fixtureFiles(): Record<string, string> {
  const files: Record<string, string> = {
    'public/index.html': [
      '<!doctype html><html><head>',
      '<script type="module" crossorigin src="/assets/index-0000.js"></script>',
      '<link rel="modulepreload" crossorigin href="/assets/shared-0000.js">',
      '<link rel="stylesheet" crossorigin href="/assets/index-0000.css">',
      '</head><body></body></html>',
    ].join(''),
    'public/assets/index-0000.js': 'import{a as b}from"./shared-0000.js";export const e=b;',
    'public/assets/shared-0000.js': 'export const a=1;',
    'public/assets/index-0000.css': 'body{color:#fff}',
    'public/assets/login-page-0000.js': 'export default 1;',
    'public/assets/resources-page-0000.js': 'export default 1;',
    'public/assets/aggregates-page-0000.js':
      'import{x}from"./chart-data-table-0000.js";export const p=()=>import(`./chart-body-0000.js`);',
    'public/assets/chart-data-table-0000.js':
      'export const x=1;export const load=()=>import(`./chart-body-0000.js`);',
    'public/assets/chart-body-0000.js': 'export const ChartBody="recharts-surface";',
    'public/assets/logs-page-0000.js': 'export default 1;',
    'public/assets/mcp-resources-view-0000.js': 'export default 1;',
    'public/assets/ai-workbench-page-0000.js': 'export default 1;',
    'public/assets/settings-page-0000.js':
      'import{x}from"./lazy-code-editor-0000.js";export default x;',
    'public/assets/lazy-code-editor-0000.js':
      'export const x=1;export const load=()=>import(`./code-editor-0000.js`);',
    'public/assets/code-editor-0000.js': 'export const CodeEditor="@codemirror/state";',
  };
  return files;
}

function writeFiles(target: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    const file = path.join(target, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
}

async function withFixture(run: (tempRoot: string) => Promise<void> | void): Promise<void> {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-bundle-test-'));
  try {
    writeFiles(tempRoot, fixtureFiles());
    await run(tempRoot);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

function replaceFile(tempRoot: string, rel: string, content: string): void {
  fs.writeFileSync(path.join(tempRoot, rel), content);
}

test('detectLibraries：识别 Recharts/CodeMirror 特征与无关代码', () => {
  assert.deepEqual(detectLibraries('const a="recharts-surface";'), {
    recharts: true,
    codemirror: false,
  });
  assert.deepEqual(detectLibraries('const a="@codemirror/state";const b="cm-editor";'), {
    recharts: false,
    codemirror: true,
  });
  assert.deepEqual(detectLibraries('export const x=1;'), { recharts: false, codemirror: false });
});

test('夹具：归属与体积通过，基线不写绝对路径，显式更新后重复检查稳定', async () => {
  await withFixture((tempRoot) => {
    const updated = runBundleCheck({ root: tempRoot, update: true });
    assert.equal(updated.ok, true);
    assert.equal(updated.updated, true);
    const baselineFile = path.join(tempRoot, BASELINE_RELATIVE_PATH);
    const text = fs.readFileSync(baselineFile, 'utf8');
    assert.equal(text.includes(tempRoot), false, '基线不得包含绝对路径');
    assert.equal(readBaseline(tempRoot).version, 1);
    const first = runBundleCheck({ root: tempRoot });
    const second = runBundleCheck({ root: tempRoot });
    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    assert.deepEqual(first.snapshot, second.snapshot);
    assert.deepEqual(first.analysis.pages, second.analysis.pages);
  });
});

test('库泄漏回归：登录页静态引入 Recharts chunk 时失败且 --update 不覆盖基线', async () => {
  await withFixture((tempRoot) => {
    runBundleCheck({ root: tempRoot, update: true });
    const before = fs.readFileSync(path.join(tempRoot, BASELINE_RELATIVE_PATH), 'utf8');
    replaceFile(
      tempRoot,
      'public/assets/login-page-0000.js',
      'import{x}from"./chart-body-0000.js";export default x;',
    );
    const result = runBundleCheck({ root: tempRoot });
    assert.equal(result.ok, false);
    assert.equal(result.exitCode, 1);
    assert.match(result.violations.join('\n'), /页面 login 首屏静态闭包包含 Recharts/);
    const update = runBundleCheck({ root: tempRoot, update: true });
    assert.equal(update.ok, false);
    assert.equal(fs.readFileSync(path.join(tempRoot, BASELINE_RELATIVE_PATH), 'utf8'), before);
  });
});

test('体积回退：chunk 增长超容差失败；显式 --update 后可恢复通过', async () => {
  await withFixture((tempRoot) => {
    runBundleCheck({ root: tempRoot, update: true });
    const big = `export default "${'x'.repeat(8000)}";`;
    replaceFile(tempRoot, 'public/assets/login-page-0000.js', big);
    const failed = runBundleCheck({ root: tempRoot });
    assert.equal(failed.ok, false);
    assert.equal(failed.exitCode, 1);
    assert.match(failed.violations.join('\n'), /pages\.login\.js\.raw 超过基线容差/);
    const updated = runBundleCheck({ root: tempRoot, update: true });
    assert.equal(updated.ok, true);
    assert.equal(updated.updated, true);
    assert.equal(runBundleCheck({ root: tempRoot }).ok, true);
  });
});

test('CLI：干净夹具 exit 0、库泄漏 exit 1、缺构建 exit 2 且不输出绝对路径', async () => {
  await withFixture((tempRoot) => {
    runBundleCheck({ root: tempRoot, update: true });
    const clean = spawnSync(process.execPath, ['--no-warnings', script, '--root', tempRoot], {
      encoding: 'utf8',
    });
    assert.equal(clean.status, 0);
    assert.equal(`${clean.stdout}${clean.stderr}`.includes(tempRoot), false);
    replaceFile(
      tempRoot,
      'public/assets/settings-page-0000.js',
      'import{x}from"./code-editor-0000.js";export default x;',
    );
    const failed = spawnSync(process.execPath, ['--no-warnings', script, '--root', tempRoot], {
      encoding: 'utf8',
    });
    assert.equal(failed.status, 1);
    assert.match(failed.stderr, /bundle 基线检查失败/);
    assert.equal(`${failed.stdout}${failed.stderr}`.includes(tempRoot), false);
  });
  const emptyRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-bundle-test-'));
  try {
    const missing = spawnSync(process.execPath, ['--no-warnings', script, '--root', emptyRoot], {
      encoding: 'utf8',
    });
    assert.equal(missing.status, 2);
    assert.match(missing.stderr, /缺少 public\/index\.html/);
    assert.equal(`${missing.stdout}${missing.stderr}`.includes(emptyRoot), false);
  } finally {
    fs.rmSync(emptyRoot, { recursive: true, force: true });
  }
});

test('真实构建产物：当前 public/ 通过基线检查且无禁止首屏库归属', () => {
  const indexFile = path.join(root, 'public', 'index.html');
  assert.ok(fs.existsSync(indexFile), '缺少 public/index.html，请先运行 npm run build:web');
  const result = runBundleCheck({ root });
  assert.equal(result.exitCode, 0, result.violations.join('\n'));
  assert.equal(result.ok, true);
  const baseline = readBaseline(root);
  for (const page of ['login', 'resources', 'aggregates', 'mcp', 'settings']) {
    assert.equal(
      baseline.libraries.recharts.presentIn[page],
      false,
      `${page} 不得静态包含 Recharts`,
    );
  }
  assert.equal(baseline.libraries.codemirror.presentIn.entry, false);
  for (const page of ['login', 'resources', 'aggregates', 'logs', 'mcp', 'settings']) {
    assert.equal(
      baseline.libraries.codemirror.presentIn[page],
      false,
      `${page} 不得静态包含 CodeMirror`,
    );
  }
  assert.deepEqual(buildSnapshot(analyzeBundle(root)), result.snapshot);
});
