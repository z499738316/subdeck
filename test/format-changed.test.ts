import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';

const SCRIPT = path.join(import.meta.dirname, '..', 'scripts', 'format-changed.ts');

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

function setupRepo(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-format-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  git(dir, ['init', '-q']);
  git(dir, ['config', 'user.email', 'format@test.invalid']);
  git(dir, ['config', 'user.name', 'format']);
  write(
    dir,
    '.prettierrc.json',
    `${JSON.stringify({ singleQuote: true, semi: true, printWidth: 100 }, null, 2)}\n`,
  );
  write(dir, 'README.md', '# fixture\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'base']);
  return { dir, base: git(dir, ['rev-parse', 'HEAD']).trim() };
}

function runFormat(dir: string, base: string) {
  const result = spawnSync(process.execPath, ['--no-warnings', SCRIPT], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, GATE_BASE_REF: base },
  });
  return { status: result.status, output: `${result.stdout || ''}${result.stderr || ''}` };
}

test('format 跳过 symlink，不写穿到仓库外', (t: TestContext) => {
  const { dir, base } = setupRepo(t);
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-format-outside-'));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  const target = path.join(outside, 'target.js');
  const original = 'const value = "bad"\n';
  fs.writeFileSync(target, original);
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.symlinkSync(target, path.join(dir, 'src', 'link.js'));
  const result = runFormat(dir, base);
  assert.equal(result.status, 0, result.output);
  assert.ok(result.output.includes('跳过（非普通文件或 symlink）：src/link.js'), result.output);
  assert.equal(fs.readFileSync(target, 'utf8'), original);
});

test('format 正常格式化普通新增文件', (t: TestContext) => {
  const { dir, base } = setupRepo(t);
  write(dir, 'src/new.js', 'const value = "bad"\n');
  const result = runFormat(dir, base);
  assert.equal(result.status, 0, result.output);
  assert.equal(fs.readFileSync(path.join(dir, 'src', 'new.js'), 'utf8'), "const value = 'bad';\n");
});

// ---- S4-25 第 0 步：check-format rename 归属同口径（01 §5 方案 1；用例对应 prep/test-plan §1.3 F1–F4） ----
// 本节测的是 scripts/check-format.ts（format:check），与上文 format-changed.ts（npm run format）不同脚本；
// 落位本文件为 01 §4.2 commit 1 白名单指定（“test/format-changed.test.js（format 检查单测，若涉及）”）。

const CHECK_SCRIPT = path.join(import.meta.dirname, '..', 'scripts', 'check-format.ts');

function runFormatCheck(dir: string, base: string) {
  const result = spawnSync(process.execPath, ['--no-warnings', CHECK_SCRIPT], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, GATE_BASE_REF: base },
  });
  return { status: result.status, output: `${result.stdout || ''}${result.stderr || ''}` };
}

// base 提交含给定文件（含 .quality/format-exempt.json 等登记文件），rename 场景用。
function setupRenameRepo(t: TestContext, files: Record<string, string>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-format-rename-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  git(dir, ['init', '-q']);
  git(dir, ['config', 'user.email', 'format@test.invalid']);
  git(dir, ['config', 'user.name', 'format']);
  write(
    dir,
    '.prettierrc.json',
    `${JSON.stringify({ singleQuote: true, semi: true, printWidth: 100 }, null, 2)}\n`,
  );
  for (const [rel, content] of Object.entries(files)) write(dir, rel, content);
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'base']);
  return { dir, base: git(dir, ['rev-parse', 'HEAD']).trim() };
}

function gitMv(dir: string, from: string, to: string) {
  fs.mkdirSync(path.dirname(path.join(dir, to)), { recursive: true });
  git(dir, ['mv', from, to]);
}

function exemptJson(files: Record<string, unknown>) {
  return `${JSON.stringify({ version: 1, files }, null, 2)}\n`;
}

// 双引号无分号：在 singleQuote+semi 配置下不是 Prettier clean。
const DIRTY_SOURCE = 'const value = "bad"\n';

test('check-format：rename + format-exempt re-key 后按存量豁免生效', (t: TestContext) => {
  const { dir, base } = setupRenameRepo(t, {
    'src/dirty.js': DIRTY_SOURCE,
    '.quality/format-exempt.json': exemptJson({ 'src/dirty.js': { task: 't', reason: 't' } }),
  });
  gitMv(dir, 'src/dirty.js', 'src/modules/dirty.js');
  const rekeyed = exemptJson({ 'src/modules/dirty.js': { task: 't', reason: 't' } });
  write(dir, '.quality/format-exempt.json', rekeyed);
  const result = runFormatCheck(dir, base);
  assert.equal(result.status, 0, result.output);
  assert.ok(result.output.includes('format:check 通过：2 个文件'), result.output);
  assert.ok(!result.output.includes('新文件未通过 Prettier'), result.output);
});

test('check-format：rename 漏 re-key 被拦（本批四文件漏改的检测器）', (t: TestContext) => {
  const { dir, base } = setupRenameRepo(t, {
    'src/dirty.js': DIRTY_SOURCE,
    '.quality/format-exempt.json': exemptJson({ 'src/dirty.js': { task: 't', reason: 't' } }),
  });
  gitMv(dir, 'src/dirty.js', 'src/modules/dirty.js');
  const result = runFormatCheck(dir, base);
  assert.equal(result.status, 1, result.output);
  assert.ok(
    result.output.includes('src/modules/dirty.js: 存量文件 base 即不干净且不在'),
    result.output,
  );
});

test('check-format：rename 不放宽 clean 变 dirty，仍按存量拦截', (t: TestContext) => {
  const clean = `${Array.from({ length: 30 }, (_, i) => `const value${i} = ${i};`).join('\n')}\n`;
  const { dir, base } = setupRenameRepo(t, { 'src/clean.js': clean });
  gitMv(dir, 'src/clean.js', 'src/modules/clean.js');
  // 30 行中改 1 行为双引号：约 96% 相似仍配对 rename，但 clean 基线不得被放宽。
  write(dir, 'src/modules/clean.js', clean.replace('const value0 = 0;', 'const value0 = "bad";'));
  const result = runFormatCheck(dir, base);
  assert.equal(result.status, 1, result.output);
  assert.ok(result.output.includes('存量文件 base 为 clean，改动后未通过 Prettier'), result.output);
});

test('check-format：未搬移的新增脏文件仍按新文件严判', (t: TestContext) => {
  const { dir, base } = setupRepo(t);
  write(dir, 'src/new.js', DIRTY_SOURCE);
  const result = runFormatCheck(dir, base);
  assert.equal(result.status, 1, result.output);
  assert.ok(result.output.includes('src/new.js: 新文件未通过 Prettier'), result.output);
});

// ---- W3-5 AC-10：format full（--all）全仓只读检查 ----

function runFormatAll(dir: string) {
  const result = spawnSync(process.execPath, ['--no-warnings', CHECK_SCRIPT, '--all'], {
    cwd: dir,
    encoding: 'utf8',
  });
  return { status: result.status, output: `${result.stdout || ''}${result.stderr || ''}` };
}

test('check-format --all：干净仓通过、注入脏文件非零、只读不自动改写', (t: TestContext) => {
  const { dir } = setupRepo(t);
  write(dir, 'src/clean.ts', "const value = 'ok';\n");
  const clean = runFormatAll(dir);
  assert.equal(clean.status, 0, clean.output);
  assert.ok(clean.output.includes('format:check --all 通过'), clean.output);
  write(dir, 'src/dirty.ts', DIRTY_SOURCE);
  const dirty = runFormatAll(dir);
  assert.equal(dirty.status, 1, dirty.output);
  assert.ok(dirty.output.includes('src/dirty.ts: 全仓文件未通过 Prettier'), dirty.output);
  assert.equal(fs.readFileSync(path.join(dir, 'src/dirty.ts'), 'utf8'), DIRTY_SOURCE);
});

test('check-format --all：遵守 format-exempt 边界与排除路径/符号链接', (t: TestContext) => {
  const { dir } = setupRepo(t);
  write(dir, 'src/dirty.ts', DIRTY_SOURCE);
  write(
    dir,
    '.quality/format-exempt.json',
    exemptJson({ 'src/dirty.ts': { task: 't', reason: 'legacy 豁免' } }),
  );
  write(dir, 'node_modules/pkg/index.js', DIRTY_SOURCE);
  write(dir, 'public/js/app.js', DIRTY_SOURCE);
  write(dir, 'dist/server.js', DIRTY_SOURCE);
  write(dir, 'package-lock.json', '{ "lockfileVersion": 3,"packages": {} }\n');
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-format-all-outside-'));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  fs.writeFileSync(path.join(outside, 'target.ts'), DIRTY_SOURCE);
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.symlinkSync(path.join(outside, 'target.ts'), path.join(dir, 'src', 'link.ts'));
  const exempted = runFormatAll(dir);
  assert.equal(exempted.status, 0, exempted.output);
  assert.ok(exempted.output.includes('跳过非普通文件/符号链接 1 个'), exempted.output);
  assert.equal(fs.readFileSync(path.join(outside, 'target.ts'), 'utf8'), DIRTY_SOURCE);
  fs.rmSync(path.join(dir, '.quality/format-exempt.json'));
  const strict = runFormatAll(dir);
  assert.equal(strict.status, 1, strict.output);
  assert.ok(strict.output.includes('src/dirty.ts: 全仓文件未通过 Prettier'), strict.output);
});
