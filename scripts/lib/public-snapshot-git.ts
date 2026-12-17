// public-snapshot 同步的 git 快照差异与显式写入实现：全部 git 调用走参数数组、禁用 hooks/ext。
// 默认只读；buildSnapshotCommit / updateBranchRef / pushSnapshot 仅由 CLI 在显式确认后调用。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { INTERNAL_PIPELINE_FILES, globToRegExp, sensitivePathViolations } from '../public-check.ts';
import { createOwnedTempDir, installSignalCleanup, removeOwnedTempDir } from './secure-tmp.ts';
import {
  checkPathComponents,
  ensureInsideRoot,
  isSafeRelativePath,
  runGit,
  validateBranchName,
  validateRemoteName,
  validateRemoteUrl,
} from './git-safe.ts';
import type { PublicManifest } from './public-snapshot-validation.ts';

export interface SnapshotEntry {
  mode: string;
  sha: string;
}

export interface SourceEntry extends SnapshotEntry {
  content: Buffer;
}

export interface SnapshotDiff {
  toAdd: string[];
  toUpdate: string[];
  toDelete: string[];
  kept: string[];
  violations: string[];
}

export interface TargetTree {
  entries: Map<string, SnapshotEntry>;
  violations: string[];
}

const INDEX_TEMP_PREFIX = 'subdeck-public-sync-index-';
const SHA_RE = /^[0-9a-f]{40}$/;
const SYNC_AUTHOR = {
  GIT_AUTHOR_NAME: 'Subdeck Sync',
  GIT_AUTHOR_EMAIL: 'subdeck-sync@example.com',
  GIT_COMMITTER_NAME: 'Subdeck Sync',
  GIT_COMMITTER_EMAIL: 'subdeck-sync@example.com',
};

export function gitBlobSha(content: Buffer): string {
  return crypto.createHash('sha1').update(`blob ${content.length}\0`).update(content).digest('hex');
}

export function sourceMode(stat: fs.Stats): string {
  return stat.mode & 0o111 ? '100755' : '100644';
}

export function readSourceEntries(
  root: string,
  files: string[],
): { entries: Map<string, SourceEntry>; findings: string[] } {
  const entries = new Map<string, SourceEntry>();
  const findings: string[] = [];
  for (const file of [...files].sort()) {
    const check = checkPathComponents(root, file);
    if (!check.ok) {
      const issue = check.issue || 'unsafe';
      if (issue === 'missing') findings.push(`源文件缺失：${file}`);
      else if (issue === 'parent-symlink') findings.push(`源文件父目录包含符号链接：${file}`);
      else if (issue === 'symlink') findings.push(`源文件不是普通文件：${file}`);
      else if (issue === 'not-regular-file' || issue === 'not-directory')
        findings.push(`源文件不是普通文件：${file}`);
      else findings.push(`路径越界：${file}`);
      continue;
    }
    let fd: number | null = null;
    try {
      const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0);
      fd = fs.openSync(path.join(root, file), flags);
      const stat = fs.fstatSync(fd);
      if (!stat.isFile()) {
        findings.push(`源文件不是普通文件：${file}`);
        continue;
      }
      const content = fs.readFileSync(fd);
      entries.set(file, { mode: sourceMode(stat), sha: gitBlobSha(content), content });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      findings.push(code === 'ELOOP' ? `源文件不是普通文件：${file}` : `源文件无法读取：${file}`);
    } finally {
      if (fd !== null) fs.closeSync(fd);
    }
  }
  return { entries, findings };
}

export function protectedTargetPath(file: string, manifest: PublicManifest): boolean {
  if (!isSafeRelativePath(file)) return true;
  if (sensitivePathViolations([file]).length) return true;
  if (INTERNAL_PIPELINE_FILES.includes(file)) return true;
  for (const entry of manifest.exclude || []) {
    if (globToRegExp(entry.pattern).test(file)) return true;
  }
  return false;
}

export function listTargetTree(root: string, ref: string): TargetTree {
  const result = runGit(root, ['ls-tree', '-r', '-z', '--full-tree', ref]);
  if (!result.ok) throw new Error(`无法访问目标分支（${ref}）`);
  const entries = new Map<string, SnapshotEntry>();
  const violations: string[] = [];
  for (const raw of result.stdout.toString('utf8').split('\0')) {
    if (!raw) continue;
    const match = /^(\d{6}) ([a-z]+) ([0-9a-f]{40})\t(.+)$/.exec(raw);
    if (!match) {
      violations.push('目标分支包含无法解析的树条目');
      continue;
    }
    const [, mode, type, sha, file] = match;
    if (type !== 'blob' || (mode !== '100644' && mode !== '100755')) {
      violations.push(`目标分支包含非普通文件/符号链接：${file}`);
      continue;
    }
    if (!ensureInsideRoot(root, file)) {
      violations.push(`目标分支路径越界：${file}`);
      continue;
    }
    entries.set(file, { mode, sha });
  }
  return { entries, violations };
}

export function diffSnapshot(
  source: Map<string, SnapshotEntry>,
  target: Map<string, SnapshotEntry>,
  manifest: PublicManifest,
): SnapshotDiff {
  const diff: SnapshotDiff = {
    toAdd: [],
    toUpdate: [],
    toDelete: [],
    kept: [],
    violations: [],
  };
  for (const file of [...source.keys()].sort()) {
    const src = source.get(file) as SnapshotEntry;
    const dst = target.get(file);
    if (!dst) diff.toAdd.push(file);
    else if (dst.sha !== src.sha || dst.mode !== src.mode) diff.toUpdate.push(file);
    else diff.kept.push(file);
  }
  for (const file of [...target.keys()].sort()) {
    if (source.has(file)) continue;
    diff.toDelete.push(file);
    if (protectedTargetPath(file, manifest)) {
      diff.violations.push(`目标分支包含被排除/敏感路径：${file}`);
    }
  }
  return diff;
}

export function snapshotRef(branch: string, remoteName?: string): string {
  validateBranchName(branch);
  if (remoteName) return `refs/remotes/${validateRemoteName(remoteName)}/${branch}`;
  return `refs/heads/${branch}`;
}

export function readBranchTip(root: string, ref: string): string {
  const result = runGit(root, ['rev-parse', '--verify', `${ref}^{commit}`]);
  const sha = result.stdout.toString('utf8').trim();
  if (!result.ok || !SHA_RE.test(sha)) throw new Error(`无法解析目标分支提交（${ref}）`);
  return sha;
}

export function currentBranch(root: string): string | null {
  const result = runGit(root, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  return result.ok ? result.stdout.toString('utf8').trim() || null : null;
}

function writeBlobs(root: string, entries: Map<string, SourceEntry>): void {
  for (const file of [...entries.keys()].sort()) {
    const entry = entries.get(file) as SourceEntry;
    const result = runGit(root, ['hash-object', '-w', '--stdin'], { input: entry.content });
    const sha = result.stdout.toString('utf8').trim();
    if (!result.ok || sha !== entry.sha) throw new Error(`写入 blob 失败：${file}`);
  }
}

/** 构造 `git update-index` 参数：拒绝危险路径、校验模式与 blob SHA，并单参数 `--cacheinfo` + `--` 结尾。 */
export function updateIndexArgs(mode: string, sha: string, file: string): string[] {
  if (mode !== '100644' && mode !== '100755') throw new Error(`树条目模式非法：${mode}`);
  if (!SHA_RE.test(sha)) throw new Error('树条目 blob SHA 非法');
  if (!isSafeRelativePath(file)) throw new Error(`路径非法，拒绝写入快照树：${String(file)}`);
  return ['update-index', '--add', '--cacheinfo', `${mode},${sha},${file}`, '--'];
}

function buildTree(root: string, entries: Map<string, SourceEntry>): string {
  let temp: string | null = null;
  const cleanup = () => {
    if (temp) removeOwnedTempDir(temp, { prefix: INDEX_TEMP_PREFIX });
  };
  const uninstall = installSignalCleanup(cleanup);
  try {
    temp = createOwnedTempDir(INDEX_TEMP_PREFIX);
    const indexFile = path.join(temp, 'index');
    const env = { GIT_INDEX_FILE: indexFile };
    for (const file of [...entries.keys()].sort()) {
      const entry = entries.get(file) as SourceEntry;
      const result = runGit(root, updateIndexArgs(entry.mode, entry.sha, file), { env });
      if (!result.ok) throw new Error(`构建快照树失败：${file}`);
    }
    const written = runGit(root, ['write-tree'], { env });
    const tree = written.stdout.toString('utf8').trim();
    if (!written.ok || !SHA_RE.test(tree)) throw new Error('构建快照树失败（write-tree）');
    return tree;
  } finally {
    cleanup();
    uninstall();
  }
}

export function buildSnapshotCommit(
  root: string,
  ref: string,
  entries: Map<string, SourceEntry>,
): { commit: string; tree: string; oldTip: string } {
  const oldTip = readBranchTip(root, ref);
  writeBlobs(root, entries);
  const tree = buildTree(root, entries);
  const result = runGit(
    root,
    ['commit-tree', tree, '-p', oldTip, '-m', 'chore: refresh public snapshot'],
    { env: SYNC_AUTHOR },
  );
  const commit = result.stdout.toString('utf8').trim();
  if (!result.ok || !SHA_RE.test(commit)) throw new Error('创建快照提交失败');
  return { commit, tree, oldTip };
}

export function updateBranchRef(root: string, ref: string, nextSha: string, oldSha: string): void {
  const result = runGit(root, ['update-ref', ref, nextSha, oldSha]);
  if (!result.ok) throw new Error('更新目标分支引用失败（可能已并发变化；未强制覆盖）');
}

export function pushSnapshot(
  root: string,
  remoteInput: string,
  branch: string,
  commit: string,
): void {
  const remote = validateRemoteUrl(remoteInput);
  validateBranchName(branch);
  if (!SHA_RE.test(commit)) throw new Error('提交标识非法，拒绝推送');
  const result = runGit(root, ['push', '--', remote, `${commit}:refs/heads/${branch}`], {
    timeoutMs: 120_000,
  });
  if (!result.ok) {
    throw new Error('推送被拒绝（可能为非快进更新或远端不可用；未强制推送）');
  }
}
