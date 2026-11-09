import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const SCRIPT = path.join(import.meta.dirname, '..', 'scripts', 'lint-changed.js');

const ESLINT_CONFIG = "export default [{ rules: { 'no-unused-vars': 'error' } }];\n";
const CLEAN_SOURCE = 'export function ok() {\n  return 1;\n}\n';

function git(cwd, args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

function write(dir, rel, content) {
  const file = path.join(dir, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function setupRepo(t, files) {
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

function runLint(dir, base, env = {}) {
  const result = spawnSync(process.execPath, ['--no-warnings', SCRIPT], {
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

test('base 基线优先：同一变更抬高工作区基线仍拦截新增 lint error', (t) => {
  const { dir, base } = setupRepo(t, {
    'eslint.config.js': ESLINT_CONFIG,
    'src/legacy.js': CLEAN_SOURCE,
    '.quality/lint-baseline.json': `${JSON.stringify({ version: 1, files: {} }, null, 2)}\n`,
  });
  write(dir, 'src/legacy.js', `${CLEAN_SOURCE}const unusedValue = 1;\n`);
  write(
    dir,
    '.quality/lint-baseline.json',
    `${JSON.stringify({ version: 1, files: { 'src/legacy.js': { 'no-unused-vars': 1 } } }, null, 2)}\n`,
  );
  const result = runLint(dir, base);
  assert.equal(result.status, 1, result.output);
  assert.ok(result.output.includes('no-unused-vars'), result.output);
  assert.ok(result.output.includes('抬高'), result.output);
});

test('base 无基线时仅对本次新增的基线文件做 bootstrap，并输出审计提示', (t) => {
  const { dir, base } = setupRepo(t, {
    'eslint.config.js': ESLINT_CONFIG,
    'src/legacy.js': CLEAN_SOURCE,
  });
  write(dir, 'src/legacy.js', 'export function ok() {\n  return 2;\n}\n');
  write(dir, '.quality/lint-baseline.json', `${JSON.stringify({ version: 1, files: {} })}\n`);
  const result = runLint(dir, base);
  assert.equal(result.status, 0, result.output);
  assert.ok(result.output.includes('基线引导（bootstrap）'), result.output);
  assert.ok(result.output.includes('基线引导校验通过'), result.output);
});

test('bootstrap 基线高于 base 实际违规时 fail-closed', (t) => {
  const { dir, base } = setupRepo(t, {
    'eslint.config.js': ESLINT_CONFIG,
    'src/legacy.js': CLEAN_SOURCE,
  });
  write(dir, 'src/legacy.js', `${CLEAN_SOURCE}const unusedValue = 1;\n`);
  write(
    dir,
    '.quality/lint-baseline.json',
    `${JSON.stringify({ version: 1, files: { 'src/legacy.js': { 'no-unused-vars': 1 } } }, null, 2)}\n`,
  );
  const result = runLint(dir, base);
  assert.equal(result.status, 2, result.output);
  assert.ok(result.output.includes('基线引导校验失败'), result.output);
});

test('base 无基线且工作区无基线时退出 2', (t) => {
  const { dir, base } = setupRepo(t, { 'src/legacy.js': CLEAN_SOURCE });
  write(dir, 'src/legacy.js', 'export function ok() {\n  return 3;\n}\n');
  const result = runLint(dir, base);
  assert.equal(result.status, 2, result.output);
  assert.ok(result.output.includes('lint 基线不可用'), result.output);
});
