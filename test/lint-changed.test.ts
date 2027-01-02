import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';

const SCRIPT = path.join(import.meta.dirname, '..', 'scripts', 'lint-changed.ts');

const ESLINT_CONFIG = "export default [{ rules: { 'no-unused-vars': 'error' } }];\n";
const CLEAN_SOURCE = 'export function ok() {\n  return 1;\n}\n';

function git(cwd: string, args: string[]) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

function write(dir: string, rel: string, content: string) {
  const file = path.join(dir, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function setupRepo(t: TestContext, files: Record<string, string>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-lint-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  git(dir, ['init', '-q']);
  git(dir, ['config', 'user.email', 'lint@test.invalid']);
  git(dir, ['config', 'user.name', 'lint']);
  for (const [rel, content] of Object.entries(files)) write(dir, rel, content);
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'base']);
  return { dir, base: git(dir, ['rev-parse', 'HEAD']).trim() };
}

function runLint(dir: string, base: string, env: NodeJS.ProcessEnv = {}, args: string[] = []) {
  const result = spawnSync(process.execPath, ['--no-warnings', SCRIPT, ...args], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, GATE_BASE_REF: base, ...env },
  });
  return {
    status: result.status,
    stdout: result.stdout || '',
    stderr: result.stderr || '',
    output: `${result.stdout || ''}${result.stderr || ''}`,
  };
}

// S3-5b 起移除 lint 基线：变更集内的存量文件与新文件一样要求 0 error，遗留的基线文件不再豁免。
test('存量文件新增 lint error 即拦截，无基线豁免', (t) => {
  const { dir, base } = setupRepo(t, {
    'eslint.config.js': ESLINT_CONFIG,
    'src/legacy.js': CLEAN_SOURCE,
  });
  write(dir, 'src/legacy.js', `${CLEAN_SOURCE}const unusedValue = 1;\n`);
  const result = runLint(dir, base);
  assert.equal(result.status, 1, result.output);
  assert.ok(result.output.includes('no-unused-vars'), result.output);
  assert.ok(result.output.includes('lint 未通过'), result.output);
});

test('遗留的 .quality/lint-baseline.json 不再豁免存量 error', (t) => {
  const { dir, base } = setupRepo(t, {
    'eslint.config.js': ESLINT_CONFIG,
    'src/legacy.js': `${CLEAN_SOURCE}const unusedValue = 1;\n`,
    '.quality/lint-baseline.json': `${JSON.stringify(
      { version: 1, files: { 'src/legacy.js': { 'no-unused-vars': 1 } } },
      null,
      2,
    )}\n`,
  });
  write(dir, 'src/legacy.js', `${CLEAN_SOURCE}const unusedValue = 2;\n`);
  const result = runLint(dir, base);
  assert.equal(result.status, 1, result.output);
  assert.ok(result.output.includes('no-unused-vars'), result.output);
});

test('变更文件 0 error 时通过，warning 不阻断', (t) => {
  const { dir, base } = setupRepo(t, {
    'eslint.config.js': "export default [{ rules: { 'no-unused-vars': 'warn' } }];\n",
    'src/legacy.js': CLEAN_SOURCE,
  });
  write(dir, 'src/legacy.js', `${CLEAN_SOURCE}const unusedValue = 1;\n`);
  write(dir, 'src/fresh.js', CLEAN_SOURCE);
  const result = runLint(dir, base);
  assert.equal(result.status, 0, result.output);
  assert.ok(result.output.includes('lint 通过：2 个文件，0 error'), result.output);
  assert.ok(result.output.includes('lint 警告：1 条'), result.output);
});

test('无可 lint 的变更文件时直接通过', (t) => {
  const { dir, base } = setupRepo(t, { 'src/legacy.js': CLEAN_SOURCE, 'README.md': 'a\n' });
  write(dir, 'README.md', 'b\n');
  const result = runLint(dir, base);
  assert.equal(result.status, 0, result.output);
  assert.ok(result.output.includes('无变更文件'), result.output);
});

// AC-12：禁用注释扫描覆盖 src + web/src 且不受变更集限制，先于变更集 ESLint 执行。
test('web/src 下未改动的禁用注释违规仍拦截，且先于变更集 ESLint', (t) => {
  const { dir, base } = setupRepo(t, {
    'eslint.config.js': ESLINT_CONFIG,
    'src/legacy.js': CLEAN_SOURCE,
    'web/src/bad.tsx':
      'export const value = 1;\n// eslint-disable-next-line "no-console"\nconsole.log(value);\n',
  });
  write(dir, 'src/legacy.js', `${CLEAN_SOURCE}const unusedValue = 1;\n`);
  const result = runLint(dir, base);
  assert.equal(result.status, 1, result.output);
  assert.ok(result.output.includes('web/src/bad.tsx:2'), result.output);
  assert.ok(result.output.includes('禁用注释检查未通过'), result.output);
  assert.ok(!result.output.includes('no-unused-vars'), result.output);
  assert.ok(!result.output.includes('lint 未通过'), result.output);
});

test('--no-eslint：跳过变更集 ESLint，但禁用注释全图检查仍拦截', (t) => {
  const { dir, base } = setupRepo(t, {
    'eslint.config.js': ESLINT_CONFIG,
    'src/legacy.js': CLEAN_SOURCE,
  });
  write(dir, 'src/legacy.js', `${CLEAN_SOURCE}const unusedValue = 1;\n`);
  const skipped = runLint(dir, base, {}, ['--no-eslint']);
  assert.equal(skipped.status, 0, skipped.output);
  assert.ok(skipped.output.includes('lint 辅助检查通过'), skipped.output);
  write(
    dir,
    'web/src/bad.tsx',
    'export const value = 1;\n// eslint-disable-next-line "no-console"\nconsole.log(value);\n',
  );
  const blocked = runLint(dir, base, {}, ['--no-eslint']);
  assert.equal(blocked.status, 1, blocked.output);
  assert.ok(blocked.output.includes('禁用注释检查未通过'), blocked.output);
});
