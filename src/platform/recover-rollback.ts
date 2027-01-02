/*
 * 极端回滚失败的人工恢复（从 db.ts 拆出以满足单文件规模约束）：
 * 从保留的 `.rollback-<stamp>-*` 副本恢复 DB/key/sidecar，校验、安全副本与失败回滚口径不变。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PlatformError } from './errors.js';
import { acquireDataDirLock } from './data-dir-lock.js';
import { resolveSqliteJournalMode, validateBusyTimeout } from './database-file.js';
import { ROLLBACK_SIDECAR_SUFFIXES } from './backup.js';
import type { RecoveryValidation, RollbackGroup } from './backup.js';
import {
  finalizeRecoveryTargetDir,
  prepareRecoveryTarget,
  resolveRecoveryBundle,
  verifyRecoveredTarget,
} from './recover-rollback-verify.js';

const RECOVERY_TARGET_FILES = [
  'subdeck.db',
  'secret.key',
  'subdeck.db-wal',
  'subdeck.db-shm',
  'subdeck.db-journal',
] as const;

export type RollbackRecoverySummary = {
  restored: true;
  stamp: string;
  integrity: 'ok';
  key_present: boolean;
  row_counts: Record<string, number>;
  pre_restore: string | null;
};

export type RollbackRecoveryFsOps = {
  copyFileSync: (sourcePath: string, targetPath: string, mode?: number) => void;
  renameSync: (oldPath: string, newPath: string) => void;
  rmSync: (targetPath: string, options?: fs.RmOptions) => void;
  chmodSync: (targetPath: string, mode: number) => void;
};

export type RollbackRecoveryOptions = {
  rollbackDir?: string;
  dataDir?: string;
  force?: boolean;
  stamp?: string;
  allowDataRoot?: boolean;
  busyTimeoutMs?: number;
  /** 仅供失败注入测试：覆盖恢复替换阶段的文件操作；生产路径缺省使用真实 fs。 */
  fsOps?: Partial<RollbackRecoveryFsOps>;
};

function defaultRecoveryFsOps(): RollbackRecoveryFsOps {
  return {
    copyFileSync: (sourcePath, targetPath, mode) => fs.copyFileSync(sourcePath, targetPath, mode),
    renameSync: (oldPath, newPath) => fs.renameSync(oldPath, newPath),
    rmSync: (targetPath, options) => fs.rmSync(targetPath, options),
    chmodSync: (targetPath, mode) => fs.chmodSync(targetPath, mode),
  };
}

function resolveRecoveryFsOps(partial?: Partial<RollbackRecoveryFsOps>): RollbackRecoveryFsOps {
  return { ...defaultRecoveryFsOps(), ...partial };
}

function recoveryStampId(): string {
  return `${process.pid}-${Date.now()}-${crypto.randomBytes(6).toString('hex')}`;
}

/** 覆盖前把当前目标文件原样复制到 backups/pre-restore-recover-*（0600/0700），不要求当前目标可打开。 */
function createRecoveryPreRestore(targetDir: string, ops: RollbackRecoveryFsOps): string | null {
  const present: string[] = [];
  for (const name of RECOVERY_TARGET_FILES) {
    const full = path.join(targetDir, name);
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(full);
    } catch {
      continue;
    }
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new PlatformError('RESTORE_TARGET_INVALID', '目标数据目录包含符号链接或非普通文件');
    }
    present.push(name);
  }
  if (!present.length) return null;
  const backupsRoot = path.join(targetDir, 'backups');
  fs.mkdirSync(backupsRoot, { recursive: true, mode: 0o700 });
  const rootStat = fs.lstatSync(backupsRoot);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new PlatformError('RESTORE_TARGET_INVALID', '目标备份目录不可用');
  }
  fs.chmodSync(backupsRoot, 0o700);
  const dirName = `pre-restore-recover-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  const dir = path.join(backupsRoot, dirName);
  fs.mkdirSync(dir, { mode: 0o700 });
  fs.chmodSync(dir, 0o700);
  for (const name of present) {
    const target = path.join(dir, name);
    ops.copyFileSync(path.join(targetDir, name), target, fs.constants.COPYFILE_EXCL);
    ops.chmodSync(target, 0o600);
  }
  return dirName;
}

interface CapturedTargetFile {
  name: string;
  backupPath: string;
  mode: number;
}

function captureTargetFiles(
  targetDir: string,
  id: string,
  ops: RollbackRecoveryFsOps,
): CapturedTargetFile[] {
  const captured: CapturedTargetFile[] = [];
  try {
    for (const name of RECOVERY_TARGET_FILES) {
      const original = path.join(targetDir, name);
      let stat: fs.Stats;
      try {
        stat = fs.lstatSync(original);
      } catch {
        continue;
      }
      if (stat.isSymbolicLink() || !stat.isFile()) {
        throw new PlatformError('RESTORE_TARGET_INVALID', '目标数据目录包含符号链接或非普通文件');
      }
      const backupPath = path.join(targetDir, `.recover-prev-${id}-${name}`);
      ops.copyFileSync(original, backupPath, fs.constants.COPYFILE_EXCL);
      ops.chmodSync(backupPath, 0o600);
      captured.push({ name, backupPath, mode: stat.mode & 0o777 });
    }
    return captured;
  } catch (err) {
    for (const file of captured) {
      try {
        ops.rmSync(file.backupPath, { force: true });
      } catch {
        /* ignore */
      }
    }
    throw err instanceof PlatformError
      ? err
      : new PlatformError('RESTORE_WRITE_FAILED', '写入恢复目标失败');
  }
}

interface PlacementItem {
  tempPath: string;
  targetName: string;
}

function preparePlacementFiles(
  targetDir: string,
  selected: RollbackGroup,
  id: string,
  ops: RollbackRecoveryFsOps,
): PlacementItem[] {
  const sources: Array<{ source: string; suffix: string }> = [
    { source: selected.db, suffix: 'subdeck.db' },
  ];
  for (const suffix of ROLLBACK_SIDECAR_SUFFIXES) {
    const source = selected.sidecars[suffix];
    if (source) sources.push({ source, suffix: `subdeck.db${suffix}` });
  }
  if (selected.key) sources.push({ source: selected.key, suffix: 'secret.key' });
  const temps: PlacementItem[] = [];
  try {
    for (const item of sources) {
      const tempPath = path.join(targetDir, `.recover-new-${id}-${item.suffix}`);
      ops.copyFileSync(item.source, tempPath, fs.constants.COPYFILE_EXCL);
      ops.chmodSync(tempPath, 0o600);
      temps.push({ tempPath, targetName: item.suffix });
    }
    return temps;
  } catch (err) {
    for (const item of temps) {
      try {
        ops.rmSync(item.tempPath, { force: true });
      } catch {
        /* ignore */
      }
    }
    throw err instanceof PlatformError
      ? err
      : new PlatformError('RESTORE_WRITE_FAILED', '写入恢复目标失败');
  }
}

function placeRecoveredFiles(
  targetDir: string,
  items: PlacementItem[],
  keyPresent: boolean,
  ops: RollbackRecoveryFsOps,
): void {
  for (const suffix of ROLLBACK_SIDECAR_SUFFIXES) {
    ops.rmSync(path.join(targetDir, `subdeck.db${suffix}`), { force: true });
  }
  for (const item of items) {
    ops.renameSync(item.tempPath, path.join(targetDir, item.targetName));
  }
  if (!keyPresent) ops.rmSync(path.join(targetDir, 'secret.key'), { force: true });
}

function cleanupPaths(paths: string[], ops: RollbackRecoveryFsOps): void {
  for (const targetPath of paths) {
    try {
      ops.rmSync(targetPath, { force: true });
    } catch {
      /* ignore */
    }
  }
}

/** 恢复失败时把目标还原到替换前逐字节状态；返回是否全部还原成功。 */
function rollbackRecoveryTarget(
  targetDir: string,
  captured: CapturedTargetFile[],
  tempPaths: string[],
  ops: RollbackRecoveryFsOps,
): boolean {
  let ok = true;
  for (const tempPath of tempPaths) {
    try {
      ops.rmSync(tempPath, { force: true });
    } catch {
      ok = false;
    }
  }
  const capturedNames = new Set(captured.map((file) => file.name));
  for (const name of RECOVERY_TARGET_FILES) {
    if (capturedNames.has(name)) continue;
    try {
      ops.rmSync(path.join(targetDir, name), { force: true });
    } catch {
      ok = false;
    }
  }
  for (const file of captured) {
    const originalPath = path.join(targetDir, file.name);
    try {
      ops.copyFileSync(file.backupPath, originalPath);
      ops.chmodSync(originalPath, file.mode);
    } catch {
      ok = false;
    }
  }
  return ok;
}

function createPreRestoreOrThrow(targetDir: string, ops: RollbackRecoveryFsOps): string | null {
  try {
    return createRecoveryPreRestore(targetDir, ops);
  } catch (err) {
    throw err instanceof PlatformError
      ? err
      : new PlatformError('RESTORE_WRITE_FAILED', '写入恢复目标失败');
  }
}

function stageRecoveryFiles(
  targetDir: string,
  selected: RollbackGroup,
  id: string,
  ops: RollbackRecoveryFsOps,
): { captured: CapturedTargetFile[]; placement: PlacementItem[] } {
  let captured: CapturedTargetFile[] = [];
  let placement: PlacementItem[] = [];
  try {
    captured = captureTargetFiles(targetDir, id, ops);
    placement = preparePlacementFiles(targetDir, selected, id, ops);
    return { captured, placement };
  } catch (err) {
    cleanupPaths(
      [...captured.map((file) => file.backupPath), ...placement.map((item) => item.tempPath)],
      ops,
    );
    throw err instanceof PlatformError
      ? err
      : new PlatformError('RESTORE_WRITE_FAILED', '写入恢复目标失败');
  }
}

function commitRecoveryFiles(
  targetDir: string,
  placement: PlacementItem[],
  captured: CapturedTargetFile[],
  validated: RecoveryValidation,
  timeout: number,
  ops: RollbackRecoveryFsOps,
): void {
  const tempPaths = placement.map((item) => item.tempPath);
  try {
    placeRecoveredFiles(targetDir, placement, validated.keyPresent, ops);
    verifyRecoveredTarget(targetDir, validated.keyPresent, timeout, validated.rowCounts);
  } catch (err) {
    const rollbackOk = rollbackRecoveryTarget(targetDir, captured, tempPaths, ops);
    if (!rollbackOk) {
      cleanupPaths(tempPaths, ops);
      throw new PlatformError(
        'RESTORE_ROLLBACK_FAILED',
        '恢复回滚副本失败，目标状态未完全还原，需人工处理；已保留 .recover-prev-* 与 .rollback-* 副本',
        { cause: err },
      );
    }
    cleanupPaths([...captured.map((file) => file.backupPath), ...tempPaths], ops);
    throw err instanceof PlatformError
      ? err
      : new PlatformError('RESTORE_WRITE_FAILED', '写入恢复目标失败');
  }
  cleanupPaths([...captured.map((file) => file.backupPath), ...tempPaths], ops);
}

/**
 * 极端回滚失败后的人工恢复入口：从保留的 `.rollback-<stamp>-*` 副本恢复
 * subdeck.db / secret.key 及 -wal/-shm/-journal 附属文件；要求显式 --force，
 * 拒绝符号链接/路径穿越，源副本保留。恢复前校验（含 WAL）、创建
 * backups/pre-restore-recover-* 安全副本，替换失败自动回滚目标，成功后校验
 * 完整性、外键与表计数（含 WAL）。
 */
export function recoverFromRollbackCopies({
  rollbackDir,
  dataDir,
  force = false,
  stamp = '',
  allowDataRoot = false,
  busyTimeoutMs,
  fsOps,
}: RollbackRecoveryOptions = {}): RollbackRecoverySummary {
  const timeout = validateBusyTimeout(busyTimeoutMs);
  resolveSqliteJournalMode();
  if (!force) {
    throw new PlatformError(
      'RESTORE_TARGET_NOT_EMPTY',
      '从回滚副本恢复需要显式 --force 确认覆盖目标',
    );
  }
  const { stampValue, selected, validated } = resolveRecoveryBundle(rollbackDir, stamp, timeout);
  // 先拿恢复锁再收紧目标目录权限：拒绝时目标保持原状（与 restoreBackup 同口径）。
  const target = prepareRecoveryTarget(dataDir, allowDataRoot);
  const lock = acquireDataDirLock(target.literal, { role: 'restore' });
  try {
    const targetDir = finalizeRecoveryTargetDir(target.literal);
    const ops = resolveRecoveryFsOps(fsOps);
    const id = recoveryStampId();
    const preRestore = createPreRestoreOrThrow(targetDir, ops);
    const { captured, placement } = stageRecoveryFiles(targetDir, selected, id, ops);
    commitRecoveryFiles(targetDir, placement, captured, validated, timeout, ops);
    return {
      restored: true,
      stamp: stampValue,
      integrity: 'ok',
      key_present: validated.keyPresent,
      row_counts: validated.rowCounts,
      pre_restore: preRestore,
    };
  } finally {
    lock.release();
  }
}
