#!/usr/bin/env node
// 变更集 Prettier 检查：
// - 新文件必须 clean；
// - 存量文件 base 为 clean 时，改动后必须仍 clean；
// - base 即不干净的文件必须在 .quality/format-exempt.json 中，v1 不检查其新增行格式。
import fs from 'node:fs';
import path from 'node:path';
import {
  listBaseFiles,
  listChangedFiles,
  readBaseFile,
  readFileSafe,
  readJsonStrict,
  resolveBase,
} from './lib/gate-common.js';
import { isFormatCandidate, isFormatted } from './lib/format-scope.js';

const EXEMPT_FILE = '.quality/format-exempt.json';

function loadExemptions(cwd) {
  const file = path.join(cwd, EXEMPT_FILE);
  if (!fs.existsSync(file)) return { ok: true, files: {} };
  const result = readJsonStrict(file);
  if (!result.ok) return { ok: false, error: result.error };
  if (result.data?.version !== 1) return { ok: false, error: `${EXEMPT_FILE} 需要 version 1` };
  return { ok: true, files: result.data.files || {} };
}

async function inspectCandidate(rel, context) {
  const absolute = path.join(context.cwd, rel);
  const source = readFileSafe(absolute);
  if (source === null) return null;
  const isNew = !context.baseFiles.has(rel);
  const currentClean = await isFormatted(source, absolute);
  if (isNew) {
    return currentClean ? null : { failure: `${rel}: 新文件未通过 Prettier` };
  }
  const baseSource = readBaseFile(context.cwd, context.base, rel);
  if (baseSource === null) {
    return currentClean ? null : { failure: `${rel}: 新文件未通过 Prettier` };
  }
  const baseClean = await isFormatted(baseSource, absolute);
  if (baseClean && !currentClean) {
    return {
      failure: `${rel}: 存量文件 base 为 clean，改动后未通过 Prettier`,
    };
  }
  if (!baseClean) {
    if (context.exemptions[rel]) {
      if (currentClean) return { hint: `${rel}: 已变 clean，可从 ${EXEMPT_FILE} 移除` };
      return null;
    }
    return { failure: `${rel}: 存量文件 base 即不干净且不在 ${EXEMPT_FILE} 中` };
  }
  return null;
}

async function main() {
  const cwd = process.cwd();
  const baseResult = resolveBase(cwd);
  if (!baseResult.ok) {
    console.error(`format:check 无法确定 base：${baseResult.error}`);
    process.exit(2);
  }
  const baseFilesResult = listBaseFiles(cwd, baseResult.base);
  if (!baseFilesResult.ok) {
    console.error(`format:check 无法读取 base 文件列表：${baseFilesResult.error}`);
    process.exit(2);
  }
  const changed = listChangedFiles(cwd, baseResult.base);
  if (!changed.ok) {
    console.error(`format:check 无法读取变更集：${changed.error}`);
    process.exit(2);
  }
  const exemptions = loadExemptions(cwd);
  if (!exemptions.ok) {
    console.error(`format:check 豁免清单不可用：${exemptions.error}`);
    process.exit(2);
  }
  const candidates = changed.files.filter((rel) =>
    isFormatCandidate(rel, !baseFilesResult.files.has(rel)),
  );
  if (!candidates.length) {
    const base = baseResult.base.slice(0, 12);
    console.log(`无变更文件（无需 format:check，base ${base}）`);
    process.exit(0);
  }
  const context = {
    cwd,
    base: baseResult.base,
    baseFiles: baseFilesResult.files,
    exemptions: exemptions.files,
  };
  const failures = [];
  const hints = [];
  for (const rel of candidates) {
    const result = await inspectCandidate(rel, context);
    if (result?.failure) failures.push(result.failure);
    if (result?.hint) hints.push(result.hint);
  }
  for (const failure of failures) console.log(failure);
  for (const hint of hints) console.log(`提示：${hint}`);
  if (failures.length) {
    console.error(`format:check 未通过：${failures.length} 个文件需要格式化（npm run format）。`);
    process.exit(1);
  }
  console.log(`format:check 通过：${candidates.length} 个文件。`);
}

main().catch((e) => {
  console.error(`format:check 执行异常：${e.message}`);
  process.exit(2);
});
