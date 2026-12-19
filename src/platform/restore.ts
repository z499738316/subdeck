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
import {
  verifyRestorePluginFiles,
  placePluginDirsSafe,
  rollbackPluginDirs,
  commitPluginDirs,
} from './restore-plugins.js';
import type { PluginRestoreRecord } from './restore-plugins.js';
import {
  assertAbsolutePath,
  assertAllowedDataDirPath,
  openDatabaseCopyForReadCheck,
  openImmutableSnapshot,
  resolveSqliteJournalMode,
  validateBusyTimeout,
} from './database-file.js';
import {
  assertKeyBufferMatchesDatabase,
  collectCiphertextSamples,
  inspectSecretKeyFile,
  sha256File,
} from './crypto.js';
import {
  BACKUP_MANIFEST_SCHEMA,
  BACKUP_MANIFEST_VERSION,
  createBackup,
  integrityReport,
  tableCounts,
} from './backup.js';
import type { BackupManifest, IntegrityReport, ManifestFile } from './backup.js';
export { recoverFromRollbackCopies } from './db.js';
export type { RollbackRecoveryOptions, RollbackRecoverySummary } from './db.js';

export const RESTORE_FOREIGN_KEY_CONFLICT_MESSAGE = '备份存在外键约束冲突，拒绝恢复';
const RESTORE_TARGET_FILES = Object.freeze([
  'subdeck.db',
  'secret.key',
  'subdeck.db-wal',
  'subdeck.db-shm',
  'subdeck.db-journal',
]);
const RESTORE_SIDECAR_SUFFIXES = Object.freeze(['-wal', '-shm', '-journal']);
export type VerifiedKey = { present: true; filePath: string } | { present: false };

export type VerifiedBundle = {
  dbPath: string;
  integrity: IntegrityReport;
  rowCounts: Record<string, number>;
  key: VerifiedKey;
};

/** B8 失败注入 seam：仅测试/受控注入使用，不暴露到 HTTP/管理 API；默认使用真实 fs。 */
export type RestoreFsOps = {
  copyFileSync: (sourcePath: string, targetPath: string, mode?: number) => void;
  renameSync: (oldPath: string, newPath: string) => void;
  rmSync: (targetPath: string, options?: fs.RmOptions) => void;
  chmodSync: (targetPath: string, mode: number) => void;
  lstatSync: (targetPath: string) => fs.Stats;
  existsSync: (targetPath: string) => boolean;
  readFileSync: (targetPath: string, encoding: BufferEncoding) => string;
};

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

function readManifest(backupDir: string, ops: RestoreFsOps): BackupManifest {
  const manifestPath = path.join(backupDir, 'manifest.json');
  let stat: fs.Stats;
  try {
    stat = ops.lstatSync(manifestPath);
  } catch {
    throw new PlatformError('RESTORE_MANIFEST_MISSING', '备份缺少 manifest.json');
  }
  if (stat.isSymbolicLink()) {
    throw new PlatformError('RESTORE_MANIFEST_INVALID', '备份 manifest.json 不允许符号链接');
  }
  if (!stat.isFile()) {
    throw new PlatformError('RESTORE_MANIFEST_INVALID', '备份 manifest.json 不是普通文件');
  }
  let text: string;
  try {
    text = ops.readFileSync(manifestPath, 'utf8');
  } catch {
    throw new PlatformError('RESTORE_MANIFEST_MISSING', '备份缺少 manifest.json');
  }
  let manifest: Partial<BackupManifest>;
  try {
    manifest = JSON.parse(text);
  } catch {
    throw new PlatformError('RESTORE_MANIFEST_INVALID', '备份 manifest.json 不是合法 JSON');
  }
  if (
    manifest?.schema !== BACKUP_MANIFEST_SCHEMA ||
    manifest?.version !== BACKUP_MANIFEST_VERSION
  ) {
    throw new PlatformError('RESTORE_MANIFEST_INVALID', '备份 manifest 版本不受支持');
  }
  // 外部 JSON 先按 Partial 读取并校验 schema/version，再收窄为完整 manifest。
  return manifest as BackupManifest;
}

function assertSimpleFileName(value: unknown, message: string): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.includes('/') ||
    value.includes('\\') ||
    value === '.' ||
    value === '..'
  ) {
    throw new PlatformError('RESTORE_MANIFEST_INVALID', message);
  }
  return value;
}

function assertRegular(
  filePath: string,
  code: string,
  message: string,
  ops: RestoreFsOps,
): fs.Stats {
  let stat: fs.Stats;
  try {
    stat = ops.lstatSync(filePath);
  } catch {
    throw new PlatformError(code, message);
  }
  if (stat.isSymbolicLink()) throw new PlatformError(code, `${message}（不允许符号链接）`);
  if (!stat.isFile()) throw new PlatformError(code, `${message}（不是普通文件）`);
  return stat;
}

function verifyDatabaseFile(backupDir: string, database: ManifestFile, ops: RestoreFsOps): string {
  const file = assertSimpleFileName(database?.file, 'manifest 数据库文件名非法');
  const dbPath = path.join(backupDir, file);
  const stat = assertRegular(dbPath, 'RESTORE_DATABASE_MISSING', '备份数据库文件缺失', ops);
  if (Number(database.size) !== stat.size) {
    throw new PlatformError('RESTORE_DATABASE_TAMPERED', '备份数据库字节数与 manifest 不一致');
  }
  if (sha256File(dbPath) !== database.sha256) {
    throw new PlatformError('RESTORE_DATABASE_TAMPERED', '备份数据库 SHA256 与 manifest 不一致');
  }
  return dbPath;
}

/** 以不可变只读连接执行回调：不创建 -wal/-shm、不写快照目录。 */
function withSnapshot<T>(dbPath: string, fn: (db: PlatformDatabase) => T): T {
  const db = openImmutableSnapshot(dbPath);
  try {
    db.exec('PRAGMA query_only = ON');
    return fn(db);
  } finally {
    db.close();
  }
}

function verifyKeyPairing(
  backupDir: string,
  manifest: BackupManifest,
  snapshotDb: PlatformDatabase,
  ops: RestoreFsOps,
): VerifiedKey {
  const info = manifest.secret_key;
  if (!info?.present) {
    if (collectCiphertextSamples(snapshotDb).length) {
      throw new PlatformError(
        'SECRET_KEY_MISSING',
        '备份不含 secret.key 但数据库存在密文，拒绝恢复',
      );
    }
    return { present: false };
  }
  const file = assertSimpleFileName(info.file, 'manifest key 文件名非法');
  const keyPath = path.join(backupDir, file);
  const stat = assertRegular(keyPath, 'RESTORE_KEY_MISSING', '备份 secret.key 缺失', ops);
  if (Number(info.size) !== stat.size || sha256File(keyPath) !== info.sha256) {
    throw new PlatformError('RESTORE_KEY_TAMPERED', '备份 secret.key 与 manifest 不一致');
  }
  const state = inspectSecretKeyFile(keyPath);
  if (!state.present || !state.valid) {
    throw new PlatformError('SECRET_KEY_INVALID', '备份 secret.key 长度异常，拒绝恢复');
  }
  assertKeyBufferMatchesDatabase(snapshotDb, state.key);
  return { present: true, filePath: keyPath };
}

function verifyBundle(
  backupDir: string,
  manifest: BackupManifest,
  ops: RestoreFsOps,
): VerifiedBundle {
  const markedForeignKeys = manifest.integrity?.foreign_keys;
  if (markedForeignKeys !== undefined && markedForeignKeys !== 'ok') {
    throw new PlatformError('RESTORE_FOREIGN_KEY_CONFLICT', RESTORE_FOREIGN_KEY_CONFLICT_MESSAGE);
  }
  const dbPath = verifyDatabaseFile(backupDir, manifest.database, ops);
  verifyRestorePluginFiles(backupDir, manifest);
  const snapshot = withSnapshot(dbPath, (db) => {
    const integrity = integrityReport(db);
    if (integrity.integrity !== 'ok') {
      throw new PlatformError('RESTORE_INTEGRITY_FAILED', '备份快照 integrity_check 未通过');
    }
    if (integrity.foreign_keys !== 'ok') {
      throw new PlatformError('RESTORE_FOREIGN_KEY_CONFLICT', RESTORE_FOREIGN_KEY_CONFLICT_MESSAGE);
    }
    return {
      integrity,
      rowCounts: tableCounts(db),
      key: verifyKeyPairing(backupDir, manifest, db, ops),
    };
  });
  return { dbPath, ...snapshot };
}

function sameRowCounts(left: Record<string, number>, right: Record<string, number>): boolean {
  const leftKeys = Object.keys(left).sort();
  const rightKeys = Object.keys(right).sort();
  if (leftKeys.length !== rightKeys.length) return false;
  if (leftKeys.some((key, index) => key !== rightKeys[index])) return false;
  return leftKeys.every((key) => left[key] === right[key]);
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
): PlatformError {
  const ids = [...captured.map((file) => path.basename(file.rollbackPath))];
  if (preRestore) ids.push(preRestore);
  const label = ids.join(', ');
  return new PlatformError(
    'RESTORE_ROLLBACK_FAILED',
    `恢复未完成，需人工处理；已保留可恢复副本：${label}。请停止服务并按恢复文档人工恢复。`,
    { cause: original },
  );
}

function prepareRestoreTarget(
  dataDir: string,
  ops: RestoreFsOps,
  force: boolean,
  allowDataRoot: boolean,
  timeout: number,
): { targetDir: string; live: boolean } {
  const target = inspectTargetPath(dataDir, { allowDataRoot });
  const live = target.existed && hasLiveData(target.literal, ops);
  if (live && !force) {
    throw new PlatformError(
      'RESTORE_TARGET_NOT_EMPTY',
      '目标目录已有数据；如确认覆盖请使用 --force',
    );
  }
  assertTargetKeyUsable(target.literal, target.existed, ops, timeout);
  return { targetDir: prepareTargetDir(target.literal, target.existed), live };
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
  const backupRoot = resolveBackupDir(backupDir);
  const manifest = readManifest(backupRoot, ops);
  const verified = verifyBundle(backupRoot, manifest, ops);

  if (typeof dataDir !== 'string') {
    throw new PlatformError('INVALID_ARGUMENTS', 'dataDir 必须是绝对路径');
  }
  // 先做所有只读校验（路径/非空/旧库外键冲突），通过后才允许创建目录或 chmod。
  const { targetDir, live } = prepareRestoreTarget(dataDir, ops, force, allowDataRoot, timeout);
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
    if (pluginRecord) rollbackPluginDirs(pluginRecord);
    const rollbackOk = stateCaptured
      ? rollbackRestore(targetDir, captured, tempPaths, rollbackOps)
      : true;
    if (!rollbackOk) {
      // 自动回滚失败：保留 .rollback-* 与 pre-restore 副本（不删除可恢复数据），
      // 清理未入位临时文件后以明确「需人工处理」错误返回。
      for (const tempPath of tempPaths) removeFileQuietly(tempPath);
      throw rollbackFailureError(err, captured, preRestore);
    }
    cleanupRestoreTemps(captured, tempPaths);
    throw normalizeRestoreError(err);
  }
}
