#!/usr/bin/env node
// 首屏 bundle 基线与 Recharts/CodeMirror 归属检查：node --no-warnings scripts/check-bundle-baseline.ts
// 先运行 npm run build:web；默认检查，--update 显式更新 .quality/bundle-baseline.json。
// 不加环境变量跳过/放宽阈值；输出只用仓库相对路径与体积。
import path from 'node:path';
import { BASELINE_RELATIVE_PATH, formatSummary, runBundleCheck } from './lib/bundle-baseline.ts';

interface CliOptions {
  root: string;
  update: boolean;
}

function parseArgs(argv: string[]): CliOptions {
  let update = false;
  let root = path.resolve(import.meta.dirname, '..');
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--update') {
      update = true;
    } else if (arg === '--root') {
      const value = argv[index + 1];
      if (!value) throw new Error('--root 需要目录参数');
      root = path.resolve(value);
      index += 1;
    } else {
      throw new Error(`未知参数：${arg}`);
    }
  }
  return { root, update };
}

function safeMessage(error: unknown, root: string): string {
  const message = error instanceof Error ? error.message : '未知错误';
  return message.split(path.resolve(root)).join('.');
}

function reportFailure(violations: string[]): number {
  console.error(`bundle 基线检查失败（${violations.length} 项）：`);
  for (const violation of violations) console.error(`- ${violation}`);
  return 1;
}

function main(): number {
  let root = process.cwd();
  try {
    const options = parseArgs(process.argv.slice(2));
    root = options.root;
    const result = runBundleCheck(options);
    for (const line of formatSummary(result)) console.log(line);
    if (result.violations.length) return reportFailure(result.violations);
    if (result.updated) {
      console.log(`已更新基线 ${BASELINE_RELATIVE_PATH}（请在变更说明中记录更新原因与前后对比）`);
    } else {
      console.log('bundle 基线检查通过');
    }
    return 0;
  } catch (error) {
    console.error(`bundle 基线检查无法执行：${safeMessage(error, root)}`);
    return 2;
  }
}

process.exitCode = main();
