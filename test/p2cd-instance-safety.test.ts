// D-01 回归：p2cd 临时实例 helper 的失败清理与 dispose 只删除自身创建且带所有权标记的目录，
// 绝不删除外部传入 DATA_DIR、仓库 data/、符号链接目标或系统目录。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { startSyntheticInstance } from './helpers/p2cd-instance.ts';

const repoRoot = path.resolve(import.meta.dirname, '..');
const tmpRoot = path.resolve(os.tmpdir());

function makeExtDir(prefix = 'subdeck-test-p2cd-ext-'): string {
  return fs.mkdtempSync(path.join(tmpRoot, prefix));
}

function cleanupDir(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    /* 测试清理失败不影响用例结论 */
  }
}

test('D-01：系统临时目录外的既有目录失败时保留哨兵且不改权限', async () => {
  const root = fs.mkdtempSync(path.join(repoRoot, '.tmp-p2cd-safety-'));
  const dir = path.join(root, 'external');
  fs.mkdirSync(dir);
  fs.chmodSync(dir, 0o755);
  fs.writeFileSync(path.join(dir, 'keep.txt'), 'sentinel');
  try {
    await assert.rejects(
      startSyntheticInstance({ dataDir: dir }),
      /临时数据目录必须在系统临时目录下/,
    );
    assert.equal(fs.existsSync(dir), true, '外部目录不得被删除');
    assert.equal(fs.statSync(dir).mode & 0o777, 0o755, '校验失败前不得修改权限');
    assert.equal(fs.readFileSync(path.join(dir, 'keep.txt'), 'utf8'), 'sentinel');
    assert.deepEqual(fs.readdirSync(dir).sort(), ['keep.txt']);
  } finally {
    cleanupDir(root);
  }
});

test('D-01：tmp 内外部 dataDir 在准备之后失败时保留哨兵、不写所有权标记', async () => {
  const dir = makeExtDir();
  fs.chmodSync(dir, 0o750);
  fs.writeFileSync(path.join(dir, 'keep.txt'), 'sentinel');
  try {
    await assert.rejects(
      startSyntheticInstance({ dataDir: dir, env: { DATA_DIR: '/forbidden' } }),
      /测试 env 不允许设置 DATA_DIR/,
    );
    assert.equal(fs.existsSync(dir), true, '外部传入目录不得因失败清理被删除');
    assert.equal(fs.statSync(dir).mode & 0o777, 0o750, '外部目录权限不得被修改');
    assert.equal(fs.readFileSync(path.join(dir, 'keep.txt'), 'utf8'), 'sentinel');
    assert.equal(
      fs.existsSync(path.join(dir, '.subdeck-temp-owned')),
      false,
      '不得向外部目录写入所有权标记',
    );
  } finally {
    cleanupDir(dir);
  }
});

test('D-01：自身创建的临时目录在准备之后失败时安全清理', async () => {
  const root = fs.mkdtempSync(path.join(tmpRoot, 'subdeck-test-p2cd-root-'));
  const saved = { TMPDIR: process.env.TMPDIR, TMP: process.env.TMP, TEMP: process.env.TEMP };
  process.env.TMPDIR = root;
  process.env.TMP = root;
  process.env.TEMP = root;
  try {
    await assert.rejects(
      startSyntheticInstance({ env: { DATA_DIR: '/forbidden' } }),
      /测试 env 不允许设置 DATA_DIR/,
    );
    assert.deepEqual(fs.readdirSync(root), [], '自建临时目录必须在失败路径清理');
  } finally {
    if (saved.TMPDIR === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = saved.TMPDIR;
    if (saved.TMP === undefined) delete process.env.TMP;
    else process.env.TMP = saved.TMP;
    if (saved.TEMP === undefined) delete process.env.TEMP;
    else process.env.TEMP = saved.TEMP;
    cleanupDir(root);
  }
});

test('D-01：仓库 data 目录不得作为临时 DATA_DIR 或被删除', async () => {
  const repoData = path.join(repoRoot, 'data');
  const existed = fs.existsSync(repoData);
  await assert.rejects(startSyntheticInstance({ dataDir: repoData }), /临时数据目录/);
  assert.equal(fs.existsSync(repoData), existed, '仓库 data 目录存在性必须保持不变');
  if (existed) assert.equal(fs.lstatSync(repoData).isDirectory(), true);
});

test('D-01：符号链接数据目录被拒绝，不跟随且不删除目标', async () => {
  const target = makeExtDir();
  fs.writeFileSync(path.join(target, 'keep.txt'), 'sentinel');
  const link = path.join(tmpRoot, `subdeck-test-p2cd-link-${process.pid}-${Date.now()}`);
  fs.symlinkSync(target, link);
  try {
    await assert.rejects(startSyntheticInstance({ dataDir: link }), /符号链接/);
    assert.equal(fs.lstatSync(link).isSymbolicLink(), true);
    assert.equal(fs.readFileSync(path.join(target, 'keep.txt'), 'utf8'), 'sentinel');
  } finally {
    fs.rmSync(link, { force: true });
    cleanupDir(target);
  }
});

test('D-01：dispose 只删除自身创建目录，不删除外部传入 dataDir', async () => {
  const provided = makeExtDir('subdeck-test-p2cd-provided-');
  fs.writeFileSync(path.join(provided, 'keep.txt'), 'sentinel');
  try {
    const providedInst = await startSyntheticInstance({
      dataDir: provided,
      preload: false,
      silent: true,
    });
    await providedInst.dispose();
    assert.equal(fs.existsSync(provided), true, '外部传入 dataDir 不得在 dispose 时删除');
    assert.equal(fs.readFileSync(path.join(provided, 'keep.txt'), 'utf8'), 'sentinel');

    const ownedInst = await startSyntheticInstance({ preload: false, silent: true });
    const ownedDir = ownedInst.dataDir;
    assert.ok(path.basename(ownedDir).startsWith('subdeck-p2cd-run-'));
    await ownedInst.dispose();
    assert.equal(fs.existsSync(ownedDir), false, '自身创建的临时目录必须清理');
  } finally {
    cleanupDir(provided);
  }
});
