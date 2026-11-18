/**
 * 路径语义锁定（S4-6）：src/infra/paths.js 的 ROOT / PUBLIC_DIR / DATA_DIR 求值与 import 时 mkdir 副作用。
 * 隔离：DATA_DIR 在 import 时求值并 mkdir，测试主进程不 import paths.js，全部在子进程里求值；
 * 子进程 env 显式删除继承的 DATA_DIR（npm test 会注入），“未设 DATA_DIR”用例在临时副本树里跑，不碰仓库 data/。
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PATHS_REL = path.join('src', 'infra', 'paths.js');
const PROBE = [
  'const m = await import(process.argv[1]);',
  'console.log(JSON.stringify({ keys: Object.keys(m).sort(), ROOT: m.ROOT, PUBLIC_DIR: m.PUBLIC_DIR, DATA_DIR: m.DATA_DIR }));',
].join('\n');

const tempDirs = [];

function makeTemp(label) {
  const dir = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), `subdeck-s46-paths-${label}-`)),
  );
  tempDirs.push(dir);
  return dir;
}

function probe(modulePath, { dataDir, cwd = os.tmpdir() } = {}) {
  const env = { ...process.env };
  delete env.DATA_DIR;
  if (dataDir !== undefined) env.DATA_DIR = dataDir;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', PROBE, modulePath], {
    cwd,
    env,
    encoding: 'utf8',
    timeout: 15_000,
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout.trim());
}

function makeCopyTree() {
  const tree = makeTemp('tree');
  fs.mkdirSync(path.join(tree, 'src', 'infra'), { recursive: true });
  fs.copyFileSync(path.join(REPO_ROOT, PATHS_REL), path.join(tree, PATHS_REL));
  fs.writeFileSync(
    path.join(tree, 'package.json'),
    JSON.stringify({ name: 'sub-deck', type: 'module' }),
  );
  return tree;
}

test.after(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
});

test('ROOT 指向仓库根、PUBLIC_DIR = ROOT/public，导出集合只有三项', () => {
  const dataDir = makeTemp('env');
  const got = probe(path.join(REPO_ROOT, PATHS_REL), { dataDir });
  assert.deepEqual(got.keys, ['DATA_DIR', 'PUBLIC_DIR', 'ROOT']);
  assert.equal(got.ROOT, REPO_ROOT);
  const pkgFile = path.join(got.ROOT, 'package.json');
  assert.ok(fs.existsSync(pkgFile));
  const repoPkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  assert.equal(JSON.parse(fs.readFileSync(pkgFile, 'utf8')).name, repoPkg.name);
  assert.equal(got.PUBLIC_DIR, path.join(got.ROOT, 'public'));
  assert.ok(!got.DATA_DIR.startsWith(got.PUBLIC_DIR + path.sep));
  // 仓库内默认值只做纯计算，不在仓库里 import 未设 DATA_DIR 的分支
  assert.equal(path.resolve(got.ROOT, 'data'), path.resolve(REPO_ROOT, 'data'));
});

test('未设 DATA_DIR 时默认 ROOT/data 且 import 时创建（副本树）', () => {
  const tree = makeCopyTree();
  assert.equal(fs.existsSync(path.join(tree, 'data')), false);
  const got = probe(path.join(tree, PATHS_REL));
  assert.equal(got.ROOT, tree);
  assert.equal(got.PUBLIC_DIR, path.join(tree, 'public'));
  assert.equal(got.DATA_DIR, path.resolve(tree, 'data'));
  assert.ok(fs.statSync(got.DATA_DIR).isDirectory());
  assert.equal(fs.existsSync(path.join(tree, 'src', 'data')), false);
  assert.equal(fs.existsSync(path.join(tree, 'src', 'infra', 'data')), false);
});

test('DATA_DIR 为空串时回落默认 ROOT/data（副本树）', () => {
  const tree = makeCopyTree();
  const got = probe(path.join(tree, PATHS_REL), { dataDir: '' });
  assert.equal(got.DATA_DIR, path.resolve(tree, 'data'));
});

test('设置 DATA_DIR 时使用该值并递归创建不存在的目录', () => {
  const base = makeTemp('env');
  const target = path.join(base, 'nested', 'a', 'b');
  assert.equal(fs.existsSync(target), false);
  const got = probe(path.join(REPO_ROOT, PATHS_REL), { dataDir: target });
  assert.equal(got.DATA_DIR, path.resolve(target));
  assert.ok(fs.statSync(target).isDirectory());
});

test('DATA_DIR 为相对路径时按进程 cwd 解析（副本树）', () => {
  const tree = makeCopyTree();
  const cwd = makeTemp('cwd');
  const got = probe(path.join(tree, PATHS_REL), { dataDir: 'rel/dir', cwd });
  assert.equal(got.DATA_DIR, path.join(cwd, 'rel', 'dir'));
  assert.ok(fs.statSync(got.DATA_DIR).isDirectory());
});
