/*
 * 滚动保留（R07）：只识别本功能最终包名（subdeck-backup-<UTC>[-随机].tar.gz[.enc]）的
 * 普通文件；不递归、不跟随符号链接、不删目录；先成功发布新包再调用；当前新包永不作为
 * 删除候选；删除失败保留并警告，不升级为失败。
 */
import path from 'node:path';
import { FINAL_NAME_PATTERN, MIN_RETENTION, MAX_RETENTION } from './constants.js';
import { defaultFsOps } from './fs-ops.js';
import type { FsOps } from './fs-ops.js';

export type FinalName = {
  name: string;
  timestamp: string;
  suffix: string;
  encrypted: boolean;
};
export type LocalBackupFile = FinalName & { path: string; size: number };
export type RetentionWarning = { category: string; count?: number };
export type CleanupLocalInput = {
  dir: string;
  retention: unknown;
  currentName?: string;
  fsOps?: FsOps;
};

export function parseFinalName(name: unknown): FinalName | null {
  const match = FINAL_NAME_PATTERN.exec(String(name || ''));
  if (!match) return null;
  return {
    name: String(name),
    timestamp: match[1],
    suffix: match[2] || '',
    encrypted: Boolean(match[3]),
  };
}

export function compareOldestFirst(left: FinalName, right: FinalName): number {
  if (left.timestamp !== right.timestamp) return left.timestamp < right.timestamp ? -1 : 1;
  return left.name < right.name ? -1 : left.name > right.name ? 1 : 0;
}

/** 读取备份目录中的本功能最终文件；目录不存在视为空。 */
export function listLocalBackups(dir: string, fsOps: FsOps = defaultFsOps): LocalBackupFile[] {
  let names: ReturnType<FsOps['readdirSync']>;
  try {
    names = fsOps.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    if ((err as { code?: unknown } | null)?.code === 'ENOENT') return [];
    throw err;
  }
  const files: LocalBackupFile[] = [];
  for (const entry of names) {
    const name = typeof entry === 'string' ? entry : entry.name;
    const parsed = parseFinalName(name);
    if (!parsed) continue;
    const target = path.join(dir, name);
    let stat;
    try {
      stat = fsOps.lstatSync(target);
    } catch {
      continue;
    }
    if (stat.isSymbolicLink() || !stat.isFile()) continue;
    files.push({ ...parsed, path: target, size: Number(stat.size) || 0 });
  }
  return files.sort(compareOldestFirst);
}

/** 选出超出保留份数的最旧文件；currentName 永不参与删除。 */
export function selectDeletions<T extends FinalName>(
  files: T[],
  retention: unknown,
  currentName = '',
): T[] {
  const keep = Math.min(MAX_RETENTION, Math.max(MIN_RETENTION, Math.trunc(Number(retention) || 0)));
  const candidates = files.filter((file) => file.name !== currentName).sort(compareOldestFirst);
  const excess = files.length - keep;
  if (excess <= 0) return [];
  return candidates.slice(0, excess);
}

/**
 * 执行本地保留清理。
 */
export function cleanupLocal({
  dir,
  retention,
  currentName,
  fsOps = defaultFsOps,
}: CleanupLocalInput): { deleted: string[]; warnings: RetentionWarning[] } {
  const files = listLocalBackups(dir, fsOps);
  const targets = selectDeletions(files, retention, currentName);
  const deleted: string[] = [];
  let failed = 0;
  for (const file of targets) {
    try {
      fsOps.rmSync(file.path, { force: false });
      deleted.push(file.name);
    } catch {
      failed += 1;
    }
  }
  return {
    deleted,
    warnings: failed ? [{ category: 'delete_failed', count: failed }] : [],
  };
}
