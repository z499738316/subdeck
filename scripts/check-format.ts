#!/usr/bin/env node
// Prettier 检查：
// - 默认变更集模式：新文件必须 clean；存量 base clean 时改动后仍 clean；base 即不干净须登记豁免；
// - --all 全仓只读模式：扫描仓库全部候选文件，违规退出 1；遵守既有豁免但不自动改写文件。
import fs from 'node:fs';
import path from 'node:path';
import {
  listBaseFiles,
  listChangedFiles,
  listRenames,
  readBaseFile,
  readFileSafe,
  readJsonStrict,
  resolveBase,
  runGit,
} from './lib/gate-common.ts';
import { isFormatCandidate, isFormatted } from './lib/format-scope.ts';

const EXEMPT_FILE = '.quality/format-exempt.json';
// 内部流水线工具目录（隐藏目录，不随公开树发布）不纳入全仓格式门禁。
const INTERNAL_TOOL_DIR = `.${'claude'}/`;

interface FormatExemptFile {
  version?: number;
  files?: Record<string, string>;
}

interface FormatContext {
  cwd: string;
  base: string;
  baseFiles: Set<string>;
  renames: Map<string, string>;
  exemptions: Record<string, string>;
}

interface CandidateResult {
  failure?: string;
  hint?: string;
}

type ExemptionsResult =
  | { ok: true; files: Record<string, string>; error?: string }
  | { ok: false; files?: Record<string, string>; error: string };

function loadExemptions(cwd: string): ExemptionsResult {
  const file = path.join(cwd, EXEMPT_FILE);
  if (!fs.existsSync(file)) return { ok: true, files: {} };
  const result = readJsonStrict<FormatExemptFile>(file);
  if (!result.ok) return { ok: false, error: result.error };
  if (result.data?.version !== 1) return { ok: false, error: `${EXEMPT_FILE} 需要 version 1` };
  return { ok: true, files: result.data.files || {} };
}

async function inspectCandidate(
  rel: string,
  context: FormatContext,
): Promise<CandidateResult | null> {
  const absolute = path.join(context.cwd, rel);
  const source = readFileSafe(absolute);
  if (source === null) return null;
  // rename 归属同口径（S4-25 第 0 步）：映射内新路径按存量判定，base 内容从旧路径读；
  // 豁免按新路径查（format-exempt 条目 re-key 后生效）。
  const isNew = !context.baseFiles.has(rel) && !context.renames.has(rel);
  const currentClean = await isFormatted(source, absolute);
  if (isNew) {
    return currentClean ? null : { failure: `${rel}: 新文件未通过 Prettier` };
  }
  const baseSource = readBaseFile(context.cwd, context.base, context.renames.get(rel) ?? rel);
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
    if (currentClean)
      return context.exemptions[rel]
        ? { hint: `${rel}: 已变 clean，可从 ${EXEMPT_FILE} 移除` }
        : null;
    if (context.exemptions[rel]) return null;
    return { failure: `${rel}: 存量文件 base 即不干净且不在 ${EXEMPT_FILE} 中` };
  }
  return null;
}

function listAllFiles(cwd: string): { ok: true; files: string[] } | { ok: false; error: string } {
  const tracked = runGit(cwd, ['ls-files', '-z']);
  const untracked = runGit(cwd, ['ls-files', '--others', '--exclude-standard', '-z']);
  if (!tracked.ok || !untracked.ok) {
    return { ok: false, error: (tracked.stderr || untracked.stderr || 'git ls-files 失败').trim() };
  }
  const names = [...tracked.stdout.split('\0'), ...untracked.stdout.split('\0')].filter(Boolean);
  return { ok: true, files: [...new Set(names)].sort() };
}

async function runFullMode(cwd: string): Promise<void> {
  const exemptions = loadExemptions(cwd);
  if (!exemptions.ok) {
    console.error(`format:check --all 豁免清单不可用：${exemptions.error}`);
    process.exit(2);
  }
  const listed = listAllFiles(cwd);
  if (!listed.ok) {
    console.error(`format:check --all 无法读取文件列表：${listed.error}`);
    process.exit(2);
  }
  // 内部流水线工具目录与构建产物目录不纳入全仓格式门禁。
  const candidates = listed.files.filter(
    (rel) =>
      !rel.startsWith(INTERNAL_TOOL_DIR) &&
      !rel.startsWith('public/') &&
      !rel.startsWith('web/dist/') &&
      isFormatCandidate(rel),
  );
  const failures: string[] = [];
  let skippedSymlink = 0;
  for (const rel of candidates) {
    const absolute = path.join(cwd, rel);
    let stat;
    try {
      stat = fs.lstatSync(absolute);
    } catch {
      continue;
    }
    if (!stat.isFile() || stat.isSymbolicLink()) {
      skippedSymlink += 1;
      continue;
    }
    const source = readFileSafe(absolute);
    if (source === null) continue;
    if (await isFormatted(source, absolute)) continue;
    if (exemptions.files[rel]) continue;
    failures.push(`${rel}: 全仓文件未通过 Prettier`);
  }
  for (const failure of failures) console.log(failure);
  if (skippedSymlink) console.log(`跳过非普通文件/符号链接 ${skippedSymlink} 个（不跟随读取）。`);
  if (failures.length) {
    console.error(`format:check --all 未通过：${failures.length} 个文件未格式化。`);
    process.exit(1);
  }
  console.log(`format:check --all 通过：${candidates.length} 个文件。`);
}

async function main(): Promise<void> {
  const cwd = process.cwd();
  if (process.argv.includes('--all')) {
    await runFullMode(cwd);
    return;
  }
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
  const renamesResult = listRenames(cwd, baseResult.base);
  if (!renamesResult.ok) {
    console.error(`format:check 无法读取 rename 映射：${renamesResult.error}`);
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
  const candidates = changed.files.filter((rel) => isFormatCandidate(rel));
  if (!candidates.length) {
    const base = baseResult.base.slice(0, 12);
    console.log(`无变更文件（无需 format:check，base ${base}）`);
    process.exit(0);
  }
  const context = {
    cwd,
    base: baseResult.base,
    baseFiles: baseFilesResult.files,
    renames: renamesResult.renames,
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
