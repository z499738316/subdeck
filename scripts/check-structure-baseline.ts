#!/usr/bin/env node
// 结构基线检查/更新（单一事实来源：.quality/structure-baseline.json）：
//   node scripts/check-structure-baseline.ts                # 只读校验（gate:dev），漂移非 0
//   node scripts/check-structure-baseline.ts --write        # 结构变化后更新基线（npm run baseline:sync）
//   node scripts/check-structure-baseline.ts --root <目录>   # 指定仓库根（测试夹具用）
// 只覆盖可自动推导的结构计数/清单；skip-baseline、公开树清单等人工确认项不在此脚本范围。
import fs from 'node:fs';
import path from 'node:path';
import {
  collectStructureBaseline,
  diffStructureBaseline,
  readStructureBaseline,
  REPO_ROOT,
  STRUCTURE_BASELINE_REL,
  writeStructureBaseline,
} from './lib/structure-baseline.ts';
import type { BaselineDiffItem } from './lib/structure-baseline.ts';

interface CliOptions {
  root: string;
  write: boolean;
}

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = { root: REPO_ROOT, write: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--write') options.write = true;
    else if (arg === '--root') {
      const value = argv[i + 1];
      if (!value) throw new Error('--root 需要目录参数');
      options.root = path.resolve(value);
      i += 1;
    } else throw new Error(`未知参数：${arg}`);
  }
  return options;
}

function describeValue(value: unknown): string {
  const text = JSON.stringify(value);
  if (text === undefined) return '(无)';
  return text.length > 160 ? `${text.slice(0, 157)}…` : text;
}

function printDiffs(diffs: BaselineDiffItem[]): void {
  for (const item of diffs.slice(0, 40)) {
    console.log(`  - ${item.key}: ${describeValue(item.before)} → ${describeValue(item.after)}`);
  }
  if (diffs.length > 40) console.log(`  …另外 ${diffs.length - 40} 项`);
}

function runWrite(root: string): number {
  const previous = safeRead(root);
  const baseline = writeStructureBaseline(root);
  const diffs = previous ? diffStructureBaseline(previous, baseline) : [];
  console.log(`[structure-baseline] 已更新 ${STRUCTURE_BASELINE_REL}（${diffs.length} 项变化）`);
  if (diffs.length) printDiffs(diffs);
  return 0;
}

function safeRead(root: string) {
  try {
    return readStructureBaseline(root);
  } catch {
    return null;
  }
}

function runCheck(root: string): number {
  const previous = safeRead(root);
  if (!previous) {
    console.error(
      `[structure-baseline] 缺少或无法解析 ${STRUCTURE_BASELINE_REL}；请运行 npm run baseline:sync`,
    );
    return 1;
  }
  const current = collectStructureBaseline(root);
  const diffs = diffStructureBaseline(previous, current);
  if (!diffs.length) {
    console.log(`[structure-baseline] 通过：${STRUCTURE_BASELINE_REL} 与当前结构一致`);
    return 0;
  }
  console.error(`[structure-baseline] 结构与基线不一致（${diffs.length} 项）：`);
  printDiffs(diffs);
  console.error('请运行 npm run baseline:sync 更新基线并检查差异后随改动提交。');
  return 1;
}

function main(): number {
  const options = parseArgs(process.argv.slice(2));
  if (!fs.existsSync(path.join(options.root, 'contracts/openapi.json'))) {
    console.error(
      `[structure-baseline] 根目录无效（缺少 contracts/openapi.json）：${options.root}`,
    );
    return 2;
  }
  return options.write ? runWrite(options.root) : runCheck(options.root);
}

try {
  process.exitCode = main();
} catch (error) {
  console.error(`[structure-baseline] 执行失败：${(error as Error).message}`);
  process.exitCode = 1;
}
