// git 安全调用公共件：参数数组、无 shell、固定最小环境、隔离全局/系统配置与 hooks、输入校验。
// 供 release-precheck、public-snapshot-sync 与路径安全检查复用，默认只读；写命令由调用方显式确认后自行拼装。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface GitRunResult {
  ok: boolean;
  status: number | null;
  stdout: Buffer;
  stderr: string;
  errorCode?: string;
}

export interface GitRunOptions {
  input?: Buffer | string;
  timeoutMs?: number;
  env?: Record<string, string>;
}

const GIT_SAFE_CONFIG = [
  '-c',
  'core.hooksPath=/dev/null',
  '-c',
  'protocol.ext.allow=never',
  '-c',
  'advice.detachedHead=false',
];

// 允许继承的调用方环境白名单：不继承任何 GIT_* 变量，避免 GIT_DIR/GIT_WORK_TREE/
// GIT_INDEX_FILE/GIT_CONFIG_* 等把查询或写入重定向到其他仓库或注入配置。
const BASE_ENV_KEYS = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'TMPDIR',
  'TMP',
  'TEMP',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TZ',
  'TERM',
  'SYSTEMROOT',
  'COMSPEC',
  'PATHEXT',
];

export function gitSafeEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of BASE_ENV_KEYS) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  env.GIT_CONFIG_NOSYSTEM = '1';
  env.GIT_CONFIG_GLOBAL = '/dev/null';
  env.GIT_TERMINAL_PROMPT = '0';
  env.GIT_OPTIONAL_LOCKS = '0';
  env.GIT_ALLOW_PROTOCOL = 'https:file';
  env.GIT_SSH_COMMAND = 'false';
  env.GCM_INTERACTIVE = 'never';
  return { ...env, ...extra };
}

export function runGit(cwd: string, args: string[], options: GitRunOptions = {}): GitRunResult {
  const result = spawnSync('git', [...GIT_SAFE_CONFIG, ...args], {
    cwd,
    input: options.input,
    encoding: 'buffer',
    timeout: options.timeoutMs ?? 30_000,
    maxBuffer: 64 * 1024 * 1024,
    env: gitSafeEnv(options.env),
  });
  const error = result.error as NodeJS.ErrnoException | undefined;
  const stdout = Buffer.isBuffer(result.stdout) ? result.stdout : Buffer.alloc(0);
  const stderr = Buffer.isBuffer(result.stderr)
    ? result.stderr.toString('utf8')
    : String(result.stderr || '');
  return {
    ok: result.status === 0 && !error,
    status: result.status,
    stdout,
    stderr,
    errorCode: error?.code,
  };
}

export function gitText(
  cwd: string,
  args: string[],
  options: GitRunOptions = {},
): GitRunResult & {
  text: string;
} {
  const result = runGit(cwd, args, options);
  return { ...result, text: result.stdout.toString('utf8') };
}

export function validateBranchName(branch: string): string {
  if (
    typeof branch !== 'string' ||
    !branch ||
    branch.startsWith('-') ||
    branch.length > 200 ||
    !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(branch) ||
    branch.includes('..') ||
    branch.includes('//') ||
    branch.endsWith('/') ||
    branch.endsWith('.lock') ||
    branch.includes('@{')
  ) {
    throw new Error(`分支名非法：${String(branch)}`);
  }
  return branch;
}

export function validateRemoteName(remote: string): string {
  if (
    typeof remote !== 'string' ||
    !remote ||
    remote.startsWith('-') ||
    remote.length > 100 ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(remote)
  ) {
    throw new Error(`远端名非法：${String(remote)}`);
  }
  return remote;
}

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 32 || code === 127 || code === 0x85 || code === 0x2028 || code === 0x2029)
      return true;
  }
  return false;
}

/** 日志卫生：去除控制字符（含换行）、压缩空白并截断，避免外部/文件名影响终端。 */
export function sanitizeLogText(value: unknown, maxLength = 300): string {
  const text = String(value ?? '')
    // eslint-disable-next-line no-control-regex -- \u65e5\u5fd7\u536b\u751f\uff1a\u5265\u79bb C0 \u63a7\u5236\u5b57\u7b26\u3001DEL \u4e0e Unicode \u884c\u5206\u9694\u7b26
    .replace(/[\u0000-\u001f\u007f\u0085\u2028\u2029]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > maxLength ? `${text.slice(0, maxLength)}…` : text;
}

export function validateRemoteUrl(input: string): string {
  if (
    typeof input !== 'string' ||
    !input ||
    input.startsWith('-') ||
    /\s/.test(input) ||
    hasControlChars(input) ||
    input.includes('::')
  ) {
    throw new Error('远端地址非法：不允许空白、控制字符、ext 协议或选项前缀');
  }
  if (input.startsWith('https://')) {
    let url: URL;
    try {
      url = new URL(input);
    } catch {
      throw new Error('远端 HTTPS 地址格式非法');
    }
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
      throw new Error('远端地址只允许无凭据/查询/片段的 https:// 地址');
    }
    return url.toString();
  }
  if (!path.isAbsolute(input)) throw new Error('远端地址只允许 https:// 或本地临时仓库绝对路径');
  const resolved = path.resolve(input);
  const tmpRoot = path.resolve(os.tmpdir());
  if (resolved === tmpRoot || !resolved.startsWith(`${tmpRoot}${path.sep}`)) {
    throw new Error('本地远端只允许系统临时目录内的测试仓库路径');
  }
  return resolved;
}

export function tagNameForVersion(version: string): string {
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error(`版本号非法，无法构造 tag：${version}`);
  }
  return `v${version}`;
}

export function gitTagExists(root: string, tag: string): { exists: boolean; error?: string } {
  if (!/^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(tag)) {
    return { exists: false, error: `tag 名称非法：${tag}` };
  }
  const result = runGit(root, ['rev-parse', '--verify', '--quiet', `refs/tags/${tag}`]);
  if (result.ok) return { exists: true };
  if (result.status === 1 && !result.errorCode && !result.stderr.trim()) {
    return { exists: false };
  }
  if (result.status === 1 && !result.errorCode) {
    return { exists: false, error: '本地 tag 引用异常（拒绝按不存在处理），无法判定' };
  }
  return { exists: false, error: '本地 tag 查询失败，无法判定' };
}

export function remoteTagExists(
  remote: string,
  tag: string,
  cwd: string = process.cwd(),
): { exists: boolean; error?: string } {
  if (!/^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(tag)) {
    return { exists: false, error: `tag 名称非法：${tag}` };
  }
  let validated: string;
  try {
    validated = validateRemoteUrl(remote);
  } catch (error) {
    return { exists: false, error: error instanceof Error ? error.message : '远端地址非法' };
  }
  const result = runGit(cwd, ['ls-remote', '--tags', '--', validated, `refs/tags/${tag}`]);
  if (!result.ok) return { exists: false, error: '远端 tag 查询失败，无法判定' };
  const expectedRef = `refs/tags/${tag}`;
  const output = result.stdout.toString('utf8');
  const exists = output.split('\n').some((line) => {
    const text = line.trim();
    if (!text) return false;
    const parts = text.split(/\s+/);
    return parts.length >= 2 && parts[1] === expectedRef;
  });
  return { exists };
}

export function isSafeRelativePath(relative: string): boolean {
  if (typeof relative !== 'string' || !relative || relative.length > 4096) return false;
  if (path.isAbsolute(relative)) return false;
  if (hasControlChars(relative) || relative.includes('\\')) return false;
  const normalized = relative.split(path.sep).join('/');
  if (normalized.startsWith('/') || normalized.endsWith('/')) return false;
  const segments = normalized.split('/');
  if (segments.some((segment) => segment === '..' || segment === '.' || !segment)) return false;
  // 拒绝以 `-` 开头的路径/路径段，避免被 git 等工具解析为选项。
  if (segments.some((segment) => segment.startsWith('-'))) return false;
  return true;
}

export function ensureInsideRoot(root: string, relative: string): boolean {
  if (!isSafeRelativePath(relative)) return false;
  const full = path.resolve(root, relative);
  const base = path.resolve(root);
  return full === base || full.startsWith(`${base}${path.sep}`);
}

export type PathComponentIssue =
  'unsafe' | 'missing' | 'parent-symlink' | 'symlink' | 'not-directory' | 'not-regular-file';

export interface PathComponentCheck {
  ok: boolean;
  issue?: PathComponentIssue;
}

/**
 * 逐级 lstat 校验 root 内相对路径：拒绝路径穿越、父目录符号链接（含悬空）、
 * 末级符号链接、非目录中间组件、非普通文件与缺失目标；不跟随任何符号链接。
 */
export function checkPathComponents(root: string, relative: string): PathComponentCheck {
  if (!ensureInsideRoot(root, relative)) return { ok: false, issue: 'unsafe' };
  const base = path.resolve(root);
  const segments = relative.split(path.sep).join('/').split('/');
  let cursor = base;
  for (let index = 0; index < segments.length; index += 1) {
    cursor = path.join(cursor, segments[index]);
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(cursor);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') return { ok: false, issue: 'missing' };
      return { ok: false, issue: 'unsafe' };
    }
    const last = index === segments.length - 1;
    if (stat.isSymbolicLink()) {
      return { ok: false, issue: last ? 'symlink' : 'parent-symlink' };
    }
    if (!last) {
      if (!stat.isDirectory()) return { ok: false, issue: 'not-directory' };
    } else if (!stat.isFile()) {
      return { ok: false, issue: 'not-regular-file' };
    }
  }
  return { ok: true };
}
