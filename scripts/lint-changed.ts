#!/usr/bin/env node
// 变更集 ESLint：相对门禁 base 的新增/修改/未跟踪文件一律 0 error，warning 只报告不阻断。
// 全仓 0 error 由 gate:dev 的 lint:all（eslint .）兜底；S3-5b 起不再有 lint 基线豁免。
// 导入环检查不受变更集限制：每次先对全图检查，任何环即失败（替代 import-x/no-cycle）。
// S3-6c 起同样全图生效：分层检查（.quality/layer-allowlist.json 只减不增）与关键规则禁用注释拦截。
// --no-eslint：只跑上述全图辅助检查（gate:dev 用，避开与 lint:all 重复扫描变更文件）。
import path from 'node:path';
import { ESLint } from 'eslint';
import { isExcludedPath, listChangedFiles, resolveBase } from './lib/gate-common.ts';
import { findImportCycles, formatCycleReport } from './lib/import-cycles.ts';
import { checkLayers, formatLayerReport } from './lib/layer-check.ts';
import { findDisableViolations, formatDisableReport } from './lib/disable-comments.ts';

const LINTABLE = /\.(js|mjs|cjs|ts|tsx)$/;
const SAMPLE_LIMIT = 5;

interface Failure {
  rel: string;
  rules: Record<string, number>;
  samples: ESLint.LintResult['messages'];
}

type LintContext = { cwd: string; base: string; files: string[] } | { error: string };

function evaluateResult(
  result: ESLint.LintResult,
  cwd: string,
): { failure: Failure | null; warnings: number } {
  const rel = path.relative(cwd, result.filePath).split(path.sep).join('/');
  const errors = result.messages.filter((message) => message.severity === 2);
  const warnings = result.messages.filter((message) => message.severity === 1).length;
  if (!errors.length) return { failure: null, warnings };
  const rules: Record<string, number> = {};
  for (const message of errors) {
    const rule = message.ruleId || 'fatal';
    rules[rule] = (rules[rule] || 0) + 1;
  }
  return { failure: { rel, rules, samples: errors.slice(0, SAMPLE_LIMIT) }, warnings };
}

function printReport(failures: Failure[], warnings: number, fileCount: number): void {
  for (const failure of failures) {
    const summary = Object.entries(failure.rules)
      .map(([rule, count]) => `${rule} ×${count}`)
      .join('，');
    console.log(`${failure.rel}: ${summary}`);
    for (const sample of failure.samples) {
      console.log(`  L${sample.line}:${sample.column} ${sample.message}`);
    }
  }
  if (warnings) console.log(`lint 警告：${warnings} 条（不阻断）。`);
  if (failures.length) {
    console.error(`lint 未通过：${failures.length} 个变更文件有 error（变更集要求 0 error）。`);
    process.exit(1);
  }
  console.log(`lint 通过：${fileCount} 个文件，0 error。`);
}

function loadContext(cwd: string): LintContext {
  const baseResult = resolveBase(cwd);
  if (!baseResult.ok) return { error: `lint 无法确定 base：${baseResult.error}` };
  const changed = listChangedFiles(cwd, baseResult.base);
  if (!changed.ok) return { error: `lint 无法读取变更集：${changed.error}` };
  const files = changed.files.filter((rel) => LINTABLE.test(rel) && !isExcludedPath(rel));
  return { cwd, base: baseResult.base, files };
}

function checkImportCycles(cwd: string): void {
  const report = formatCycleReport(findImportCycles(cwd));
  if (report.ok) return console.log(report.text);
  console.error(report.text);
  process.exit(1);
}

function checkLayerRules(cwd: string, base: string): void {
  const result = checkLayers(cwd, base);
  if (result.ok) return console.log(formatLayerReport(result));
  console.error(formatLayerReport(result));
  process.exit(1);
}

function checkDisableComments(cwd: string): void {
  const report = formatDisableReport(findDisableViolations(cwd));
  if (report.ok) return console.log(report.text);
  console.error(report.text);
  process.exit(1);
}

async function main(): Promise<void> {
  checkImportCycles(process.cwd());
  const context = loadContext(process.cwd());
  if ('error' in context) {
    console.error(context.error);
    process.exit(2);
  }
  checkLayerRules(context.cwd, context.base);
  checkDisableComments(context.cwd);
  if (process.argv.includes('--no-eslint')) {
    console.log('lint 辅助检查通过：导入环/分层/禁用注释 0 违规（ESLint 由 lint:all 全仓执行）。');
    return;
  }
  if (!context.files.length) {
    console.log(`无变更文件（无需 lint，base ${context.base.slice(0, 12)}）`);
    process.exit(0);
  }
  let results: ESLint.LintResult[];
  try {
    const eslint = new ESLint({ cwd: context.cwd, warnIgnored: false });
    results = await eslint.lintFiles(context.files);
  } catch (e) {
    console.error(`ESLint 执行失败：${e instanceof Error ? e.message : String(e)}`);
    process.exit(2);
  }
  results.sort((a, b) => a.filePath.localeCompare(b.filePath));
  const failures: Failure[] = [];
  let warnings = 0;
  for (const result of results) {
    const evaluated = evaluateResult(result, context.cwd);
    if (evaluated.failure) failures.push(evaluated.failure);
    warnings += evaluated.warnings;
  }
  printReport(failures, warnings, results.length);
}

main().catch((e) => {
  console.error(`lint 执行异常：${e.message}`);
  process.exit(2);
});
