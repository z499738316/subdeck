#!/usr/bin/env node
// skip 基线检查门禁（W3-5 AC-08）：
//   node scripts/check-skip-baseline.ts                 # 校验源码静态跳过（test/e2e/web 测试）与 .quality/skip-baseline.json 一致
//   node scripts/check-skip-baseline.ts --write         # 显式更新基线（需 review 提交）
//   node scripts/check-skip-baseline.ts --suite <files...>  # 运行目标套件并要求 0 skip
// 输出只包含文件/用例名/条件，不输出环境值或密钥。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runNodeTestFiles, zeroSkipFailure } from './lib/controlled-suites.ts';
import {
  compareSkipBaseline,
  mergeBaselineMetadata,
  readSkipBaseline,
  scanSkipSources,
  SKIP_BASELINE_FILE,
  writeSkipBaseline,
} from './lib/skip-baseline.ts';

interface Args {
  write: boolean;
  suiteMode: boolean;
  suites: string[];
}

function parseArgs(argv: string[]): Args | { error: string } {
  const args: Args = { write: false, suiteMode: false, suites: [] };
  let collectingSuite = false;
  for (const item of argv) {
    if (item === '--write') {
      args.write = true;
      collectingSuite = false;
    } else if (item === '--suite') {
      collectingSuite = true;
      args.suiteMode = true;
    } else if (item.startsWith('--')) {
      return { error: `未知参数：${item}` };
    } else if (collectingSuite) {
      args.suites.push(item);
    } else {
      return { error: `未知参数：${item}` };
    }
  }
  return args;
}

function runSuiteCheck(root: string, suites: string[]): number | Promise<number> {
  if (!suites.length) {
    console.error('[skip-baseline] --suite 需要至少一个测试文件');
    return 2;
  }
  const files = suites.map((item) => {
    const full = path.resolve(root, item);
    return path.relative(root, full).split(path.sep).join('/');
  });
  for (const rel of files) {
    if (!fs.existsSync(path.join(root, rel))) {
      console.error(`[skip-baseline] 测试文件不存在：${rel}`);
      return 2;
    }
  }
  return runNodeTestFiles({ cwd: root, files, concurrency: 1 }).then((result) => {
    const failure = zeroSkipFailure(result.summary);
    if (result.code !== 0 || failure) {
      console.error(`[skip-baseline] 目标套件校验失败：${failure || `退出码 ${result.code}`}`);
      return 1;
    }
    const summary = result.summary;
    console.log(
      `[skip-baseline] 目标套件 0 skip：tests=${summary?.tests ?? 0} pass=${summary?.pass ?? 0}（${files.join(', ')}）`,
    );
    return 0;
  });
}

function main(argv: string[]): number | Promise<number> {
  const root = process.cwd();
  const parsed = parseArgs(argv);
  if ('error' in parsed) {
    console.error(`[skip-baseline] ${parsed.error}`);
    return 2;
  }
  if (parsed.suiteMode) return runSuiteCheck(root, parsed.suites);
  const scanned = scanSkipSources(root);
  if (scanned.onlyViolations.length) {
    for (const item of scanned.onlyViolations) console.error(`[skip-baseline] 禁止 .only：${item}`);
    return 1;
  }
  const file = path.join(root, SKIP_BASELINE_FILE);
  if (parsed.write) {
    const old = readSkipBaseline(file);
    const entries = mergeBaselineMetadata(scanned.entries, old.ok ? old.baseline.entries : []);
    writeSkipBaseline(file, entries);
    console.log(
      `[skip-baseline] 已写入基线：扫描 ${scanned.filesScanned} 个文件，${entries.length} 条跳过登记`,
    );
    return 0;
  }
  const baseline = readSkipBaseline(file);
  if (!baseline.ok) {
    console.error(`[skip-baseline] ${baseline.error}`);
    return 2;
  }
  const compared = compareSkipBaseline(scanned.entries, baseline.baseline.entries);
  if (!compared.ok) {
    for (const problem of compared.problems) console.error(`[skip-baseline] ${problem}`);
    console.error(
      `[skip-baseline] 跳过基线与源码不一致：${compared.problems.length} 个问题（如为预期变更请显式更新基线并说明原因）`,
    );
    return 1;
  }
  const totalSkips = scanned.entries.reduce((sum, item) => sum + item.count, 0);
  console.log(
    `[skip-baseline] 通过：${scanned.entries.length} 条登记（共 ${totalSkips} 处条件跳过），扫描 ${scanned.filesScanned} 个文件`,
  );
  return 0;
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))
) {
  const result = main(process.argv.slice(2));
  process.exitCode = result instanceof Promise ? await result : result;
}
