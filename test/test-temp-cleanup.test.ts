/*
 * 测试临时目录清理（技术债批 AC-02/AC-03，2026-12-02）：
 * 子进程验证「清理失败不掩盖用例结论」两侧（通过+清理失败 exit 0、断言失败+清理失败 exit 1），
 * helper 单测验证失败标记/只删一次/不受控路径哨兵。fixture 只写系统临时目录，用后删除。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import {
  cleanupTempDir,
  createTempDir,
  createTempDirRegistry,
  installTempSignalCleanup,
} from './helpers/temp-dir.ts';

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

test('AC-07 helper：符号链接拒绝删除且不跟随，外部 DATA_DIR 不删除', () => {
  const target = createTempDir('subdeck-test-cleanup-target-');
  const link = path.join(os.tmpdir(), `subdeck-test-cleanup-link-${process.pid}`);
  fs.symlinkSync(target, link);
  try {
    const result = cleanupTempDir(link, { prefix: 'subdeck-test-cleanup-link-' });
    assert.deepEqual(result, { ok: false, skipped: true, error: 'symlink' });
    assert.equal(fs.statSync(target).isDirectory(), true, '符号链接目标必须保留');
  } finally {
    fs.rmSync(link, { force: true });
    fs.rmSync(target, { recursive: true, force: true });
  }
  const external = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-test-cleanup-env-'));
  const saved = process.env.DATA_DIR;
  process.env.DATA_DIR = external;
  try {
    const result = cleanupTempDir(external, { prefix: 'subdeck-test-cleanup-env-' });
    assert.deepEqual(result, { ok: false, skipped: true, error: '' });
    assert.equal(fs.existsSync(external), true, '外部 DATA_DIR 不得删除');
  } finally {
    if (saved === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = saved;
    fs.rmSync(external, { recursive: true, force: true });
  }
});

test('AC-07 helper：注册表登记/失败路径/清理一次；after 钩子与清理失败降级', () => {
  let afterHook: (() => void) | null = null;
  const registry = createTempDirRegistry({ after: (fn) => (afterHook = fn) });
  const first = registry.create('subdeck-test-cleanup-reg-');
  const second = registry.create('subdeck-test-cleanup-reg-');
  assert.equal(fs.existsSync(first), true);
  assert.equal(registry.directories().length, 2);
  const results = registry.cleanupAll();
  assert.equal(results.length, 2);
  assert.ok(results.every((item) => item.ok));
  assert.equal(fs.existsSync(second), false);
  const third = registry.create('subdeck-test-cleanup-reg-');
  const hook = afterHook as (() => void) | null;
  assert.ok(hook, '应注册 after 回调');
  hook?.();
  assert.equal(fs.existsSync(third), false, 'after 钩子触发时清理失败路径残留');
  const failing = createTempDirRegistry({
    rmSyncImpl: (() => {
      const err: Error & { code?: string } = new Error('injected rm failure');
      err.code = 'EPERM';
      throw err;
    }) as typeof fs.rmSync,
  });
  const keep = failing.create('subdeck-test-cleanup-reg-fail-');
  try {
    const failed = failing.cleanupAll();
    assert.equal(failed[0].ok, false);
    assert.equal(failed[0].error, 'EPERM');
    assert.equal(fs.existsSync(keep), true);
  } finally {
    fs.rmSync(keep, { recursive: true, force: true });
  }
});

async function runSignalCleanup(
  signal: 'SIGINT' | 'SIGTERM',
): Promise<{ dir: string; code: number | null }> {
  const script = path.join(fixtureDir, `signal-cleanup-${signal}.mjs`);
  fs.writeFileSync(
    script,
    `import { createTempDirRegistry, installTempSignalCleanup } from ${JSON.stringify(HELPER_URL)};
const registry = createTempDirRegistry();
const dir = registry.create(${JSON.stringify(CHILD_PREFIX)});
installTempSignalCleanup(() => registry.cleanupAll());
process.stdout.write(dir + String.fromCharCode(10));
setInterval(() => {}, 1000);
`,
  );
  const child = spawn(process.execPath, ['--no-warnings', script], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    const dir = await new Promise<string>((resolve, reject) => {
      let buffer = '';
      const timer = setTimeout(() => reject(new Error('等待子进程输出超时')), 5000);
      child.stdout.on('data', (chunk: Buffer) => {
        buffer += chunk.toString('utf8');
        const line = buffer.split('\n')[0]?.trim();
        if (line) {
          clearTimeout(timer);
          resolve(line);
        }
      });
      child.on('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`子进程提前退出 ${code}`));
      });
    });
    assert.equal(fs.existsSync(dir), true);
    const exited = new Promise<number | null>((resolve) => child.on('close', resolve));
    child.kill(signal);
    const code = await exited;
    return { dir, code };
  } finally {
    if (child.exitCode === null) child.kill('SIGKILL');
  }
}

test('AC-07 helper：SIGINT/SIGTERM 信号退出前清理已登记临时目录', async () => {
  for (const [signal, expected] of [
    ['SIGINT', 130],
    ['SIGTERM', 143],
  ] as const) {
    const { dir, code } = await runSignalCleanup(signal);
    assert.equal(code, expected, signal);
    assert.equal(fs.existsSync(dir), false, `${signal} 退出前必须清理`);
  }
});

test('AC-07 helper：installTempSignalCleanup 卸载后移除 exit/SIGINT/SIGTERM 监听', () => {
  const before = {
    exit: process.listenerCount('exit'),
    int: process.listenerCount('SIGINT'),
    term: process.listenerCount('SIGTERM'),
  };
  const uninstall = installTempSignalCleanup(() => undefined);
  assert.equal(process.listenerCount('exit'), before.exit + 1);
  assert.equal(process.listenerCount('SIGINT'), before.int + 1);
  assert.equal(process.listenerCount('SIGTERM'), before.term + 1);
  uninstall();
  assert.equal(process.listenerCount('exit'), before.exit);
  assert.equal(process.listenerCount('SIGINT'), before.int);
  assert.equal(process.listenerCount('SIGTERM'), before.term);
  uninstall();
  assert.equal(process.listenerCount('exit'), before.exit);
});

test('AC-07 helper：卸载后正常退出不执行清理、不留 exit 监听', () => {
  const script = path.join(fixtureDir, 'signal-uninstall.mjs');
  fs.writeFileSync(
    script,
    `import { createTempDirRegistry, installTempSignalCleanup } from ${JSON.stringify(HELPER_URL)};
const registry = createTempDirRegistry();
const dir = registry.create(${JSON.stringify(CHILD_PREFIX)});
const uninstall = installTempSignalCleanup(() => registry.cleanupAll());
uninstall();
process.stdout.write(dir + String.fromCharCode(10));
`,
  );
  const result = spawnSync(process.execPath, ['--no-warnings', script], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const dir = String(result.stdout || '').trim();
  assert.ok(dir.includes(CHILD_PREFIX), result.stdout);
  try {
    assert.equal(fs.existsSync(dir), true, '卸载后正常退出不得触发清理');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
