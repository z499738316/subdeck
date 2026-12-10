/*
 * 平台备份（B2-AC-05 / R13）。
 *
 * - 用 VACUUM INTO 生成一致快照；对快照做 integrity_check 并记录表计数。
 * - 记录 DB/key SHA256、字节数、表计数、创建时间、应用版本；manifest 不写绝对源路径。
 * - key 复制 0600、备份目录 700、manifest/SHA256SUMS 600。
 * - 有密文必须有 key 且样例可解密，否则拒绝（不产出无法恢复的备份）；
 *   空库/无密文可不带 key，manifest 记 warning。
 * - 先在同父目录的临时目录完成，最后 rename 原子发布；失败无半成品。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Database } from 'node:sqlite';
import { PlatformError } from './errors.js';
import { assertAbsolutePath, validateBusyTimeout } from './database-file.js';
import {
  assertKeyBufferMatchesDatabase,
  collectCiphertextSamples,
  inspectSecretKeyFile,
  sha256File,
} from './crypto.js';

export const BACKUP_MANIFEST_SCHEMA = 'subdeck.backup';
export const BACKUP_MANIFEST_VERSION = 1;

/** @typedef {{ code: string, message: string }} BackupWarning */
/** @typedef {{ integrity: string, foreign_keys: string }} IntegrityReport */
/** @typedef {{ file: string, size: number, mode: string, sha256: string }} ManifestFile */
/** @typedef {{ version: NodeSqliteOutputValue, name: NodeSqliteOutputValue, checksum: NodeSqliteOutputValue }} MigrationRow */
/**
 * manifest.secret_key：present=true 时带文件校验信息，present=false 时带 warning。
 * @typedef {object} ManifestSecretKey
 * @property {boolean} present
 * @property {string} [file]
 * @property {number} [size]
 * @property {string} [mode]
 * @property {string} [sha256]
 * @property {BackupWarning} [warning]
 */
/**
 * @typedef {object} BackupManifest
 * @property {string} schema
 * @property {number} version
 * @property {string} created_at
 * @property {{ version: string }} app
 * @property {ManifestFile} database
 * @property {ManifestSecretKey} secret_key
 * @property {IntegrityReport} integrity
 * @property {number} table_count
 * @property {Record<string, number>} row_counts
 * @property {MigrationRow[]} schema_migrations
 */
/** @typedef {{ table: string, column: string, values: string[] }} CiphertextSample */
/** @typedef {{ size: number, isFile: () => boolean, isSymbolicLink: () => boolean }} FileStat */

/**
 * @param {unknown} value SQL 字面量内容
 * @returns {string} 单引号转义后的 SQL 字符串字面量
 */
function quoteSqlString(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

/**
 * 备份父目录只校验、不无条件收紧权限：仅对本次新建的目录 chmod 0700。
 * 已存在目录（可能是 / 或共享挂载）保持操作者既定权限。
 * @param {string} dirPath 备份父目录绝对路径
 * @param {string} label 错误文案中的参数名
 * @returns {string} realpath 解析后的目录
 */
function assertPrivateDirPath(dirPath, label) {
  assertAbsolutePath(dirPath, label);
  const existed = pathEntryExists(dirPath);
  try {
    if (!existed) fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  } catch {
    throw new PlatformError('BACKUP_PATH_INVALID', `${label} 不可创建或不可访问`);
  }
  let stat;
  try {
    stat = fs.lstatSync(dirPath);
  } catch {
    throw new PlatformError('BACKUP_PATH_INVALID', `${label} 不可访问`);
  }
  if (stat.isSymbolicLink()) {
    throw new PlatformError('BACKUP_PATH_INVALID', `${label} 不能是符号链接`);
  }
  if (!stat.isDirectory()) throw new PlatformError('BACKUP_PATH_INVALID', `${label} 必须是目录`);
  if (!existed) fs.chmodSync(dirPath, 0o700);
  return fs.realpathSync(dirPath);
}

/**
 * @param {string} filePath 待检查路径
 * @returns {boolean} 路径条目是否存在（lstat，不跟随符号链接）
 */
function pathEntryExists(filePath) {
  try {
    fs.lstatSync(filePath);
    return true;
  } catch {
    return false;
  }
}

/**
 * @param {string} filePath 待检查路径
 * @param {string} code 稳定错误码
 * @param {string} message 固定错误文案
 * @returns {FileStat} 普通文件的 lstat 结果
 */
function assertRegularFile(filePath, code, message) {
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
 * @param {NodeSqliteDatabase} db 数据库连接
 * @returns {string[]} 用户表名（sqlite_master.name 为 TEXT）
 */
function listTables(db) {
  // sqlite_master.name 是 TEXT 列；SQLOutputValue[] 在此收窄为 string[]。
  return /** @type {string[]} */ (
    db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all()
      .map((row) => row.name)
  );
}

/**
 * @param {NodeSqliteDatabase} db 数据库连接
 * @returns {Record<string, number>} 表名 → 行数
 */
function tableCounts(db) {
  /** @type {Record<string, number>} */
  const counts = {};
  for (const table of listTables(db)) {
    counts[table] = Number(db.prepare(`SELECT COUNT(*) AS count FROM "${table}"`).get().count);
  }
  return counts;
}

/**
 * @param {NodeSqliteDatabase} db 数据库连接
 * @returns {IntegrityReport} integrity_check 与 foreign_key_check 摘要
 */
function integrityReport(db) {
  const integrity = db
    .prepare('PRAGMA integrity_check')
    .all()
    .map((row) => row.integrity_check)
    .join('; ');
  const foreignKeys = db.prepare('PRAGMA foreign_key_check').all();
  return {
    integrity,
    foreign_keys: foreignKeys.length === 0 ? 'ok' : `${foreignKeys.length} 条冲突`,
  };
}

/**
 * @param {NodeSqliteDatabase} db 数据库连接
 * @returns {MigrationRow[]} schema_migrations 行（缺失时为空数组）
 */
function appliedMigrations(db) {
  try {
    return db
      .prepare('SELECT version, name, checksum FROM schema_migrations ORDER BY version')
      .all()
      .map((row) => ({ version: row.version, name: row.name, checksum: row.checksum }));
  } catch {
    return [];
  }
}

/**
 * @param {string} snapshotPath 快照数据库绝对路径
 * @returns {{ integrity: IntegrityReport, rowCounts: Record<string, number> }} 只读校验结果
 */
function inspectSnapshot(snapshotPath) {
  const db = new Database(snapshotPath, { readOnly: true });
  try {
    db.exec('PRAGMA query_only = ON');
    return { integrity: integrityReport(db), rowCounts: tableCounts(db) };
  } finally {
    db.close();
  }
}

/**
 * @param {string} dbPath 源数据库绝对路径
 * @param {string} snapshotPath 快照目标绝对路径
 * @param {number} busyTimeoutMs busy_timeout 毫秒数
 * @returns {string} 快照文件的 SHA256
 */
function vacuumInto(dbPath, snapshotPath, busyTimeoutMs) {
  const db = new Database(dbPath);
  try {
    db.exec(`PRAGMA busy_timeout = ${busyTimeoutMs}`);
    db.exec(`VACUUM INTO ${quoteSqlString(snapshotPath)}`);
  } catch (err) {
    throw new PlatformError('BACKUP_SNAPSHOT_FAILED', 'VACUUM INTO 生成快照失败', { cause: err });
  } finally {
    db.close();
  }
  fs.chmodSync(snapshotPath, 0o600);
  return sha256File(snapshotPath);
}

/**
 * @param {string} sourceKeyPath 源 secret.key 绝对路径
 * @param {string} targetKeyPath 备份内 secret.key 绝对路径
 * @returns {ManifestFile} 复制后的 key 文件校验信息
 */
function copySecretKey(sourceKeyPath, targetKeyPath) {
  fs.copyFileSync(sourceKeyPath, targetKeyPath);
  fs.chmodSync(targetKeyPath, 0o600);
  const stat = fs.statSync(targetKeyPath);
  return {
    file: path.basename(targetKeyPath),
    size: stat.size,
    mode: '600',
    sha256: sha256File(targetKeyPath),
  };
}

/**
 * @param {string} filePath 目标文件绝对路径
 * @param {string | Buffer} content 文件内容
 * @returns {void}
 */
function writePrivate(filePath, content) {
  fs.writeFileSync(filePath, content, { mode: 0o600 });
  fs.chmodSync(filePath, 0o600);
}

/**
 * @param {{ appVersion: string, database: ManifestFile, secretKey: ManifestSecretKey, integrity: IntegrityReport, rowCounts: Record<string, number>, migrations: MigrationRow[] }} input 备份摘要
 * @returns {BackupManifest} manifest 内容
 */
function buildManifest({ appVersion, database, secretKey, integrity, rowCounts, migrations }) {
  return {
    schema: BACKUP_MANIFEST_SCHEMA,
    version: BACKUP_MANIFEST_VERSION,
    created_at: new Date().toISOString(),
    app: { version: String(appVersion || '') },
    database,
    secret_key: secretKey,
    integrity,
    table_count: Object.keys(rowCounts).length,
    row_counts: rowCounts,
    schema_migrations: migrations,
  };
}

/**
 * @param {string} bundleDir 临时 bundle 目录绝对路径
 * @param {{ manifest: BackupManifest }} options 已构建的 manifest
 * @returns {void}
 */
function writeBundle(bundleDir, { manifest }) {
  const manifestPath = path.join(bundleDir, 'manifest.json');
  writePrivate(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  const checksums = [
    `${manifest.database.sha256}  ${manifest.database.file}`,
    ...(manifest.secret_key.present
      ? [`${manifest.secret_key.sha256}  ${manifest.secret_key.file}`]
      : []),
    `${sha256File(manifestPath)}  manifest.json`,
  ];
  writePrivate(path.join(bundleDir, 'SHA256SUMS'), `${checksums.join('\n')}\n`);
}

/**
 * @param {{ sourceDb: NodeSqliteDatabase, keyPath: string, hasCiphertext: boolean, bindSamples: CiphertextSample[] }} params 源库与 key 状态
 * @returns {{ present: boolean, key?: Buffer, warning?: BackupWarning }} key 状态（含缺失 warning）
 */
function resolveKeyState({ sourceDb, keyPath, hasCiphertext, bindSamples }) {
  const state = inspectSecretKeyFile(keyPath);
  if (!state.present) {
    if (hasCiphertext) {
      throw new PlatformError(
        'SECRET_KEY_MISSING',
        '数据库中存在密文但 secret.key 缺失，拒绝创建无法恢复的备份',
      );
    }
    return {
      present: false,
      warning: {
        code: 'SECRET_KEY_MISSING_NO_CIPHERTEXT',
        message: '数据库无密文且未找到 secret.key；备份只能恢复到无密文空库',
      },
    };
  }
  if (!state.valid) {
    throw new PlatformError('SECRET_KEY_INVALID', 'secret.key 长度异常，拒绝备份', {});
  }
  if (hasCiphertext) assertKeyBufferMatchesDatabase(sourceDb, state.key, bindSamples);
  return { present: true, key: state.key };
}

/**
 * @param {{ bundleDir: string, sourceDb: NodeSqliteDatabase, sourceDbPath: string, sourceKeyPath: string, appVersion: string, timeout: number, keyState: ReturnType<typeof resolveKeyState> }} params 快照与 manifest 参数
 * @returns {BackupManifest} 已写入磁盘的 manifest
 */
function createManifestAndBundle({
  bundleDir,
  sourceDb,
  sourceDbPath,
  sourceKeyPath,
  appVersion,
  timeout,
  keyState,
}) {
  const snapshotPath = path.join(bundleDir, 'subdeck.db');
  const dbSha256 = vacuumInto(sourceDbPath, snapshotPath, timeout);
  const snapshot = inspectSnapshot(snapshotPath);
  if (snapshot.integrity.integrity !== 'ok') {
    throw new PlatformError('BACKUP_INTEGRITY_FAILED', '备份快照 integrity_check 未通过');
  }
  const stat = fs.statSync(snapshotPath);
  const secretKey = keyState.present
    ? { present: true, ...copySecretKey(sourceKeyPath, path.join(bundleDir, 'secret.key')) }
    : keyState;
  const manifest = buildManifest({
    appVersion,
    database: { file: 'subdeck.db', size: stat.size, mode: '600', sha256: dbSha256 },
    secretKey,
    integrity: snapshot.integrity,
    rowCounts: snapshot.rowCounts,
    migrations: appliedMigrations(sourceDb),
  });
  writeBundle(bundleDir, { manifest });
  return manifest;
}

/**
 * @param {string} bundleDir 临时 bundle 目录绝对路径
 * @param {string} backupDir 最终备份目录绝对路径
 * @returns {void}
 */
function publishBundle(bundleDir, backupDir) {
  if (pathEntryExists(backupDir)) {
    throw new PlatformError('BACKUP_TARGET_EXISTS', '备份目录已存在，拒绝覆盖');
  }
  fs.renameSync(bundleDir, backupDir);
  fs.chmodSync(backupDir, 0o700);
}

/**
 * 创建备份。sourceDb 默认 <dataDir>/subdeck.db，key 默认 <dataDir>/secret.key；
 * backupDir 必须是尚不存在的绝对路径（由 CLI 生成时间戳目录）。
 * @param {{ dataDir?: string, backupDir?: string, dbPath?: string, keyPath?: string, appVersion?: string, busyTimeoutMs?: number }} [options] 备份参数（缺省时由平台参数校验拒绝）
 * @returns {{ dir: string, database: ManifestFile, secret_key: ManifestSecretKey, integrity: IntegrityReport, row_counts: Record<string, number>, warnings: BackupWarning[] }} 备份摘要
 */
export function createBackup({
  dataDir,
  backupDir,
  dbPath,
  keyPath,
  appVersion = '',
  busyTimeoutMs,
} = {}) {
  const timeout = validateBusyTimeout(busyTimeoutMs);
  assertAbsolutePath(dataDir, 'dataDir');
  assertAbsolutePath(backupDir, 'backupDir');
  const sourceDbPath = dbPath ?? path.join(dataDir, 'subdeck.db');
  const sourceKeyPath = keyPath ?? path.join(dataDir, 'secret.key');
  assertRegularFile(sourceDbPath, 'BACKUP_SOURCE_INVALID', '源数据库不存在或不可用');
  if (pathEntryExists(backupDir)) {
    throw new PlatformError('BACKUP_TARGET_EXISTS', '备份目录已存在，拒绝覆盖');
  }
  const parentDir = assertPrivateDirPath(path.dirname(backupDir), '备份父目录');
  const bundleDir = fs.mkdtempSync(path.join(parentDir, '.backup-tmp-'));
  fs.chmodSync(bundleDir, 0o700);
  let sourceDb;
  try {
    sourceDb = new Database(sourceDbPath);
    sourceDb.exec(`PRAGMA busy_timeout = ${timeout}`);
    const samples = collectCiphertextSamples(sourceDb);
    const keyState = resolveKeyState({
      sourceDb,
      keyPath: sourceKeyPath,
      hasCiphertext: samples.length > 0,
      bindSamples: samples,
    });
    const manifest = createManifestAndBundle({
      bundleDir,
      sourceDb,
      sourceDbPath,
      sourceKeyPath,
      appVersion,
      timeout,
      keyState,
    });
    publishBundle(bundleDir, backupDir);
    return {
      dir: backupDir,
      database: manifest.database,
      secret_key: manifest.secret_key,
      integrity: manifest.integrity,
      row_counts: manifest.row_counts,
      warnings: manifest.secret_key.warning ? [manifest.secret_key.warning] : [],
    };
  } catch (err) {
    fs.rmSync(bundleDir, { recursive: true, force: true });
    throw err;
  } finally {
    sourceDb?.close();
  }
}

export { listTables, tableCounts, integrityReport, writePrivate, assertRegularFile };
/**
 * @param {string | Uint8Array} buffer 待摘要内容
 * @returns {string} 小写十六进制 SHA-256
 */
export function sha256Buffer(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}
