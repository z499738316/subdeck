import fs from 'node:fs';
import path from 'node:path';
import { Database } from 'node:sqlite';
import {
  assertCountsEqual,
  chmodPrivateFile,
  fileInfo,
  integrityReport,
  makePrivateDir,
  quoteSqlString,
  reservePrivateDir,
  schemaHash,
  sha256File,
  tableCounts,
  walDigest,
  writePrivateTemp,
} from './migration-util.js';

function vacuumInto(dbPath, backupDb) {
  const connection = new Database(dbPath);
  try {
    connection.exec('PRAGMA busy_timeout = 5000');
    connection.exec(`VACUUM INTO ${quoteSqlString(backupDb)}`);
  } finally {
    connection.close();
  }
  chmodPrivateFile(backupDb);
  return sha256File(backupDb);
}

export const MISSING_SECRET_KEY_WARNING = {
  code: 'SECRET_KEY_MISSING',
  table: 'backup',
  id: null,
  message:
    '源目录缺少 secret.key，备份无法用于恢复加密数据；仅允许 --allow-missing-secret-key 的副本演练',
};

function copySecretKey(
  workspaceRoot,
  backupDir,
  checksums,
  { allowMissingSecretKey = false } = {},
) {
  const secretKeyPath = path.join(workspaceRoot, 'secret.key');
  if (!fs.existsSync(secretKeyPath)) {
    if (!allowMissingSecretKey) {
      throw new Error(
        '缺少 secret.key，拒绝创建无法恢复的备份；确需副本演练请显式加 --allow-missing-secret-key',
      );
    }
    return { present: false, missing: true, warning: MISSING_SECRET_KEY_WARNING };
  }
  const target = path.join(backupDir, 'secret.key');
  fs.copyFileSync(secretKeyPath, target);
  chmodPrivateFile(target);
  const stat = fs.statSync(target);
  checksums.push(`${sha256File(target)}  secret.key`);
  return {
    present: true,
    file: 'secret.key',
    size: stat.size,
    mode: (stat.mode & 0o777).toString(8).padStart(3, '0'),
  };
}

function inspectBackup(backupDb, expectedCounts) {
  const backup = new Database(backupDb, { readOnly: true });
  try {
    backup.exec('PRAGMA query_only = ON');
    const integrity = integrityReport(backup);
    const backupCounts = tableCounts(backup);
    const backupSchema = schemaHash(backup);
    if (integrity.integrity !== 'ok' || integrity.foreign_keys !== 'ok') {
      throw new Error('备份完整性校验失败，已中止迁移');
    }
    assertCountsEqual(expectedCounts, backupCounts);
    return { integrity, backupCounts, backupSchema };
  } finally {
    backup.close();
  }
}

function writeBackupMeta({
  backupDir,
  backupDb,
  dbPath,
  source,
  sourceSha256,
  gitHead,
  checksums,
  secretKey,
  integrity,
  backupCounts,
  backupSchema,
}) {
  const manifest = {
    schema: 'subdeck.migration-backup',
    version: 1,
    created_at: new Date().toISOString(),
    git_head: gitHead,
    source: {
      path: dbPath,
      ...source,
      sha256: sourceSha256,
      wal_sha256: walDigest(dbPath),
      note: 'sha256 只覆盖主库文件；真实一致性以 VACUUM INTO 快照与 integrity_check 为准',
    },
    backup: {
      file: 'subdeck.db',
      size: fs.statSync(backupDb).size,
      mode: '600',
      sha256: sha256File(backupDb),
    },
    secret_key: secretKey,
    integrity,
    schema_sha256: backupSchema,
    row_counts: backupCounts,
  };
  const manifestPath = path.join(backupDir, 'manifest.json');
  writePrivateTemp(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  const checksumsPath = path.join(backupDir, 'SHA256SUMS');
  writePrivateTemp(checksumsPath, `${checksums.join('\n')}\n`);
  return { manifestPath, checksumsPath };
}

/*
 * apply 前备份：VACUUM INTO 生成一致快照，复制 secret.key，校验完整性后
 * 写 0600 SHA256SUMS / manifest。任何失败都抛错，调用方在事务前中止。
 */
export function createBackup({
  dbPath,
  workspaceRoot,
  prefix,
  runStamp,
  expectedCounts,
  gitHead,
  sourceSha256,
  allowMissingSecretKey = false,
}) {
  const secretKeyPath = path.join(workspaceRoot, 'secret.key');
  if (!fs.existsSync(secretKeyPath) && !allowMissingSecretKey) {
    throw new Error(
      '缺少 secret.key，已在创建备份目录前中止；确需副本演练请显式加 --allow-missing-secret-key',
    );
  }
  const source = fileInfo(dbPath);
  const backupsRoot = path.join(workspaceRoot, 'backups');
  let backupDir = '';
  try {
    makePrivateDir(backupsRoot);
    // 独占创建：同毫秒并发进程会各自拿到 -2、-3…，绝不共用目录。
    backupDir = reservePrivateDir(backupsRoot, `${prefix}-${runStamp}`);
    const backupDb = path.join(backupDir, 'subdeck.db');
    const checksums = [`${vacuumInto(dbPath, backupDb)}  subdeck.db`];
    const secretKey = copySecretKey(workspaceRoot, backupDir, checksums, {
      allowMissingSecretKey,
    });
    const { integrity, backupCounts, backupSchema } = inspectBackup(backupDb, expectedCounts);
    const { manifestPath, checksumsPath } = writeBackupMeta({
      backupDir,
      backupDb,
      dbPath,
      source,
      sourceSha256,
      gitHead,
      checksums,
      secretKey,
      integrity,
      backupCounts,
      backupSchema,
    });
    return {
      dir: backupDir,
      db_path: backupDb,
      manifest_path: manifestPath,
      checksums_path: checksumsPath,
      warnings: secretKey.warning ? [secretKey.warning] : [],
    };
  } catch (err) {
    // backupDir 只会在本进程独占创建成功后赋值，绝不删除其他并发进程的目录。
    if (backupDir) fs.rmSync(backupDir, { recursive: true, force: true });
    throw err;
  }
}
