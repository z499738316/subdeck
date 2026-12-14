#!/usr/bin/env node
/*
 * 冻结期规则（批次 0 起；全量 TS 已随 4.18.0 完成）：
 *   仓库根文件（含 server.*）、src/**、web/src/**、test/**、scripts/**、tools/**
 *   只允许新增 .ts/.tsx/.d.ts 等 TS 源文件；新增 .js/.jsx/.mjs/.cjs 直接失败。
 *   基线中已存在的 JS（含根配置文件）可修改、可 rename 为 .ts。
 *   批次 10k 起 test/scripts/tools 不再豁免（批次 8/9 已迁完全部 .ts）。
 *
 * 基线固定为批次 0 起点 4.17.0（79df9c73），不读取 GATE_BASE_REF/merge-base：
 * 即使门禁 base=HEAD（CI push 到 main），基线之后新增的 JS 仍会被识别。
 * 公开仓库的全新历史不含 79df9c73，回退到公开快照根提交（见 PUBLIC_BASELINE）。
 * GATE_JS_BASELINE_REF 仅供测试夹具覆盖基线提交；流水线与 CI 不得设置。
 *
 * 判定 = 基线跟踪路径集合 + 当前文件系统扫描（含 .gitignore 隐藏文件、符号链接本身），
 * 不依赖 git 索引的 renamed/A 状态，避免 rename 或 ignore 绕过；基线不可解析时 fail closed。
 * 只打印仓库相对路径；不写文件、不调用网络/数据库。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runGit, toPosix } from './lib/gate-common.ts';

// 批次 0 基线（4.17.0 发布提交）：冻结期内不得上调/漂移；基线路径集合仅用于放行既有非业务 JS。
export const MIGRATION_BASELINE = '79df9c73be8dc20ce8d52691cec3cbcac12665cd';
// 公开仓库从 2026-12-14 起使用全新单提交历史，不包含私有 4.17.0 基线；
// 公开克隆回退到公开快照根提交，仍按「根提交时已存在的 JS 放行、之后新增 JS 阻断」判定。
// 私有历史同时含两条基线时优先 MIGRATION_BASELINE，行为不变。
export const PUBLIC_BASELINE = 'f356d681b04ff20d6147a2d31571be9e0a2de906';
// 测试夹具覆盖基线用；生产/CI 环境不设置。
export const BASELINE_ENV = 'GATE_JS_BASELINE_REF';
export const BLOCKED_EXTENSIONS = Object.freeze(['.js', '.jsx', '.mjs', '.cjs']);
export const SCANNED_SCOPES = Object.freeze([
  '<root>/*',
  'src/**',
  'web/src/**',
  'test/**',
  'scripts/**',
  'tools/**',
]);
// 批次 10k 起无豁免目录；基线中已存在的路径仍按基线集合放行。
export const EXEMPT_SCOPES = Object.freeze([]);
export const RULE_NAME = 'no-new-js';

const SCRIPT = fileURLToPath(import.meta.url);

type GitPathsResult =
  { ok: true; files: string[]; error?: string } | { ok: false; files?: string[]; error: string };

type NewJsResult =
  | { ok: true; violations: string[]; error?: string }
  | { ok: false; violations?: string[]; error: string };

interface FindNewBusinessJsOptions {
  cwd?: string;
  baseline: string;
}

export function isBlockedExtension(rel: string): boolean {
  const extension = path.extname(rel).toLowerCase();
  return BLOCKED_EXTENSIONS.includes(extension);
}

export function inScope(rel: string): boolean {
  if (rel.startsWith('src/') || rel.startsWith('web/src/')) return true;
  if (rel.startsWith('test/') || rel.startsWith('scripts/') || rel.startsWith('tools/'))
    return true;
  // 仓库根文件（无目录分隔符）：server.* 之外的新增根 JS 同样阻断。
  return rel.length > 0 && !rel.includes('/');
}

function gitPaths(cwd: string, args: readonly string[]): GitPathsResult {
  const result = runGit(cwd, args);
  if (!result.ok) return { ok: false, error: result.stderr.trim() || 'git 命令失败' };
  return { ok: true, files: result.stdout.split('\0').filter(Boolean).map(toPosix) };
}

export function readBaseFiles(cwd: string, base: string): GitPathsResult {
  return gitPaths(cwd, ['ls-tree', '-r', '-z', '--name-only', base]);
}

export function readWorkingFiles(cwd: string): GitPathsResult {
  const tracked = gitPaths(cwd, ['ls-files', '-z']);
  if (!tracked.ok) return tracked;
  const untracked = gitPaths(cwd, ['ls-files', '-z', '--others', '--exclude-standard']);
  if (!untracked.ok) return untracked;
  return { ok: true, files: [...new Set([...tracked.files, ...untracked.files])].sort() };
}

function collectDirectory(dir: string, files: Set<string>): void {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules') continue;
      collectDirectory(full, files);
      continue;
    }
    // 符号链接本身是候选（reject 而不是跟随），防止用链接藏一个 .js。
    files.add(full);
  }
}

function scanFilesystem(cwd: string): string[] {
  const files = new Set<string>();
  let rootEntries: fs.Dirent[];
  try {
    rootEntries = fs.readdirSync(cwd, { withFileTypes: true });
  } catch {
    rootEntries = [];
  }
  for (const entry of rootEntries) {
    // 根目录：文件与符号链接都是候选；目录由下方 src/web/src 扫描负责。
    if (entry.isDirectory()) continue;
    files.add(path.join(cwd, entry.name));
  }
  for (const rel of ['src', 'web/src', 'test', 'scripts', 'tools']) {
    const dir = path.join(cwd, rel);
    if (
      fs.existsSync(dir) &&
      fs.lstatSync(dir).isDirectory() &&
      !fs.lstatSync(dir).isSymbolicLink()
    ) {
      collectDirectory(dir, files);
    }
  }
  return [...files].map((file) => toPosix(path.relative(cwd, file)));
}

export function resolveBaseline(
  cwd: string,
  env: NodeJS.ProcessEnv = process.env,
): { ok: true; ref: string; baseline: string } | { ok: false; ref: string; baseline?: string } {
  const envRef = String(env[BASELINE_ENV] || '').trim();
  // 显式覆盖只认一个 ref：用于测试夹具/特殊仓库；无效时 fail closed，不回退。
  if (envRef) {
    const verify = runGit(cwd, ['rev-parse', '--verify', `${envRef}^{commit}`]);
    if (!verify.ok) return { ok: false, ref: envRef };
    return { ok: true, ref: envRef, baseline: verify.stdout.trim() };
  }
  // 私有历史用 4.17.0 基线；公开全新历史没有该提交时回退到公开快照根提交。
  for (const ref of [MIGRATION_BASELINE, PUBLIC_BASELINE]) {
    const verify = runGit(cwd, ['rev-parse', '--verify', `${ref}^{commit}`]);
    if (verify.ok) return { ok: true, ref, baseline: verify.stdout.trim() };
  }
  return { ok: false, ref: MIGRATION_BASELINE };
}

export function findNewBusinessJs({
  cwd = process.cwd(),
  baseline,
}: FindNewBusinessJsOptions): NewJsResult {
  const baseFiles = readBaseFiles(cwd, baseline);
  if (!baseFiles.ok) return { ok: false, error: baseFiles.error };
  const working = readWorkingFiles(cwd);
  if (!working.ok) return { ok: false, error: working.error };
  const baseSet = new Set(baseFiles.files);
  const candidates = new Set([...working.files, ...scanFilesystem(cwd)]);
  const violations = [...candidates]
    .filter((rel) => inScope(rel) && isBlockedExtension(rel) && !baseSet.has(rel))
    .sort();
  return { ok: true, violations };
}

export function main(argv: string[] = process.argv.slice(2)): number {
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(
      `用法：node scripts/check-no-new-js.ts\n范围：${SCANNED_SCOPES.join('、')}；阻断扩展名：${BLOCKED_EXTENSIONS.join('、')}；固定基线：${MIGRATION_BASELINE.slice(0, 12)}（私有）/ ${PUBLIC_BASELINE.slice(0, 12)}（公开）`,
    );
    return 0;
  }
  const cwd = process.cwd();
  const baseline = resolveBaseline(cwd);
  if (!baseline.ok) {
    console.error(
      `[${RULE_NAME}] 无法解析冻结基线 ${MIGRATION_BASELINE.slice(0, 12)} / ${PUBLIC_BASELINE.slice(0, 12)}（fail closed，exit 2）：需要完整 git 历史（fetch-depth: 0）`,
    );
    return 2;
  }
  const result = findNewBusinessJs({ cwd, baseline: baseline.baseline });
  if (!result.ok) {
    console.error(`[${RULE_NAME}] 读取冻结基线/工作区失败（fail closed，exit 2）`);
    return 2;
  }
  if (!result.violations.length) {
    console.log(
      `[${RULE_NAME}] 通过：${SCANNED_SCOPES.join('、')} 无冻结基线后的新增业务 JS（基线 ${baseline.baseline.slice(0, 12)}）`,
    );
    return 0;
  }
  for (const rel of result.violations) {
    console.error(
      `[${RULE_NAME}] 新增业务 JS 源文件：${rel}（改用 .ts；scope=${SCANNED_SCOPES.join('、')}）`,
    );
  }
  console.error(`[${RULE_NAME}] 未通过：${result.violations.length} 个新增业务 JS 文件`);
  return 1;
}

const invoked =
  process.argv[1] &&
  pathToFileURL(path.resolve(process.argv[1])).href === pathToFileURL(SCRIPT).href;
if (invoked) process.exitCode = main();
