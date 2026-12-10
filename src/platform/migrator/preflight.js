/*
 * 2.10.2 → 3.0 迁移预检（B2-AC-03 / R11/R12）。
 *
 * 源库以 immutable 只读 URI 打开：不创建 -wal/-shm、不写源目录；
 * 迁移前后对主库做 SHA256 对比。目标目录必须新/空；已迁移目标只允许
 * 同源重复执行（幂等退出 0），不同源直接失败。
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Database } from 'node:sqlite';
import { PlatformError } from '../errors.js';
import { assertAllowedDataDirPath } from '../database-file.js';
import {
  assertKeyBufferMatchesDatabase,
  collectCiphertextSamples,
  inspectSecretKeyFile,
  sha256File,
} from '../crypto.js';
import { SOURCE_COLUMN_COUNTS, SOURCE_TABLES } from './plan.js';

// -journal 与 -wal/-shm 同口径：源库可能处于未完成事务，immutable 只读会忽略回滚。
const SOURCE_SIDECARS = Object.freeze(['-wal', '-shm', '-journal']);

/**
 * @param {NodeSqliteDatabase} db 源库连接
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
 * @param {string} table 表名
 * @returns {string[]} 列名（PRAGMA table_info 的 name 为 TEXT）
 */
function tableColumns(db, table) {
  // table_info 的 name 列是 TEXT；SQLOutputValue[] 在此收窄为 string[]。
  return /** @type {string[]} */ (
    db
      .prepare(`PRAGMA table_info("${table}")`)
      .all()
      .map((row) => row.name)
  );
}

/**
 * @param {string} filePath 源数据库绝对路径
 * @returns {NodeSqliteDatabase} 只读连接（调用方负责 close）
 */
export function openImmutableReadOnly(filePath) {
  let db;
  try {
    db = new Database(`${pathToFileURL(filePath).href}?immutable=1`, { readOnly: true });
  } catch (err) {
    throw new PlatformError('MIGRATOR_SOURCE_OPEN_FAILED', '无法只读打开源数据库', { cause: err });
  }
  try {
    db.exec('PRAGMA query_only = ON');
  } catch (err) {
    db.close();
    throw new PlatformError('MIGRATOR_SOURCE_OPEN_FAILED', '无法只读打开源数据库', { cause: err });
  }
  return db;
}

/** @param {string} sourceDb 源数据库路径 */
function assertSourceFile(sourceDb) {
  let stat;
  try {
    stat = fs.lstatSync(sourceDb);
  } catch {
    throw new PlatformError('MIGRATOR_SOURCE_MISSING', '源数据库不存在');
  }
  if (stat.isSymbolicLink()) {
    throw new PlatformError('MIGRATOR_SOURCE_SYMLINK', '源数据库不能是符号链接');
  }
  if (!stat.isFile()) throw new PlatformError('MIGRATOR_SOURCE_NOT_FILE', '源数据库必须是普通文件');
  for (const suffix of SOURCE_SIDECARS) {
    if (fs.existsSync(`${sourceDb}${suffix}`)) {
      throw new PlatformError(
        'MIGRATOR_SOURCE_WAL_PRESENT',
        '源数据库存在 -wal/-shm/-journal；请停止服务并 checkpoint/清理后再迁移',
      );
    }
  }
}

/**
 * @param {string} keyFile secret.key 绝对路径
 * @returns {Buffer} 32 字节密钥
 */
function readKeyFile(keyFile) {
  let stat;
  try {
    stat = fs.lstatSync(keyFile);
  } catch {
    throw new PlatformError('SECRET_KEY_MISSING', '缺少 secret.key，无法校验源库密文');
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new PlatformError('SECRET_KEY_INVALID', 'secret.key 必须是普通文件');
  }
  const state = inspectSecretKeyFile(keyFile);
  if (!state.present || !state.valid) {
    throw new PlatformError('SECRET_KEY_INVALID', 'secret.key 长度异常（应为 32 字节）');
  }
  return state.key;
}

/** @param {NodeSqliteDatabase} db 只读源库连接 */
function assertTableFingerprint(db) {
  const actual = listTables(db);
  const expected = new Set(SOURCE_TABLES);
  const extra = actual.filter((name) => !expected.has(name));
  const missing = SOURCE_TABLES.filter((name) => !actual.includes(name));
  if (extra.length || missing.length) {
    throw new PlatformError(
      'MIGRATOR_SOURCE_FINGERPRINT',
      `源库表集合不符合 2.10.2 指纹（未知表：${extra.join(',') || '无'}；缺少表：${missing.join(',') || '无'}）`,
      { detail: { extra, missing } },
    );
  }
  for (const [table, expectedCount] of Object.entries(SOURCE_COLUMN_COUNTS)) {
    const count = tableColumns(db, table).length;
    if (count !== expectedCount) {
      throw new PlatformError(
        'MIGRATOR_SOURCE_FINGERPRINT',
        `源库 ${table} 列数 ${count}，期望 ${expectedCount}；拒绝迁移未知 schema`,
        { table, detail: { count, expected: expectedCount } },
      );
    }
  }
}

/** @param {NodeSqliteDatabase} db 只读源库连接 */
function checkIntegrity(db) {
  const integrity = db
    .prepare('PRAGMA integrity_check')
    .all()
    .map((row) => row.integrity_check)
    .join('; ');
  if (integrity !== 'ok') {
    throw new PlatformError('MIGRATOR_SOURCE_INTEGRITY', '源库 integrity_check 未通过');
  }
}

/**
 * 预检源库 + key；返回只读连接与主库 SHA256。连接由调用方关闭。
 * @param {{ sourceDb: string, keyFile: string }} params 源库与 secret.key 绝对路径
 * @returns {{ db: NodeSqliteDatabase, key: Buffer, sourceSha256: string, ciphertextLocations: number }}
 */
export function preflightSource({ sourceDb, keyFile }) {
  assertSourceFile(sourceDb);
  const key = readKeyFile(keyFile);
  const sourceSha256 = sha256File(sourceDb);
  const db = openImmutableReadOnly(sourceDb);
  try {
    checkIntegrity(db);
    assertTableFingerprint(db);
    const samples = collectCiphertextSamples(db);
    assertKeyBufferMatchesDatabase(db, key, samples);
    return { db, key, sourceSha256, ciphertextLocations: samples.length };
  } catch (err) {
    db.close();
    throw err;
  }
}

/**
 * @param {string} targetDir 目标数据目录
 * @returns {string | null} 已迁移目标记录的源 SHA256；不适用时为 null
 */
function migratedSourceSha(targetDir) {
  const dbPath = path.join(targetDir, 'subdeck.db');
  let db;
  try {
    db = openImmutableReadOnly(dbPath);
  } catch {
    return null;
  }
  try {
    const row = db.prepare("SELECT value FROM app_meta WHERE key = 'source_sha256'").get();
    const origin = db.prepare("SELECT value FROM app_meta WHERE key = 'schema_origin'").get();
    if (origin?.value !== 'migrated-2.10.2' || !row?.value) return null;
    return String(row.value);
  } catch {
    return null;
  } finally {
    db.close();
  }
}

/**
 * 目标预检：新/空目录；若已有 subdeck.db 且是同一源的迁移结果，则幂等。
 * dataDir 先做字面 + realpath 策略检查（拒绝符号链接/根/`/data`/仓库 data）。
 * @param {{ dataDir: string, sourceSha256: string, allowDataRoot?: boolean }} params
 * @returns {{ targetDir: string, created: boolean, alreadyMigrated: boolean, previousSourceSha256: string | null }}
 */
export function preflightTarget({ dataDir, sourceSha256, allowDataRoot = false }) {
  let resolved;
  try {
    resolved = assertAllowedDataDirPath(dataDir, { label: 'dataDir', allowDataRoot });
  } catch (err) {
    if (err instanceof PlatformError) {
      throw new PlatformError('MIGRATOR_TARGET_INVALID', err.message);
    }
    throw err;
  }
  let created = false;
  if (!resolved.existed) {
    fs.mkdirSync(resolved.literal, { recursive: true, mode: 0o700 });
    fs.chmodSync(resolved.literal, 0o700);
    created = true;
  }
  const targetDir = fs.realpathSync(resolved.literal);
  const entries = fs.readdirSync(targetDir);
  if (entries.length === 0) {
    return { targetDir, created, alreadyMigrated: false, previousSourceSha256: null };
  }
  if (!entries.includes('subdeck.db')) {
    throw new PlatformError('MIGRATOR_TARGET_NOT_EMPTY', '目标目录非空，拒绝覆盖');
  }
  const previousSourceSha256 = migratedSourceSha(targetDir);
  if (previousSourceSha256 === null) {
    throw new PlatformError(
      'MIGRATOR_TARGET_NOT_EMPTY',
      '目标目录已有数据库且不是 2.10.2 迁移结果，拒绝覆盖',
    );
  }
  if (previousSourceSha256 !== sourceSha256) {
    throw new PlatformError(
      'MIGRATOR_TARGET_DIFFERENT_SOURCE',
      '目标库已由另一个源库迁移而来，拒绝重复写入',
    );
  }
  return { targetDir, created, alreadyMigrated: true, previousSourceSha256 };
}

/**
 * 迁移结束后确认源主库未被改动、且没有生成 -wal/-shm/-journal。
 * @param {{ sourceDb: string, sourceSha256: string }} params
 */
export function assertSourceUnchanged({ sourceDb, sourceSha256 }) {
  for (const suffix of SOURCE_SIDECARS) {
    if (fs.existsSync(`${sourceDb}${suffix}`)) {
      throw new PlatformError(
        'MIGRATOR_SOURCE_CHANGED',
        '迁移期间源库生成或保留了 -wal/-shm/-journal',
      );
    }
  }
  if (sha256File(sourceDb) !== sourceSha256) {
    throw new PlatformError('MIGRATOR_SOURCE_CHANGED', '迁移期间源库内容发生变化');
  }
}
