/*
 * 平台恢复（B2-AC-05 / R13，W1-1/B7/B8）。
 *
 * - 校验 manifest SHA/字节数/key 配对/快照完整性/外键冲突；目标非空无 --force 拒绝（CLI 退出 2）。
 * - B7：备份快照或 manifest 标记外键冲突时在触碰目标前 fail-fast。
 * - B8：恢复为整体成功或失败回滚——先保存旧 DB/key/sidecar 回滚副本，再替换；
 *   任一步失败（复制/rename/替换后校验）恢复恢复前状态，保留 pre-restore 备份、无临时残留。
 * - 恢复后 integrity_check=ok、计数与备份一致、key 与备份严格配对。
 * - 输出/错误不含密钥值或绝对生产路径。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { PlatformDatabase } from '../types/db.js';
import { PlatformError } from './errors.js';
import { acquireDataDirLock, type DataDirLock } from './data-dir-lock.js';
import { readManifest, verifyBundle, withSnapshot } from './restore-verify.js';
import type { RestoreFsOps, VerifiedBundle } from './restore-verify.js';
export { RESTORE_FOREIGN_KEY_CONFLICT_MESSAGE } from './restore-verify.js';
export type { RestoreFsOps, VerifiedBundle, VerifiedKey } from './restore-verify.js';
import { placePluginDirsSafe, rollbackPluginDirs, commitPluginDirs } from './restore-plugins.js';
import type { PluginRestoreRecord } from './restore-plugins.js';
import {
  assertAbsolutePath,
  assertAllowedDataDirPath,
  openDatabaseCopyForReadCheck,
  resolveSqliteJournalMode,
  validateBusyTimeout,
} from './database-file.js';
import {
  assertKeyBufferMatchesDatabase,
  collectCiphertextSamples,
  inspectSecretKeyFile,
} from './crypto.js';
import { createBackup, integrityReport, sameRowCounts, tableCounts } from './backup.js';
import type { BackupManifest } from './backup.js';
export { recoverFromRollbackCopies } from './recover-rollback.js';

const RESTORE_TARGET_FILES = Object.freeze([
  'subdeck.db',
  'secret.key',
  'subdeck.db-wal',
  'subdeck.db-shm',
  'subdeck.db-journal',
]);
const RESTORE_SIDECAR_SUFFIXES = Object.freeze(['-wal', '-shm', '-journal']);

export type RestoreOptions = {
  backupDir?: string;
  dataDir?: string;
  force?: boolean;
  appVersion?: string;
  busyTimeoutMs?: number;
  allowDataRoot?: boolean;
  fsOps?: Partial<RestoreFsOps>;
  /** 仅供失败注入测试：覆盖回滚阶段的 fs 操作；生产路径缺省使用真实 fs。 */
  rollbackFsOps?: Partial<RestoreFsOps>;
};

export type RestoreSummary = {
  restored: boolean;
  pre_restore: string | null;
  integrity: string;
  row_counts: Record<string, number>;
};

type CapturedFile = {
  name: string;
  originalPath: string;
  rollbackPath: string;
  mode: number;
};

function createDefaultFsOps(): RestoreFsOps {
  return {
    copyFileSync: (sourcePath, targetPath, mode) => fs.copyFileSync(sourcePath, targetPath, mode),
    renameSync: (oldPath, newPath) => fs.renameSync(oldPath, newPath),
    rmSync: (targetPath, options) => fs.rmSync(targetPath, options),
    chmodSync: (targetPath, mode) => fs.chmodSync(targetPath, mode),
    lstatSync: (targetPath) => fs.lstatSync(targetPath),
    existsSync: (targetPath) => fs.existsSync(targetPath),
    readFileSync: (targetPath, encoding) => fs.readFileSync(targetPath, encoding),
  };
}

function resolveFsOps(partial?: Partial<RestoreFsOps>): RestoreFsOps {
  return { ...createDefaultFsOps(), ...partial };
}

function removeFileQuietly(filePath: string): void {
  try {
    fs.rmSync(filePath, { force: true });
  } catch {
    // 清理失败不覆盖原始错误。
  }
}

function makePrivateDir(dirPath: string): void {
  fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  fs.chmodSync(dirPath, 0o700);
}

function inspectTargetPath(
  dataDir: string,
  { allowDataRoot = false }: { allowDataRoot?: boolean } = {},
): { literal: string; existed: boolean } {
  const { literal, existed } = assertAllowedDataDirPath(dataDir, {
    label: 'dataDir',
    allowDataRoot,
  });
  return { literal, existed };
}

/** 仅在校验通过后调用：创建或收紧目标目录为 0700。 */
function prepareTargetDir(literal: string, existed: boolean): string {
  if (!existed) {
    makePrivateDir(literal);
    return fs.realpathSync(literal);
  }
  try {
    fs.chmodSync(literal, 0o700);
  } catch (err) {
    throw new PlatformError('RESTORE_TARGET_INVALID', '目标数据目录权限无法设置为 0700', {
      cause: err,
    });
  }
  return fs.realpathSync(literal);
}

function hasLiveData(dataDir: string, ops: RestoreFsOps): boolean {
  return ['subdeck.db', 'secret.key'].some((name) => ops.existsSync(path.join(dataDir, name)));
}

const RESTORE_TARGET_FOREIGN_KEY_CONFLICT_MESSAGE =
  '目标数据库存在外键约束冲突，请先修复旧库外键冲突或移走旧数据后重试';

/**
 * 目标旧库存在外键冲突时 fail-closed（只读检查，不改权限/文件）。
 * 先把 DB 与已有 -wal/-shm/-journal 复制到临时目录再检查，避免忽略 WAL 中的已提交行。
 */
function assertTargetKeyUsable(
  literal: string,
  existed: boolean,
  ops: RestoreFsOps,
  busyTimeoutMs: number,
): void {
  if (!existed) return;
  const dbPath = path.join(literal, 'subdeck.db');
  if (!ops.existsSync(dbPath)) return;
  try {
    const stat = ops.lstatSync(dbPath);
    if (stat.isSymbolicLink() || !stat.isFile()) return;
  } catch {
    return;
  }
  let check: { db: PlatformDatabase; cleanup: () => void } | null = null;
  try {
    check = openDatabaseCopyForReadCheck(dbPath, { busyTimeoutMs });
    if (!check) return;
    check.db.exec('PRAGMA query_only = ON');
    const conflicts = check.db.prepare('PRAGMA foreign_key_check').all();
    if (conflicts.length) {
      throw new PlatformError(
        'RESTORE_TARGET_FOREIGN_KEY_CONFLICT',
        RESTORE_TARGET_FOREIGN_KEY_CONFLICT_MESSAGE,
      );
    }
  } catch (err) {
    if (err instanceof PlatformError) throw err;
    /* 旧库损坏/不可读时仍允许显式 --force 以恢复备份替换 */
  } finally {
    check?.cleanup();
  }
}

function makeRestoreStamp(): string {
  return `${process.pid}-${Date.now()}-${crypto.randomBytes(6).toString('hex')}`;
}

/**
 * 生成恢复前回滚副本（逐字节复制 DB/key/sidecar，0600，随机名）。
 * 使用真实 fs 而非注入 seam：回滚副本必须早于 pre-restore 备份建立，
 * 且不能被失败注入破坏。
 */
function captureTargetState(dataDir: string, stamp: string, captured: CapturedFile[]): void {
  for (const name of RESTORE_TARGET_FILES) {
    const originalPath = path.join(dataDir, name);
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(originalPath);
    } catch {
      continue;
    }
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new PlatformError('RESTORE_TARGET_INVALID', '恢复目标包含符号链接或非普通文件');
    }
    const rollbackPath = path.join(dataDir, `.rollback-${stamp}-${name}`);
    fs.copyFileSync(originalPath, rollbackPath, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(rollbackPath, 0o600);
    captured.push({ name, originalPath, rollbackPath, mode: stat.mode & 0o777 });
  }
}

function createPreRestoreBackup(
  dataDir: string,
  appVersion: string,
  busyTimeoutMs: number,
): string {
  const stamp = new Date().toISOString().replace(/[-:.]/g, '');
  const backupDir = path.join(dataDir, 'backups', `pre-restore-${stamp}`);
  createBackup({ dataDir, backupDir, appVersion, busyTimeoutMs });
  return path.basename(backupDir);
}

function placeBundle(
  dataDir: string,
  verified: VerifiedBundle,
  ops: RestoreFsOps,
  stamp: string,
  tempPaths: string[],
): void {
  const dbPath = path.join(dataDir, 'subdeck.db');
  const keyPath = path.join(dataDir, 'secret.key');
  const tempDb = path.join(dataDir, `.subdeck.db.restore-${stamp}`);
  const tempKey = path.join(dataDir, `.secret.key.restore-${stamp}`);
  tempPaths.push(tempDb, tempKey);
  ops.copyFileSync(verified.dbPath, tempDb, fs.constants.COPYFILE_EXCL);
  ops.chmodSync(tempDb, 0o600);
  if (verified.key.present) {
    ops.copyFileSync(verified.key.filePath, tempKey, fs.constants.COPYFILE_EXCL);
    ops.chmodSync(tempKey, 0o600);
  }
  for (const suffix of RESTORE_SIDECAR_SUFFIXES) {
    ops.rmSync(`${dbPath}${suffix}`, { force: true });
  }
  ops.renameSync(tempDb, dbPath);
  if (verified.key.present) ops.renameSync(tempKey, keyPath);
  else ops.rmSync(keyPath, { force: true });
}

/** 失败回滚：删除新文件/临时文件，恢复恢复前逐字节状态；返回是否全部恢复成功。 */
function rollbackRestore(
  dataDir: string,
  captured: CapturedFile[],
  tempPaths: string[],
  ops: RestoreFsOps = createDefaultFsOps(),
): boolean {
  let ok = true;
  for (const tempPath of tempPaths) removeFileQuietly(tempPath);
  const capturedNames = new Set(captured.map((file) => file.name));
  for (const name of RESTORE_TARGET_FILES) {
    if (capturedNames.has(name)) continue;
    try {
      ops.rmSync(path.join(dataDir, name), { force: true });
    } catch {
      ok = false;
    }
  }
  for (const file of captured) {
    try {
      ops.copyFileSync(file.rollbackPath, file.originalPath);
      ops.chmodSync(file.originalPath, file.mode);
    } catch {
      ok = false;
    }
  }
  return ok;
}

function cleanupRestoreTemps(captured: CapturedFile[], tempPaths: string[]): void {
  for (const tempPath of tempPaths) removeFileQuietly(tempPath);
  for (const file of captured) removeFileQuietly(file.rollbackPath);
}

function normalizeRestoreError(err: unknown): PlatformError {
  if (err instanceof PlatformError) return err;
  return new PlatformError('RESTORE_WRITE_FAILED', '写入恢复目标失败', { cause: err });
}

function resolveBackupDir(backupDir: string | undefined): string {
  assertAbsolutePath(backupDir, 'backupDir');
  if (typeof backupDir !== 'string') {
    throw new PlatformError('INVALID_ARGUMENTS', 'backupDir 必须是绝对路径');
  }
  let backupStat: fs.Stats;
  try {
    backupStat = fs.lstatSync(backupDir);
  } catch {
    throw new PlatformError('RESTORE_BACKUP_MISSING', '备份目录不存在');
  }
  if (backupStat.isSymbolicLink() || !backupStat.isDirectory()) {
    throw new PlatformError('RESTORE_BACKUP_INVALID', '备份目录必须是普通目录');
  }
  return fs.realpathSync(backupDir);
}

function verifyRestored(dataDir: string, manifest: BackupManifest): Record<string, number> {
  const dbPath = path.join(dataDir, 'subdeck.db');
  return withSnapshot(dbPath, (db) => {
    const integrity = integrityReport(db);
    if (integrity.integrity !== 'ok') {
      throw new PlatformError('RESTORE_INTEGRITY_FAILED', '恢复后 integrity_check 未通过');
    }
    const counts = tableCounts(db);
    if (!sameRowCounts(manifest.row_counts || {}, counts)) {
      throw new PlatformError('RESTORE_COUNT_MISMATCH', '恢复后表计数与备份 manifest 不一致');
    }
    const info = manifest.secret_key;
    if (info?.present) {
      const state = inspectSecretKeyFile(path.join(dataDir, 'secret.key'));
      if (!state.present || !state.valid) {
        throw new PlatformError('SECRET_KEY_INVALID', '恢复后 secret.key 缺失或长度异常');
      }
      assertKeyBufferMatchesDatabase(db, state.key);
    } else if (collectCiphertextSamples(db).length) {
      throw new PlatformError('SECRET_KEY_MISSING', '恢复后数据库存在密文但备份不含 key');
    }
    return counts;
  });
}

/**
 * 从备份恢复。目标非空且 force=false 时抛 RESTORE_TARGET_NOT_EMPTY（CLI 退出 2）。
 * DB/key 整体成功或失败回滚；失败时保持/恢复恢复前逐字节状态并保留 pre-restore 备份。
 */
function rollbackFailureError(
  original: unknown,
  captured: CapturedFile[],
  preRestore: string | null,
  extraRetained: string[] = [],
): PlatformError {
  const ids = [...captured.map((file) => path.basename(file.rollbackPath))];
  if (preRestore) ids.push(preRestore);
  for (const name of extraRetained) {
    if (!ids.includes(name)) ids.push(name);
  }
  const retained = ids.length ? `；已保留可恢复副本：${ids.join(', ')}` : '';
  return new PlatformError(
    'RESTORE_ROLLBACK_FAILED',
    `恢复未完成，需人工处理${retained}。请停止服务并按恢复文档人工恢复。`,
    { cause: original },
  );
}

interface RestoreFailureContext {
  targetDir: string;
  captured: CapturedFile[];
  tempPaths: string[];
  preRestore: string | null;
  stateCaptured: boolean;
  pluginRecord: PluginRestoreRecord | null;
  rollbackOps: RestoreFsOps;
}

function pluginRetainedOf(err: unknown): string[] {
  if (!(err instanceof PlatformError)) return [];
  const detail = err.detail;
  if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return [];
  const retained = (detail as { retained?: unknown }).retained;
  return Array.isArray(retained)
    ? retained.filter((item): item is string => typeof item === 'string')
    : [];
}

function handleRestoreFailure(err: unknown, context: RestoreFailureContext): never {
  const { targetDir, captured, tempPaths, preRestore, stateCaptured, pluginRecord, rollbackOps } =
    context;
  // placePluginDirsSafe 内部已尝试插件目录回滚且失败时，pluginRecord 为 null 但错误码已标记。
  const pluginRollbackFailed =
    pluginRecord === null && err instanceof PlatformError && err.code === 'RESTORE_ROLLBACK_FAILED';
  const pluginRollback = pluginRecord
    ? rollbackPluginDirs(pluginRecord)
    : { ok: true, retained: pluginRollbackFailed ? pluginRetainedOf(err) : [] };
  const rollbackOk = stateCaptured
    ? rollbackRestore(targetDir, captured, tempPaths, rollbackOps)
    : true;
  if (!rollbackOk || !pluginRollback.ok || pluginRollbackFailed) {
    // 自动回滚失败：保留 .rollback-* 与 pre-restore 副本（不删除可恢复数据），
    // 清理未入位临时文件后以明确「需人工处理」错误返回。
    for (const tempPath of tempPaths) removeFileQuietly(tempPath);
    throw rollbackFailureError(err, captured, preRestore, pluginRollback.retained);
  }
  cleanupRestoreTemps(captured, tempPaths);
  throw normalizeRestoreError(err);
}

function prepareRestoreTarget(
  dataDir: string,
  ops: RestoreFsOps,
  force: boolean,
  allowDataRoot: boolean,
  timeout: number,
): { targetDir: string; live: boolean; lock: DataDirLock } {
  const target = inspectTargetPath(dataDir, { allowDataRoot });
  // 非空且未 --force：纯只读判定，在任何锁/权限/文件改动之前拒绝（不创建 .subdeck.lock）。
  const live = target.existed && hasLiveData(target.literal, ops);
  if (live && !force) {
    throw new PlatformError(
      'RESTORE_TARGET_NOT_EMPTY',
      '目标目录已有数据；如确认覆盖请使用 --force',
    );
  }
  // 既有目标先拿锁再读旧库外键/收紧权限：服务运行中（持有生命周期锁）直接拒绝。
  const existingLock = target.existed
    ? acquireDataDirLock(target.literal, { role: 'restore' })
    : null;
  try {
    assertTargetKeyUsable(target.literal, target.existed, ops, timeout);
    const targetDir = prepareTargetDir(target.literal, target.existed);
    const lock = existingLock ?? acquireDataDirLock(targetDir, { role: 'restore' });
    return { targetDir, live, lock };
  } catch (err) {
    existingLock?.release();
    throw err;
  }
}

function loadVerifiedBackup(
  backupDir: string | undefined,
  ops: RestoreFsOps,
): { backupRoot: string; manifest: BackupManifest; verified: VerifiedBundle } {
  const backupRoot = resolveBackupDir(backupDir);
  const manifest = readManifest(backupRoot, ops);
  return { backupRoot, manifest, verified: verifyBundle(backupRoot, manifest, ops) };
}

export function restoreBackup({
  backupDir,
  dataDir,
  force = false,
  appVersion = '',
  busyTimeoutMs,
  allowDataRoot = false,
  fsOps,
  rollbackFsOps,
}: RestoreOptions = {}): RestoreSummary {
  const timeout = validateBusyTimeout(busyTimeoutMs);
  // L3：恢复 CLI 与服务的日志模式开关必须一致；非法 env 在空目标也 fail-fast。
  resolveSqliteJournalMode();
  const ops = resolveFsOps(fsOps);
  const rollbackOps = resolveFsOps(rollbackFsOps);
  const { backupRoot, manifest, verified } = loadVerifiedBackup(backupDir, ops);

  if (typeof dataDir !== 'string') {
    throw new PlatformError('INVALID_ARGUMENTS', 'dataDir 必须是绝对路径');
  }
  // 先做所有只读校验（路径/非空/旧库外键冲突），通过后才允许创建目录或 chmod；全程持恢复锁。
  const { targetDir, live, lock } = prepareRestoreTarget(
    dataDir,
    ops,
    force,
    allowDataRoot,
    timeout,
  );
  try {
    const stamp = makeRestoreStamp();
    const captured: CapturedFile[] = [];
    const tempPaths: string[] = [];
    let preRestore: string | null = null;
    let stateCaptured = false;
    let pluginRecord: PluginRestoreRecord | null = null;
    try {
      captureTargetState(targetDir, stamp, captured);
      stateCaptured = true;
      if (live) preRestore = createPreRestoreBackup(targetDir, appVersion, timeout);
      placeBundle(targetDir, verified, ops, stamp, tempPaths);
      pluginRecord = placePluginDirsSafe(backupRoot, targetDir, stamp);
      const counts = verifyRestored(targetDir, manifest);
      cleanupRestoreTemps(captured, tempPaths);
      if (pluginRecord) commitPluginDirs(pluginRecord);
      return { restored: true, pre_restore: preRestore, integrity: 'ok', row_counts: counts };
    } catch (err) {
      handleRestoreFailure(err, {
        targetDir,
        captured,
        tempPaths,
        preRestore,
        stateCaptured,
        pluginRecord,
        rollbackOps,
      });
    }
  } finally {
    lock.release();
  }
}
