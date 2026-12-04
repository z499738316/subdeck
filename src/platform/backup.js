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

function quoteSqlString(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

/**
 * 备份父目录只校验、不无条件收紧权限：仅对本次新建的目录 chmod 0700。
 * 已存在目录（可能是 / 或共享挂载）保持操作者既定权限。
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

function pathEntryExists(filePath) {
  try {
    fs.lstatSync(filePath);
    return true;
  } catch {
    return false;
  }
}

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

function listTables(db) {
  return db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all()
    .map((row) => row.name);
}

function tableCounts(db) {
  const counts = {};
  for (const table of listTables(db)) {
    counts[table] = Number(db.prepare(`SELECT COUNT(*) AS count FROM "${table}"`).get().count);
  }
  return counts;
}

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

function inspectSnapshot(snapshotPath) {
  const db = new Database(snapshotPath, { readOnly: true });
  try {
    db.exec('PRAGMA query_only = ON');
    return { integrity: integrityReport(db), rowCounts: tableCounts(db) };
  } finally {
    db.close();
  }
}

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

function writePrivate(filePath, content) {
  fs.writeFileSync(filePath, content, { mode: 0o600 });
  fs.chmodSync(filePath, 0o600);
}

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
export function sha256Buffer(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}
