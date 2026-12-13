#!/usr/bin/env node
// 变更集文件/函数规模门禁。
// 用法：
//   node scripts/check-size.ts         # 变更集，失败退出 1
//   node scripts/check-size.ts --all   # 全仓只读报告，不阻断
// base：GATE_BASE_REF -> merge-base HEAD origin/main -> HEAD；拿不到 base 时失败关闭（exit 2）。
// 非 --all 模式先做 size-exempt 防放大（scripts/lib/size-exempt-guard.ts），不受变更集限制。
import path from 'node:path';
import {
  countLines,
  isExcludedPath,
  listBaseFiles,
  listChangedFiles,
  listRenames,
  readBaseFile,
  readFileSafe,
  readJsonSafe,
  resolveBase,
  runGit,
} from './lib/gate-common.ts';
import { overlaps, parseAddedRanges, parseFunctions } from './lib/function-size.ts';
import { checkExemptGrowth } from './lib/size-exempt-guard.ts';

const ROOT = process.cwd();
const FUNCTION_MAX = 60;
// S6-7b（2026-11-25）起 render 上限由 80 收紧为 60，与单函数统一取严（用户裁决方案 A）。
const RENDER_MAX = 60;
// 新文件与存量文件使用不同阈值：规范允许存量 600 行后端文件存在，但不能越线。
const LIMITS: Record<string, { newCap: number; existingCap: number }> = {
  backend: { newCap: 400, existingCap: 600 },
  'frontend-page': { newCap: 400, existingCap: 600 },
  'frontend-component': { newCap: 300, existingCap: 400 },
  'frontend-lib': { newCap: 400, existingCap: 400 },
  css: { newCap: 800, existingCap: 800 },
  // tooling 是独立的全局流水线工具（部署时安装到 /opt），不属于应用后端；
  // 单独给出 1600 行上限，避免把工具类文件塞进 size-exempt 绕过新增文件严判。
  tooling: { newCap: 1600, existingCap: 1600 },
  test: { newCap: Infinity, existingCap: Infinity },
};
// 函数上限按分类覆盖；S6-7c（2026-11-25）起 tooling 与单函数统一取严为 60，
// 不再保留 90 行的脚本类例外（tools/ 长函数已同步清零）。
const FUNCTION_CAPS: Record<string, { functionCap: number; renderCap: number }> = {
  tooling: { functionCap: 60, renderCap: 60 },
};

interface SizeExemptEntry {
  maxLines?: number;
  functions?: Record<string, { maxLines?: number }>;
  task?: string;
  skip?: boolean;
  reason?: string;
}

type SizeCheckContext =
  | {
      base: string;
      source: string;
      baseFiles: Set<string>;
      renames: Map<string, string>;
      files: string[];
    }
  | { error: string };

type SizeCheckReady = Extract<SizeCheckContext, { base: string }>;

type FileListResult =
  { ok: true; files: string[]; error?: string } | { ok: false; files?: string[]; error: string };

interface FileSizeCheckOptions {
  rel: string;
  category: string;
  lines: number;
  baseLines: number | null;
  isNew: boolean;
  exemption: SizeExemptEntry;
  failures: string[];
  warnings: string[];
}

interface FunctionCheckOptions {
  rel: string;
  category: string;
  source: string;
  baseSource: string | null;
  isNew: boolean;
  changedRanges: Array<[number, number]>;
  exemption: SizeExemptEntry;
  failures: string[];
}

function limitsFor(category: string): { functionCap: number; renderCap: number } {
  return FUNCTION_CAPS[category] || { functionCap: FUNCTION_MAX, renderCap: RENDER_MAX };
}

// React 函数组件就是渲染函数：.tsx 中大驼峰命名的函数按 render 上限（60 行）判定，
// 普通 helper/handler 同按 60 行严判（S6-7b 起两者统一）。
export function isRenderFunction(rel: string, name: string): boolean {
  if (name.startsWith('render')) return true;
  return rel.endsWith('.tsx') && /^[A-Z]/.test(name);
}

export function classifyFile(rel: string): string | null {
  if (isExcludedPath(rel)) return null;
  // public/ 是 Vite 构建产物（gitignored），web/dist 为保留输出目录；均不参与规模检查。
  if (rel.startsWith('public/') || rel.startsWith('web/dist/')) return null;
  if (rel === 'package-lock.json' || rel.endsWith('.min.js') || rel.endsWith('.tsbuildinfo'))
    return null;
  // 契约生成物由 contract:check 保证确定性，不参与人工行数治理。
  if (rel === 'web/src/lib/contracts/generated.ts') return null;
  if (/^test\/.*\.js$/.test(rel)) return 'test';
  if (/^test\/.*\.mjs$/.test(rel)) return 'test';
  if (/^test\/.*\.(ts|mts|cts)$/.test(rel)) return 'test';
  if (/^e2e\/.*\.ts$/.test(rel)) return 'test';
  if (/^web\/src\/.*\.(test|spec)\.(ts|tsx)$/.test(rel)) return 'test';
  if (/^web\/src\/test\/.*\.(ts|tsx)$/.test(rel)) return 'test';
  if (/^web\/src\/pages\/.*\.(ts|tsx)$/.test(rel)) return 'frontend-page';
  if (/^web\/src\/(components|app)\/.*\.(ts|tsx)$/.test(rel)) return 'frontend-component';
  if (/^web\/src\/(lib|hooks)\/.*\.(ts|tsx)$/.test(rel)) return 'frontend-lib';
  if (/^web\/src\/.*\.css$/.test(rel)) return 'css';
  if (/^web\/src\/.*\.(ts|tsx)$/.test(rel)) return 'frontend-component';
  if (rel === 'server.js' || rel === 'server.ts') return 'backend';
  if (/^src\/.*\.js$/.test(rel)) return 'backend';
  if (/^src\/.*\.(ts|mts|cts)$/.test(rel)) return 'backend';
  if (/^scripts\/.*\.js$/.test(rel)) return 'backend';
  if (/^scripts\/.*\.(ts|mts|cts)$/.test(rel)) return 'backend';
  if (/^\.[^/]+\/hooks\/.*\.mjs$/.test(rel)) return 'backend';
  if (/^[^/]+\.mjs$/.test(rel)) return 'backend';
  if (/^tools\/.*\.(mjs|js|ts)$/.test(rel)) return 'tooling';
  if (/\.(js|mjs|cjs)$/.test(rel)) return 'backend';
  return null;
}

function loadExemptions(): Record<string, SizeExemptEntry> {
  const data = readJsonSafe<{ version?: number; files?: Record<string, SizeExemptEntry> }>(
    path.join(ROOT, '.quality/size-exempt.json'),
    { version: 1, files: {} },
  );
  return data.files && typeof data.files === 'object' ? data.files : {};
}

// maxLines 只放宽“>1000 行存量不得增长”这一条：上限精确到登记行数，函数规模与阈值跨越照常检查。
function exemptMaxLines(exemption: SizeExemptEntry): number | null {
  const value = exemption?.maxLines;
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null;
}

// functions 只放宽“存量超长函数不得变长”这一条：按函数 key（名称#序号）精确到登记行数；
// 新增函数、新文件函数、阈值跨越照常严判。
function exemptFunctionMax(exemption: SizeExemptEntry, key: string): number | null {
  const value = exemption?.functions?.[key]?.maxLines;
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null;
}

function hasExemptCaps(exemption: SizeExemptEntry): boolean {
  if (exemptMaxLines(exemption) !== null) return true;
  const functions = exemption?.functions;
  return Boolean(functions && typeof functions === 'object' && Object.keys(functions).length);
}

function checkFileSize({
  rel,
  category,
  lines,
  baseLines,
  isNew,
  exemption,
  failures,
  warnings,
}: FileSizeCheckOptions): void {
  const rule = LIMITS[category];
  if (!rule || !Number.isFinite(rule.existingCap)) return;
  if (isNew || baseLines === null) {
    if (lines > rule.newCap) {
      failures.push(`${rel}:1 file-lines ${lines} > ${rule.newCap}（新文件上限）`);
    }
    return;
  }
  if (lines > 1000 && lines > baseLines) {
    const maxLines = exemptMaxLines(exemption);
    if (maxLines === null) {
      failures.push(`${rel}:1 file-lines ${lines} > ${baseLines}（>1000 行存量文件不得增长）`);
    } else if (lines > maxLines) {
      failures.push(`${rel}:1 file-lines ${lines} > maxLines ${maxLines}（豁免上限）`);
    }
    return;
  }
  if (baseLines > rule.existingCap) {
    if (lines > baseLines) {
      const note = `存量已超 ${rule.existingCap}，增长仅告警`;
      warnings.push(`${rel}:1 file-lines ${lines} > ${baseLines}（${note}）`);
    }
    return;
  }
  if (lines > rule.existingCap) {
    failures.push(`${rel}:1 file-lines ${lines} > ${rule.existingCap}（阈值跨越）`);
  }
}

function checkFunctions(options: FunctionCheckOptions): void {
  const { rel, category, source, baseSource, isNew, changedRanges, exemption, failures } = options;
  if (!/\.(js|mjs|cjs|ts|tsx)$/.test(rel)) return;
  const parsed = parseFunctions(source, rel);
  if (!parsed.ok) {
    failures.push(`${rel}:1 function-lines 无法解析函数结构（${parsed.error}）`);
    return;
  }
  let baseLengths: Map<string, number> = new Map();
  if (!isNew && baseSource !== null) {
    const parsedBase = parseFunctions(baseSource, rel);
    if (parsedBase.ok) {
      baseLengths = new Map(parsedBase.functions.map((fn) => [fn.key, fn.length]));
    }
  }
  const caps = limitsFor(category);
  for (const fn of parsed.functions) {
    if (!isNew && !overlaps(changedRanges, fn.startLine, fn.endLine)) continue;
    const limit = isRenderFunction(rel, fn.name) ? caps.renderCap : caps.functionCap;
    if (fn.length <= limit) continue;
    if (isNew) {
      const note = '新文件函数上限';
      failures.push(
        `${rel}:${fn.startLine} function-lines ${fn.name} ${fn.length} > ${limit}（${note}）`,
      );
      continue;
    }
    const baseLength = baseLengths.get(fn.key);
    if (baseLength !== undefined && fn.length <= baseLength) continue;
    const maxLines = baseLength === undefined ? null : exemptFunctionMax(exemption, fn.key);
    if (maxLines !== null) {
      if (fn.length > maxLines) {
        const note = `${fn.key} 豁免上限`;
        failures.push(
          `${rel}:${fn.startLine} function-lines ${fn.name} ${fn.length} > maxLines ${maxLines}（${note}）`,
        );
      }
      continue;
    }
    const note = baseLength === undefined ? '新增函数' : `存量 ${baseLength} 行`;
    failures.push(
      `${rel}:${fn.startLine} function-lines ${fn.name} ${fn.length} > ${limit}（${note}）`,
    );
  }
}

function addedRanges(rel: string, base: string): Array<[number, number]> {
  const diff = runGit(ROOT, ['diff', '-U0', '--no-color', base, '--', rel]);
  return diff.ok ? parseAddedRanges(diff.stdout) : [];
}

function listAllFiles(): FileListResult {
  const tracked = runGit(ROOT, ['ls-files']);
  const untracked = runGit(ROOT, ['ls-files', '--others', '--exclude-standard']);
  if (!tracked.ok || !untracked.ok) {
    return { ok: false, error: (tracked.stderr || untracked.stderr || 'git ls-files 失败').trim() };
  }
  const files = [...tracked.stdout.split('\n'), ...untracked.stdout.split('\n')].filter(Boolean);
  return { ok: true, files: [...new Set(files)].sort() };
}

function loadContext(allMode: boolean): SizeCheckContext {
  const baseResult = resolveBase(ROOT);
  if (!baseResult.ok) return { error: `规模检查无法确定 base：${baseResult.error}` };
  const baseFilesResult = listBaseFiles(ROOT, baseResult.base);
  if (!baseFilesResult.ok) {
    return { error: `规模检查无法读取 base 文件列表：${baseFilesResult.error}` };
  }
  const renamesResult = listRenames(ROOT, baseResult.base);
  if (!renamesResult.ok) {
    return { error: `规模检查无法读取 rename 映射：${renamesResult.error}` };
  }
  const filesResult = allMode ? listAllFiles() : listChangedFiles(ROOT, baseResult.base);
  if (!filesResult.ok) return { error: `规模检查无法读取变更集：${filesResult.error}` };
  return {
    base: baseResult.base,
    source: baseResult.source,
    baseFiles: baseFilesResult.files,
    renames: renamesResult.renames,
    files: filesResult.files,
  };
}

function inspectFile(
  rel: string,
  context: SizeCheckReady,
  exemption: SizeExemptEntry,
  failures: string[],
  warnings: string[],
): boolean {
  const category = classifyFile(rel);
  if (!category) return false;
  const source = readFileSafe(path.join(ROOT, rel));
  if (source === null) return false;
  // rename 归属（S4-25 第 0 步）：映射内新路径按存量判定，base 内容从旧路径读；
  // 新文件严判逻辑本身不变。豁免按新路径查（条目 re-key 后生效）。
  const isNew = !context.baseFiles.has(rel) && !context.renames.has(rel);
  const baseSource = isNew
    ? null
    : readBaseFile(ROOT, context.base, context.renames.get(rel) ?? rel);
  checkFileSize({
    rel,
    category,
    lines: countLines(source),
    baseLines: baseSource === null ? null : countLines(baseSource),
    isNew,
    exemption,
    failures,
    warnings,
  });
  checkFunctions({
    rel,
    category,
    source,
    baseSource,
    isNew,
    // rename 文件的改动行仍按新路径 diff（旧路径不在 pathspec 内，整文件视为改动，判定从严）。
    changedRanges: isNew ? [] : addedRanges(rel, context.base),
    exemption,
    failures,
  });
  return true;
}

function guardExemptGrowth(base: string): void {
  const result = checkExemptGrowth(ROOT, base);
  if (result.error !== undefined) {
    console.error(result.error);
    process.exit(2);
  }
  if (!result.failures.length) return;
  for (const failure of result.failures) console.log(failure);
  const code = result.taskCode ? `当前任务短码 ${result.taskCode}` : '无当前任务短码';
  console.log(`规模检查：size-exempt 防放大 ${result.failures.length} 个失败（${code}）`);
  process.exit(1);
}

function main(): void {
  const allMode = process.argv.includes('--all');
  const context = loadContext(allMode);
  if ('error' in context) {
    console.error(context.error);
    process.exit(2);
  }
  if (!allMode) guardExemptGrowth(context.base);
  if (!context.files.length) {
    const base = context.base.slice(0, 12);
    console.log(`无变更文件（base ${base}，来源 ${context.source}）`);
    process.exit(0);
  }
  const exemptions = loadExemptions();
  const failures: string[] = [];
  const warnings: string[] = [];
  let checked = 0;
  for (const rel of context.files) {
    const exemption = exemptions[rel];
    // rename 归属存量：映射内新路径同样可享豁免（size-exempt 条目按新路径 re-key 后生效）。
    const newWithMaxLines =
      !context.baseFiles.has(rel) && !context.renames.has(rel) && hasExemptCaps(exemption);
    if (exemption && !exemption.skip && newWithMaxLines) {
      console.log(`忽略豁免（新增文件不得豁免）：${rel}`);
    }
    if (exemption && exemption.skip) {
      // 豁免只对 base 已存在（含 rename 归属存量）的文件生效；新增文件必须接受新文件严判。
      if (!context.baseFiles.has(rel) && !context.renames.has(rel)) {
        console.log(`忽略豁免（新增文件不得豁免）：${rel}`);
      } else {
        if (allMode) {
          console.log(
            `跳过（豁免）：${rel}（${exemption.reason || '见 .quality/size-exempt.json'}）`,
          );
        }
        continue;
      }
    }
    if (inspectFile(rel, context, exemption, failures, warnings)) checked += 1;
  }
  for (const failure of failures) console.log(failure);
  for (const warning of warnings) console.log(`告警：${warning}`);
  console.log(`规模检查：${checked} 个文件，${failures.length} 个失败，${warnings.length} 个告警`);
  if (allMode) {
    console.log('check:size:all 为只读报告，不阻断。');
    process.exit(0);
  }
  process.exit(failures.length ? 1 : 0);
}

main();
