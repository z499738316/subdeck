// 质量门禁公共逻辑：base 解析、变更集、git 读取、JSON 与路径工具。
// 只被 scripts/* 调用；不进入运行镜像。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

// 只按仓库根相对前缀排除，避免 src/data/foo.js 之类的新文件借“任意路径段”逃过门禁。
const EXCLUDED_PREFIXES = ['node_modules/', 'substore/', 'substore-data/', 'data/', '.git/'];

export function toPosix(value) {
  return String(value || '').replace(/\\/g, '/');
}

export function runGit(cwd, args) {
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

export function isGitRepo(cwd) {
  const result = runGit(cwd, ['rev-parse', '--is-inside-work-tree']);
  return result.ok && result.stdout.trim() === 'true';
}

// base 解析顺序：GATE_BASE_REF -> merge-base HEAD origin/main -> HEAD。
export function resolveBase(cwd) {
  if (!isGitRepo(cwd)) return { ok: false, error: `${cwd} 不是 git 仓库` };
  const envRef = String(process.env.GATE_BASE_REF || '').trim();
  if (envRef) {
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
export function listChangedFiles(cwd, base) {
  const tracked = runGit(cwd, ['diff', '--name-only', '--diff-filter=ACMR', base, '--']);
  if (!tracked.ok) return { ok: false, error: tracked.stderr.trim() || 'git diff 失败' };
  const untracked = runGit(cwd, ['ls-files', '--others', '--exclude-standard']);
  if (!untracked.ok) return { ok: false, error: untracked.stderr.trim() || 'git ls-files 失败' };
  const files = new Set();
  for (const line of [...tracked.stdout.split('\n'), ...untracked.stdout.split('\n')]) {
    const rel = toPosix(line.trim());
    if (rel) files.add(rel);
  }
  return { ok: true, files: [...files].sort() };
}

export function listBaseFiles(cwd, base) {
  const result = runGit(cwd, ['ls-tree', '-r', '--name-only', base]);
  if (!result.ok) return { ok: false, error: result.stderr.trim() || 'git ls-tree 失败' };
  return { ok: true, files: new Set(result.stdout.split('\n').filter(Boolean).map(toPosix)) };
}

export function readBaseFile(cwd, base, file) {
  const result = spawnSync('git', ['show', `${base}:${file}`], { cwd, encoding: 'buffer' });
  if (result.error || result.status !== 0) return null;
  return result.stdout.toString('utf8');
}

export function readFileSafe(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

export function isExcludedPath(rel) {
  const posix = toPosix(rel).replace(/^\.\//, '');
  if (posix.startsWith('.claude/pipeline/')) return true;
  return EXCLUDED_PREFIXES.some((prefix) => posix.startsWith(prefix));
}

export function countLines(text) {
  if (!text) return 0;
  const lines = String(text).replace(/\r\n/g, '\n').split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines.length;
}

export function readJsonSafe(file, fallback) {
  const text = readFileSafe(file);
  if (text === null) return fallback;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

// 从 base 快照读取并解析 JSON；missing=true 表示 base 中不存在该文件（而非内容非法）。
export function readBaseJson(cwd, base, rel) {
  const text = readBaseFile(cwd, base, rel);
  if (text === null) return { ok: false, missing: true, error: `${rel} 在 base 中不存在` };
  try {
    return { ok: true, data: JSON.parse(text) };
  } catch (e) {
    return { ok: false, missing: false, error: `${rel} 在 base 中 JSON 非法：${e.message}` };
  }
}

export function readJsonStrict(file) {
  const text = readFileSafe(file);
  if (text === null) return { ok: false, error: `无法读取 ${file}` };
  try {
    return { ok: true, data: JSON.parse(text) };
  } catch (e) {
    return { ok: false, error: `${file} JSON 非法：${e.message}` };
  }
}

export function writeJsonFile(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`);
  fs.renameSync(tmp, file);
}

export function fromCwd(cwd, file) {
  return toPosix(path.relative(cwd, file)) || toPosix(file);
}

export function failExit(message, code = 2) {
  console.error(message);
  process.exit(code);
}
