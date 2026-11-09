import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const SCRIPT = path.join(import.meta.dirname, '..', 'scripts', 'format-changed.js');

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

function setupRepo(t) {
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

function runFormat(dir, base) {
  const result = spawnSync(process.execPath, ['--no-warnings', SCRIPT], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, GATE_BASE_REF: base },
  });
  return { status: result.status, output: `${result.stdout || ''}${result.stderr || ''}` };
}

test('format 跳过 symlink，不写穿到仓库外', (t) => {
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

test('format 正常格式化普通新增文件', (t) => {
  const { dir, base } = setupRepo(t);
  write(dir, 'src/new.js', 'const value = "bad"\n');
  const result = runFormat(dir, base);
  assert.equal(result.status, 0, result.output);
  assert.equal(fs.readFileSync(path.join(dir, 'src', 'new.js'), 'utf8'), "const value = 'bad';\n");
});
