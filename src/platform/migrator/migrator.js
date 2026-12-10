/*
 * 2.10.2 → 3.0 一次性迁移器（B2-AC-03 / R11）。
 *
 * 流程：源/key/目标预检 → 临时库应用 baseline → 单事务复制资产/配置 →
 * 目标校验（integrity/FK/计数/集合/自增）→ 确认源未变化 → 原子发布 subdeck.db。
 * 失败不发布目标：临时库删除、既有目标不变、源库不变（immutable 只读打开）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PlatformError } from '../errors.js';
import { assertAbsolutePath, openPlatformDatabase, validateBusyTimeout } from '../database-file.js';
import { applyMigrations } from '../migrations/runner.js';
import {
  assertSourceUnchanged,
  openImmutableReadOnly,
  preflightSource,
  preflightTarget,
} from './preflight.js';
import { copyAssets, scanDerivedJson, writeAppMeta } from './etl.js';
import { verifyAutoincrement, verifyCounts, verifySets, verifyTargetIntegrity } from './verify.js';
import { buildReport, writeReport } from './report.js';

const DEFAULT_MIGRATIONS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'migrations',
  'sql',
);

export const MIGRATOR_VERSION = '3.0-b2';

/** @typedef {ReturnType<typeof preflightSource> & { sourceDbPath: string, size: number }} MigratorSource */
/** @typedef {ReturnType<typeof preflightTarget>} MigratorTarget */
/** @typedef {ReturnType<typeof copyAssets>} CopyResult */
/** @typedef {{ invalid: number, byTable: Record<string, number> }} DerivedJsonSummary */
/** @typedef {{ status: string, source_sha256: string, report_path: string | null }} MigrateSummary */
/** @typedef {{ status: string, source_sha256: string, database_file: string, counts: Record<string, number>, hashes: Record<string, string | number>, report_path: string | null }} MigratedSummary */

/**
 * @param {{ sourceDb: string, keyFile: string, dataDir: string, reportPath?: string }} params 输入路径
 * @returns {void}
 */
function assertInputPaths({ sourceDb, keyFile, dataDir, reportPath }) {
  assertAbsolutePath(sourceDb, 'sourceDb');
  assertAbsolutePath(keyFile, 'keyFile');
  assertAbsolutePath(dataDir, 'dataDir');
  if (reportPath !== undefined) assertAbsolutePath(reportPath, 'reportPath');
}

/**
 * @param {string} targetDir 目标数据目录绝对路径
 * @returns {string} 临时数据库绝对路径
 */
function tempDatabasePath(targetDir) {
  const stamp = `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  return path.join(targetDir, `.subdeck.db.migrate-${stamp}`);
}

/**
 * @param {string} filePath 待删除文件绝对路径
 * @returns {void}
 */
function removeFileQuietly(filePath) {
  try {
    fs.rmSync(filePath, { force: true });
  } catch {
    // 清理失败不覆盖原始错误；临时文件位于目标目录且不会被发布。
  }
}

/**
 * @param {string | null} tempPath 临时数据库绝对路径
 * @returns {void}
 */
function cleanupTemp(tempPath) {
  if (!tempPath) return;
  removeFileQuietly(tempPath);
  removeFileQuietly(`${tempPath}-wal`);
  removeFileQuietly(`${tempPath}-shm`);
  removeFileQuietly(`${tempPath}-journal`);
}

/**
 * @param {string} dirPath 目录绝对路径
 * @returns {void}
 */
function removeEmptyDir(dirPath) {
  try {
    if (fs.readdirSync(dirPath).length === 0) fs.rmdirSync(dirPath);
  } catch {
    // 目录可能已被并发使用；保留现场。
  }
}

/**
 * @param {{ sourceDb: NodeSqliteDatabase, targetDb: NodeSqliteDatabase, sourceSha256: string, appVersion: string }} params 事务复制参数
 * @returns {CopyResult} 复制摘要
 */
function copyTransaction({ sourceDb, targetDb, sourceSha256, appVersion }) {
  targetDb.exec('BEGIN IMMEDIATE');
  try {
    targetDb.exec('PRAGMA defer_foreign_keys = ON');
    const copy = copyAssets({ sourceDb, targetDb });
    writeAppMeta(targetDb, {
      schema_origin: 'migrated-2.10.2',
      source_sha256: sourceSha256,
      migrated_at: new Date().toISOString(),
      baseline_version: '001',
      source_table_count: '41',
      migrator_version: MIGRATOR_VERSION,
      app_version: String(appVersion || ''),
    });
    targetDb.exec('COMMIT');
    return copy;
  } catch (err) {
    try {
      targetDb.exec('ROLLBACK');
    } catch {
      // 事务可能已随错误回滚。
    }
    throw err;
  }
}

/**
 * @param {{ sourceDb: NodeSqliteDatabase, tempPath: string, sourceSha256: string, busyTimeoutMs: number, appVersion: string }} params ETL 参数
 * @returns {{ copy: CopyResult, hashes: Record<string, string | number>, autoincrementTables: string[], derivedJson: DerivedJsonSummary }} ETL 与校验结果
 */
function runEtl({ sourceDb, tempPath, sourceSha256, busyTimeoutMs, appVersion }) {
  const derived = scanDerivedJson(sourceDb);
  const { db } = openPlatformDatabase(tempPath, { busyTimeoutMs });
  try {
    const copy = copyTransaction({ sourceDb, targetDb: db, sourceSha256, appVersion });
    verifyTargetIntegrity(db);
    verifyCounts({
      sourceDb,
      targetDb: db,
      copyCounts: copy.counts,
      settingsCopied: copy.settings.copied,
    });
    const hashes = verifySets({ sourceDb, targetDb: db });
    const autoincrementTables = verifyAutoincrement(db);
    const derivedJson = {
      invalid: derived.invalid + copy.derivedJson.invalid,
      byTable: { ...derived.byTable, ...copy.derivedJson.byTable },
    };
    return { copy, hashes, autoincrementTables, derivedJson };
  } finally {
    db.close();
  }
}

/**
 * @param {string} tempPath 临时数据库绝对路径
 * @param {string} targetDir 目标数据目录绝对路径
 * @returns {string} 已发布数据库绝对路径
 */
function publish(tempPath, targetDir) {
  cleanupTempSidecars(tempPath);
  fs.chmodSync(tempPath, 0o600);
  const published = path.join(targetDir, 'subdeck.db');
  if (fs.existsSync(published)) {
    throw new PlatformError('MIGRATOR_TARGET_NOT_EMPTY', '目标数据库已存在，拒绝覆盖');
  }
  fs.renameSync(tempPath, published);
  fs.chmodSync(published, 0o600);
  return published;
}

/**
 * @param {string} tempPath 临时数据库绝对路径
 * @returns {void}
 */
function cleanupTempSidecars(tempPath) {
  for (const suffix of ['-wal', '-shm', '-journal']) removeFileQuietly(`${tempPath}${suffix}`);
}

/**
 * @param {string | undefined} reportPath 报告绝对路径
 * @param {ReturnType<typeof buildReport>} report 报告内容
 * @returns {string | null} 已写入的报告路径
 */
function writeReportIfNeeded(reportPath, report) {
  if (reportPath === undefined) return null;
  writeReport(reportPath, report);
  return reportPath;
}

/**
 * @param {string} sourceDb 源数据库绝对路径
 * @returns {number} 源库主文件字节数
 */
function sourceMeta(sourceDb) {
  const stat = fs.statSync(sourceDb);
  return stat.size;
}

/**
 * @param {{ source: MigratorSource, target: MigratorTarget, reportPath: string | undefined }} params 已迁移目标
 * @returns {MigrateSummary} 幂等迁移摘要
 */
function finishAlreadyMigrated({ source, target, reportPath }) {
  const checkDb = openImmutableReadOnly(path.join(target.targetDir, 'subdeck.db'));
  try {
    verifyTargetIntegrity(checkDb);
  } finally {
    checkDb.close();
  }
  assertSourceUnchanged({ sourceDb: source.sourceDbPath, sourceSha256: source.sourceSha256 });
  const report = buildReport({
    status: 'already_migrated',
    sourceSha256: source.sourceSha256,
    sourceSize: source.size,
    checks: { already_migrated: true, target_integrity: 'ok', source_sha_unchanged: true },
  });
  return {
    status: 'already_migrated',
    source_sha256: source.sourceSha256,
    report_path: writeReportIfNeeded(reportPath, report),
  };
}

/**
 * @param {{ source: MigratorSource, target: MigratorTarget, timeout: number, migrationsDir: string | undefined, appVersion: string, reportPath: string | undefined }} params 迁移参数
 * @returns {MigratedSummary} 迁移摘要
 */
function migrateToNewTarget({ source, target, timeout, migrationsDir, appVersion, reportPath }) {
  const tempPath = tempDatabasePath(target.targetDir);
  try {
    applyMigrations({
      databasePath: tempPath,
      migrationsDir: migrationsDir ?? DEFAULT_MIGRATIONS_DIR,
      busyTimeoutMs: timeout,
    });
    const result = runEtl({
      sourceDb: source.db,
      tempPath,
      sourceSha256: source.sourceSha256,
      busyTimeoutMs: timeout,
      appVersion,
    });
    assertSourceUnchanged({ sourceDb: source.sourceDbPath, sourceSha256: source.sourceSha256 });
    const report = buildReport({
      status: 'migrated',
      sourceSha256: source.sourceSha256,
      sourceSize: source.size,
      counts: result.copy.counts,
      resetCounts: result.copy.resetCounts,
      derivedJson: result.derivedJson,
      settings: result.copy.settings,
      hashes: result.hashes,
      checks: {
        source_sha_unchanged: true,
        target_integrity: 'ok',
        foreign_keys: 'ok',
        autoincrement_tables: result.autoincrementTables.length,
        published: true,
      },
    });
    const writtenReport = writeReportIfNeeded(reportPath, report);
    let published;
    try {
      published = publish(tempPath, target.targetDir);
    } catch (err) {
      if (writtenReport) fs.rmSync(writtenReport, { force: true });
      throw err;
    }
    return {
      status: 'migrated',
      source_sha256: source.sourceSha256,
      database_file: path.basename(published),
      counts: result.copy.counts,
      hashes: result.hashes,
      report_path: writtenReport,
    };
  } catch (err) {
    cleanupTemp(tempPath);
    throw err;
  }
}

/**
 * 执行迁移。所有路径必须为绝对路径；失败时目标不发布、源库不变。
 * 返回 { status: 'migrated'|'already_migrated', ...摘要 }。
 * @param {{ sourceDb?: string, keyFile?: string, dataDir?: string, reportPath?: string, busyTimeoutMs?: number, migrationsDir?: string, appVersion?: string, allowDataRoot?: boolean }} [options] 迁移参数（缺省时由平台参数校验拒绝）
 * @returns {MigrateSummary | MigratedSummary} 迁移摘要
 */
export function migrate2102To30({
  sourceDb,
  keyFile,
  dataDir,
  reportPath,
  busyTimeoutMs,
  migrationsDir,
  appVersion = '',
  allowDataRoot = false,
} = {}) {
  assertInputPaths({ sourceDb, keyFile, dataDir, reportPath });
  const timeout = validateBusyTimeout(busyTimeoutMs);
  const source = /** @type {MigratorSource} */ (preflightSource({ sourceDb, keyFile }));
  source.sourceDbPath = sourceDb;
  source.size = sourceMeta(sourceDb);
  /** @type {string | null} */
  let createdDir = null;
  try {
    const target = preflightTarget({
      dataDir,
      sourceSha256: source.sourceSha256,
      allowDataRoot,
    });
    if (target.alreadyMigrated) {
      return finishAlreadyMigrated({ source, target, reportPath });
    }
    createdDir = target.created ? target.targetDir : null;
    return migrateToNewTarget({
      source,
      target,
      timeout,
      migrationsDir,
      appVersion,
      reportPath,
    });
  } catch (err) {
    if (createdDir) removeEmptyDir(createdDir);
    throw err;
  } finally {
    source.db.close();
  }
}
