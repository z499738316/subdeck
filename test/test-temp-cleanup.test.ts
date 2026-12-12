/*
 * 测试临时目录清理（技术债批 AC-02/AC-03，2026-12-02）：
 * 子进程验证「清理失败不掩盖用例结论」两侧（通过+清理失败 exit 0、断言失败+清理失败 exit 1），
 * helper 单测验证失败标记/只删一次/不受控路径哨兵。fixture 只写系统临时目录，用后删除。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { cleanupTempDir, createTempDir } from './helpers/temp-dir.ts';

// 导出树/临时副本可能位于系统临时目录下；此时“仓库在临时目录之外”的断言不适用。
const repoRoot = path.resolve(import.meta.dirname, '..');
const tmpRoot = path.resolve(os.tmpdir());
const relativeFromTmp = path.relative(tmpRoot, repoRoot);
const repoUnderTmp =
  relativeFromTmp !== '' &&
  relativeFromTmp !== '..' &&
  !relativeFromTmp.startsWith(`..${path.sep}`) &&
  !path.isAbsolute(relativeFromTmp);

const HELPER_URL = pathToFileURL(path.join(import.meta.dirname, 'helpers', 'temp-dir.ts')).href;
const FIXTURE_PREFIX = 'subdeck-test-cleanup-fixture-';
const CHILD_PREFIX = 'subdeck-test-cleanup-child-';
const SENTINEL_PREFIX = 'subdeck-test-cleanup-sentinel-';
const fixtureDir = createTempDir(FIXTURE_PREFIX);
const fixtureScript = path.join(fixtureDir, 'temp-cleanup-fixture.mjs');

type CleanupOptions = { prefix?: string; rmSyncImpl?: typeof fs.rmSync };

fs.writeFileSync(
  fixtureScript,
  `import assert from 'node:assert/strict';
import fs from 'node:fs';
import { cleanupTempDir, createTempDir } from ${JSON.stringify(HELPER_URL)};

const mode = process.argv[2];
const prefix = ${JSON.stringify(CHILD_PREFIX)};
const dir = createTempDir(prefix);
function failRm() {
  const err = new Error('injected rm failure');
  err.code = 'EACCES';
  throw err;
}
let result;
try {
  result =
    mode === 'ok'
      ? cleanupTempDir(dir, { prefix })
      : cleanupTempDir(dir, { prefix, rmSyncImpl: failRm });
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
if (mode === 'ok') {
  assert.equal(result.ok, true);
  assert.equal(fs.existsSync(dir), false);
} else {
  assert.equal(result.ok, false);
  assert.equal(result.skipped, false);
  assert.equal(result.error, 'EACCES');
}
if (mode === 'assert-fail') assert.fail('fixture 断言失败：用例失败 + 清理失败');
`,
);

test.after(() => {
  try {
    fs.rmSync(fixtureDir, { recursive: true, force: true });
  } catch {
    /* 尽力清理 fixture 目录 */
  }
});

function runFixture(mode: string) {
  const result = spawnSync(process.execPath, ['--no-warnings', fixtureScript, mode], {
    encoding: 'utf8',
  });
  return { status: result.status, output: `${result.stdout || ''}${result.stderr || ''}` };
}

function captureWarnings(fn: () => unknown) {
  const lines: string[] = [];
  const original = console.warn;
  console.warn = (...args) => lines.push(args.join(' '));
  try {
    return { value: fn(), lines };
  } finally {
    console.warn = original;
  }
}

test('AC-03 通过用例 + 清理失败：子进程退出码 0，输出含 [test-cleanup] 诊断', () => {
  const result = runFixture('cleanup-fail');
  assert.equal(result.status, 0, result.output);
  assert.ok(result.output.includes('[test-cleanup] 清理临时目录失败：'), result.output);
  assert.ok(result.output.includes('（EACCES）'), result.output);
});

test('AC-03 断言失败 + 清理失败：退出码 1，原断言失败信息不被清理警告替换', () => {
  const result = runFixture('assert-fail');
  assert.equal(result.status, 1, result.output);
  assert.ok(result.output.includes('fixture 断言失败'), result.output);
  assert.ok(result.output.includes('[test-cleanup] 清理临时目录失败：'), result.output);
});

test('AC-03 正常清理：目录被删除且无清理警告', () => {
  const result = runFixture('ok');
  assert.equal(result.status, 0, result.output);
  assert.equal(result.output.includes('[test-cleanup]'), false, result.output);
});

test('AC-03 helper：注入抛错 rmSync 返回失败标记、只调用一次、目录保留', () => {
  const dir = createTempDir(CHILD_PREFIX);
  try {
    let calls = 0;
    const { value, lines } = captureWarnings(() =>
      cleanupTempDir(dir, {
        prefix: CHILD_PREFIX,
        rmSyncImpl: () => {
          calls += 1;
          const err: Error & { code?: string } = new Error('injected rm failure');
          err.code = 'EPERM';
          throw err;
        },
      } as CleanupOptions),
    );
    assert.deepEqual(value, { ok: false, skipped: false, error: 'EPERM' });
    assert.equal(calls, 1, '清理只执行一次，不二次删除');
    assert.equal(fs.existsSync(dir), true);
    assert.equal(lines.length, 1);
    assert.ok(lines[0].includes(`[test-cleanup] 清理临时目录失败：${dir}（EPERM）`), lines[0]);
    assert.equal(lines[0].includes('secret'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('AC-03 helper：正常清理成功标记、只调用一次、目录删除', () => {
  const dir = createTempDir(CHILD_PREFIX);
  let calls = 0;
  const { value, lines } = captureWarnings(() =>
    cleanupTempDir(dir, {
      prefix: CHILD_PREFIX,
      rmSyncImpl: (...args) => {
        calls += 1;
        return fs.rmSync(...args);
      },
    } as CleanupOptions),
  );
  assert.deepEqual(value, { ok: true, skipped: false, error: '' });
  assert.equal(calls, 1);
  assert.equal(fs.existsSync(dir), false);
  assert.deepEqual(lines, []);
});

test('AC-03 哨兵：前缀不匹配与系统临时目录之外的路径一律不删除', () => {
  const sentinel = createTempDir(SENTINEL_PREFIX);
  let calls = 0;
  const skipRm = () => {
    calls += 1;
  };
  try {
    const mismatch = captureWarnings(() =>
      cleanupTempDir(sentinel, {
        prefix: 'subdeck-test-cleanup-other-',
        rmSyncImpl: skipRm,
      } as CleanupOptions),
    );
    assert.deepEqual(mismatch.value, { ok: false, skipped: true, error: '' });
    assert.equal(calls, 0, '前缀不匹配不得调用删除');
    assert.equal(fs.existsSync(sentinel), true);
    assert.ok(mismatch.lines[0].includes('[test-cleanup] 跳过清理不受控临时目录：'));
    // 仓库内文件路径（不在系统临时目录下）：只跳过，不得删除。
    // 导出树位于系统临时目录内时该前提不成立，跳过本段（e2e-path-safety 同口径）。
    if (!repoUnderTmp) {
      const outside = path.join(import.meta.dirname, 'helpers', 'temp-dir.ts');
      const external = captureWarnings(() =>
        cleanupTempDir(outside, {
          prefix: 'temp-dir.ts',
          rmSyncImpl: skipRm,
        } as CleanupOptions),
      );
      assert.deepEqual(external.value, { ok: false, skipped: true, error: '' });
      assert.equal(calls, 0);
      assert.equal(fs.existsSync(outside), true);
    }
  } finally {
    fs.rmSync(sentinel, { recursive: true, force: true });
  }
});
