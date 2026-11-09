#!/usr/bin/env node
// 生成/更新 .quality/lint-baseline.json：按 base 快照统计每个文件的 error 规则计数。
// 这是显式命令；门禁内绝不自动更新基线。
import path from 'node:path';
import { ESLint } from 'eslint';
import {
  isExcludedPath,
  listBaseFiles,
  readBaseFile,
  resolveBase,
  writeJsonFile,
} from './lib/gate-common.js';

const LINTABLE = /\.(js|mjs|cjs)$/;

function countErrors(result) {
  const counts = {};
  for (const message of result.messages) {
    if (message.severity !== 2) continue;
    const rule = message.ruleId || 'fatal';
    counts[rule] = (counts[rule] || 0) + 1;
  }
  return counts;
}

async function main() {
  const cwd = process.cwd();
  const baseResult = resolveBase(cwd);
  if (!baseResult.ok) {
    console.error(`lint:baseline 无法确定 base：${baseResult.error}`);
    process.exit(2);
  }
  const baseFiles = listBaseFiles(cwd, baseResult.base);
  if (!baseFiles.ok) {
    console.error(`lint:baseline 无法读取 base 文件列表：${baseFiles.error}`);
    process.exit(2);
  }
  const files = [...baseFiles.files]
    .filter((rel) => LINTABLE.test(rel) && !isExcludedPath(rel))
    .sort();
  const eslint = new ESLint({ cwd, warnIgnored: false });
  const baseline = {};
  let scanned = 0;
  for (const rel of files) {
    const source = readBaseFile(cwd, baseResult.base, rel);
    if (source === null) continue;
    scanned += 1;
    const results = await eslint.lintText(source, { filePath: path.join(cwd, rel) });
    const result = results[0];
    if (!result) continue;
    const counts = countErrors(result);
    if (Object.keys(counts).length) baseline[rel] = counts;
  }
  const sorted = {};
  for (const rel of Object.keys(baseline).sort()) sorted[rel] = baseline[rel];
  writeJsonFile(path.join(cwd, '.quality/lint-baseline.json'), {
    version: 1,
    base: baseResult.base.slice(0, 12),
    generated_at: new Date().toISOString(),
    files: sorted,
  });
  console.log(
    `已生成 .quality/lint-baseline.json：扫描 ${scanned} 个文件，${Object.keys(sorted).length} 个文件有存量违规。`,
  );
  console.log('请 review 后提交；门禁不会自动更新基线。');
}

main().catch((e) => {
  console.error(`lint:baseline 执行异常：${e.message}`);
  process.exit(2);
});
