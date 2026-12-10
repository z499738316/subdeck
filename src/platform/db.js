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
import { PlatformError } from './errors.js';
import {
  assertAbsolutePath,
  assertAllowedDataDirPath,
  openPlatformDatabase,
  validateBusyTimeout,
} from './database-file.js';
import { assertSecretKeyMatchesDatabase } from './crypto.js';
import { applyMigrations } from './migrations/runner.js';

const PLATFORM_DIR = path.dirname(fileURLToPath(import.meta.url));

export const DEFAULT_MIGRATIONS_DIR = path.join(PLATFORM_DIR, 'migrations', 'sql');
export const DB_FILE_NAME = 'subdeck.db';
export const SECRET_KEY_FILE_NAME = 'secret.key';

/** @param {string} dataDir 已解析的 dataDir 绝对路径 */
function makeDataDir(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dataDir, 0o700);
}

/**
 * @param {string} dataDir 调用方传入的 dataDir 绝对路径
 * @param {boolean} [allowDataRoot] 是否允许容器标准 DATA_DIR=/data
 * @returns {string} realpath 解析后的 dataDir
 */
function resolveDataDir(dataDir, allowDataRoot) {
  const { literal, existed } = assertAllowedDataDirPath(dataDir, {
    label: 'dataDir',
    // 运行时允许容器标准 DATA_DIR=/data；CLI 通过 --allow-data-root 显式开启。
    allowDataRoot: allowDataRoot === true,
  });
  if (!existed) makeDataDir(literal);
  return fs.realpathSync(literal);
}

/** @param {string} keyPath secret.key 绝对路径 */
function validateKeyPath(keyPath) {
  assertAbsolutePath(keyPath, 'keyPath');
}

/**
 * 初始化 3.0 数据库：校验参数与 key，应用基线/迁移，返回打开的连接。
 * 调用方负责关闭返回的 db。
 * @param {{ dataDir?: string, migrationsDir?: string, busyTimeoutMs?: number, keyPath?: string, allowDataRoot?: boolean }} [options]
 * @returns {{
 *   db: NodeSqliteDatabase,
 *   dbPath: string,
 *   dataDir: string,
 *   applied: Array<{ version: string, name: string }>,
 *   skipped: Array<{ version: string, name: string }>,
 * }}
 */
export function initDb({
  dataDir,
  migrationsDir,
  busyTimeoutMs,
  keyPath,
  allowDataRoot = true,
} = {}) {
  const timeout = validateBusyTimeout(busyTimeoutMs);
  const resolvedDataDir = resolveDataDir(dataDir, allowDataRoot);
  const resolvedMigrationsDir =
    migrationsDir === undefined ? DEFAULT_MIGRATIONS_DIR : String(migrationsDir);
  const dbPath = path.join(resolvedDataDir, DB_FILE_NAME);
  const resolvedKeyPath = keyPath ?? path.join(resolvedDataDir, SECRET_KEY_FILE_NAME);
  validateKeyPath(resolvedKeyPath);

  let check;
  try {
    check = openPlatformDatabase(dbPath, { busyTimeoutMs: timeout });
    assertSecretKeyMatchesDatabase({ db: check.db, keyPath: resolvedKeyPath });
  } finally {
    check?.db.close();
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
