#!/usr/bin/env node
/*
 * 2.10.2 → 3.0 一次性迁移 CLI（B2-AC-03）。
 *
 * 用法：
 *   node scripts/migrate-2.10.2-to-3.0.js \
 *     --source-db <绝对路径> --key-file <绝对路径> --data-dir <绝对目标目录> \
 *     [--report <绝对文件>] [--busy-timeout <毫秒>]
 * 退出码：0 成功或同源幂等；1 预检/ETL/校验/key 失败；2 用法/路径参数错误。
 * 输出只含状态、计数与 SHA256 摘要，不含路径/密钥/原始数据值。
 */
import path from 'node:path';
import { UsageError, PlatformError } from '../src/platform/errors.js';
import { assertAllowedDataDirPath } from '../src/platform/database-file.js';
import { migrate2102To30 } from '../src/platform/migrator/migrator.js';
import type { MigrateSummary, MigratedSummary } from '../src/platform/migrator/migrator.js';

type Migrate2102CliOptions = {
  sourceDb: string;
  keyFile: string;
  dataDir: string;
  reportPath?: string;
  busyTimeoutMs?: number;
  allowDataRoot: boolean;
  help: boolean;
};

type Migrate2102CliResult = MigrateSummary &
  Partial<Omit<MigratedSummary, 'counts' | 'hashes'>> & {
    counts?: Record<string, number>;
    hashes?: Record<string, string | number>;
  };

const USAGE =
  '用法：node scripts/migrate-2.10.2-to-3.0.js --source-db <绝对路径> --key-file <绝对路径> --data-dir <绝对目录> [--report <绝对文件>] [--busy-timeout <毫秒>]';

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

function assertRequiredPaths(options: Migrate2102CliOptions): void {
  for (const [flag, value] of [
    ['--source-db', options.sourceDb],
    ['--key-file', options.keyFile],
    ['--data-dir', options.dataDir],
  ]) {
    if (!value) throw new UsageError(`缺少 ${flag}`);
    if (!path.isAbsolute(value)) throw new UsageError(`${flag} 必须是绝对路径`);
  }
  if (options.reportPath !== undefined && !path.isAbsolute(options.reportPath)) {
    throw new UsageError('--report 必须是绝对路径');
  }
}

function parseArgs(argv: string[]): Migrate2102CliOptions {
  const options: Migrate2102CliOptions = {
    sourceDb: '',
    keyFile: '',
    dataDir: '',
    reportPath: undefined,
    busyTimeoutMs: undefined,
    allowDataRoot: false,
    help: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else if (arg === '--source-db') {
      options.sourceDb = readValue(argv, index, '--source-db');
      index += 1;
    } else if (arg.startsWith('--source-db=')) {
      options.sourceDb = arg.slice('--source-db='.length);
    } else if (arg === '--key-file') {
      options.keyFile = readValue(argv, index, '--key-file');
      index += 1;
    } else if (arg.startsWith('--key-file=')) {
      options.keyFile = arg.slice('--key-file='.length);
    } else if (arg === '--allow-data-root') {
      options.allowDataRoot = true;
    } else if (arg === '--data-dir') {
      options.dataDir = readValue(argv, index, '--data-dir');
      index += 1;
    } else if (arg.startsWith('--data-dir=')) {
      options.dataDir = arg.slice('--data-dir='.length);
    } else if (arg === '--report') {
      options.reportPath = readValue(argv, index, '--report');
      index += 1;
    } else if (arg.startsWith('--report=')) {
      options.reportPath = arg.slice('--report='.length);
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
  assertRequiredPaths(options);
  return options;
}

function printResult(result: Migrate2102CliResult): void {
  console.log(`status=${result.status} source_sha256=${result.source_sha256}`);
  if (result.status === 'migrated') {
    const tables = Object.keys(result.counts ?? {}).length;
    console.log(`copy_tables=${tables} database_file=${result.database_file}`);
    const sets = Object.entries(result.hashes ?? {})
      .filter(([key]) => key.endsWith('_sha256'))
      .map(([key, value]) => `${key}=${String(value).slice(0, 12)}`);
    console.log(`set_digests=${sets.length}`);
  }
  if (result.report_path) console.log(`report=${path.basename(result.report_path)}`);
}

function main(argv: string[]): void {
  const options = parseArgs(argv);
  if (options.help) {
    console.log(USAGE);
    return;
  }
  try {
    // 与 db-migrate/db-restore 同口径：字面 + realpath 拒绝根//data/仓库 data/符号链接。
    assertAllowedDataDirPath(options.dataDir, {
      label: '--data-dir',
      allowDataRoot: options.allowDataRoot,
    });
  } catch (err) {
    if (err instanceof PlatformError) throw new UsageError(err.message);
    throw err;
  }
  const result: Migrate2102CliResult = migrate2102To30({
    sourceDb: options.sourceDb,
    keyFile: options.keyFile,
    dataDir: options.dataDir,
    reportPath: options.reportPath,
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
  } else if (err instanceof PlatformError) {
    console.error(`迁移失败：${err.message}`);
    process.exitCode = 1;
  } else {
    console.error('迁移失败：发生未预期错误');
    process.exitCode = 1;
  }
}
