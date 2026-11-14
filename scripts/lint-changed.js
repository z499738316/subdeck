#!/usr/bin/env node
// 变更集 ESLint：新文件 0 error；存量文件按 .quality/lint-baseline.json 的
// “文件 + 规则”计数抑制，当前计数不得超过基线。warning 只报告不阻断。
// 导入环检查不受变更集限制：每次先对全图检查，任何环即失败（替代 import-x/no-cycle）。
import path from 'node:path';
import { ESLint } from 'eslint';
import {
  isExcludedPath,
  listBaseFiles,
  listChangedFiles,
  readBaseFile,
  readBaseJson,
  readJsonStrict,
  resolveBase,
} from './lib/gate-common.js';
import { findImportCycles, formatCycleReport } from './lib/import-cycles.js';

const LINTABLE = /\.(js|mjs|cjs|ts|tsx)$/;
const BASELINE_FILE = '.quality/lint-baseline.json';
const BOOTSTRAP_ENV = 'LINT_BASELINE_BOOTSTRAP';

function countErrors(result) {
  const counts = {};
  const samples = {};
  for (const message of result.messages) {
    if (message.severity !== 2) continue;
    const rule = message.ruleId || 'fatal';
    counts[rule] = (counts[rule] || 0) + 1;
    if (!samples[rule]) samples[rule] = [];
    if (samples[rule].length < 5) samples[rule].push(message);
  }
  return { counts, samples };
}

function evaluateResult(result, context) {
  const rel = path.relative(context.cwd, result.filePath).split(path.sep).join('/');
  const { counts, samples } = countErrors(result);
  const isNew = !context.baseFiles.has(rel);
  const allowed = isNew ? {} : context.baselineFiles[rel] || {};
  const failures = [];
  const hints = [];
  for (const [rule, actual] of Object.entries(counts)) {
    const limit = allowed[rule] || 0;
    if (actual > limit) failures.push({ rel, rule, actual, limit, samples: samples[rule] });
  }
  if (!isNew) {
    for (const [rule, limit] of Object.entries(allowed)) {
      const actual = counts[rule] || 0;
      if (actual < limit) hints.push(`${rel}: ${rule} ${actual} < 基线 ${limit}`);
    }
  }
  const warnings = result.messages.filter((message) => message.severity === 1).length;
  return { failures, hints, warnings };
}

function printReport(failures, hints, warnings, fileCount) {
  for (const failure of failures) {
    console.log(
      `${failure.rel}: 规则 ${failure.rule} 实际 ${failure.actual} > 允许 ${failure.limit}`,
    );
    for (const sample of failure.samples || []) {
      console.log(`  L${sample.line}:${sample.column} ${sample.message}`);
    }
  }
  if (hints.length) {
    console.log(
      `提示：${hints.length} 项低于基线，可运行 npm run lint:baseline 下调（需 review）。`,
    );
    for (const hint of hints.slice(0, 10)) console.log(`  ${hint}`);
  }
  if (warnings) console.log(`lint 警告：${warnings} 条（不阻断）。`);
  if (failures.length) {
    console.error(`lint 未通过：${failures.length} 项新增违规（基线 ${BASELINE_FILE}）。`);
    process.exit(1);
  }
  console.log(`lint 通过：${fileCount} 个文件，0 新增违规。`);
}

function compareBaselineCounts(baseFiles, workFiles, changedFiles) {
  const raises = [];
  for (const rel of changedFiles) {
    const before = baseFiles[rel] || {};
    const after = workFiles[rel] || {};
    for (const [rule, count] of Object.entries(after)) {
      const prev = before[rule] || 0;
      if (count > prev) raises.push(`${rel}: ${rule} ${prev} -> ${count}`);
    }
  }
  return raises;
}

// 基线一律以 base 快照为准；只有 base 中尚无基线、且本次变更新增了基线文件时，
// 才进入显式 bootstrap 读取工作区版本（并打印审计提示、随后核对不得高于 base 实际违规）。
function loadBaseline(cwd, base, changedFiles) {
  const fromBase = readBaseJson(cwd, base, BASELINE_FILE);
  if (fromBase.ok) {
    const work = readJsonStrict(path.join(cwd, BASELINE_FILE));
    if (work.ok) {
      const raises = compareBaselineCounts(
        fromBase.data?.files || {},
        work.data?.files || {},
        changedFiles,
      );
      if (raises.length) {
        console.error(
          `警告：工作区 ${BASELINE_FILE} 相比 base 抬高了 ${raises.length} 处计数；门禁按 base 基线执行，不采用抬高后的值。`,
        );
        for (const line of raises.slice(0, 5)) console.error(`  ${line}`);
        if (raises.length > 5) console.error(`  …另有 ${raises.length - 5} 处`);
      }
    }
    return { ok: true, data: fromBase.data, source: 'base' };
  }
  if (!fromBase.missing) return { ok: false, error: fromBase.error };
  const work = readJsonStrict(path.join(cwd, BASELINE_FILE));
  if (!work.ok) {
    return {
      ok: false,
      error:
        `base ${base.slice(0, 12)} 中无 ${BASELINE_FILE}，且工作区基线不可用（${work.error}）；` +
        '请运行 npm run lint:baseline 生成并提交。',
    };
  }
  const inChange = changedFiles.includes(BASELINE_FILE);
  const forced = process.env[BOOTSTRAP_ENV] === '1';
  if (!inChange && !forced) {
    return {
      ok: false,
      error:
        `base ${base.slice(0, 12)} 中无 ${BASELINE_FILE}；首次建立基线需把该文件加入本次变更，` +
        `或显式设置 ${BOOTSTRAP_ENV}=1。`,
    };
  }
  console.error(
    `!! 基线引导（bootstrap）：base ${base.slice(0, 12)} 无 ${BASELINE_FILE}，` +
      '本次变更新增该文件，改用工作区版本；随后会核对存量变更文件的基线不得高于 base 实际违规。',
  );
  return { ok: true, data: work.data, source: 'worktree-bootstrap' };
}

function loadContext(cwd) {
  const baseResult = resolveBase(cwd);
  if (!baseResult.ok) return { error: `lint 无法确定 base：${baseResult.error}` };
  const changed = listChangedFiles(cwd, baseResult.base);
  if (!changed.ok) return { error: `lint 无法读取变更集：${changed.error}` };
  const files = changed.files.filter((rel) => LINTABLE.test(rel) && !isExcludedPath(rel));
  if (!files.length) return { empty: true, base: baseResult.base };
  const baselineResult = loadBaseline(cwd, baseResult.base, changed.files);
  if (!baselineResult.ok) return { error: `lint 基线不可用：${baselineResult.error}` };
  if (baselineResult.data?.version !== 1) {
    return { error: `lint 基线版本不支持：${BASELINE_FILE} 需要 version 1` };
  }
  const baseFilesResult = listBaseFiles(cwd, baseResult.base);
  if (!baseFilesResult.ok) {
    return { error: `lint 无法读取 base 文件列表：${baseFilesResult.error}` };
  }
  return {
    cwd,
    base: baseResult.base,
    files,
    changedFiles: changed.files,
    baseFiles: baseFilesResult.files,
    baselineFiles: baselineResult.data.files || {},
    baselineSource: baselineResult.source,
  };
}

// bootstrap 时核对存量变更文件：工作区基线允许的计数不得高于 base 实际违规，否则会掩盖新增问题。
async function verifyBootstrapBaseline(eslint, context) {
  if (context.baselineSource !== 'worktree-bootstrap') {
    return { touched: 0, problems: [] };
  }
  const touched = context.files.filter((rel) => context.baseFiles.has(rel));
  const problems = [];
  for (const rel of touched) {
    const baseSource = readBaseFile(context.cwd, context.base, rel);
    if (baseSource === null) continue;
    const results = await eslint.lintText(baseSource, { filePath: path.join(context.cwd, rel) });
    const baseCounts = countErrors(results[0] || { messages: [] }).counts;
    const allowed = context.baselineFiles[rel] || {};
    for (const [rule, count] of Object.entries(allowed)) {
      const actual = baseCounts[rule] || 0;
      if (count > actual) {
        problems.push(`${rel}: ${rule} 基线允许 ${count} > base 实际 ${actual}`);
      }
    }
  }
  return { touched: touched.length, problems };
}

function checkImportCycles(cwd) {
  const report = formatCycleReport(findImportCycles(cwd));
  if (report.ok) return console.log(report.text);
  console.error(report.text);
  process.exit(1);
}

async function main() {
  checkImportCycles(process.cwd());
  const context = loadContext(process.cwd());
  if (context.error) {
    console.error(context.error);
    process.exit(2);
  }
  if (context.empty) {
    console.log(`无变更文件（无需 lint，base ${context.base.slice(0, 12)}）`);
    process.exit(0);
  }
  let results;
  try {
    const eslint = new ESLint({ cwd: context.cwd, warnIgnored: false });
    const bootstrapCheck = await verifyBootstrapBaseline(eslint, context);
    if (bootstrapCheck.problems.length) {
      console.error('基线引导校验失败：工作区基线高于 base 实际违规，可能掩盖本次新增问题。');
      for (const problem of bootstrapCheck.problems.slice(0, 10)) console.error(`  ${problem}`);
      console.error('请重新运行 npm run lint:baseline，生成与 base 一致的基线。');
      process.exit(2);
    }
    if (context.baselineSource === 'worktree-bootstrap') {
      console.error(`基线引导校验通过：核对 ${bootstrapCheck.touched} 个存量变更文件。`);
    }
    results = await eslint.lintFiles(context.files);
  } catch (e) {
    console.error(`ESLint 执行失败：${e.message}`);
    process.exit(2);
  }
  results.sort((a, b) => a.filePath.localeCompare(b.filePath));
  const failures = [];
  const hints = [];
  let warnings = 0;
  for (const result of results) {
    const evaluated = evaluateResult(result, context);
    failures.push(...evaluated.failures);
    hints.push(...evaluated.hints);
    warnings += evaluated.warnings;
  }
  printReport(failures, hints, warnings, results.length);
}

main().catch((e) => {
  console.error(`lint 执行异常：${e.message}`);
  process.exit(2);
});
