#!/usr/bin/env node
/*
 * 备份校验 CLI（20261221132344-备份校验脚本固化）。
 *
 * 用法：npm run db:verify -- --bundle <绝对目录>
 *       （等价：node dist/scripts/db-backup-verify.js --bundle <绝对目录>）
 *       [--expect-table <表>...] [--min-rows <表=N>...]
 *       [--source-version <文字>] [--target-version <文字>] [--backup-note <文字>]
 *       [--write-summary <绝对路径>] [-h|--help]
 * 校验对象是 db-backup 产物目录；全程只读，唯一写行为是 --write-summary 目标
 * （必须为 bundle 之外的绝对路径；目标已存在时只允许覆盖本工具自己生成的汇总或空文件，
 * 其余一律退出 2 不写，防止手误覆盖生产文件；不带该参数时零写入）。
 * 退出码：0 全部通过；1 校验/断言失败（stderr 汇总全部失败项）；2 用法/路径错误。
 * stdout 为 key=value 行，只含 bundle 文件名；输出剥离控制字符，不含绝对路径、密钥值与密钥文件 SHA256。
 */
import fs from 'node:fs';
import path from 'node:path';
import { UsageError } from '../src/platform/errors.js';
import { oneLine, sanitize, verifyBackupBundle } from '../src/platform/backup-verify.js';
import type {
  VerifyAssertion,
  VerifySnapshotReport,
  VerifySummary,
} from '../src/platform/backup-verify.js';

type VerifyCliOptions = {
  bundleDir: string;
  assertions: VerifyAssertion[];
  sourceVersion: string;
  targetVersion: string;
  backupNote: string;
  writeSummary: string;
  help: boolean;
};

/** 汇总文件首行签名；--write-summary 覆盖守卫与写出共用同一常量。 */
const SUMMARY_HEADER = 'Subdeck 备份校验汇总';

const USAGE = [
  '用法：npm run db:verify -- --bundle <绝对目录> [选项]（等价：node dist/scripts/db-backup-verify.js …）',
  '  --bundle <绝对目录>           待校验的 db-backup 产物目录（必填）',
  '  --expect-table <表>           断言表存在，可重复',
  '  --min-rows <表>=<最小行数>    断言表行数下限，可重复',
  '  --source-version <文字>       仅写入汇总，不参与判定',
  '  --target-version <文字>       仅写入汇总，不参与判定',
  '  --backup-note <文字>          备份模式说明，仅写入汇总',
  '  --write-summary <绝对路径>    写人读汇总（须在 bundle 外；只覆盖本工具生成的汇总或空文件）',
  '  -h, --help                    显示本用法',
  '退出码：0 全部通过；1 校验/断言失败；2 用法/路径错误。',
].join('\n');

const TABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

function readValue(argv: string[], index: number, flag: string): string {
  const value = argv[index + 1];
  if (typeof value !== 'string' || value.length === 0 || value.startsWith('--')) {
    throw new UsageError(`${flag} 缺少参数值`);
  }
  return value;
}

function readFlagValue(argv: string[], index: number, arg: string, flag: string): string {
  if (arg === flag) return readValue(argv, index, flag);
  return arg.slice(flag.length + 1);
}

function assertTableName(value: string, flag: string): string {
  if (!TABLE_NAME.test(value)) throw new UsageError(`${flag} 表名只能包含字母、数字与下划线`);
  return value;
}

function parseMinRows(value: string): VerifyAssertion {
  const eq = value.indexOf('=');
  if (eq <= 0) throw new UsageError('--min-rows 格式必须为 <表>=<最小行数>');
  const table = assertTableName(value.slice(0, eq), '--min-rows');
  const rows = value.slice(eq + 1);
  if (!/^\d+$/.test(rows)) throw new UsageError('--min-rows 行数必须是非负整数');
  return { kind: 'min-rows', table, min: Number(rows) };
}

/** 返回下一个下标；`--flag value` 形态消费两个位置，`--flag=value` 消费一个。 */
function stageArg(options: VerifyCliOptions, argv: string[], index: number, arg: string): number {
  const consumed = arg.includes('=') ? 0 : 1;
  if (arg === '--bundle' || arg.startsWith('--bundle=')) {
    options.bundleDir = readFlagValue(argv, index, arg, '--bundle');
  } else if (arg === '--expect-table' || arg.startsWith('--expect-table=')) {
    const value = readFlagValue(argv, index, arg, '--expect-table');
    options.assertions.push({
      kind: 'expect-table',
      table: assertTableName(value, '--expect-table'),
    });
  } else if (arg === '--min-rows' || arg.startsWith('--min-rows=')) {
    options.assertions.push(parseMinRows(readFlagValue(argv, index, arg, '--min-rows')));
  } else if (arg === '--source-version' || arg.startsWith('--source-version=')) {
    options.sourceVersion = readFlagValue(argv, index, arg, '--source-version');
  } else if (arg === '--target-version' || arg.startsWith('--target-version=')) {
    options.targetVersion = readFlagValue(argv, index, arg, '--target-version');
  } else if (arg === '--backup-note' || arg.startsWith('--backup-note=')) {
    options.backupNote = readFlagValue(argv, index, arg, '--backup-note');
  } else if (arg === '--write-summary' || arg.startsWith('--write-summary=')) {
    options.writeSummary = readFlagValue(argv, index, arg, '--write-summary');
  } else {
    throw new UsageError('存在未知参数');
  }
  return index + consumed;
}

function parseArgs(argv: string[]): VerifyCliOptions {
  const options: VerifyCliOptions = {
    bundleDir: '',
    assertions: [],
    sourceVersion: '',
    targetVersion: '',
    backupNote: '',
    writeSummary: '',
    help: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') options.help = true;
    else index = stageArg(options, argv, index, arg);
  }
  if (options.help) return options;
  if (!options.bundleDir) throw new UsageError('缺少 --bundle');
  if (!path.isAbsolute(options.bundleDir)) throw new UsageError('--bundle 必须是绝对路径');
  if (options.writeSummary && !path.isAbsolute(options.writeSummary)) {
    throw new UsageError('--write-summary 必须是绝对路径');
  }
  return options;
}

/** bundle 必须是已存在的普通目录（拒绝符号链接）；返回 realpath 供汇总目标比较。 */
function assertBundleDir(bundleDir: string): string {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(bundleDir);
  } catch {
    throw new UsageError('--bundle 目录不存在');
  }
  if (stat.isSymbolicLink()) throw new UsageError('--bundle 不能是符号链接');
  if (!stat.isDirectory()) throw new UsageError('--bundle 必须是目录');
  return fs.realpathSync(bundleDir);
}

function insideDir(candidate: string, dir: string): boolean {
  return candidate === dir || candidate.startsWith(`${dir}${path.sep}`);
}

/** 已存在目标是否为本工具生成的汇总：只读前 256 字节比对首行签名与第二行 `bundle: ` 前缀。 */
function isOwnSummary(target: string): boolean {
  let fd: number;
  try {
    fd = fs.openSync(target, 'r');
  } catch {
    return false;
  }
  try {
    const buf = Buffer.alloc(256);
    const read = fs.readSync(fd, buf, 0, buf.length, 0);
    const [first, second] = buf.subarray(0, read).toString('utf8').split('\n');
    return first === SUMMARY_HEADER && typeof second === 'string' && second.startsWith('bundle: ');
  } finally {
    fs.closeSync(fd);
  }
}

/** --write-summary 目标：绝对路径、父目录已存在、位于 bundle 之外；只覆盖空文件或本工具生成的汇总。 */
function resolveSummaryTarget(summaryPath: string, bundleDir: string): string {
  if (!summaryPath) return '';
  const resolved = path.resolve(summaryPath);
  let parentReal: string;
  try {
    parentReal = fs.realpathSync(path.dirname(resolved));
  } catch {
    throw new UsageError('--write-summary 的父目录不存在');
  }
  if (!fs.statSync(parentReal).isDirectory()) {
    throw new UsageError('--write-summary 的父目录不是目录');
  }
  const target = path.join(parentReal, path.basename(resolved));
  if ([resolved, target].some((candidate) => insideDir(candidate, bundleDir))) {
    throw new UsageError('--write-summary 不能落在校验对象 bundle 内');
  }
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(target);
  } catch {
    return target;
  }
  if (stat.isSymbolicLink()) throw new UsageError('--write-summary 目标不能是符号链接');
  if (!stat.isFile()) throw new UsageError('--write-summary 目标已是目录');
  if (stat.size > 0 && !isOwnSummary(target)) {
    throw new UsageError('--write-summary 目标已存在且不是本工具生成的汇总，拒绝覆盖');
  }
  return target;
}

function totalRows(rowCounts: Record<string, number>): number {
  return Object.values(rowCounts).reduce((total, count) => total + count, 0);
}

function lastMigrationVersion(migrations: VerifySnapshotReport['migrations'] | undefined): string {
  if (!migrations || migrations.length === 0) return '-';
  return String(migrations[migrations.length - 1].version);
}

function keyState(summary: VerifySummary): string {
  if (summary.key_present === null) return 'unknown';
  if (!summary.key_present) return summary.key_ok ? 'absent' : 'fail';
  return summary.key_ok ? 'ok' : 'fail';
}

function assertionState(summary: VerifySummary): string {
  if (summary.assertions_ok === null) return 'none';
  if (summary.assertions_ok) return 'pass';
  return summary.issues.some((issue) => issue.code === 'VERIFY_ASSERT_SKIPPED')
    ? 'skipped'
    : 'fail';
}

/** 输出边界：stdout/stderr/汇总的每一行都剥离控制字符（含换行），退出码仍是准绳。 */
function emit(line: string): void {
  console.log(sanitize(line));
}

function emitError(line: string): void {
  console.error(sanitize(line));
}

function resultLines(summary: VerifySummary): string[] {
  const rows = summary.snapshot;
  const counts = rows?.row_counts;
  return [
    `bundle=${summary.bundle}`,
    `result=${summary.ok ? 'pass' : 'fail'}`,
    `manifest=${summary.manifest_ok ? 'ok' : 'fail'} db=${summary.db_ok ? 'ok' : 'fail'}`,
    `integrity=${oneLine(rows?.integrity ?? '-')} foreign_keys=${oneLine(rows?.foreign_keys ?? '-')}`,
    `tables=${counts ? Object.keys(counts).length : '-'} rows=${counts ? totalRows(counts) : '-'}`,
    `migrations=${rows?.migrations ? rows.migrations.length : '-'} last_version=${lastMigrationVersion(rows?.migrations)}`,
    `key_present=${summary.key_present ?? 'unknown'} key=${keyState(summary)}`,
    `sums=${summary.sums_ok ? 'ok' : 'fail'} entries=${summary.sums_entries}`,
    `assertions=${assertionState(summary)}`,
    `issues=${summary.issues.length}`,
  ];
}

function summaryLines(summary: VerifySummary, options: VerifyCliOptions): string[] {
  const rows = summary.snapshot;
  const counts = rows?.row_counts;
  const keyText =
    summary.key_present === null
      ? '未知（manifest 未通过）'
      : summary.key_present
        ? summary.key_ok
          ? '存在且与 manifest 一致'
          : '异常'
        : summary.key_ok
          ? '无密钥（manifest 标记，无密文库）'
          : '异常';
  return [
    SUMMARY_HEADER,
    `bundle: ${summary.bundle}`,
    `校验时间: ${new Date().toISOString()}`,
    `结果: ${summary.ok ? '通过' : '未通过'}`,
    `manifest: ${summary.manifest_ok ? '通过' : '未通过'}`,
    `数据库字节数/SHA256: ${summary.db_ok ? '与 manifest 一致' : '不一致'}`,
    `integrity_check: ${rows ? oneLine(rows.integrity) : '未执行'}`,
    `外键检查: ${rows ? oneLine(rows.foreign_keys) : '未执行'}`,
    `表数量: ${counts ? Object.keys(counts).length : '-'}；行数合计: ${counts ? totalRows(counts) : '-'}`,
    `迁移条数: ${rows?.migrations ? rows.migrations.length : '-'}；末位版本: ${lastMigrationVersion(rows?.migrations)}`,
    `secret.key: ${keyText}`,
    `SHA256SUMS: ${summary.sums_ok ? `复核 ${summary.sums_entries} 条，一致` : '存在不符条目'}`,
    `断言: ${assertionState(summary)}`,
    `源版本: ${options.sourceVersion || '未提供'}`,
    `目标版本: ${options.targetVersion || '未提供'}`,
    `备份模式: ${options.backupNote || '未提供'}`,
    ...(summary.issues.length > 0
      ? ['失败项:', ...summary.issues.map((issue) => `- ${issue.code}: ${issue.message}`)]
      : []),
  ];
}

function writeSummary(target: string, lines: string[]): void {
  fs.writeFileSync(target, `${lines.map(sanitize).join('\n')}\n`, { mode: 0o600 });
  fs.chmodSync(target, 0o600);
}

function main(argv: string[]): number {
  const options = parseArgs(argv);
  if (options.help) {
    for (const line of USAGE.split('\n')) emit(line);
    return 0;
  }
  const bundleDir = assertBundleDir(options.bundleDir);
  const summaryPath = resolveSummaryTarget(options.writeSummary, bundleDir);
  const summary = verifyBackupBundle({ bundleDir, assertions: options.assertions });
  for (const line of resultLines(summary)) emit(line);
  let writeError: string | null = null;
  if (summaryPath) {
    try {
      writeSummary(summaryPath, summaryLines(summary, options));
      emit(`summary=${path.basename(summaryPath)}`);
    } catch {
      writeError = '--write-summary 目标不可写（汇总文件未生成）';
    }
  }
  if (!summary.ok) {
    for (const issue of summary.issues) emitError(`- ${issue.code}: ${issue.message}`);
  }
  if (writeError) emitError(`用法错误：${writeError}`);
  if (!summary.ok) return 1;
  return writeError ? 2 : 0;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (err) {
  if (err instanceof UsageError) {
    emitError(`用法错误：${err.message}`);
    for (const line of USAGE.split('\n')) emitError(line);
    process.exitCode = 2;
  } else {
    emitError('校验失败：发生未预期错误');
    process.exitCode = 1;
  }
}
