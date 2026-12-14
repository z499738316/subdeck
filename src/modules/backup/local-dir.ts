/*
 * 本地备份目录边界（R04）：
 * - 只接受绝对路径、无控制字符；拒绝文件系统根、DATA_DIR 根（精确）、仓库根（精确）、
 *   静态资源根及其子路径、系统目录（复用 FORBIDDEN_DATA_DIR_PREFIXES）、符号链接；
 * - 已存在必须是目录且不允许 group/world 可写（防同机其他用户替换包）；
 * - 不存在时按 0700 递归创建；每次运行都重新校验（目录可能在保存后被替换/改为符号链接）。
 * 错误信息固定、不回显绝对路径。
 */
import path from 'node:path';
import { FORBIDDEN_DATA_DIR_PREFIXES } from '../../platform/database-file.js';
import { defaultFsOps } from './fs-ops.js';
import type { FsOps } from './fs-ops.js';

// eslint-disable-next-line no-control-regex -- 有意拒绝控制字符
const CONTROL_PATTERN = /[\u0000-\u001f\u007f]/;

export class BackupPathError extends Error {
  declare code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'BackupPathError';
    this.code = code;
  }
}

export type ResolveBackupDirInput = {
  value?: string;
  dataDir: string;
  repoRoot?: string;
  staticRoot?: string;
  create?: boolean;
  fsOps?: FsOps;
};

type ForbiddenRoots = { dataDir: string; repoRoot: string; staticRoot: string };

function isSameOrInside(candidate: string, parent: string): boolean {
  const relative = path.relative(parent, candidate);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function realpathAllowMissing(target: string, fsOps: FsOps): string {
  let current = target;
  const missing: string[] = [];
  for (;;) {
    try {
      return path.join(fsOps.realpathSync(current), ...missing.reverse());
    } catch (err) {
      if (
        (err as { code?: unknown } | null)?.code !== 'ENOENT' &&
        (err as { code?: unknown } | null)?.code !== 'ENOTDIR'
      ) {
        throw new BackupPathError('permission', '目录不可访问');
      }
      const parent = path.dirname(current);
      if (parent === current) throw new BackupPathError('permission', '目录无法解析');
      missing.push(path.basename(current));
      current = parent;
    }
  }
}

/** 逐级检查已有祖先目录不是符号链接。 */
function assertNoSymlinkAncestors(target: string, fsOps: FsOps): void {
  const segments = path.resolve(target).split(path.sep).filter(Boolean);
  let current: string = path.sep;
  for (const segment of segments) {
    current = path.join(current, segment);
    let stat: ReturnType<FsOps['lstatSync']>;
    try {
      stat = fsOps.lstatSync(current);
    } catch {
      return;
    }
    if (stat.isSymbolicLink()) throw new BackupPathError('permission', '目录不能是符号链接');
  }
}

function assertNotForbidden(candidate: string, { dataDir, repoRoot, staticRoot }: ForbiddenRoots) {
  if (candidate === path.parse(candidate).root) {
    throw new BackupPathError('permission', '目录不能是文件系统根');
  }
  if (dataDir && candidate === path.resolve(dataDir)) {
    throw new BackupPathError('permission', '目录不能等于数据目录根');
  }
  if (repoRoot && candidate === path.resolve(repoRoot)) {
    throw new BackupPathError('permission', '目录不能等于仓库根');
  }
  if (staticRoot) {
    const staticReal = path.resolve(staticRoot);
    if (isSameOrInside(candidate, staticReal)) {
      throw new BackupPathError('permission', '目录不能位于静态资源根内');
    }
  }
  for (const prefix of FORBIDDEN_DATA_DIR_PREFIXES) {
    if (isSameOrInside(candidate, prefix)) {
      throw new BackupPathError('permission', '目录不能指向系统目录');
    }
  }
}

function assertDirectoryUsable(target: string, fsOps: FsOps): void {
  let stat: ReturnType<FsOps['lstatSync']>;
  try {
    stat = fsOps.lstatSync(target);
  } catch {
    throw new BackupPathError('permission', '目录不可访问');
  }
  if (stat.isSymbolicLink()) throw new BackupPathError('permission', '目录不能是符号链接');
  if (!stat.isDirectory()) throw new BackupPathError('permission', '目录不是目录');
  if ((Number(stat.mode) & 0o022) !== 0) {
    throw new BackupPathError('permission', '目录权限过宽（不允许组或其他用户可写）');
  }
}

/**
 * 校验并（可选）创建本地备份目录，返回真实绝对路径。
 */
export function resolveBackupDir(
  {
    value = '',
    dataDir,
    repoRoot = '',
    staticRoot = '',
    create = true,
    fsOps = defaultFsOps,
  }: ResolveBackupDirInput = {} as ResolveBackupDirInput,
): string {
  const raw = String(value ?? '');
  if (CONTROL_PATTERN.test(raw)) throw new BackupPathError('permission', '目录包含控制字符');
  if (raw !== '' && !path.isAbsolute(raw)) {
    throw new BackupPathError('permission', '目录需为绝对路径');
  }
  const base = path.resolve(dataDir);
  const target = raw === '' ? path.join(base, 'backups') : path.resolve(raw);
  assertNoSymlinkAncestors(target, fsOps);
  const real = realpathAllowMissing(target, fsOps);
  assertNotForbidden(real, { dataDir: base, repoRoot, staticRoot });
  const existed = (() => {
    try {
      fsOps.lstatSync(real);
      return true;
    } catch {
      return false;
    }
  })();
  if (!existed) {
    if (!create) throw new BackupPathError('permission', '目录不存在');
    try {
      fsOps.mkdirSync(real, { recursive: true, mode: 0o700 });
    } catch {
      throw new BackupPathError('permission', '目录不可创建');
    }
    try {
      fsOps.chmodSync(real, 0o700);
    } catch {
      /* 只影响加固，失败不改变可用性 */
    }
  }
  assertDirectoryUsable(real, fsOps);
  return real;
}
