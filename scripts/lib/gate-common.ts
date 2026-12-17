// 质量门禁公共逻辑：base 解析、变更集、git 读取、JSON 与路径工具。
// 只被 scripts/* 调用；不进入运行镜像。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

// 只按仓库根相对前缀排除，避免 src/data/foo.js 之类的新文件借“任意路径段”逃过门禁。
const EXCLUDED_PREFIXES = [
  'node_modules/',
  'substore/',
  'substore-data/',
  'data/',
  '.git/',
  'dist/',
  'coverage/',
];
// 内部工具目录（隐藏目录，不随公开仓库发布）下的流水线运行产物不参与变更集门禁。
const INTERNAL_PIPELINE_DIR = /^\.[^/]+\/pipeline\//;

export interface GitResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  status: number | null;
}

export type BaseResult =
  | { ok: true; base: string; source: string; error?: string }
  | { ok: false; base?: string; source?: string; error: string };

export type FileListResult =
  { ok: true; files: string[]; error?: string } | { ok: false; files?: string[]; error: string };

export type BaseFileSetResult =
  | { ok: true; files: Set<string>; error?: string }
  | { ok: false; files?: Set<string>; error: string };

export type RenameResult =
  | { ok: true; renames: Map<string, string>; error?: string }
  | { ok: false; renames?: Map<string, string>; error: string };

export type JsonStrictResult<T> =
  { ok: true; data: T; error?: string } | { ok: false; data?: T; error: string };

export function toPosix(value: unknown): string {
  return String(value || '').replace(/\\/g, '/');
}

export function runGit(cwd: string, args: readonly string[]): GitResult {
  const result = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (result.error) {
    return { ok: false, stdout: '', stderr: result.error.message, status: null };
  }
  return {
    ok: result.status === 0,
    stdout: result.stdout || '',
    stderr: result.stderr || '',
    status: result.status,
  };
}

export function isGitRepo(cwd: string): boolean {
  const result = runGit(cwd, ['rev-parse', '--is-inside-work-tree']);
  return result.ok && result.stdout.trim() === 'true';
}

// base 解析唯一实现，顺序：GATE_BASE_REF -> merge-base HEAD origin/main -> HEAD。
// - env 可注入，便于单测；gate 运行时传 process.env，与 legacy resolveGateBase 结论一致。
// - 非 git / 无效 ref / HEAD 不可解析均 fail closed（返回 { ok: false }）。
// - 拒绝以 '-' 开头的 ref，防止 git 选项注入；git 参数一律数组传入。
// - 错误只回显 ref 本身，不包含其他环境变量值。
export function resolveBase(cwd: string, env: NodeJS.ProcessEnv = process.env): BaseResult {
  if (!isGitRepo(cwd)) return { ok: false, error: `${cwd} 不是 git 仓库` };
  const envRef = String(env.GATE_BASE_REF || '').trim();
  if (envRef) {
    if (envRef.startsWith('-')) return { ok: false, error: `GATE_BASE_REF 无效：${envRef}` };
    const verify = runGit(cwd, ['rev-parse', '--verify', `${envRef}^{commit}`]);
    if (!verify.ok) return { ok: false, error: `GATE_BASE_REF 无效：${envRef}` };
    return { ok: true, base: verify.stdout.trim(), source: 'GATE_BASE_REF' };
  }
  const origin = runGit(cwd, ['rev-parse', '--verify', 'origin/main^{commit}']);
  if (origin.ok) {
    const mergeBase = runGit(cwd, ['merge-base', 'HEAD', 'origin/main']);
    if (!mergeBase.ok || !mergeBase.stdout.trim()) {
      return { ok: false, error: '无法计算 merge-base HEAD origin/main' };
    }
    return { ok: true, base: mergeBase.stdout.trim(), source: 'merge-base' };
  }
  const head = runGit(cwd, ['rev-parse', '--verify', 'HEAD^{commit}']);
  if (!head.ok) return { ok: false, error: '无法解析 HEAD；仓库需要至少一次提交' };
  return { ok: true, base: head.stdout.trim(), source: 'HEAD' };
}

// 变更集 = 相对 base 的新增/修改/重命名新路径 + 未跟踪文件；删除文件不计。
export function listChangedFiles(cwd: string, base: string): FileListResult {
  const tracked = runGit(cwd, ['diff', '--name-only', '--diff-filter=ACMR', base, '--']);
  if (!tracked.ok) return { ok: false, error: tracked.stderr.trim() || 'git diff 失败' };
  const untracked = runGit(cwd, ['ls-files', '--others', '--exclude-standard']);
  if (!untracked.ok) return { ok: false, error: untracked.stderr.trim() || 'git ls-files 失败' };
  const files = new Set<string>();
  for (const line of [...tracked.stdout.split('\n'), ...untracked.stdout.split('\n')]) {
    const rel = toPosix(line.trim());
    if (rel) files.add(rel);
  }
  return { ok: true, files: [...files].sort() };
}

export function listBaseFiles(cwd: string, base: string): BaseFileSetResult {
  const result = runGit(cwd, ['ls-tree', '-r', '--name-only', base]);
  if (!result.ok) return { ok: false, error: result.stderr.trim() || 'git ls-tree 失败' };
  return { ok: true, files: new Set(result.stdout.split('\n').filter(Boolean).map(toPosix)) };
}

// rename 映射（S4-25 第 0 步）：显式 --find-renames=90%，禁用 git 默认 50%——默认阈值下
// 「删除存量 + 新路径 ≥50% 相似高仿重建」会被判 R、按存量判定、逃过新文件严判。
// 返回 Map<新路径, 旧路径>；只配对 git diff 可见的 tracked 变更（untracked 不构成 R），
// 文件放行与 EXCLUDED_PREFIXES 无关（映射按路径原样返回，调用方自查）。
// --diff-filter=R 已按相似度过滤；解析 R 分数（001-100）再校验一次 ≥90 是双保险，防御 git 配置差异。
export function listRenames(cwd: string, base: string): RenameResult {
  const result = runGit(cwd, [
    'diff',
    '--name-status',
    '--find-renames=90%',
    '--diff-filter=R',
    base,
    '--',
  ]);
  if (!result.ok) return { ok: false, error: result.stderr.trim() || 'git diff 失败' };
  const renames = new Map();
  for (const line of result.stdout.split('\n')) {
    const parts = line.trim().split('\t');
    const match = /^R(\d{3})$/.exec(parts[0] || '');
    if (!match || parts.length !== 3) continue;
    if (Number(match[1]) < 90) continue;
    renames.set(toPosix(parts[2]), toPosix(parts[1]));
  }
  // 全量 TS 迁移期：同一路径 .js → .ts 的扩展名改写在类型化后相似度可能跌破 90%，
  // 但对门禁应按存量迁移处理（否则 backup/mapping 等存量 >400 行文件会被误判为新文件）。
  // 只认同一个 diff 内“旧 .js → 同路径 .ts”的精确配对（R/A+D 两种呈现都接受），
  // 不放宽其他 rename，也不改 git 默认 rename 阈值。
  const status = runGit(cwd, ['diff', '--name-status', base, '--']);
  if (!status.ok) return { ok: false, error: status.stderr.trim() || 'git diff 失败' };
  const added: string[] = [];
  const deleted = new Set();
  for (const line of status.stdout.split('\n')) {
    const parts = line.trim().split('\t');
    if (parts.length === 2 && parts[0] === 'A') added.push(toPosix(parts[1]));
    else if (parts.length === 2 && parts[0] === 'D') deleted.add(toPosix(parts[1]));
    else if (parts.length === 3 && /^R\d{3}$/.test(parts[0])) {
      const previous = toPosix(parts[1]);
      const next = toPosix(parts[2]);
      if (
        (next === previous.replace(/\.js$/, '.ts') || next === previous.replace(/\.mjs$/, '.ts')) &&
        next.endsWith('.ts')
      ) {
        renames.set(next, previous);
      }
    }
  }
  for (const file of added) {
    if (!file.endsWith('.ts') || renames.has(file)) continue;
    const candidates = [file.replace(/\.ts$/, '.js'), file.replace(/\.ts$/, '.mjs')];
    const previous = candidates.find((candidate) => deleted.has(candidate));
    if (previous) renames.set(file, previous);
  }
  return { ok: true, renames };
}

export function readBaseFile(cwd: string, base: string, file: string): string | null {
  const result = spawnSync('git', ['show', `${base}:${file}`], { cwd, encoding: 'buffer' });
  if (result.error || result.status !== 0) return null;
  return result.stdout.toString('utf8');
}

export function readFileSafe(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

export function isExcludedPath(rel: string): boolean {
  const posix = toPosix(rel).replace(/^\.\//, '');
  if (INTERNAL_PIPELINE_DIR.test(posix)) return true;
  return EXCLUDED_PREFIXES.some((prefix) => posix.startsWith(prefix));
}

export function countLines(text: string | null | undefined): number {
  if (!text) return 0;
  const lines = String(text).replace(/\r\n/g, '\n').split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines.length;
}

export function readJsonSafe<T>(file: string, fallback: T): T {
  const text = readFileSafe(file);
  if (text === null) return fallback;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

export function readJsonStrict<T = unknown>(file: string): JsonStrictResult<T> {
  const text = readFileSafe(file);
  if (text === null) return { ok: false, error: `无法读取 ${file}` };
  try {
    return { ok: true, data: JSON.parse(text) };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return { ok: false, error: `${file} JSON 非法：${message}` };
  }
}

export function writeJsonFile(file: string, data: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`);
  fs.renameSync(tmp, file);
}

export function fromCwd(cwd: string, file: string): string {
  return toPosix(path.relative(cwd, file)) || toPosix(file);
}

export function failExit(message: string, code = 2): never {
  console.error(message);
  process.exit(code);
}
