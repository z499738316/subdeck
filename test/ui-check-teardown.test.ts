// D-04 回归：ui:check teardown 只删除自身创建并带所有权标记的临时目录；
// 同前缀外部目录、他人标记、符号链接目标与仓库内目录一律不删。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  UI_CHECK_OWNER_MARKER,
  isOwnedUiCheckDir,
  markUiCheckOwnedDir,
  removeOwnedUiCheckDir,
} from '../e2e/path-safety.ts';
import uiCheckGlobalTeardown from '../e2e/ui-check/teardown.ts';

const repoRoot = path.resolve(import.meta.dirname, '..');
const tmpRoot = os.tmpdir();

function makeDir(prefix: string): string {
  return fs.mkdtempSync(path.join(tmpRoot, prefix));
}

function cleanupDir(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    /* 测试清理失败不影响用例结论 */
  }
}

test('D-04：所有权判定要求系统临时目录、ui-check 前缀、非 symlink 与 kind=ui-check 标记', () => {
  const own = makeDir('subdeck-uicheck-own-');
  const unmarked = makeDir('subdeck-uicheck-unmarked-');
  const other = makeDir('subdeck-uicheck-other-');
  const target = makeDir('subdeck-uicheck-target-');
  const link = path.join(tmpRoot, `subdeck-uicheck-link-${process.pid}-${Date.now()}`);
  try {
    markUiCheckOwnedDir(own, 'data');
    fs.writeFileSync(path.join(other, UI_CHECK_OWNER_MARKER), JSON.stringify({ kind: 'other' }));
    fs.symlinkSync(target, link);
    assert.equal(isOwnedUiCheckDir(own), true);
    assert.equal(isOwnedUiCheckDir(unmarked), false);
    assert.equal(isOwnedUiCheckDir(other), false);
    assert.equal(isOwnedUiCheckDir(link), false);
    assert.equal(isOwnedUiCheckDir(path.join(tmpRoot, 'not-uicheck-prefix')), false);
  } finally {
    fs.rmSync(link, { force: true });
    for (const dir of [own, unmarked, other, target]) cleanupDir(dir);
  }
});

test('D-04：teardown 只删带标记自建目录，保留同前缀外部目录/他人标记/符号链接', async () => {
  const ownData = makeDir('subdeck-uicheck-data-');
  const ownVisual = makeDir('subdeck-uicheck-visual-');
  const external = makeDir('subdeck-uicheck-external-');
  const otherMarker = makeDir('subdeck-uicheck-other-');
  const genericMarker = makeDir('subdeck-uicheck-generic-');
  const target = makeDir('subdeck-uicheck-target-');
  const link = path.join(tmpRoot, `subdeck-uicheck-link-${process.pid}-${Date.now()}`);
  const saved = {
    data: process.env.E2E_DATA_DIR,
    visual: process.env.UICHECK_VISUAL_DIR,
  };
  markUiCheckOwnedDir(ownData, 'data');
  markUiCheckOwnedDir(ownVisual, 'visual');
  fs.writeFileSync(path.join(external, 'keep.txt'), 'sentinel');
  fs.writeFileSync(
    path.join(otherMarker, UI_CHECK_OWNER_MARKER),
    JSON.stringify({ kind: 'other' }),
  );
  fs.writeFileSync(path.join(genericMarker, UI_CHECK_OWNER_MARKER), '1\n');
  fs.writeFileSync(path.join(target, 'keep.txt'), 'sentinel');
  fs.symlinkSync(target, link);
  try {
    process.env.E2E_DATA_DIR = ownData;
    process.env.UICHECK_VISUAL_DIR = ownVisual;
    await uiCheckGlobalTeardown();
    assert.equal(fs.existsSync(ownData), false, '自建带标记 DATA_DIR 应删除');
    assert.equal(fs.existsSync(ownVisual), false, '自建带标记视觉目录应删除');

    process.env.E2E_DATA_DIR = external;
    process.env.UICHECK_VISUAL_DIR = otherMarker;
    await uiCheckGlobalTeardown();
    assert.equal(fs.existsSync(external), true, '同前缀外部目录不得删除');
    assert.equal(fs.readFileSync(path.join(external, 'keep.txt'), 'utf8'), 'sentinel');
    assert.equal(fs.existsSync(otherMarker), true, '非 ui-check 标记目录不得删除');
    process.env.E2E_DATA_DIR = genericMarker;
    process.env.UICHECK_VISUAL_DIR = '';
    await uiCheckGlobalTeardown();
    assert.equal(fs.existsSync(genericMarker), true, '其他工具通用所有权标记目录不得删除');

    process.env.E2E_DATA_DIR = link;
    process.env.UICHECK_VISUAL_DIR = '';
    await uiCheckGlobalTeardown();
    assert.equal(fs.lstatSync(link).isSymbolicLink(), true, '符号链接本身不得删除');
    assert.equal(fs.readFileSync(path.join(target, 'keep.txt'), 'utf8'), 'sentinel');
    assert.equal(removeOwnedUiCheckDir(link), false);
  } finally {
    if (saved.data === undefined) delete process.env.E2E_DATA_DIR;
    else process.env.E2E_DATA_DIR = saved.data;
    if (saved.visual === undefined) delete process.env.UICHECK_VISUAL_DIR;
    else process.env.UICHECK_VISUAL_DIR = saved.visual;
    fs.rmSync(link, { force: true });
    for (const dir of [ownData, ownVisual, external, otherMarker, genericMarker, target])
      cleanupDir(dir);
  }
});

test('D-04：仓库内同前缀带标记目录（非系统临时目录）不被 teardown 删除', async () => {
  const root = fs.mkdtempSync(path.join(repoRoot, '.tmp-uicheck-safety-'));
  const outside = path.join(root, 'subdeck-uicheck-outside');
  fs.mkdirSync(outside);
  markUiCheckOwnedDir(outside, 'data');
  const saved = { data: process.env.E2E_DATA_DIR, visual: process.env.UICHECK_VISUAL_DIR };
  try {
    process.env.E2E_DATA_DIR = outside;
    process.env.UICHECK_VISUAL_DIR = '';
    await uiCheckGlobalTeardown();
    assert.equal(fs.existsSync(outside), true, '仓库内目录即使带标记也不得删除');
    assert.equal(isOwnedUiCheckDir(outside), false);
  } finally {
    if (saved.data === undefined) delete process.env.E2E_DATA_DIR;
    else process.env.E2E_DATA_DIR = saved.data;
    if (saved.visual === undefined) delete process.env.UICHECK_VISUAL_DIR;
    else process.env.UICHECK_VISUAL_DIR = saved.visual;
    cleanupDir(root);
  }
});
