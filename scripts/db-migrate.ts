#!/usr/bin/env node
/*
 * 3.0 数据库初始化/迁移 CLI（B2-AC-02）。
 *
 * 用法：node scripts/db-migrate.js apply --data-dir <绝对临时目录> [--migrations <目录>] [--busy-timeout <ms>]
 * 退出码：0 成功/幂等；1 迁移/校验/key/数据目录锁占用失败；2 用法/路径错误。
 * 输出只含 version_name 与计数，不含绝对路径/密钥/SQL/数据值。
 */
import fs from 'node:fs';
import path from 'node:path';
import { UsageError, PlatformError } from '../src/platform/errors.js';
import { assertAllowedDataDirPath } from '../src/platform/database-file.js';
import { initDb } from '../src/platform/db.js';
import type { InitDbResult } from '../src/platform/db.js';

type MigrateCliOptions = {
  dataDir?: string;
  migrationsDir?: string;
  busyTimeoutMs?: number;
  allowDataRoot?: boolean;
  help?: boolean;
};

const USAGE =
  '用法：node scripts/db-migrate.js apply --data-dir <绝对目录> [--migrations <目录>] [--busy-timeout <毫秒>]';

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

function parseArgs(argv: string[]): MigrateCliOptions {
  if (argv[0] === '--help' || argv[0] === '-h') return { help: true };
  if (argv[0] !== 'apply') throw new UsageError('仅支持 apply 子命令');
  const options: MigrateCliOptions = {
    dataDir: '',
    migrationsDir: undefined,
    busyTimeoutMs: undefined,
    allowDataRoot: false,
  };
  for (let index = 1; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--allow-data-root') {
      options.allowDataRoot = true;
    } else if (arg === '--data-dir') {
      options.dataDir = readValue(argv, index, '--data-dir');
      index += 1;
    } else if (arg.startsWith('--data-dir=')) {
      options.dataDir = arg.slice('--data-dir='.length);
    } else if (arg === '--migrations') {
      options.migrationsDir = readValue(argv, index, '--migrations');
      index += 1;
    } else if (arg.startsWith('--migrations=')) {
      options.migrationsDir = arg.slice('--migrations='.length);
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
  if (!options.dataDir) throw new UsageError('缺少 --data-dir');
  return options;
}

function assertDataDirAllowed(dataDir: string, allowDataRoot = false): void {
  if (!path.isAbsolute(dataDir)) throw new UsageError('--data-dir 必须是绝对路径');
  try {
    // 字面路径 + realpath 同查：拒符号链接/根//data/仓库 data（解析后也不能绕过）。
    assertAllowedDataDirPath(dataDir, { label: '--data-dir', allowDataRoot });
  } catch (err) {
    if (err instanceof PlatformError) throw new UsageError(err.message);
    throw err;
  }
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** 生命周期锁被其他迁移/恢复短暂持有时按 busy_timeout 等待重试；服务常驻占用则在超时后明确失败。 */
function openMigrateConnection(options: MigrateCliOptions): InitDbResult {
  const waitMs = options.busyTimeoutMs ?? 5000;
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      return initDb({
        dataDir: options.dataDir,
        migrationsDir: options.migrationsDir,
        busyTimeoutMs: options.busyTimeoutMs,
        allowDataRoot: options.allowDataRoot,
        holdLifecycleLock: true,
        lifecycleLockRole: 'migrate',
      });
    } catch (err) {
      if (err instanceof PlatformError && err.code === 'DATA_DIR_BUSY' && Date.now() < deadline) {
        sleepSync(25);
        continue;
      }
      throw err;
    }
  }
}

function printResult(result: InitDbResult): void {
  for (const entry of result.applied) console.log(`applied ${entry.version}_${entry.name}`);
  for (const entry of result.skipped) console.log(`skipped ${entry.version}_${entry.name}`);
  console.log(`applied=${result.applied.length} skipped=${result.skipped.length}`);
}

function main(argv: string[]): void {
  const options = parseArgs(argv);
  if (options.help) {
    console.log(USAGE);
    return;
  }
  if (!options.dataDir) throw new UsageError('缺少 --data-dir');
  assertDataDirAllowed(options.dataDir, options.allowDataRoot);
  if (options.migrationsDir !== undefined) {
    if (!path.isAbsolute(options.migrationsDir))
      throw new UsageError('--migrations 必须是绝对路径');
    if (
      !fs.existsSync(options.migrationsDir) ||
      !fs.statSync(options.migrationsDir).isDirectory()
    ) {
      throw new UsageError('--migrations 必须是已存在的目录');
    }
  }
  const result = openMigrateConnection(options);
  try {
    printResult(result);
  } finally {
    try {
      result.db.close();
    } finally {
      result.lifecycleLock?.release();
    }
  }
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
