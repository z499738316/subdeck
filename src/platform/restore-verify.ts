/*
 * 恢复备份只读校验（从 restore.ts 拆出以满足单文件规模约束）：
 * manifest/数据库/secret.key/插件条目与快照完整性、外键与外键配对校验。
 */
import fs from 'node:fs';
import path from 'node:path';
import type { PlatformDatabase } from '../types/db.js';
import { PlatformError } from './errors.js';
import { verifyRestorePluginFiles } from './restore-plugins.js';
import { openImmutableSnapshot } from './database-file.js';
import {
  assertKeyBufferMatchesDatabase,
  collectCiphertextSamples,
  inspectSecretKeyFile,
  sha256File,
} from './crypto.js';
import {
  BACKUP_MANIFEST_SCHEMA,
  BACKUP_MANIFEST_VERSION,
  integrityReport,
  tableCounts,
} from './backup.js';
import type { BackupManifest, IntegrityReport, ManifestFile } from './backup.js';

export const RESTORE_FOREIGN_KEY_CONFLICT_MESSAGE = '备份存在外键约束冲突，拒绝恢复';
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

export function readManifest(backupDir: string, ops: RestoreFsOps): BackupManifest {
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
export function withSnapshot<T>(dbPath: string, fn: (db: PlatformDatabase) => T): T {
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

export function verifyBundle(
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
