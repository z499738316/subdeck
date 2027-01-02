import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { resolveBase } from '../scripts/lib/gate-common.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

interface Repo {
  cwd: string;
  first: string;
  head: string;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function makeRepo(t: TestContext, withOrigin = false): Repo {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-resolve-base-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  git(cwd, 'init', '-q');
  fs.writeFileSync(path.join(cwd, '.gitignore'), '.tmp-*\n');
  fs.writeFileSync(path.join(cwd, 'a.txt'), 'alpha\n');
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-qm', 'first');
  const first = git(cwd, 'rev-parse', 'HEAD');
  fs.writeFileSync(path.join(cwd, 'b.txt'), 'beta\n');
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-qm', 'second');
  const head = git(cwd, 'rev-parse', 'HEAD');
  if (withOrigin) git(cwd, 'update-ref', 'refs/remotes/origin/main', first);
  return { cwd, first, head };
}

test('resolveBase：无 origin/main 回退 HEAD；有 origin/main 用 merge-base', (t) => {
  const plain = makeRepo(t);
  const noOrigin = resolveBase(plain.cwd, {});
  assert.deepEqual(noOrigin, { ok: true, base: plain.head, source: 'HEAD' });
  const withOrigin = makeRepo(t, true);
  const merged = resolveBase(withOrigin.cwd, {});
  assert.deepEqual(merged, { ok: true, base: withOrigin.first, source: 'merge-base' });
});

test('resolveBase：env 注入等价且不读取 process.env；GATE_BASE_REF 优先', (t) => {
  const repo = makeRepo(t, true);
  const saved = process.env.GATE_BASE_REF;
  process.env.GATE_BASE_REF = 'no-such-ref-from-process';
  try {
    const injected = resolveBase(repo.cwd, { GATE_BASE_REF: repo.first });
    assert.deepEqual(injected, { ok: true, base: repo.first, source: 'GATE_BASE_REF' });
    const short = resolveBase(repo.cwd, { GATE_BASE_REF: repo.first.slice(0, 7) });
    assert.equal(short.ok && short.base, repo.first);
    const head = resolveBase(repo.cwd, { GATE_BASE_REF: 'HEAD' });
    assert.equal(head.ok && head.base, repo.head);
    const noEnv = resolveBase(repo.cwd, {});
    assert.equal(noEnv.ok && noEnv.source, 'merge-base');
  } finally {
    if (saved === undefined) delete process.env.GATE_BASE_REF;
    else process.env.GATE_BASE_REF = saved;
  }
});

test('resolveBase：坏 ref、选项注入 ref、非 git、空仓库均失败关闭', (t) => {
  const repo = makeRepo(t);
  const bad = resolveBase(repo.cwd, { GATE_BASE_REF: 'no-such-ref' });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /GATE_BASE_REF 无效：no-such-ref/);
  for (const evil of ['--help', '-n', '--output=/tmp/x']) {
    const result = resolveBase(repo.cwd, { GATE_BASE_REF: evil });
    assert.equal(result.ok, false, evil);
    assert.ok(result.error.includes('GATE_BASE_REF 无效'), result.error);
  }
  const noGit = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-resolve-base-nogit-'));
  t.after(() => fs.rmSync(noGit, { recursive: true, force: true }));
  const nonGit = resolveBase(noGit, {});
  assert.equal(nonGit.ok, false);
  assert.match(nonGit.error, /不是 git 仓库/);
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-resolve-base-empty-'));
  t.after(() => fs.rmSync(empty, { recursive: true, force: true }));
  git(empty, 'init', '-q');
  const noHead = resolveBase(empty, {});
  assert.equal(noHead.ok, false);
  assert.match(noHead.error, /无法解析 HEAD/);
});

function importFrom(specifier: string): string {
  return ['from', `'${specifier}'`].join(' ');
}

test('静态断言：base 解析只保留 gate-common.ts 一处实现', () => {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.ts')) files.push(full);
    }
  };
  walk(path.join(ROOT, 'scripts'));
  const implementation: string[] = [];
  const mergeBase: string[] = [];
  for (const file of files) {
    const source = fs.readFileSync(file, 'utf8');
    if (
      /export function resolveBase\s*\(/.test(source) ||
      /function resolveGateBase\s*\(/.test(source)
    ) {
      implementation.push(path.relative(ROOT, file).split(path.sep).join('/'));
    }
    if (source.includes("'merge-base', 'HEAD', 'origin/main'")) {
      mergeBase.push(path.relative(ROOT, file).split(path.sep).join('/'));
    }
  }
  assert.deepEqual(implementation, ['scripts/lib/gate-common.ts']);
  assert.deepEqual(mergeBase, ['scripts/lib/gate-common.ts']);
  const fingerprint = fs.readFileSync(path.join(ROOT, 'scripts/lib/gate-fingerprint.ts'), 'utf8');
  assert.ok(fingerprint.includes(importFrom('./gate-common.ts')));
  assert.equal(/'merge-base'/.test(fingerprint), false);
  assert.equal(/function resolveGateBase/.test(fingerprint), false);
  for (const rel of [
    'scripts/lint-changed.ts',
    'scripts/check-size.ts',
    'scripts/check-format.ts',
    'scripts/format-changed.ts',
    'scripts/format-baseline.ts',
    'scripts/lib/gate-web-changes.ts',
    'scripts/lib/gate-fingerprint.ts',
  ]) {
    const source = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.ok(
      source.includes(importFrom('./lib/gate-common.ts')) ||
        source.includes(importFrom('./gate-common.ts')),
      rel,
    );
    assert.ok(source.includes('resolveBase'), rel);
  }
});
