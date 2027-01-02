/*
 * 极端回滚恢复的只读校验与目标准备（从 recover-rollback.ts 拆出以满足新文件规模上限）：
 * 回滚副本目录校验、目标目录 0700 校验、恢复后数据库/WAL/外键/表计数校验。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PlatformDatabase } from '../types/db.js';
import { PlatformError } from './errors.js';
import {
  assertAbsolutePath,
  assertAllowedDataDirPath,
  openPlatformDatabase,
} from './database-file.js';
import {
  assertKeyBufferMatchesDatabase,
  collectCiphertextSamples,
  inspectSecretKeyFile,
} from './crypto.js';
import {
  integrityReport,
  tableCounts,
  collectRollbackGroups,
  copyTargetValidationSnapshot,
  sameRowCounts,
  selectRollbackGroup,
  validateRollbackBundle,
} from './backup.js';
import type { RecoveryValidation, RollbackGroup } from './backup.js';

export function prepareRecoveryTarget(
  dataDir: unknown,
  allowDataRoot: boolean,
): { literal: string; existed: boolean } {
  assertAbsolutePath(dataDir, 'dataDir');
  const target = assertAllowedDataDirPath(String(dataDir), {
    label: 'dataDir',
    allowDataRoot,
  });
  if (!target.existed) {
    throw new PlatformError('RESTORE_TARGET_INVALID', '目标数据目录不存在');
  }
  return { literal: target.literal, existed: true };
}

function assertRecoveredDatabaseState(
  db: PlatformDatabase,
  targetDir: string,
  keyPresent: boolean,
  expectedRowCounts: Record<string, number>,
): void {
  const integrity = integrityReport(db);
  if (integrity.integrity !== 'ok') {
    throw new PlatformError('RESTORE_INTEGRITY_FAILED', '恢复后 integrity_check 未通过');
  }
  if (integrity.foreign_keys !== 'ok') {
    throw new PlatformError('RESTORE_FOREIGN_KEY_CONFLICT', '恢复后外键约束检查未通过');
  }
  if (keyPresent) {
    const state = inspectSecretKeyFile(path.join(targetDir, 'secret.key'));
    if (!state.present || !state.valid) {
      throw new PlatformError('SECRET_KEY_INVALID', '恢复后 secret.key 缺失或长度异常');
    }
    assertKeyBufferMatchesDatabase(db, state.key);
  } else if (collectCiphertextSamples(db).length) {
    throw new PlatformError('SECRET_KEY_MISSING', '恢复后数据库存在密文但无 secret.key');
  }
  const counts = tableCounts(db);
  if (!sameRowCounts(expectedRowCounts, counts)) {
    throw new PlatformError('RESTORE_COUNT_MISMATCH', '恢复后表计数与回滚副本不一致');
  }
}

/** 复制目标当前 DB + sidecars 到临时目录校验，包含 WAL 已提交行与表计数。 */
export function verifyRecoveredTarget(
  targetDir: string,
  keyPresent: boolean,
  busyTimeoutMs: number,
  expectedRowCounts: Record<string, number>,
): void {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-rollback-verify-'));
  let db: PlatformDatabase | null = null;
  try {
    fs.chmodSync(tempDir, 0o700);
    const tempDb = copyTargetValidationSnapshot(targetDir, tempDir);
    db = openPlatformDatabase(tempDb, { busyTimeoutMs, applyMode: false }).db;
    db.exec('PRAGMA query_only = ON');
    assertRecoveredDatabaseState(db, targetDir, keyPresent, expectedRowCounts);
  } catch (err) {
    if (err instanceof PlatformError) throw err;
    throw new PlatformError('RESTORE_INTEGRITY_FAILED', '恢复后数据库无法读取或校验失败');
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

export function resolveRecoveryBundle(
  rollbackDir: string | undefined,
  stamp: string,
  timeout: number,
): { stampValue: string; selected: RollbackGroup; validated: RecoveryValidation } {
  assertAbsolutePath(rollbackDir, 'rollbackDir');
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(String(rollbackDir));
  } catch {
    throw new PlatformError('RESTORE_BACKUP_MISSING', '回滚副本目录不存在');
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new PlatformError('RESTORE_BACKUP_INVALID', '回滚副本目录必须是普通目录');
  }
  const groups = collectRollbackGroups(fs.realpathSync(String(rollbackDir)));
  const [stampValue, selected] = selectRollbackGroup(groups, stamp);
  // 先校验回滚副本 DB+sidecar+key（不改目标、不 chmod）。
  const validated = validateRollbackBundle(selected, timeout);
  return { stampValue, selected, validated };
}

/** 已取得恢复锁后调用：解析真实路径并把目标目录权限收紧为 0700。 */
export function finalizeRecoveryTargetDir(literal: string): string {
  try {
    const targetDir = fs.realpathSync(literal);
    fs.chmodSync(targetDir, 0o700);
    return targetDir;
  } catch (err) {
    if (err instanceof PlatformError) throw err;
    throw new PlatformError('RESTORE_TARGET_INVALID', '目标数据目录权限无法设置为 0700', {
      cause: err,
    });
  }
}
