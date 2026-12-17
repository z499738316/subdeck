#!/usr/bin/env node
// 测试临时目录残留门禁（W3-5 AC-07）：
//   node scripts/check-tmp-residue.ts --record-baseline <file> [--tmp-root <dir>] [--prefix <p>...]
//   node scripts/check-tmp-residue.ts --baseline-file <file> [--run-id <id>] [--tmp-root <dir>]
//   node scripts/check-tmp-residue.ts --clean-history [--tmp-root <dir>] [--prefix <p>...] [--min-age-minutes <n>]
//   node scripts/check-tmp-residue.ts --help
// 无参数或既无 --baseline-file/--run-id 时打印用法并以 2 退出（不默认全量扫描）；
// 默认只判定本次运行新增（基线外）或带当前 runId 所有权的残留，非零退出阻断；
// 既有目录、其他 runId 的活动/并发目录与符号链接不误报、不删除；输出仅路径/类别；
// 历史清理需显式 --clean-history：只认带所有权标记、超过最小年龄（至少 1 分钟，默认 60）
// 的项目窄前缀目录；仅输出数量/类别。
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  cleanHistoricalResidue,
  formatHistoryCleanup,
  formatResidueReport,
  readBaselineFile,
  scanResidue,
  snapshotTmpDir,
  writeBaselineFile,
} from './lib/tmp-residue.ts';

const USAGE = [
  '用法：',
  '  check-tmp-residue --record-baseline <file> [--tmp-root <dir>] [--prefix <p>...]',
  '  check-tmp-residue --baseline-file <file> [--run-id <id>] [--tmp-root <dir>] [--prefix <p>...]',
  '  check-tmp-residue --clean-history [--tmp-root <dir>] [--prefix <p>...] [--min-age-minutes <n>]',
  '  check-tmp-residue --help',
  '说明：无参数不会默认扫描；检查模式必须提供 --baseline-file 或 --run-id（均缺时退出码 2）。',
  '      --clean-history 只清理带所有权标记、超过最小年龄（正整数分钟）的自建临时目录。',
].join('\n');

interface ParsedArgs {
  help: boolean;
  recordBaseline: string;
  baselineFile: string;
  cleanHistory: boolean;
  tmpRoot: string;
  runId: string;
  prefixes: string[];
  minAgeMinutes: string;
}

function parseArgs(argv: string[]): ParsedArgs | { error: string } {
  const args: ParsedArgs = {
    help: false,
    recordBaseline: '',
    baselineFile: '',
    cleanHistory: false,
    tmpRoot: os.tmpdir(),
    runId: '',
    prefixes: [],
    minAgeMinutes: '60',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const next = () => {
      const value = argv[i + 1];
      if (value === undefined) throw new Error(`${flag} 缺少参数`);
      i += 1;
      return value;
    };
    try {
      if (flag === '--help' || flag === '-h') args.help = true;
      else if (flag === '--record-baseline') args.recordBaseline = next();
      else if (flag === '--baseline-file') args.baselineFile = next();
      else if (flag === '--clean-history') args.cleanHistory = true;
      else if (flag === '--tmp-root') args.tmpRoot = next();
      else if (flag === '--run-id') args.runId = next();
      else if (flag === '--prefix') args.prefixes.push(next());
      else if (flag === '--min-age-minutes') args.minAgeMinutes = next();
      else return { error: `未知参数：${flag}` };
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) };
    }
  }
  return args;
}

function runRecord(args: ParsedArgs): number {
  const baseline = snapshotTmpDir(args.tmpRoot, args.prefixes);
  writeBaselineFile(args.recordBaseline, baseline);
  console.log(
    `[tmp-residue] 已记录基线：${baseline.entries.length} 个临时目录项` +
      `（前缀 ${baseline.prefixes.join(', ')}）`,
  );
  return 0;
}

function runCheck(args: ParsedArgs): number {
  let baselineEntries: string[] | null = null;
  let prefixes = args.prefixes;
  if (!args.baselineFile && !args.runId) {
    console.error('[tmp-residue] 需要 --baseline-file 或 --run-id（或 --record-baseline）');
    console.error(USAGE);
    return 2;
  }
  if (args.baselineFile) {
    const loaded = readBaselineFile(args.baselineFile);
    if (!loaded.ok) {
      console.error(`[tmp-residue] ${loaded.error}`);
      return 2;
    }
    baselineEntries = loaded.baseline.entries;
    if (!prefixes.length) prefixes = loaded.baseline.prefixes;
  }
  const report = scanResidue({
    tmpRoot: args.tmpRoot,
    baselineEntries,
    prefixes,
    runId: args.runId,
  });
  for (const line of formatResidueReport(report)) console.log(line);
  if (report.residue.length) {
    console.error(`[tmp-residue] 检测到 ${report.residue.length} 个测试临时目录残留`);
    return 1;
  }
  return 0;
}

function runHistory(args: ParsedArgs): number {
  if (!/^[1-9]\d*$/.test(args.minAgeMinutes)) {
    console.error('[tmp-residue] --min-age-minutes 必须是正整数（至少 1 分钟）');
    return 2;
  }
  const result = cleanHistoricalResidue({
    tmpRoot: args.tmpRoot,
    prefixes: args.prefixes,
    runId: args.runId,
    minAgeMs: Number(args.minAgeMinutes) * 60_000,
  });
  console.log(formatHistoryCleanup(result));
  // 历史清理是显式维护动作：失败只记录数量，不作为门禁失败。
  return 0;
}

function main(argv: string[]): number {
  const parsed = parseArgs(argv);
  if ('error' in parsed) {
    console.error(`[tmp-residue] ${parsed.error}`);
    return 2;
  }
  if (parsed.help) {
    console.log(USAGE);
    return 0;
  }
  if (parsed.recordBaseline) return runRecord(parsed);
  if (parsed.cleanHistory) return runHistory(parsed);
  return runCheck(parsed);
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))
) {
  process.exitCode = main(process.argv.slice(2));
}
