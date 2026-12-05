import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { assertSafeVisualDir, assertTempDataDir } from '../e2e/path-safety.ts';

/*
 * E2E 路径安全回归：视觉目录会被递归删除，临时 DATA_DIR 会被写入测试夹具，
 * 两者都只允许落在仓库内/系统临时目录内，禁止仓库根、家目录、根目录及其祖先。
 */

const repoRoot = path.resolve(import.meta.dirname, '..');
const tmpRoot = path.resolve(os.tmpdir());
const homeRoot = path.resolve(os.homedir());
// 导出树/临时副本可能位于系统临时目录下；此时“仓库在临时目录之外”的断言不适用。
const relativeFromTmp = path.relative(tmpRoot, repoRoot);
const repoUnderTmp =
  relativeFromTmp !== '' &&
  relativeFromTmp !== '..' &&
  !relativeFromTmp.startsWith(`..${path.sep}`) &&
  !path.isAbsolute(relativeFromTmp);

test('assertSafeVisualDir：允许仓库内默认视觉目录', () => {
  const target = path.join(repoRoot, '.quality', 'visual');
  assert.equal(assertSafeVisualDir(target, repoRoot), target);
});

test('assertSafeVisualDir：允许系统临时目录子目录', () => {
  const target = path.join(tmpRoot, 'subdeck-e2e-visual-test');
  assert.equal(assertSafeVisualDir(target, repoRoot), target);
});

test('assertSafeVisualDir：拒绝文件系统根、仓库根、家目录、临时目录根', () => {
  assert.throws(() => assertSafeVisualDir(path.parse(repoRoot).root, repoRoot), /根目录/);
  assert.throws(() => assertSafeVisualDir(repoRoot, repoRoot), /仓库根目录/);
  assert.throws(() => assertSafeVisualDir(homeRoot, repoRoot), /家目录/);
  assert.throws(
    () => assertSafeVisualDir(tmpRoot, repoRoot),
    repoUnderTmp ? /仓库根目录的祖先/ : /仓库与系统临时目录之外/,
  );
});

test('assertSafeVisualDir：拒绝仓库祖先目录', () => {
  assert.throws(() => assertSafeVisualDir(path.dirname(repoRoot), repoRoot), /仓库根目录的祖先/);
});

test('assertSafeVisualDir：拒绝仓库与临时目录之外的目录', () => {
  const target = path.join(homeRoot, 'subdeck-e2e-visual-outside');
  assert.throws(() => assertSafeVisualDir(target, repoRoot), /仓库与系统临时目录之外/);
});

test('assertTempDataDir：允许系统临时目录子目录', () => {
  const target = path.join(tmpRoot, 'subdeck-r1-e2e-test');
  assert.equal(assertTempDataDir(target), target);
});

test('assertTempDataDir：拒绝仓库、家目录与临时目录根', () => {
  if (!repoUnderTmp) {
    assert.throws(() => assertTempDataDir(path.join(repoRoot, 'data')), /系统临时目录/);
  }
  assert.throws(() => assertTempDataDir(homeRoot), /系统临时目录/);
  assert.throws(() => assertTempDataDir(tmpRoot), /系统临时目录/);
});
