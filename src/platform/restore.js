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

/** @typedef {{ file: string, size: number, sha256: string }} ManifestFile */
/** @typedef {{ code: string, message: string }} BackupWarning */
/**
 * manifest.secret_key：present=true 时带文件校验信息，present=false 时带 warning。
 * @typedef {object} ManifestSecretKey
 * @property {boolean} present
 * @property {string} [file]
 * @property {number} [size]
 * @property {string} [sha256]
 * @property {BackupWarning} [warning]
 */
/**
 * @typedef {object} BackupManifest
 * @property {string} [schema]
 * @property {number} [version]
 * @property {ManifestFile} database
 * @property {ManifestSecretKey} secret_key
 * @property {Record<string, number>} [row_counts]
 */
/** @typedef {{ integrity: string, foreign_keys: string }} IntegrityReport */
/** @typedef {{ present: boolean, filePath?: string }} VerifiedKey */
/** @typedef {{ dbPath: string, integrity: IntegrityReport, rowCounts: Record<string, number>, key: VerifiedKey }} VerifiedBundle */
/** @typedef {{ size: number, isFile: () => boolean, isSymbolicLink: () => boolean }} FileStat */

/**
 * @param {string} backupDir 备份目录绝对路径
 * @returns {BackupManifest} 解析后的 manifest（schema/version 已校验）
 */
function readManifest(backupDir) {
  let text;
  try {
    text = fs.readFileSync(path.join(backupDir, 'manifest.json'), 'utf8');
  } catch {
    throw new PlatformError('RESTORE_MANIFEST_MISSING', '备份缺少 manifest.json');
  }
  let manifest;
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
  return manifest;
}

/**
 * @param {unknown} value manifest 中的文件名字段
 * @param {string} message 固定错误文案
 * @returns {string} 校验通过的简单文件名
 */
function assertSimpleFileName(value, message) {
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

/**
 * @param {string} filePath 待检查路径
 * @param {string} code 稳定错误码
 * @param {string} message 固定错误文案
 * @returns {FileStat} 普通文件的 lstat 结果
 */
function assertRegular(filePath, code, message) {
  let stat;
  try {
    stat = fs.lstatSync(filePath);
  } catch {
    throw new PlatformError(code, message);
  }
  if (stat.isSymbolicLink()) throw new PlatformError(code, `${message}（不允许符号链接）`);
  if (!stat.isFile()) throw new PlatformError(code, `${message}（不是普通文件）`);
  return stat;
}

/**
 * @param {string} backupDir 备份目录绝对路径
 * @param {ManifestFile} database manifest 数据库条目
 * @returns {string} 校验通过的数据库文件绝对路径
 */
function verifyDatabaseFile(backupDir, database) {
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

/**
 * 以只读连接执行回调，结束后关闭连接。
 * @template T
 * @param {string} dbPath 数据库文件绝对路径
 * @param {(db: NodeSqliteDatabase) => T} fn 只读连接回调
 * @returns {T} 回调返回值
 */
function withSnapshot(dbPath, fn) {
  const db = new Database(dbPath, { readOnly: true });
  try {
    db.exec('PRAGMA query_only = ON');
    return fn(db);
  } finally {
    db.close();
  }
}

/**
 * @param {string} backupDir 备份目录绝对路径
 * @param {BackupManifest} manifest 备份 manifest
 * @param {NodeSqliteDatabase} snapshotDb 快照只读连接
 * @returns {VerifiedKey} key 配对结果
 */
function verifyKeyPairing(backupDir, manifest, snapshotDb) {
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

/**
 * @param {string} backupDir 备份目录绝对路径
 * @param {BackupManifest} manifest 备份 manifest
 * @returns {VerifiedBundle} 校验通过的数据库路径与摘要
 */
function verifyBundle(backupDir, manifest) {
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

/**
 * @param {Record<string, number>} left manifest 记录的表计数
 * @param {Record<string, number>} right 实际表计数
 * @returns {boolean} 表集合与计数是否一致
 */
function sameRowCounts(left, right) {
  const leftKeys = Object.keys(left).sort();
  const rightKeys = Object.keys(right).sort();
  if (leftKeys.length !== rightKeys.length) return false;
  if (leftKeys.some((key, index) => key !== rightKeys[index])) return false;
  return leftKeys.every((key) => left[key] === right[key]);
}

/**
 * @param {string} dirPath 目标目录绝对路径
 * @returns {void}
 */
function makePrivateDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  fs.chmodSync(dirPath, 0o700);
}

/**
 * @param {string} dataDir 目标数据目录绝对路径
 * @param {{ allowDataRoot?: boolean }} [options] 是否允许容器数据根 /data
 * @returns {string} realpath 解析后的数据目录
 */
function resolveTargetDataDir(dataDir, { allowDataRoot = false } = {}) {
  const { literal, existed } = assertAllowedDataDirPath(dataDir, {
    label: 'dataDir',
    allowDataRoot,
  });
  if (existed) return fs.realpathSync(literal);
  makePrivateDir(literal);
  return fs.realpathSync(literal);
}

/**
 * @param {string} dataDir 目标数据目录绝对路径
 * @returns {boolean} 是否已有数据库或 secret.key
 */
function hasLiveData(dataDir) {
  return ['subdeck.db', 'secret.key'].some((name) => fs.existsSync(path.join(dataDir, name)));
}

/**
 * @param {string} dbPath 目标数据库绝对路径
 * @returns {void}
 */
function removeStaleSidecars(dbPath) {
  // -journal 与 -wal/-shm 同口径：旧库的 hot journal 不能被回放到恢复库。
  for (const suffix of ['-wal', '-shm', '-journal']) {
    try {
      fs.rmSync(`${dbPath}${suffix}`, { force: true });
    } catch {
      throw new PlatformError('RESTORE_SIDECAR_FAILED', '清理目标陈旧 -wal/-shm/-journal 失败');
    }
  }
}

/**
 * @param {string} sourcePath 源文件绝对路径
 * @param {string} targetPath 目标文件绝对路径
 * @returns {void}
 */
function copyPrivate(sourcePath, targetPath) {
  fs.copyFileSync(sourcePath, targetPath);
  fs.chmodSync(targetPath, 0o600);
}

/**
 * @param {{ dataDir: string, verified: VerifiedBundle }} params 目标目录与校验结果
 * @returns {void}
 */
function placeBundle({ dataDir, verified }) {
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

/**
 * @param {string} dataDir 目标数据目录绝对路径
 * @param {BackupManifest} manifest 备份 manifest
 * @returns {Record<string, number>} 恢复后表计数
 */
function verifyRestored(dataDir, manifest) {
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
 * @param {{ backupDir?: string, dataDir?: string, force?: boolean, appVersion?: string, busyTimeoutMs?: number, allowDataRoot?: boolean }} [options] 恢复参数（缺省时由平台参数校验拒绝）
 * @returns {{ restored: boolean, pre_restore: string | null, integrity: string, row_counts: Record<string, number> }} 恢复摘要
 */
export function restoreBackup({
  backupDir,
  dataDir,
  force = false,
  appVersion = '',
  busyTimeoutMs,
  allowDataRoot = false,
} = {}) {
  const timeout = validateBusyTimeout(busyTimeoutMs);
  assertAbsolutePath(backupDir, 'backupDir');
  let backupStat;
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
  const targetDir = resolveTargetDataDir(dataDir, { allowDataRoot });
  let preRestore = null;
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
