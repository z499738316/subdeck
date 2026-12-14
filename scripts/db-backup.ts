#!/usr/bin/env node
/*
 * 3.0 数据库备份 CLI（B2-AC-05）。
 *
 * 用法：node scripts/db-backup.js --data-dir <绝对目录> [--out <绝对目录>] [--busy-timeout <ms>]
 * --out 必须是不存在的目录；省略时写到 <data-dir>/backups/backup-<时间戳>。
 * 退出码：0 成功；1 备份/key/完整性失败；2 用法/路径错误。
 * 输出只含备份目录 basename、计数与 SHA256，不含绝对路径/密钥值。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { UsageError, PlatformError } from '../src/platform/errors.js';
import { createBackup } from '../src/platform/backup.js';
import type { BackupSummary } from '../src/platform/backup.js';

type BackupCliOptions = {
  dataDir: string;
  out: string;
  busyTimeoutMs?: number;
  help: boolean;
};

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const USAGE =
  '用法：node scripts/db-backup.js --data-dir <绝对目录> [--out <绝对目录>] [--busy-timeout <毫秒>]';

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

function parseArgs(argv: string[]): BackupCliOptions {
  const options: BackupCliOptions = {
    dataDir: '',
    out: '',
    busyTimeoutMs: undefined,
    help: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else if (arg === '--data-dir') {
      options.dataDir = readValue(argv, index, '--data-dir');
      index += 1;
    } else if (arg.startsWith('--data-dir=')) {
      options.dataDir = arg.slice('--data-dir='.length);
    } else if (arg === '--out') {
      options.out = readValue(argv, index, '--out');
      index += 1;
    } else if (arg.startsWith('--out=')) {
      options.out = arg.slice('--out='.length);
    } else if (arg === '--busy-timeout') {
      options.busyTimeoutMs = parseInteger(
        readValue(argv, index, '--busy-timeout'),
        '--busy-timeout',
      );
      index += 1;
    } else if (arg.startsWith('--busy-timeout=')) {
      options.busyTimeoutMs = parseInteger(arg.slice('--busy-timeout='.length), '--busy-timeout');
    } else {
      throw new UsageError('存在未知参数');
    }
  }
  if (options.help) return options;
  if (!options.dataDir) throw new UsageError('缺少 --data-dir');
  if (!path.isAbsolute(options.dataDir)) throw new UsageError('--data-dir 必须是绝对路径');
  if (options.out && !path.isAbsolute(options.out)) throw new UsageError('--out 必须是绝对路径');
  return options;
}

function packageVersion(): string {
  try {
    return JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')).version || '';
  } catch {
    return '';
  }
}

function defaultBackupDir(dataDir: string): string {
  const stamp = new Date().toISOString().replace(/[-:.]/g, '');
  return path.join(dataDir, 'backups', `backup-${stamp}`);
}

function printResult(result: BackupSummary): void {
  console.log(`backup=${path.basename(result.dir)}`);
  console.log(`tables=${Object.keys(result.row_counts).length} db_bytes=${result.database.size}`);
  console.log(`db_sha256=${result.database.sha256}`);
  if (result.secret_key.present) console.log(`key_sha256=${result.secret_key.sha256}`);
  console.log(`warnings=${result.warnings.length}`);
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
  const result = createBackup({
    dataDir: options.dataDir,
    backupDir: options.out || defaultBackupDir(options.dataDir),
    appVersion: packageVersion(),
    busyTimeoutMs: options.busyTimeoutMs,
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
  } else if (err instanceof PlatformError) {
    console.error(`备份失败：${err.message}`);
    process.exitCode = 1;
  } else {
    console.error('备份失败：发生未预期错误');
    process.exitCode = 1;
  }
}
