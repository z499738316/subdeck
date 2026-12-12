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
import type { PlatformDatabase } from '../../types/db.js';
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
import type { CopyResult, DerivedJsonSummary } from './etl.js';
import { verifyAutoincrement, verifyCounts, verifySets, verifyTargetIntegrity } from './verify.js';
import { buildReport, writeReport } from './report.js';

const DEFAULT_MIGRATIONS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'migrations',
  'sql',
);

export const MIGRATOR_VERSION = '3.0-b2';

export type MigratorSource = ReturnType<typeof preflightSource> & {
  sourceDbPath: string;
  size: number;
};

export type MigratorTarget = ReturnType<typeof preflightTarget>;

export type MigrateSummary = {
  status: string;
  source_sha256: string;
  report_path: string | null;
};

export type MigratedSummary = {
  status: string;
  source_sha256: string;
  database_file: string;
  counts: Record<string, number>;
  hashes: Record<string, string | number>;
  report_path: string | null;
};

export type MigrateOptions = {
  sourceDb?: string;
  keyFile?: string;
  dataDir?: string;
  reportPath?: string;
  busyTimeoutMs?: number;
  migrationsDir?: string;
  appVersion?: string;
  allowDataRoot?: boolean;
};

function assertInputPaths({
  sourceDb,
  keyFile,
  dataDir,
  reportPath,
}: {
  sourceDb: string;
  keyFile: string;
  dataDir: string;
  reportPath?: string;
}): void {
  assertAbsolutePath(sourceDb, 'sourceDb');
  assertAbsolutePath(keyFile, 'keyFile');
  assertAbsolutePath(dataDir, 'dataDir');
  if (reportPath !== undefined) assertAbsolutePath(reportPath, 'reportPath');
}

function tempDatabasePath(targetDir: string): string {
  const stamp = `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  return path.join(targetDir, `.subdeck.db.migrate-${stamp}`);
}

function removeFileQuietly(filePath: string): void {
  try {
    fs.rmSync(filePath, { force: true });
  } catch {
    // 清理失败不覆盖原始错误；临时文件位于目标目录且不会被发布。
  }
}

function cleanupTemp(tempPath: string | null): void {
  if (!tempPath) return;
  removeFileQuietly(tempPath);
  removeFileQuietly(`${tempPath}-wal`);
  removeFileQuietly(`${tempPath}-shm`);
  removeFileQuietly(`${tempPath}-journal`);
}

function removeEmptyDir(dirPath: string): void {
  try {
    if (fs.readdirSync(dirPath).length === 0) fs.rmdirSync(dirPath);
  } catch {
    // 目录可能已被并发使用；保留现场。
  }
}

function copyTransaction({
  sourceDb,
  targetDb,
  sourceSha256,
  appVersion,
}: {
  sourceDb: PlatformDatabase;
  targetDb: PlatformDatabase;
  sourceSha256: string;
  appVersion: string;
}): CopyResult {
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

function runEtl({
  sourceDb,
  tempPath,
  sourceSha256,
  busyTimeoutMs,
  appVersion,
}: {
  sourceDb: PlatformDatabase;
  tempPath: string;
  sourceSha256: string;
  busyTimeoutMs: number;
  appVersion: string;
}): {
  copy: CopyResult;
  hashes: Record<string, string | number>;
  autoincrementTables: string[];
  derivedJson: DerivedJsonSummary;
} {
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

function publish(tempPath: string, targetDir: string): string {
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

function cleanupTempSidecars(tempPath: string): void {
  for (const suffix of ['-wal', '-shm', '-journal']) removeFileQuietly(`${tempPath}${suffix}`);
}

function writeReportIfNeeded(
  reportPath: string | undefined,
  report: ReturnType<typeof buildReport>,
): string | null {
  if (reportPath === undefined) return null;
  writeReport(reportPath, report);
  return reportPath;
}

function sourceMeta(sourceDb: string): number {
  const stat = fs.statSync(sourceDb);
  return stat.size;
}

function finishAlreadyMigrated({
  source,
  target,
  reportPath,
}: {
  source: MigratorSource;
  target: MigratorTarget;
  reportPath: string | undefined;
}): MigrateSummary {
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

// 迁移参数形状；短别名让解构签名保持单行，避免类型标注把函数行数推过 60 行上限。
type P = {
  source: MigratorSource;
  target: MigratorTarget;
  timeout: number;
  migrationsDir: string | undefined;
  appVersion: string;
  reportPath: string | undefined;
};

function migrateToNewTarget({ source, target, timeout, migrationsDir, appVersion, reportPath }: P) {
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
    let published: string;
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
}: MigrateOptions = {}): MigrateSummary | MigratedSummary {
  if (typeof sourceDb !== 'string') {
    throw new PlatformError('INVALID_ARGUMENTS', 'sourceDb 必须是绝对路径');
  }
  if (typeof keyFile !== 'string') {
    throw new PlatformError('INVALID_ARGUMENTS', 'keyFile 必须是绝对路径');
  }
  if (typeof dataDir !== 'string') {
    throw new PlatformError('INVALID_ARGUMENTS', 'dataDir 必须是绝对路径');
  }
  assertInputPaths({ sourceDb, keyFile, dataDir, reportPath });
  const timeout = validateBusyTimeout(busyTimeoutMs);
  // preflightSource 只返回连接/key/指纹；迁移摘要需要的路径与字节数在边界补上。
  const source = preflightSource({ sourceDb, keyFile }) as MigratorSource;
  source.sourceDbPath = sourceDb;
  source.size = sourceMeta(sourceDb);
  let createdDir: string | null = null;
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
