#!/usr/bin/env node
/*
 * 生产后端构建：tsc -p tsconfig.build.json -> dist，再镜像运行期资产。
 * 失败关闭：构建前删除 dist，任何一步失败都不留下可启动的旧产物。
 * --out 仅供测试/隔离构建：只允许默认 dist、仓库内 dist 子目录（含测试隔离目录）
 * 与系统临时目录子目录；拒绝空值、文件系统根、仓库根、仓库祖先目录，避免误删。
 * 仓库内只打印仓库相对路径；不读取环境变量、不启动应用、不写仓库 data/。
 *
 * 用法：node scripts/build-backend.mjs [--out <目录>]
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPT = fileURLToPath(import.meta.url);
const ROOT = process.cwd();
const TSC = path.join(
  ROOT,
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'tsc.cmd' : 'tsc',
);
const DB_CLI = [
  'db-migrate.mjs',
  'db-backup.mjs',
  'db-restore.mjs',
  'backup-decrypt.mjs',
  'migrate-2.10.2-to-3.0.mjs',
];

function isInside(parent, child) {
  const rel = path.relative(parent, child);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

// --out 护栏：构建前会递归删除目标，任何不安全的路径都必须在删除前拒绝。
export function assertSafeOutputDir(target, root = ROOT) {
  const resolved = path.resolve(target);
  const rootResolved = path.resolve(root);
  if (resolved === path.parse(resolved).root) {
    throw new Error('--out 不能是文件系统根目录');
  }
  if (resolved === rootResolved) {
    throw new Error('--out 不能是仓库根目录');
  }
  // root 在 resolved 之内 → resolved 是仓库祖先（如 /、/data、仓库父目录）。
  if (isInside(resolved, rootResolved)) {
    throw new Error('--out 不能是仓库祖先目录');
  }
  if (isInside(rootResolved, resolved)) {
    // 仓库内：只允许 dist 或其子目录；测试隔离目录（.tmp-*/dist）同样满足。
    const parts = path.relative(rootResolved, resolved).split(path.sep).filter(Boolean);
    if (!parts.includes('dist')) {
      throw new Error('--out 在仓库内只允许 dist 或其子目录');
    }
  } else {
    // 仓库外：只允许系统临时目录下的子目录（允许测试用 /tmp 隔离构建）。
    const tmpRoot = path.resolve(os.tmpdir());
    if (!isInside(tmpRoot, resolved)) {
      throw new Error('--out 在仓库外只允许临时目录下的子目录');
    }
  }
  if (fs.existsSync(resolved) && !fs.lstatSync(resolved).isDirectory()) {
    throw new Error('--out 必须是目录路径');
  }
  return resolved;
}

export function resolveDistDir(argv, root = ROOT) {
  const index = argv.indexOf('--out');
  if (index < 0) return assertSafeOutputDir(path.join(root, 'dist'), root);
  const value = argv[index + 1];
  if (typeof value !== 'string' || value.length === 0 || value.startsWith('--')) {
    throw new Error('--out 缺少参数值');
  }
  return assertSafeOutputDir(path.resolve(root, value), root);
}

function displayPath(target) {
  const rel = path.relative(ROOT, target);
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return rel.split(path.sep).join('/');
  return target;
}

function fail(message, dist) {
  if (dist) {
    try {
      // 删除前再过一次护栏；任何异常都绝不删除。
      assertSafeOutputDir(dist);
      fs.rmSync(dist, { recursive: true, force: true });
    } catch {
      // 护栏拒绝：保留目标，仅报告构建失败。
    }
  }
  console.error(`build:backend 失败：${message}`);
  process.exit(1);
}

function assertTypeScriptVersion() {
  const result = spawnSync(TSC, ['-v'], { encoding: 'utf8' });
  const text = `${result.stdout || ''}${result.stderr || ''}`.trim();
  if (result.status !== 0 || !text.includes('7.0.2')) {
    throw new Error(`需要 TypeScript 7.0.2，实际：${text || '无法执行 tsc'}`);
  }
}

function compile(dist) {
  const result = spawnSync(TSC, ['-p', 'tsconfig.build.json', '--outDir', dist], {
    cwd: ROOT,
    stdio: 'inherit',
  });
  if (result.error) throw new Error(`无法执行 tsc：${result.error.message}`);
  if (result.status !== 0) throw new Error(`tsc 退出码 ${result.status}`);
}

function copyFile(rel, dist, targetRel) {
  const source = path.join(ROOT, rel);
  if (!fs.existsSync(source)) throw new Error(`缺少构建输入：${rel}`);
  const target = path.join(dist, targetRel || rel);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(source, target);
}

function copyDir(rel, dist, targetRel) {
  const source = path.join(ROOT, rel);
  if (!fs.existsSync(source)) throw new Error(`缺少构建输入：${rel}`);
  const target = path.join(dist, targetRel || rel);
  fs.rmSync(target, { recursive: true, force: true });
  fs.cpSync(source, target, { recursive: true });
}

function copyRuntimeAssets(dist) {
  copyFile('package.json', dist);
  copyDir('public', dist);
  if (!fs.existsSync(path.join(ROOT, 'public', 'index.html'))) {
    throw new Error('public/index.html 不存在，请先运行 npm run build:web');
  }
  copyDir('licenses', dist);
  copyFile('LICENSE', dist, 'licenses/Sub-Deck-AGPL-3.0.txt');
  copyFile('THIRD_PARTY_NOTICES.md', dist, 'licenses/THIRD_PARTY_NOTICES.md');
  copyDir('src/platform/migrations/sql', dist);
  for (const name of DB_CLI) copyFile(`scripts/${name}`, dist, `scripts/${name}`);
  const bundle = 'substore/sub-store.bundle.cjs';
  if (fs.existsSync(path.join(ROOT, bundle))) copyFile(bundle, dist);
}

function assertOutput(dist) {
  const required = [
    'server.js',
    'src/entry/fastify-entry.js',
    'src/platform/migrations/sql/001_baseline_3_0.sql',
    'package.json',
    'public/index.html',
    ...DB_CLI.map((name) => `scripts/${name}`),
  ];
  for (const rel of required) {
    if (!fs.existsSync(path.join(dist, rel))) throw new Error(`构建产物缺少 ${rel}`);
  }
}

function countFiles(dir) {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) total += countFiles(full);
    else if (entry.isFile()) total += 1;
  }
  return total;
}

export function main() {
  let dist;
  try {
    dist = resolveDistDir(process.argv.slice(2));
    // 先清理旧产物：版本校验/编译/资产复制任一步失败都不得留下可启动的旧 dist。
    fs.rmSync(dist, { recursive: true, force: true });
    assertTypeScriptVersion();
    compile(dist);
    copyRuntimeAssets(dist);
    assertOutput(dist);
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error), dist);
  }
  console.log(`build:backend 完成：${displayPath(dist)}（${countFiles(dist)} 个文件）`);
}

const invoked =
  process.argv[1] &&
  pathToFileURL(path.resolve(process.argv[1])).href === pathToFileURL(SCRIPT).href;
if (invoked) main();
