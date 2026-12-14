/*
 * 平台恢复（B2-AC-05 / R13）。
 *
 * - 校验 manifest SHA/字节数/key 配对/快照完整性；目标非空无 --force 拒绝（CLI 退出 2）。
 * - --force 先创建 pre-restore 备份，再清理陈旧 -wal/-shm 并原子替换。
 * - 恢复后 integrity_check=ok、计数与备份一致、key 与备份严格配对。
 * - 输出/错误不含密钥值或绝对生产路径。
 */
import fs from 'node:fs';
import path from 'node:path';
import { Database } from 'node:sqlite';
import type { PlatformDatabase } from '../types/db.js';
import { PlatformError } from './errors.js';
import {
  assertAbsolutePath,
  assertAllowedDataDirPath,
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

export type VerifiedKey = { present: true; filePath: string } | { present: false };

export type VerifiedBundle = {
  dbPath: string;
  integrity: IntegrityReport;
  rowCounts: Record<string, number>;
  key: VerifiedKey;
};

export type RestoreOptions = {
  backupDir?: string;
  dataDir?: string;
  force?: boolean;
  appVersion?: string;
  busyTimeoutMs?: number;
  allowDataRoot?: boolean;
};

export type RestoreSummary = {
  restored: boolean;
  pre_restore: string | null;
  integrity: string;
  row_counts: Record<string, number>;
};

function readManifest(backupDir: string): BackupManifest {
  let text: string;
  try {
    text = fs.readFileSync(path.join(backupDir, 'manifest.json'), 'utf8');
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

function assertRegular(filePath: string, code: string, message: string): fs.Stats {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(filePath);
  } catch {
    throw new PlatformError(code, message);
  }
  if (stat.isSymbolicLink()) throw new PlatformError(code, `${message}（不允许符号链接）`);
  if (!stat.isFile()) throw new PlatformError(code, `${message}（不是普通文件）`);
  return stat;
}

function verifyDatabaseFile(backupDir: string, database: ManifestFile): string {
  const file = assertSimpleFileName(database?.file, 'manifest 数据库文件名非法');
  const dbPath = path.join(backupDir, file);
  const stat = assertRegular(dbPath, 'RESTORE_DATABASE_MISSING', '备份数据库文件缺失');
  if (Number(database.size) !== stat.size) {
    throw new PlatformError('RESTORE_DATABASE_TAMPERED', '备份数据库字节数与 manifest 不一致');
  }
  if (sha256File(dbPath) !== database.sha256) {
    throw new PlatformError('RESTORE_DATABASE_TAMPERED', '备份数据库 SHA256 与 manifest 不一致');
  }
  return dbPath;
}

/** 以只读连接执行回调，结束后关闭连接。 */
function withSnapshot<T>(dbPath: string, fn: (db: PlatformDatabase) => T): T {
  const db = new Database(dbPath, { readOnly: true });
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
  const stat = assertRegular(keyPath, 'RESTORE_KEY_MISSING', '备份 secret.key 缺失');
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

function verifyBundle(backupDir: string, manifest: BackupManifest): VerifiedBundle {
  const dbPath = verifyDatabaseFile(backupDir, manifest.database);
  const snapshot = withSnapshot(dbPath, (db) => {
    const integrity = integrityReport(db);
    if (integrity.integrity !== 'ok') {
      throw new PlatformError('RESTORE_INTEGRITY_FAILED', '备份快照 integrity_check 未通过');
    }
    return {
      integrity,
      rowCounts: tableCounts(db),
      key: verifyKeyPairing(backupDir, manifest, db),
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

function resolveTargetDataDir(
  dataDir: string,
  { allowDataRoot = false }: { allowDataRoot?: boolean } = {},
): string {
  const { literal, existed } = assertAllowedDataDirPath(dataDir, {
    label: 'dataDir',
    allowDataRoot,
  });
  if (existed) return fs.realpathSync(literal);
  makePrivateDir(literal);
  return fs.realpathSync(literal);
}

function hasLiveData(dataDir: string): boolean {
  return ['subdeck.db', 'secret.key'].some((name) => fs.existsSync(path.join(dataDir, name)));
}

function removeStaleSidecars(dbPath: string): void {
  // -journal 与 -wal/-shm 同口径：旧库的 hot journal 不能被回放到恢复库。
  for (const suffix of ['-wal', '-shm', '-journal']) {
    try {
      fs.rmSync(`${dbPath}${suffix}`, { force: true });
    } catch {
      throw new PlatformError('RESTORE_SIDECAR_FAILED', '清理目标陈旧 -wal/-shm/-journal 失败');
    }
  }
}

function copyPrivate(sourcePath: string, targetPath: string): void {
  fs.copyFileSync(sourcePath, targetPath);
  fs.chmodSync(targetPath, 0o600);
}

function placeBundle({ dataDir, verified }: { dataDir: string; verified: VerifiedBundle }): void {
  const dbPath = path.join(dataDir, 'subdeck.db');
  const keyPath = path.join(dataDir, 'secret.key');
  const stamp = `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  const tempDb = path.join(dataDir, `.subdeck.db.restore-${stamp}`);
  const tempKey = path.join(dataDir, `.secret.key.restore-${stamp}`);
  removeStaleSidecars(dbPath);
  try {
    copyPrivate(verified.dbPath, tempDb);
    if (verified.key.present) copyPrivate(verified.key.filePath, tempKey);
    fs.renameSync(tempDb, dbPath);
    if (verified.key.present) {
      fs.renameSync(tempKey, keyPath);
    } else {
      fs.rmSync(keyPath, { force: true });
    }
  } catch (err) {
    fs.rmSync(tempDb, { force: true });
    fs.rmSync(tempKey, { force: true });
    if (err instanceof PlatformError) throw err;
    throw new PlatformError('RESTORE_WRITE_FAILED', '写入恢复目标失败', { cause: err });
  }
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
 */
export function restoreBackup({
  backupDir,
  dataDir,
  force = false,
  appVersion = '',
  busyTimeoutMs,
  allowDataRoot = false,
}: RestoreOptions = {}): RestoreSummary {
  const timeout = validateBusyTimeout(busyTimeoutMs);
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
  const realBackupDir = fs.realpathSync(backupDir);
  const manifest = readManifest(realBackupDir);
  const verified = verifyBundle(realBackupDir, manifest);
  if (typeof dataDir !== 'string') {
    throw new PlatformError('INVALID_ARGUMENTS', 'dataDir 必须是绝对路径');
  }
  const targetDir = resolveTargetDataDir(dataDir, { allowDataRoot });
  let preRestore: string | null = null;
  if (hasLiveData(targetDir)) {
    if (!force) {
      throw new PlatformError(
        'RESTORE_TARGET_NOT_EMPTY',
        '目标目录已有数据；如确认覆盖请使用 --force',
      );
    }
    const stamp = new Date().toISOString().replace(/[-:.]/g, '');
    const preRestoreDir = path.join(targetDir, 'backups', `pre-restore-${stamp}`);
    createBackup({
      dataDir: targetDir,
      backupDir: preRestoreDir,
      appVersion,
      busyTimeoutMs: timeout,
    });
    preRestore = path.basename(preRestoreDir);
  }
  placeBundle({ dataDir: targetDir, verified });
  const counts = verifyRestored(targetDir, manifest);
  return {
    restored: true,
    pre_restore: preRestore,
    integrity: 'ok',
    row_counts: counts,
  };
}
