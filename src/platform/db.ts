/*
 * 3.0 平台数据库初始化入口（B2-AC-02/04）。
 *
 * 只在显式调用 initDb()/CLI 时建库、校验 secret.key、应用迁移；
 * import 本模块没有副作用（不建库、不迁移、不写文件）。
 *
 * 顺序是安全关键：先做 secret.key fail-fast，再应用任何迁移。
 * 空库/无密文不要求 key，也不生成 key；有密文则缺 key/长度异常/解密失败
 * 直接抛 PlatformError，不监听端口、不启动后台任务、不修改库。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { MigrationEntry, PlatformDatabase } from '../types/db.js';
import { PlatformError } from './errors.js';
import {
  assertAbsolutePath,
  assertAllowedDataDirPath,
  openDatabaseCopyForReadCheck,
  openPlatformDatabase,
  resolveSqliteJournalMode,
  validateBusyTimeout,
} from './database-file.js';
import {
  assertKeyBufferMatchesDatabase,
  assertSecretKeyMatchesDatabase,
  collectCiphertextSamples,
  inspectSecretKeyFile,
} from './crypto.js';
import {
  integrityReport,
  tableCounts,
  ROLLBACK_SIDECAR_SUFFIXES,
  collectRollbackGroups,
  copyTargetValidationSnapshot,
  sameRowCounts,
  selectRollbackGroup,
  validateRollbackBundle,
} from './backup.js';
import type { RecoveryValidation, RollbackGroup } from './backup.js';
import { applyMigrations } from './migrations/runner.js';

const PLATFORM_DIR = path.dirname(fileURLToPath(import.meta.url));

export const DEFAULT_MIGRATIONS_DIR = path.join(PLATFORM_DIR, 'migrations', 'sql');
export const DB_FILE_NAME = 'subdeck.db';
export const SECRET_KEY_FILE_NAME = 'secret.key';

export type InitDbOptions = {
  dataDir?: string;
  migrationsDir?: string;
  busyTimeoutMs?: number;
  keyPath?: string;
  allowDataRoot?: boolean;
};

export type InitDbResult = {
  db: PlatformDatabase;
  dbPath: string;
  dataDir: string;
  applied: MigrationEntry[];
  skipped: MigrationEntry[];
};

function restrictDataDir(dataDir: string): void {
  try {
    fs.chmodSync(dataDir, 0o700);
  } catch (err) {
    throw new PlatformError('DATA_DIR_INVALID', '数据目录权限无法设置为 0700', { cause: err });
  }
}

function makeDataDir(dataDir: string): void {
  try {
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  } catch (err) {
    throw new PlatformError('DATA_DIR_INVALID', '数据目录不可创建', { cause: err });
  }
  restrictDataDir(dataDir);
}

function resolveDataDir(dataDir: string, allowDataRoot: boolean): string {
  const { literal, existed } = assertAllowedDataDirPath(dataDir, {
    label: 'dataDir',
    // 运行时允许容器标准 DATA_DIR=/data；CLI 通过 --allow-data-root 显式开启。
    allowDataRoot: allowDataRoot === true,
  });
  if (!existed) makeDataDir(literal);
  else restrictDataDir(literal);
  return fs.realpathSync(literal);
}

function validateKeyPath(keyPath: string): void {
  assertAbsolutePath(keyPath, 'keyPath');
}

/**
 * 初始化 3.0 数据库：校验参数与 key，应用基线/迁移，返回打开的连接。
 * 调用方负责关闭返回的 db。
 */
export function initDb({
  dataDir,
  migrationsDir,
  busyTimeoutMs,
  keyPath,
  allowDataRoot = true,
}: InitDbOptions = {}): InitDbResult {
  const timeout = validateBusyTimeout(busyTimeoutMs);
  if (typeof dataDir !== 'string') {
    throw new PlatformError('INVALID_ARGUMENTS', 'dataDir 必须是绝对路径');
  }
  const resolvedDataDir = resolveDataDir(dataDir, allowDataRoot);
  const resolvedMigrationsDir =
    migrationsDir === undefined ? DEFAULT_MIGRATIONS_DIR : String(migrationsDir);
  const dbPath = path.join(resolvedDataDir, DB_FILE_NAME);
  const resolvedKeyPath = keyPath ?? path.join(resolvedDataDir, SECRET_KEY_FILE_NAME);
  validateKeyPath(resolvedKeyPath);

  let check: { db: PlatformDatabase; cleanup: () => void } | null = null;
  try {
    // W1-1/M1：密钥 fail-fast 先于任何 WAL/synchronous 写库操作；在受控副本上校验，
    // 不 checkpoint/改写源库，也不删除或新增 sidecar。源库不存在时无密文可校验。
    check = openDatabaseCopyForReadCheck(dbPath, { busyTimeoutMs: timeout });
    if (check) assertSecretKeyMatchesDatabase({ db: check.db, keyPath: resolvedKeyPath });
  } finally {
    check?.cleanup();
  }

  const applied = applyMigrations({
    databasePath: dbPath,
    migrationsDir: resolvedMigrationsDir,
    busyTimeoutMs: timeout,
  });
  const { db } = openPlatformDatabase(dbPath, { busyTimeoutMs: timeout });
  try {
    db.exec('PRAGMA foreign_keys = ON');
  } catch (err) {
    db.close();
    throw new PlatformError('DATABASE_OPEN_FAILED', '初始化数据库连接失败', { cause: err });
  }
  return {
    db,
    dbPath,
    dataDir: resolvedDataDir,
    applied: applied.applied,
    skipped: applied.skipped,
  };
}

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

function prepareRecoveryTarget(
  dataDir: unknown,
  allowDataRoot: boolean,
): { literal: string; existed: boolean } {
  assertAbsolutePath(dataDir, 'dataDir');
  const target = assertAllowedDataDirPath(String(dataDir), {
    label: 'dataDir',
    allowDataRoot,
  });
  if (!target.existed) {
    throw new PlatformError('RESTORE_TARGET_INVALID', '目标数据目录不存在');
  }
  return { literal: target.literal, existed: true };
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

function assertRecoveredDatabaseState(
  db: PlatformDatabase,
  targetDir: string,
  keyPresent: boolean,
  expectedRowCounts: Record<string, number>,
): void {
  const integrity = integrityReport(db);
  if (integrity.integrity !== 'ok') {
    throw new PlatformError('RESTORE_INTEGRITY_FAILED', '恢复后 integrity_check 未通过');
  }
  if (integrity.foreign_keys !== 'ok') {
    throw new PlatformError('RESTORE_FOREIGN_KEY_CONFLICT', '恢复后外键约束检查未通过');
  }
  if (keyPresent) {
    const state = inspectSecretKeyFile(path.join(targetDir, 'secret.key'));
    if (!state.present || !state.valid) {
      throw new PlatformError('SECRET_KEY_INVALID', '恢复后 secret.key 缺失或长度异常');
    }
    assertKeyBufferMatchesDatabase(db, state.key);
  } else if (collectCiphertextSamples(db).length) {
    throw new PlatformError('SECRET_KEY_MISSING', '恢复后数据库存在密文但无 secret.key');
  }
  const counts = tableCounts(db);
  if (!sameRowCounts(expectedRowCounts, counts)) {
    throw new PlatformError('RESTORE_COUNT_MISMATCH', '恢复后表计数与回滚副本不一致');
  }
}

/** 复制目标当前 DB + sidecars 到临时目录校验，包含 WAL 已提交行与表计数。 */
function verifyRecoveredTarget(
  targetDir: string,
  keyPresent: boolean,
  busyTimeoutMs: number,
  expectedRowCounts: Record<string, number>,
): void {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-rollback-verify-'));
  let db: PlatformDatabase | null = null;
  try {
    fs.chmodSync(tempDir, 0o700);
    const tempDb = copyTargetValidationSnapshot(targetDir, tempDir);
    db = openPlatformDatabase(tempDb, { busyTimeoutMs, applyMode: false }).db;
    db.exec('PRAGMA query_only = ON');
    assertRecoveredDatabaseState(db, targetDir, keyPresent, expectedRowCounts);
  } catch (err) {
    if (err instanceof PlatformError) throw err;
    throw new PlatformError('RESTORE_INTEGRITY_FAILED', '恢复后数据库无法读取或校验失败');
  } finally {
    try {
      db?.close();
    } catch {
      /* ignore */
    }
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

function resolveRecoveryBundle(
  rollbackDir: string | undefined,
  stamp: string,
  timeout: number,
): { stampValue: string; selected: RollbackGroup; validated: RecoveryValidation } {
  assertAbsolutePath(rollbackDir, 'rollbackDir');
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(String(rollbackDir));
  } catch {
    throw new PlatformError('RESTORE_BACKUP_MISSING', '回滚副本目录不存在');
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new PlatformError('RESTORE_BACKUP_INVALID', '回滚副本目录必须是普通目录');
  }
  const groups = collectRollbackGroups(fs.realpathSync(String(rollbackDir)));
  const [stampValue, selected] = selectRollbackGroup(groups, stamp);
  // 先校验回滚副本 DB+sidecar+key（不改目标、不 chmod）。
  const validated = validateRollbackBundle(selected, timeout);
  return { stampValue, selected, validated };
}

function prepareRecoveryTargetDir(dataDir: unknown, allowDataRoot: boolean): string {
  const target = prepareRecoveryTarget(dataDir, allowDataRoot);
  try {
    const targetDir = fs.realpathSync(target.literal);
    fs.chmodSync(targetDir, 0o700);
    return targetDir;
  } catch (err) {
    if (err instanceof PlatformError) throw err;
    throw new PlatformError('RESTORE_TARGET_INVALID', '目标数据目录权限无法设置为 0700', {
      cause: err,
    });
  }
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
  const targetDir = prepareRecoveryTargetDir(dataDir, allowDataRoot);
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
}
