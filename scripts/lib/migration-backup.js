import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  assertCountsEqual,
  chmodPrivateFile,
  fileInfo,
  integrityReport,
  makePrivateDir,
  quoteSqlString,
  schemaHash,
  sha256File,
  tableCounts,
  uniquePath,
  writePrivateTemp,
} from './migration-util.js';

function vacuumInto(dbPath, backupDb) {
  const connection = new DatabaseSync(dbPath);
  try {
    connection.exec('PRAGMA busy_timeout = 5000');
    connection.exec(`VACUUM INTO ${quoteSqlString(backupDb)}`);
  } finally {
    connection.close();
  }
  chmodPrivateFile(backupDb);
  return sha256File(backupDb);
}

function copySecretKey(workspaceRoot, backupDir, checksums) {
  const secretKeyPath = path.join(workspaceRoot, 'secret.key');
  if (!fs.existsSync(secretKeyPath)) return { present: false };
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
  const backup = new DatabaseSync(backupDb, { readOnly: true });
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
    source: { path: dbPath, ...source, sha256: sourceSha256 },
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
}) {
  const source = fileInfo(dbPath);
  const backupsRoot = path.join(workspaceRoot, 'backups');
  makePrivateDir(backupsRoot);
  const backupDir = uniquePath(path.join(backupsRoot, `${prefix}-${runStamp}`));
  makePrivateDir(backupDir);
  const backupDb = path.join(backupDir, 'subdeck.db');
  const checksums = [`${vacuumInto(dbPath, backupDb)}  subdeck.db`];
  const secretKey = copySecretKey(workspaceRoot, backupDir, checksums);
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
  };
}
