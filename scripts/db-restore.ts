#!/usr/bin/env node
/*
 * 3.0 数据库恢复 CLI（B2-AC-05 / B8 人工恢复）。
 *
 * 用法：
 *   node scripts/db-restore.js --backup <绝对目录> --data-dir <绝对目录> [--force] [--allow-data-root] [--busy-timeout <ms>]
 *   node scripts/db-restore.js --recover-rollback <绝对目录> --data-dir <绝对目录> --force [--rollback-stamp <stamp>] [--allow-data-root]
 * --force 会先创建 pre-restore 备份，再清理陈旧 -wal/-shm 并原子替换。
 * --recover-rollback 从极端回滚失败保留的 .rollback-<stamp>-* 副本（含 DB/secret.key/-wal/-shm/-journal）人工恢复（必须显式 --force；覆盖前创建 backups/pre-restore-recover-*，校验含 WAL，失败自动回滚目标）。
 * 默认拒绝 /data 与仓库 data/；容器内恢复默认布局时加 --allow-data-root，并以 node 用户执行。
 * 退出码：0 成功；1 校验/key/完整性/锁占用失败；2 用法/路径错误或目标非空且未 --force。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { UsageError, PlatformError } from '../src/platform/errors.js';
import { assertAllowedDataDirPath } from '../src/platform/database-file.js';
import { recoverFromRollbackCopies, restoreBackup } from '../src/platform/restore.js';
import type { RestoreSummary } from '../src/platform/restore.js';

type RestoreCliOptions = {
  backupDir: string;
  recoverRollback: string;
  rollbackStamp: string;
  dataDir: string;
  force: boolean;
  allowDataRoot: boolean;
  busyTimeoutMs?: number;
  help: boolean;
};

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const USAGE =
  '用法：node scripts/db-restore.js --backup <绝对目录> --data-dir <绝对目录> [--force] [--allow-data-root] [--busy-timeout <毫秒>] | --recover-rollback <绝对目录> --data-dir <绝对目录> --force [--rollback-stamp <stamp>]';

function readValue(argv: string[], index: number, flag: string): string {
  const value = argv[index + 1];
  if (typeof value !== 'string' || value.length === 0 || value.startsWith('--')) {
    throw new UsageError(`${flag} 缺少参数值`);
  }
  return value;
}

function parseInteger(value: string, flag: string): number {
  if (!/^\d+$/.test(value)) throw new UsageError(`${flag} 必须是整数`);
  return Number(value);
}

function readFlagValue(argv: string[], index: number, arg: string, flag: string): string {
  if (arg === flag) return readValue(argv, index, flag);
  return arg.slice(flag.length + 1);
}

function stageArg(options: RestoreCliOptions, argv: string[], index: number, arg: string): number {
  if (arg === '--help' || arg === '-h') options.help = true;
  else if (arg === '--force') options.force = true;
  else if (arg === '--allow-data-root') options.allowDataRoot = true;
  else if (arg === '--backup' || arg.startsWith('--backup=')) {
    options.backupDir = readFlagValue(argv, index, arg, '--backup');
    return arg === '--backup' ? index + 1 : index;
  } else if (arg === '--recover-rollback' || arg.startsWith('--recover-rollback=')) {
    options.recoverRollback = readFlagValue(argv, index, arg, '--recover-rollback');
    return arg === '--recover-rollback' ? index + 1 : index;
  } else if (arg === '--rollback-stamp' || arg.startsWith('--rollback-stamp=')) {
    options.rollbackStamp = readFlagValue(argv, index, arg, '--rollback-stamp');
    return arg === '--rollback-stamp' ? index + 1 : index;
  } else if (arg === '--data-dir' || arg.startsWith('--data-dir=')) {
    options.dataDir = readFlagValue(argv, index, arg, '--data-dir');
    return arg === '--data-dir' ? index + 1 : index;
  } else if (arg === '--busy-timeout' || arg.startsWith('--busy-timeout=')) {
    options.busyTimeoutMs = parseInteger(
      readFlagValue(argv, index, arg, '--busy-timeout'),
      '--busy-timeout',
    );
    return arg === '--busy-timeout' ? index + 1 : index;
  } else throw new UsageError('存在未知参数');
  return index;
}

function validateArgs(options: RestoreCliOptions): RestoreCliOptions {
  if (options.help) return options;
  if (options.backupDir && options.recoverRollback) {
    throw new UsageError('--backup 与 --recover-rollback 不能同时使用');
  }
  if (!options.backupDir && !options.recoverRollback) {
    throw new UsageError('缺少 --backup 或 --recover-rollback');
  }
  if (!options.dataDir) throw new UsageError('缺少 --data-dir');
  if (options.backupDir && !path.isAbsolute(options.backupDir)) {
    throw new UsageError('--backup 必须是绝对路径');
  }
  if (options.recoverRollback) {
    if (!path.isAbsolute(options.recoverRollback)) {
      throw new UsageError('--recover-rollback 必须是绝对路径');
    }
    if (!options.force) throw new UsageError('--recover-rollback 需要显式 --force 确认覆盖目标');
  }
  if (!path.isAbsolute(options.dataDir)) throw new UsageError('--data-dir 必须是绝对路径');
  return options;
}

function parseArgs(argv: string[]): RestoreCliOptions {
  const options: RestoreCliOptions = {
    backupDir: '',
    recoverRollback: '',
    rollbackStamp: '',
    dataDir: '',
    force: false,
    allowDataRoot: false,
    busyTimeoutMs: undefined,
    help: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    index = stageArg(options, argv, index, argv[index]);
  }
  return validateArgs(options);
}
function packageVersion(): string {
  try {
    return JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')).version || '';
  } catch {
    return '';
  }
}

function printResult(result: RestoreSummary): void {
  console.log(`restored=true integrity=${result.integrity}`);
  console.log(`pre_restore=${result.pre_restore || '-'}`);
  console.log(`tables=${Object.keys(result.row_counts).length}`);
}

function main(argv: string[]): void {
  const options = parseArgs(argv);
  if (options.help) {
    console.log(USAGE);
    return;
  }
  if (!fs.existsSync(options.dataDir) || !fs.statSync(options.dataDir).isDirectory()) {
    throw new UsageError('--data-dir 必须是已存在的目录');
  }
  try {
    // 与 db-migrate 同口径：字面 + realpath 都不得是根//data/仓库 data，dataDir 不允许符号链接。
    assertAllowedDataDirPath(options.dataDir, {
      label: '--data-dir',
      allowDataRoot: options.allowDataRoot,
    });
  } catch (err) {
    if (err instanceof PlatformError) throw new UsageError(err.message);
    throw err;
  }
  if (options.recoverRollback) {
    const recovered = recoverFromRollbackCopies({
      rollbackDir: options.recoverRollback,
      dataDir: options.dataDir,
      force: options.force,
      stamp: options.rollbackStamp,
      busyTimeoutMs: options.busyTimeoutMs,
      allowDataRoot: options.allowDataRoot,
    });
    console.log(
      `recovered=true stamp=${recovered.stamp} integrity=${recovered.integrity} key_present=${recovered.key_present}`,
    );
    console.log(`pre_restore=${recovered.pre_restore || '-'}`);
    console.log(`tables=${Object.keys(recovered.row_counts).length}`);
    return;
  }
  const result = restoreBackup({
    backupDir: options.backupDir,
    dataDir: options.dataDir,
    force: options.force,
    appVersion: packageVersion(),
    busyTimeoutMs: options.busyTimeoutMs,
    allowDataRoot: options.allowDataRoot,
  });
  printResult(result);
}

try {
  main(process.argv.slice(2));
  process.exitCode = 0;
} catch (err) {
  if (err instanceof UsageError) {
    console.error(`用法错误：${err.message}`);
    console.error(USAGE);
    process.exitCode = 2;
  } else if (err instanceof PlatformError && err.code === 'RESTORE_TARGET_NOT_EMPTY') {
    console.error(`恢复失败：${err.message}`);
    process.exitCode = 2;
  } else if (err instanceof PlatformError) {
    console.error(`恢复失败：${err.message}`);
    process.exitCode = 1;
  } else {
    console.error('恢复失败：发生未预期错误');
    process.exitCode = 1;
  }
}
