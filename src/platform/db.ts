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
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { MigrationEntry, PlatformDatabase } from '../types/db.js';
import { PlatformError } from './errors.js';
import { acquireDataDirLock, type DataDirLock, type DataDirLockRole } from './data-dir-lock.js';
import {
  assertAbsolutePath,
  assertAllowedDataDirPath,
  openDatabaseCopyForReadCheck,
  openPlatformDatabase,
  validateBusyTimeout,
} from './database-file.js';
import { assertSecretKeyMatchesDatabase } from './crypto.js';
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
  /** 服务入口传 true：从打开前到关闭持数据目录生命周期锁（恢复/迁移 CLI 互斥）。 */
  holdLifecycleLock?: boolean;
  /** 生命周期锁角色（默认 service；db-migrate CLI 传 migrate 以匹配错误文案）。 */
  lifecycleLockRole?: DataDirLockRole;
};

export type InitDbResult = {
  db: PlatformDatabase;
  dbPath: string;
  dataDir: string;
  applied: MigrationEntry[];
  skipped: MigrationEntry[];
  lifecycleLock?: DataDirLock | null;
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
  holdLifecycleLock = false,
  lifecycleLockRole = 'service',
}: InitDbOptions = {}): InitDbResult {
  const timeout = validateBusyTimeout(busyTimeoutMs);
  if (typeof dataDir !== 'string') {
    throw new PlatformError('INVALID_ARGUMENTS', 'dataDir 必须是绝对路径');
  }
  const resolvedDataDir = resolveDataDir(dataDir, allowDataRoot);
  const lifecycleLock = holdLifecycleLock
    ? acquireDataDirLock(resolvedDataDir, { role: lifecycleLockRole })
    : null;
  try {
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
      lifecycleLock,
    };
  } catch (err) {
    lifecycleLock?.release();
    throw err;
  }
}
