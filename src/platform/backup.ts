/* 平台备份：VACUUM INTO 一致快照、integrity/表计数、DB/key SHA256 与 manifest/SHA256SUMS；临时目录完成后原子发布。 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Database } from 'node:sqlite';
import type { PlatformDatabase, SqlValue } from '../types/db.js';
import { PlatformError } from './errors.js';
import {
  copyPluginDirsForBackup,
  pluginBackupLimitsFromEnv,
  PluginBackupLimitError,
} from '../modules/backup/plugin-entries.js';
import type { PluginBackupLimits } from '../modules/backup/plugin-entries.js';
import { buildBackupManifest, writeBackupBundle } from './backup-manifest.js';
import type { PluginBackupCopy } from '../modules/backup/plugin-entries.js';
import {
  assertAbsolutePath,
  configureWriteConnection,
  openImmutableSnapshot,
  openPlatformDatabase,
  validateBusyTimeout,
} from './database-file.js';
import {
  assertKeyBufferMatchesDatabase,
  collectCiphertextSamples,
  inspectSecretKeyFile,
  sha256File,
} from './crypto.js';

export const BACKUP_MANIFEST_SCHEMA = 'subdeck.backup';
export const BACKUP_MANIFEST_VERSION = 1;
export const BACKUP_FOREIGN_KEY_CONFLICT_MESSAGE =
  '备份快照 foreign_key_check 发现外键冲突，拒绝创建备份';

export type BackupWarning = { code: string; message: string };

export type IntegrityReport = { integrity: string; foreign_keys: string };

export type ManifestFile = { file: string; size: number; mode: string; sha256: string };

export type MigrationRow = { version: SqlValue; name: SqlValue; checksum: SqlValue };

export type ManifestSecretKey = {
  present: boolean;
  file?: string;
  size?: number;
  mode?: string;
  sha256?: string;
  warning?: BackupWarning;
};

export type BackupManifest = {
  schema: string;
  version: number;
  created_at: string;
  app: { version: string };
  database: ManifestFile;
  secret_key: ManifestSecretKey;
  integrity: IntegrityReport;
  table_count: number;
  row_counts: Record<string, number>;
  schema_migrations: MigrationRow[];
  plugins?: { present: boolean; files: number; bytes: number };
};

export type BackupOptions = {
  dataDir?: string;
  backupDir?: string;
  dbPath?: string;
  keyPath?: string;
  appVersion?: string;
  busyTimeoutMs?: number;
  pluginBackupLimits?: Partial<PluginBackupLimits>;
};

/** 平台层读取部署环境并合并调用方覆盖，插件备份/恢复上限统一事实来源。 */
export function resolvePluginBackupLimits(
  overrides: Partial<PluginBackupLimits> = {},
  env: NodeJS.ProcessEnv = process.env,
): PluginBackupLimits {
  return pluginBackupLimitsFromEnv(env, overrides);
}

export type BackupSummary = {
  dir: string;
  database: ManifestFile;
  secret_key: ManifestSecretKey;
  integrity: IntegrityReport;
  row_counts: Record<string, number>;
  warnings: BackupWarning[];
};

type KeyState = { present: boolean; key?: Buffer; warning?: BackupWarning };
function assertPrivateDirPath(dirPath: string, label: string): string {
  assertAbsolutePath(dirPath, label);
  const existed = pathEntryExists(dirPath);
  try {
    if (!existed) fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  } catch {
    throw new PlatformError('BACKUP_PATH_INVALID', `${label} 不可创建或不可访问`);
  }
  let stat: fs.Stats;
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

/** 路径条目是否存在（lstat，不跟随符号链接）。 */
function pathEntryExists(filePath: string): boolean {
  try {
    fs.lstatSync(filePath);
    return true;
  } catch {
    return false;
  }
}
function assertRegularFile(filePath: string, code: string, message: string): fs.Stats {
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
function listTables(db: PlatformDatabase): string[] {
  // sqlite_master.name 是 TEXT 列；SQLOutputValue[] 在此收窄为 string[]。
  return db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all()
    .map((row) => row.name) as string[];
}
function tableCounts(db: PlatformDatabase): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const table of listTables(db)) {
    const row = db.prepare(`SELECT COUNT(*) AS count FROM "${table}"`).get() as {
      count: number;
    };
    counts[table] = Number(row.count);
  }
  return counts;
}
function integrityReport(db: PlatformDatabase): IntegrityReport {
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
function appliedMigrations(db: PlatformDatabase): MigrationRow[] {
  try {
    return db
      .prepare('SELECT version, name, checksum FROM schema_migrations ORDER BY version')
      .all()
      .map((row) => ({ version: row.version, name: row.name, checksum: row.checksum }));
  } catch {
    return [];
  }
}
function inspectSnapshot(snapshotPath: string): {
  integrity: IntegrityReport;
  rowCounts: Record<string, number>;
} {
  const db = openImmutableSnapshot(snapshotPath);
  try {
    db.exec('PRAGMA query_only = ON');
    return { integrity: integrityReport(db), rowCounts: tableCounts(db) };
  } finally {
    db.close();
  }
}
function vacuumInto(sourceDb: PlatformDatabase, snapshotPath: string): string {
  try {
    sourceDb.prepare('VACUUM INTO ?').run(snapshotPath);
  } catch (err) {
    throw new PlatformError('BACKUP_SNAPSHOT_FAILED', 'VACUUM INTO 生成快照失败', { cause: err });
  }
  fs.chmodSync(snapshotPath, 0o600);
  return sha256File(snapshotPath);
}
function copySecretKey(sourceKeyPath: string, targetKeyPath: string): ManifestFile {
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
function writePrivate(filePath: string, content: string | Buffer): void {
  fs.writeFileSync(filePath, content, { mode: 0o600 });
  fs.chmodSync(filePath, 0o600);
}
function resolveKeyState({
  sourceDb,
  keyPath,
  hasCiphertext,
  bindSamples,
}: {
  sourceDb: PlatformDatabase;
  keyPath: string;
  hasCiphertext: boolean;
  bindSamples: Parameters<typeof assertKeyBufferMatchesDatabase>[2];
}): KeyState {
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
function copyPluginBundleDirs(
  dataDir: string,
  bundleDir: string,
  limits: Partial<PluginBackupLimits> | undefined,
  warnings: BackupWarning[],
): PluginBackupCopy {
  try {
    return copyPluginDirsForBackup(
      dataDir,
      bundleDir,
      resolvePluginBackupLimits(limits),
      (message) => warnings.push({ code: 'PLUGIN_SOURCE_SKIPPED', message }),
    );
  } catch (err) {
    if (err instanceof PluginBackupLimitError) {
      throw new PlatformError(
        'BACKUP_SOURCE_LIMIT_EXCEEDED',
        err.message || '插件目录超过备份上限',
      );
    }
    throw new PlatformError('BACKUP_SOURCE_INVALID', '插件目录包含符号链接或不可备份条目');
  }
}

function createManifestAndBundle({
  bundleDir,
  sourceDb,
  sourceKeyPath,
  appVersion,
  keyState,
  dataDir,
  pluginBackupLimits,
  pluginWarnings,
}: {
  bundleDir: string;
  sourceDb: PlatformDatabase;
  sourceKeyPath: string;
  appVersion: string;
  keyState: KeyState;
  dataDir: string;
  pluginBackupLimits?: Partial<PluginBackupLimits>;
  pluginWarnings: BackupWarning[];
}): BackupManifest {
  const snapshotPath = path.join(bundleDir, 'subdeck.db');
  const dbSha256 = vacuumInto(sourceDb, snapshotPath);
  const snapshot = inspectSnapshot(snapshotPath);
  if (snapshot.integrity.integrity !== 'ok') {
    throw new PlatformError('BACKUP_INTEGRITY_FAILED', '备份快照 integrity_check 未通过');
  }
  if (snapshot.integrity.foreign_keys !== 'ok') {
    throw new PlatformError('BACKUP_FOREIGN_KEY_CONFLICT', BACKUP_FOREIGN_KEY_CONFLICT_MESSAGE);
  }
  const stat = fs.statSync(snapshotPath);
  // 无 key 分支的 KeyState 与 manifest.secret_key 同形（present + 可选 warning）；
  // 边界断言避免复制对象改变字段存在性，JSON 输出与 4.17 一致。
  const secretKey: ManifestSecretKey = keyState.present
    ? { present: true, ...copySecretKey(sourceKeyPath, path.join(bundleDir, 'secret.key')) }
    : (keyState as ManifestSecretKey);
  const pluginCopy = copyPluginBundleDirs(dataDir, bundleDir, pluginBackupLimits, pluginWarnings);
  const manifest = buildBackupManifest({
    appVersion,
    database: { file: 'subdeck.db', size: stat.size, mode: '600', sha256: dbSha256 },
    secretKey,
    integrity: snapshot.integrity,
    rowCounts: snapshot.rowCounts,
    migrations: appliedMigrations(sourceDb),
    plugins: pluginCopy,
    schema: BACKUP_MANIFEST_SCHEMA,
    version: BACKUP_MANIFEST_VERSION,
  });
  writeBackupBundle(bundleDir, manifest, pluginCopy.entries, writePrivate);
  return manifest;
}

function publishBundle(bundleDir: string, backupDir: string): void {
  if (pathEntryExists(backupDir)) {
    throw new PlatformError('BACKUP_TARGET_EXISTS', '备份目录已存在，拒绝覆盖');
  }
  fs.renameSync(bundleDir, backupDir);
  fs.chmodSync(backupDir, 0o700);
}

/** assertAbsolutePath 之后的类型收窄；非字符串已在断言中拒绝，这里不可达。 */
function requirePath(value: string | undefined, label: string): string {
  if (typeof value !== 'string') {
    throw new PlatformError('INVALID_ARGUMENTS', `${label} 必须是绝对路径`);
  }
  return value;
}

function buildBackupSummary(
  backupDir: string,
  manifest: BackupManifest,
  pluginWarnings: BackupWarning[],
): BackupSummary {
  return {
    dir: backupDir,
    database: manifest.database,
    secret_key: manifest.secret_key,
    integrity: manifest.integrity,
    row_counts: manifest.row_counts,
    warnings: [
      ...(manifest.secret_key.warning ? [manifest.secret_key.warning] : []),
      ...pluginWarnings,
    ],
  };
}

export function createBackup({
  dataDir,
  backupDir,
  dbPath,
  keyPath,
  appVersion = '',
  busyTimeoutMs,
  pluginBackupLimits,
}: BackupOptions = {}): BackupSummary {
  const timeout = validateBusyTimeout(busyTimeoutMs);
  assertAbsolutePath(dataDir, 'dataDir');
  assertAbsolutePath(backupDir, 'backupDir');
  dataDir = requirePath(dataDir, 'dataDir');
  backupDir = requirePath(backupDir, 'backupDir');
  const sourceDbPath = dbPath ?? path.join(dataDir, 'subdeck.db');
  const sourceKeyPath = keyPath ?? path.join(dataDir, 'secret.key');
  assertRegularFile(sourceDbPath, 'BACKUP_SOURCE_INVALID', '源数据库不存在或不可用');
  if (pathEntryExists(backupDir)) {
    throw new PlatformError('BACKUP_TARGET_EXISTS', '备份目录已存在，拒绝覆盖');
  }
  const parentDir = assertPrivateDirPath(path.dirname(backupDir), '备份父目录');
  const bundleDir = fs.mkdtempSync(path.join(parentDir, '.backup-tmp-'));
  fs.chmodSync(bundleDir, 0o700);
  let sourceDb: PlatformDatabase | undefined;
  try {
    sourceDb = new Database(sourceDbPath);
    configureWriteConnection(sourceDb, sourceDbPath, timeout);
    const samples = collectCiphertextSamples(sourceDb);
    const keyState = resolveKeyState({
      sourceDb,
      keyPath: sourceKeyPath,
      hasCiphertext: samples.length > 0,
      bindSamples: samples,
    });
    const pluginWarnings: BackupWarning[] = [];
    const manifest = createManifestAndBundle({
      bundleDir,
      sourceDb,
      sourceKeyPath,
      appVersion,
      keyState,
      dataDir,
      pluginBackupLimits,
      pluginWarnings,
    });
    publishBundle(bundleDir, backupDir);
    return buildBackupSummary(backupDir, manifest, pluginWarnings);
  } catch (err) {
    fs.rmSync(bundleDir, { recursive: true, force: true });
    throw err;
  } finally {
    sourceDb?.close();
  }
}

/* ------------------------------------------------------------------ */
/* B8 人工恢复：回滚副本 DB+sidecar 校验与临时快照（供 platform/db 使用） */
/* ------------------------------------------------------------------ */

export const ROLLBACK_FILE_PATTERN =
  /^\.rollback-(.+)-(subdeck\.db(?:-wal|-shm|-journal)?|secret\.key)$/;
export const ROLLBACK_SIDECAR_SUFFIXES = ['-wal', '-shm', '-journal'] as const;

export interface RollbackGroup {
  db: string;
  key: string | null;
  sidecars: Partial<Record<(typeof ROLLBACK_SIDECAR_SUFFIXES)[number], string>>;
}

export interface RecoveryValidation {
  keyPresent: boolean;
  rowCounts: Record<string, number>;
}

function rollbackRegularFile(filePath: string): boolean {
  try {
    const stat = fs.lstatSync(filePath);
    return !stat.isSymbolicLink() && stat.isFile();
  } catch {
    return false;
  }
}

export function collectRollbackGroups(root: string): Map<string, RollbackGroup> {
  const groups = new Map<string, RollbackGroup>();
  for (const name of fs.readdirSync(root)) {
    const match = ROLLBACK_FILE_PATTERN.exec(name);
    if (!match) continue;
    const full = path.join(root, name);
    if (!rollbackRegularFile(full)) {
      throw new PlatformError('RESTORE_BACKUP_INVALID', '回滚副本包含符号链接或非普通文件');
    }
    const group = groups.get(match[1]) || { db: '', key: null, sidecars: {} };
    if (match[2] === 'subdeck.db') group.db = full;
    else if (match[2] === 'secret.key') group.key = full;
    else if (match[2].startsWith('subdeck.db-')) {
      const suffix = match[2].slice(
        'subdeck.db'.length,
      ) as (typeof ROLLBACK_SIDECAR_SUFFIXES)[number];
      if ((ROLLBACK_SIDECAR_SUFFIXES as readonly string[]).includes(suffix)) {
        group.sidecars[suffix] = full;
      }
    }
    groups.set(match[1], group);
  }
  return groups;
}

export function selectRollbackGroup(
  groups: Map<string, RollbackGroup>,
  stamp: string,
): [string, RollbackGroup] {
  const requested = String(stamp || '');
  const stamps = [...groups.entries()].filter(([key, value]) =>
    Boolean(value.db && (!requested || key === requested)),
  );
  if (!stamps.length) {
    throw new PlatformError('RESTORE_BACKUP_MISSING', '未找到可用的回滚副本');
  }
  if (stamps.length > 1) {
    throw new PlatformError(
      'RESTORE_ROLLBACK_AMBIGUOUS',
      '存在多个回滚副本，请使用 --rollback-stamp 指定',
    );
  }
  return stamps[0];
}

export function sameRowCounts(
  left: Record<string, number>,
  right: Record<string, number>,
): boolean {
  const leftKeys = Object.keys(left).sort();
  const rightKeys = Object.keys(right).sort();
  if (leftKeys.length !== rightKeys.length) return false;
  if (leftKeys.some((key, index) => key !== rightKeys[index])) return false;
  return leftKeys.every((key) => left[key] === right[key]);
}

function inspectDatabaseBundle(db: PlatformDatabase, keyPath: string | null): RecoveryValidation {
  const integrity = integrityReport(db);
  if (integrity.integrity !== 'ok') {
    throw new PlatformError('RESTORE_INTEGRITY_FAILED', '回滚副本 integrity_check 未通过');
  }
  if (integrity.foreign_keys !== 'ok') {
    throw new PlatformError('RESTORE_FOREIGN_KEY_CONFLICT', '回滚副本存在外键约束冲突，拒绝恢复');
  }
  if (keyPath) {
    const state = inspectSecretKeyFile(keyPath);
    if (!state.present || !state.valid) {
      throw new PlatformError('SECRET_KEY_INVALID', '回滚副本 secret.key 长度异常，拒绝恢复');
    }
    assertKeyBufferMatchesDatabase(db, state.key);
  } else if (collectCiphertextSamples(db).length) {
    throw new PlatformError(
      'SECRET_KEY_MISSING',
      '回滚副本不含 secret.key 但数据库存在密文，拒绝恢复',
    );
  }
  return { keyPresent: Boolean(keyPath), rowCounts: tableCounts(db) };
}

/** 把 DB 与 -wal/-shm/-journal 一起复制到 0700 临时目录后再打开校验（含 WAL 已提交行）。 */
export function validateRollbackBundle(
  selected: RollbackGroup,
  busyTimeoutMs: number,
): RecoveryValidation {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-rollback-check-'));
  let db: PlatformDatabase | null = null;
  try {
    fs.chmodSync(tempDir, 0o700);
    const tempDb = path.join(tempDir, 'subdeck.db');
    fs.copyFileSync(selected.db, tempDb, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(tempDb, 0o600);
    for (const suffix of ROLLBACK_SIDECAR_SUFFIXES) {
      const source = selected.sidecars[suffix];
      if (!source) continue;
      const target = `${tempDb}${suffix}`;
      fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL);
      fs.chmodSync(target, 0o600);
    }
    db = openPlatformDatabase(tempDb, { busyTimeoutMs, applyMode: false }).db;
    db.exec('PRAGMA query_only = ON');
    return inspectDatabaseBundle(db, selected.key);
  } catch (err) {
    if (err instanceof PlatformError) throw err;
    throw new PlatformError('RESTORE_INTEGRITY_FAILED', '回滚副本无法读取或已损坏');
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

function copyRegularSnapshotFile(source: string, target: string): boolean {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(source);
  } catch {
    return false;
  }
  if (stat.isSymbolicLink() || !stat.isFile()) return false;
  fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL);
  fs.chmodSync(target, 0o600);
  return true;
}

export function copyTargetValidationSnapshot(targetDir: string, tempDir: string): string {
  const sourceDb = path.join(targetDir, 'subdeck.db');
  let sourceStat: fs.Stats;
  try {
    sourceStat = fs.lstatSync(sourceDb);
  } catch {
    throw new PlatformError('RESTORE_INTEGRITY_FAILED', '恢复后数据库缺失');
  }
  if (sourceStat.isSymbolicLink() || !sourceStat.isFile()) {
    throw new PlatformError('RESTORE_TARGET_INVALID', '恢复后数据库不是普通文件');
  }
  const tempDb = path.join(tempDir, 'subdeck.db');
  fs.copyFileSync(sourceDb, tempDb, fs.constants.COPYFILE_EXCL);
  fs.chmodSync(tempDb, 0o600);
  for (const suffix of ROLLBACK_SIDECAR_SUFFIXES) {
    copyRegularSnapshotFile(`${sourceDb}${suffix}`, `${tempDb}${suffix}`);
  }
  return tempDb;
}

export { listTables, tableCounts, integrityReport, writePrivate, assertRegularFile };

export function sha256Buffer(buffer: string | Uint8Array): string {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}
