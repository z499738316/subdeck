#!/usr/bin/env node
// 从 contracts/openapi.json 生成静态 API 参考文档（docs/api-reference.md）。
// 用法：
//   node scripts/api-reference.ts                          # 显式生成仓库默认文档
//   node scripts/api-reference.ts --out <目录>              # 仅写入 <目录>/api-reference.md
//   node scripts/api-reference.ts --check [--root <目录>]    # 只读比较，发现漂移非 0；不写文件
// --root 供只读比较/测试夹具使用（读取 <root>/contracts/openapi.json 与 <root>/docs/api-reference.md）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { API_REFERENCE_REL, renderApiReference } from './lib/api-reference.ts';
import type { OpenApiDocument } from './lib/api-reference.ts';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OPENAPI_REL = 'contracts/openapi.json';

interface CliOptions {
  root: string;
  outDir: string | null;
  check: boolean;
}

function usage(): string {
  return [
    '用法：node scripts/api-reference.ts [--out <目录>] [--check] [--root <目录>]',
    '  --out <目录>：将 api-reference.md 写入显式指定的目录（不跟随符号链接）；',
    '  --check：只读比较已提交文档与重新生成结果，漂移时退出非 0，不写任何文件；',
    '  --root <目录>：仓库根（默认脚本所在仓库；供测试夹具使用）。',
  ].join('\n');
}

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = { root: REPO_ROOT, outDir: null, check: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--check') {
      options.check = true;
      continue;
    }
    if (arg !== '--out' && arg !== '--root') throw new Error(`未知参数：${arg}`);
    const value = argv[i + 1];
    if (!value || value.startsWith('--')) throw new Error(`${arg} 缺少参数值`);
    if (arg === '--out') options.outDir = path.resolve(value);
    else options.root = path.resolve(value);
    i += 1;
  }
  if (options.check && options.outDir) throw new Error('--check 与 --out 不能同时使用');
  return options;
}

function assertNoSymlinkAncestors(target: string): void {
  const absolute = path.resolve(target);
  let current = path.parse(absolute).root;
  for (const part of absolute.split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    try {
      if (fs.lstatSync(current).isSymbolicLink()) {
        throw new Error('输出路径包含符号链接，拒绝写入');
      }
    } catch (error) {
      if (error instanceof Error && error.message.includes('拒绝写入')) throw error;
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') break;
      throw error;
    }
  }
}

function assertDirectoryTarget(target: string, allowCreate = false): void {
  assertNoSymlinkAncestors(target);
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(target);
  } catch {
    if (!allowCreate) throw new Error(`目录不存在：${target}`);
    fs.mkdirSync(target, { recursive: true });
    stat = fs.lstatSync(target);
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(`目标不是普通目录（禁止符号链接）：${target}`);
  }
}

function readOpenApi(root: string): OpenApiDocument {
  assertNoSymlinkAncestors(root);
  const rootStat = fs.lstatSync(root);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new Error('--root 必须是普通目录');
  }
  const file = path.join(root, OPENAPI_REL);
  assertNoSymlinkAncestors(file);
  const fileStat = fs.lstatSync(file);
  if (fileStat.isSymbolicLink() || !fileStat.isFile()) {
    throw new Error(`${OPENAPI_REL} 必须是普通文件`);
  }
  return JSON.parse(fs.readFileSync(file, 'utf8')) as OpenApiDocument;
}

export function generateApiReferenceText(root: string = REPO_ROOT): string {
  return renderApiReference(readOpenApi(root));
}

function writeReferenceFile(targetDir: string, content: string): string {
  assertDirectoryTarget(targetDir, true);
  const target = path.join(targetDir, 'api-reference.md');
  try {
    const existing = fs.lstatSync(target);
    if (existing.isSymbolicLink() || !existing.isFile()) {
      throw new Error('目标文件不是普通文件（禁止符号链接）');
    }
  } catch (error) {
    if (error instanceof Error && error.message.includes('禁止符号链接')) throw error;
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  fs.writeFileSync(target, content, 'utf8');
  return target;
}

function checkReference(root: string, generated: string): number {
  const committedPath = path.join(root, API_REFERENCE_REL);
  assertNoSymlinkAncestors(committedPath);
  let committed: string;
  try {
    const stat = fs.lstatSync(committedPath);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new Error(`${API_REFERENCE_REL} 不是普通文件`);
    }
    committed = fs.readFileSync(committedPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      console.error(`[api-reference:check] 缺少 ${API_REFERENCE_REL}`);
      return 1;
    }
    throw error;
  }
  if (committed === generated) {
    console.log(`[api-reference:check] 通过：${API_REFERENCE_REL} 与 OpenAPI 重新生成一致`);
    return 0;
  }
  console.error(`[api-reference:check] 漂移：${API_REFERENCE_REL} 与重新生成不一致`);
  console.error('  请运行 npm run api-reference:generate 或 npm run contract:generate 重新生成');
  return 1;
}

export function main(argv: string[] = process.argv.slice(2)): number {
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(usage());
    return 0;
  }
  try {
    const options = parseArgs(argv);
    const generated = generateApiReferenceText(options.root);
    if (options.check) return checkReference(options.root, generated);
    const targetDir = options.outDir || path.join(options.root, 'docs');
    const target = writeReferenceFile(targetDir, generated);
    console.log(
      `已生成 ${path.relative(process.cwd(), target) || target}（${generated.length} 字节）`,
    );
    return 0;
  } catch (error) {
    console.error(`[api-reference] ${error instanceof Error ? error.message : String(error)}`);
    console.error(usage());
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = main();
}
