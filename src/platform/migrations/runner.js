/*
 * 3.0 迁移 runner（B2-AC-02 / R10）。
 *
 * 语义：
 * - schema_migrations(version PK, name, checksum, applied_at) 由 runner 创建；
 *   checksum 为迁移文件原始字节 SHA-256。
 * - 迁移目录只允许 NNN_name.sql（版本至少 3 位、名称小写 snake_case）；
 *   拒绝符号链接、非普通文件、未知普通文件；.js 迁移明确拒绝且不执行。
 * - 每个迁移在 BEGIN IMMEDIATE 中执行 SQL 并写记录，同事务提交；失败 ROLLBACK，
 *   不残留半个表/列/数据/记录。
 * - 应用新步骤前校验已应用版本的文件存在与 checksum；获取写锁后重新读取已应用
 *   集合再决定跳过/应用，保证并发 runner 只有一个真正应用。
 * - 重复执行幂等：退出 0，记录数与 applied_at 不变。
 * - 错误只含 version/name；不含绝对路径、SQL 原文、密钥或数据值。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PlatformError } from '../errors.js';
import { openPlatformDatabase, validateBusyTimeout } from '../database-file.js';
import { assertSafeMigrationSql } from './sql-guard.js';

export const MIGRATIONS_TABLE = 'schema_migrations';
export const MIGRATION_FILE_PATTERN = /^(\d{3,})_([a-z0-9_]+)\.(sql|js)$/;

const MIGRATIONS_TABLE_SQL = `CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  checksum TEXT NOT NULL,
  applied_at TEXT NOT NULL
)`;

/** @typedef {{ version: string, name: string }} MigrationEntry */
/** @typedef {{ version: string, name: string, file: string, checksum: string, sql: string }} Migration */

/**
 * @param {string | undefined} version 迁移版本号
 * @param {string} name 迁移名称
 * @returns {string}
 */
function migrationLabel(version, name) {
  return version === undefined ? '迁移' : `${version}_${name}`;
}

/**
 * @param {string} dir 迁移目录
 * @returns {NodeFsDirent[]}
 */
function listDirEntries(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    throw new PlatformError('MIGRATIONS_DIR_UNREADABLE', '迁移目录不可读', { cause: err });
  }
}

/**
 * @param {string} dir 迁移目录
 * @param {string} fileName 迁移文件名
 * @param {string} version 迁移版本号
 * @param {string} name 迁移名称
 * @returns {Buffer}
 */
function readFileBytes(dir, fileName, version, name) {
  try {
    return fs.readFileSync(path.join(dir, fileName));
  } catch (err) {
    throw new PlatformError(
      'MIGRATION_FILE_UNREADABLE',
      `迁移 ${migrationLabel(version, name)} 不可读`,
      { cause: err, version },
    );
  }
}

/**
 * @param {string} dir 迁移目录
 * @param {NodeFsDirent} dirent 目录项
 * @returns {Migration}
 */
function readMigrationEntry(dir, dirent) {
  const fileName = dirent.name;
  if (dirent.isSymbolicLink()) {
    throw new PlatformError('MIGRATION_SYMLINK', `迁移文件 ${fileName} 不允许是符号链接`);
  }
  if (!dirent.isFile()) {
    throw new PlatformError('MIGRATION_NOT_FILE', `迁移文件 ${fileName} 不是普通文件`);
  }
  const match = MIGRATION_FILE_PATTERN.exec(fileName);
  if (!match) {
    throw new PlatformError('MIGRATION_FILE_NAME', `迁移文件名不合法：${fileName}`);
  }
  const [, version, name, extension] = match;
  if (extension === 'js') {
    throw new PlatformError(
      'MIGRATION_JS_UNSUPPORTED',
      `迁移 ${version}_${name} 为 .js；3.0 只执行 SQL 迁移，数据转换放在迁移器/离线脚本`,
      { version },
    );
  }
  const bytes = readFileBytes(dir, fileName, version, name);
  const sql = bytes.toString('utf8');
  assertSafeMigrationSql(sql, { version, name });
  return {
    version,
    name,
    file: fileName,
    checksum: crypto.createHash('sha256').update(bytes).digest('hex'),
    sql,
  };
}

/**
 * @param {Migration[]} migrations 已读取的迁移
 * @returns {void}
 */
function assertUniqueVersions(migrations) {
  const seen = new Map();
  for (const migration of migrations) {
    const key = String(Number(migration.version));
    const previous = seen.get(key);
    if (previous) {
      throw new PlatformError(
        'MIGRATION_DUPLICATE_VERSION',
        `迁移版本重复：${previous.file} 与 ${migration.file}`,
        { version: migration.version },
      );
    }
    seen.set(key, migration);
  }
}

/**
 * 读取并校验迁移目录；返回按版本升序的迁移元数据（含 SQL）。
 * @param {string} dir 迁移目录
 * @returns {Migration[]}
 */
export function readMigrations(dir) {
  if (typeof dir !== 'string' || dir.length === 0) {
    throw new PlatformError('INVALID_ARGUMENTS', 'readMigrations 需要迁移目录');
  }
  const migrations = listDirEntries(dir).map((dirent) => readMigrationEntry(dir, dirent));
  assertUniqueVersions(migrations);
  return migrations.sort((left, right) => Number(left.version) - Number(right.version));
}

/**
 * @param {Migration} migration 迁移元数据
 * @returns {MigrationEntry}
 */
function publicEntry(migration) {
  return { version: migration.version, name: migration.name };
}

/**
 * @param {{ errcode?: number, message?: string } | null | undefined} err 捕获的错误
 * @returns {boolean}
 */
function isBusyError(err) {
  const message = String(err?.message || '');
  return (
    err?.errcode === 5 ||
    err?.errcode === 6 ||
    /database is locked|database table is locked|SQLITE_BUSY/i.test(message)
  );
}

/**
 * @param {number} busyTimeoutMs busy_timeout 毫秒数
 * @param {unknown} cause 原始数据库错误
 * @returns {PlatformError}
 */
function lockTimeoutError(busyTimeoutMs, cause) {
  return new PlatformError(
    'MIGRATION_LOCK_TIMEOUT',
    `获取数据库写锁超时（busy_timeout=${busyTimeoutMs}ms）；请等待其他迁移进程结束后重试`,
    { cause },
  );
}

/** @param {NodeSqliteDatabase} db 数据库连接 */
function assertInitializableDatabase(db) {
  const tables = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all()
    .map((row) => row.name);
  if (tables.length === 0) return;
  if (tables.includes(MIGRATIONS_TABLE)) return;
  throw new PlatformError(
    'DATABASE_NOT_EMPTY_UNMIGRATED',
    '数据库包含非 3.0 表且缺少 schema_migrations，拒绝自动迁移；请先用 2.10.2 迁移器',
  );
}

/**
 * @param {NodeSqliteDatabase} db 数据库连接
 * @param {number} busyTimeoutMs busy_timeout 毫秒数
 */
function ensureMigrationsTable(db, busyTimeoutMs) {
  try {
    db.exec(MIGRATIONS_TABLE_SQL);
  } catch (err) {
    if (isBusyError(err)) throw lockTimeoutError(busyTimeoutMs, err);
    throw new PlatformError('MIGRATIONS_TABLE_FAILED', '初始化 schema_migrations 失败', {
      cause: err,
    });
  }
}

/**
 * @param {NodeSqliteDatabase} db 数据库连接
 * @returns {Array<{ version: string, name: string, checksum: string }>}
 */
function readAppliedRows(db) {
  try {
    // schema_migrations 的 version/name/checksum 均为 TEXT 列，按字符串语义读取。
    return /** @type {Array<{ version: string, name: string, checksum: string }>} */ (
      db.prepare(`SELECT version, name, checksum FROM ${MIGRATIONS_TABLE}`).all()
    );
  } catch (err) {
    throw new PlatformError('MIGRATIONS_READ_FAILED', '读取 schema_migrations 失败', {
      cause: err,
    });
  }
}

/**
 * @param {Array<{ version: string, name: string, checksum: string }>} appliedRows 已应用记录
 * @param {Migration[]} migrations 磁盘上的迁移
 * @returns {void}
 */
function validateAppliedMigrations(appliedRows, migrations) {
  const byVersion = new Map(migrations.map((migration) => [migration.version, migration]));
  for (const row of appliedRows) {
    const migration = byVersion.get(row.version);
    if (!migration) {
      throw new PlatformError(
        'MIGRATION_FILE_MISSING',
        `已应用迁移 ${row.version}_${row.name} 缺少迁移文件`,
        { version: row.version },
      );
    }
    if (migration.checksum !== row.checksum) {
      throw new PlatformError(
        'CHECKSUM_MISMATCH',
        `已应用迁移 ${migration.version}_${migration.name} 校验和不匹配；迁移文件不得修改`,
        { version: migration.version },
      );
    }
  }
}

/** @param {NodeSqliteDatabase} db 数据库连接 */
function rollbackQuietly(db) {
  try {
    db.exec('ROLLBACK');
  } catch {
    // 事务可能已随错误自动回滚；保留原始错误返回给调用方。
  }
}

/**
 * @param {NodeSqliteDatabase} db 数据库连接
 * @param {Migration} migration 迁移元数据
 */
function insertAppliedRow(db, migration) {
  db.prepare(
    `INSERT INTO ${MIGRATIONS_TABLE} (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)`,
  ).run(migration.version, migration.name, migration.checksum, new Date().toISOString());
}

/**
 * @param {NodeSqliteDatabase} db 数据库连接
 * @param {number} busyTimeoutMs busy_timeout 毫秒数
 */
function beginImmediate(db, busyTimeoutMs) {
  try {
    db.exec('BEGIN IMMEDIATE');
  } catch (err) {
    if (isBusyError(err)) throw lockTimeoutError(busyTimeoutMs, err);
    throw new PlatformError('MIGRATION_FAILED', '无法获取数据库写锁，已回滚', { cause: err });
  }
}

/**
 * 在写锁内重新读取已应用集合，再决定跳过或应用。
 * @param {NodeSqliteDatabase} db 数据库连接
 * @param {Migration} migration 迁移元数据
 * @param {number} busyTimeoutMs busy_timeout 毫秒数
 * @returns {'applied' | 'skipped'}
 */
function applyOrSkip(db, migration, busyTimeoutMs) {
  beginImmediate(db, busyTimeoutMs);
  try {
    const existing = db
      .prepare(`SELECT checksum FROM ${MIGRATIONS_TABLE} WHERE version = ?`)
      .get(migration.version);
    if (existing) {
      if (existing.checksum !== migration.checksum) {
        throw new PlatformError(
          'CHECKSUM_MISMATCH',
          `已应用迁移 ${migration.version}_${migration.name} 校验和不匹配`,
          { version: migration.version },
        );
      }
      db.exec('COMMIT');
      return 'skipped';
    }
    db.exec(migration.sql);
    insertAppliedRow(db, migration);
    db.exec('COMMIT');
    return 'applied';
  } catch (err) {
    rollbackQuietly(db);
    if (err instanceof PlatformError) throw err;
    throw new PlatformError(
      'MIGRATION_FAILED',
      `迁移 ${migration.version}_${migration.name} 执行失败，已回滚`,
      { cause: err, version: migration.version },
    );
  }
}

/**
 * 应用迁移。调用方必须显式传入绝对 databasePath 与 migrationsDir。
 * @param {{ databasePath?: string, migrationsDir?: string, busyTimeoutMs?: number }} [options]
 * @returns {{ applied: MigrationEntry[], skipped: MigrationEntry[] }}
 */
export function applyMigrations({ databasePath, migrationsDir, busyTimeoutMs } = {}) {
  const timeout = validateBusyTimeout(busyTimeoutMs);
  const migrations = readMigrations(migrationsDir);
  const { db } = openPlatformDatabase(databasePath, { busyTimeoutMs: timeout });
  try {
    assertInitializableDatabase(db);
    ensureMigrationsTable(db, timeout);
    validateAppliedMigrations(readAppliedRows(db), migrations);
    /** @type {{ applied: MigrationEntry[], skipped: MigrationEntry[] }} */
    const result = { applied: [], skipped: [] };
    for (const migration of migrations) {
      const outcome = applyOrSkip(db, migration, timeout);
      result[outcome].push(publicEntry(migration));
    }
    return result;
  } finally {
    db.close();
  }
}
