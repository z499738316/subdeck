// 首屏 bundle 基线：生成/读取基线 JSON、按容差比较体积、执行归属校验与显式更新。
// 只读构建产物（public/）；基线写到 .quality/bundle-baseline.json；不读环境变量放宽阈值。
import fs from 'node:fs';
import path from 'node:path';
import {
  LIBRARY_KEYS,
  PAGE_KEYS,
  analyzeBundle,
  sumSizes,
  validateAttribution,
  type AssetSize,
  type BundleAnalysis,
  type LibraryKey,
  type PageKey,
} from './bundle-graph.ts';

export const BASELINE_RELATIVE_PATH = '.quality/bundle-baseline.json';
export const BASELINE_VERSION = 1;
export const DEFAULT_TOLERANCE = {
  rawPercent: 5,
  rawFloorBytes: 4096,
  gzipPercent: 5,
  gzipFloorBytes: 2048,
} as const;

export interface Tolerance {
  rawPercent: number;
  rawFloorBytes: number;
  gzipPercent: number;
  gzipFloorBytes: number;
}

export interface PageSizeEntry {
  js: AssetSize;
  css: AssetSize;
}

export interface LibraryBaselineEntry {
  presentIn: Record<string, boolean>;
  total: AssetSize;
}

export interface BundleBaseline {
  version: number;
  note: string;
  tolerance: Tolerance;
  entry: PageSizeEntry;
  pages: Record<PageKey, PageSizeEntry>;
  libraries: Record<LibraryKey, LibraryBaselineEntry>;
}

export interface BundleCheckResult {
  ok: boolean;
  exitCode: number;
  updated: boolean;
  violations: string[];
  analysis: BundleAnalysis;
  snapshot: BundleBaseline;
}

const BASELINE_NOTE =
  '入口与六页首屏 JS/CSS 体积基线及 Recharts/CodeMirror 归属；显式更新：node --no-warnings scripts/check-bundle-baseline.ts --update（更新须在变更说明中记录原因与前后对比）。';

function presentIn(analysis: BundleAnalysis, library: LibraryKey): Record<string, boolean> {
  const present: Record<string, boolean> = {
    entry: analysis.entryClosure.some((file) => analysis.chunks[file]?.libraries[library]),
  };
  for (const page of PAGE_KEYS) {
    present[page] = analysis.pages[page].closure.some(
      (file) => analysis.chunks[file]?.libraries[library],
    );
  }
  return present;
}

function buildLibraries(analysis: BundleAnalysis): Record<LibraryKey, LibraryBaselineEntry> {
  const result = {} as Record<LibraryKey, LibraryBaselineEntry>;
  for (const library of LIBRARY_KEYS) {
    result[library] = {
      presentIn: presentIn(analysis, library),
      total: sumSizes(analysis, analysis.libraryChunks[library]),
    };
  }
  return result;
}

export function buildSnapshot(analysis: BundleAnalysis): BundleBaseline {
  const pages = {} as Record<PageKey, PageSizeEntry>;
  for (const page of PAGE_KEYS) {
    const entry = analysis.pages[page];
    pages[page] = {
      js: sumSizes(analysis, entry.closure),
      css: sumSizes(analysis, entry.css),
    };
  }
  return {
    version: BASELINE_VERSION,
    note: BASELINE_NOTE,
    tolerance: { ...DEFAULT_TOLERANCE },
    entry: {
      js: sumSizes(analysis, analysis.entryClosure),
      css: sumSizes(analysis, analysis.entryCss),
    },
    pages,
    libraries: buildLibraries(analysis),
  };
}

function allowedLimit(base: number, percent: number, floor: number): number {
  return Math.ceil(base * (1 + percent / 100)) + floor;
}

function compareSize(
  label: string,
  baseline: AssetSize,
  current: AssetSize,
  tolerance: Tolerance,
  violations: string[],
): void {
  const rawLimit = allowedLimit(baseline.raw, tolerance.rawPercent, tolerance.rawFloorBytes);
  if (current.raw > rawLimit) {
    violations.push(
      `${label}.raw 超过基线容差：当前 ${current.raw} > 允许 ${rawLimit}（基线 ${baseline.raw}，容差 ${tolerance.rawPercent}% + ${tolerance.rawFloorBytes}B）`,
    );
  }
  const gzipLimit = allowedLimit(baseline.gzip, tolerance.gzipPercent, tolerance.gzipFloorBytes);
  if (current.gzip > gzipLimit) {
    violations.push(
      `${label}.gzip 超过基线容差：当前 ${current.gzip} > 允许 ${gzipLimit}（基线 ${baseline.gzip}，容差 ${tolerance.gzipPercent}% + ${tolerance.gzipFloorBytes}B）`,
    );
  }
}

function compareLibraries(
  baseline: BundleBaseline,
  current: BundleBaseline,
  tolerance: Tolerance,
  violations: string[],
): void {
  for (const library of LIBRARY_KEYS) {
    const base = baseline.libraries[library];
    if (!base) {
      violations.push(`基线缺少 libraries.${library}`);
      continue;
    }
    compareSize(
      `libraries.${library}.total`,
      base.total,
      current.libraries[library].total,
      tolerance,
      violations,
    );
  }
}

export function compareBaseline(
  baseline: BundleBaseline,
  current: BundleBaseline,
  tolerance: Tolerance = DEFAULT_TOLERANCE,
): string[] {
  const violations: string[] = [];
  compareSize('entry.js', baseline.entry.js, current.entry.js, tolerance, violations);
  compareSize('entry.css', baseline.entry.css, current.entry.css, tolerance, violations);
  for (const page of PAGE_KEYS) {
    const base = baseline.pages?.[page];
    if (!base) {
      violations.push(`基线缺少 pages.${page}`);
      continue;
    }
    compareSize(`pages.${page}.js`, base.js, current.pages[page].js, tolerance, violations);
    compareSize(`pages.${page}.css`, base.css, current.pages[page].css, tolerance, violations);
  }
  compareLibraries(baseline, current, tolerance, violations);
  return violations;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSize(value: unknown): value is AssetSize {
  return (
    isObject(value) &&
    typeof value.raw === 'number' &&
    Number.isFinite(value.raw) &&
    value.raw >= 0 &&
    typeof value.gzip === 'number' &&
    Number.isFinite(value.gzip) &&
    value.gzip >= 0
  );
}

function isValidPageSize(value: unknown): value is PageSizeEntry {
  return isObject(value) && isSize(value.js) && isSize(value.css);
}

function assertValidBaseline(raw: unknown): BundleBaseline {
  if (!isObject(raw) || raw.version !== BASELINE_VERSION) {
    throw new Error(`基线 ${BASELINE_RELATIVE_PATH} 版本或结构无效`);
  }
  if (!isValidPageSize(raw.entry) || !isObject(raw.pages)) {
    throw new Error(`基线 ${BASELINE_RELATIVE_PATH} 缺少入口或页面体积`);
  }
  for (const page of PAGE_KEYS) {
    if (!isValidPageSize(raw.pages[page])) {
      throw new Error(`基线 ${BASELINE_RELATIVE_PATH} 缺少 pages.${page}`);
    }
  }
  if (!isObject(raw.libraries)) {
    throw new Error(`基线 ${BASELINE_RELATIVE_PATH} 缺少库归属记录`);
  }
  for (const library of LIBRARY_KEYS) {
    const entry = raw.libraries[library];
    if (!isObject(entry) || !isObject(entry.presentIn) || !isSize(entry.total)) {
      throw new Error(`基线 ${BASELINE_RELATIVE_PATH} 缺少 libraries.${library}`);
    }
  }
  return raw as unknown as BundleBaseline;
}

export function baselinePath(root: string): string {
  return path.join(root, BASELINE_RELATIVE_PATH);
}

export function readBaseline(root: string): BundleBaseline {
  const file = baselinePath(root);
  if (!fs.existsSync(file)) {
    throw new Error(
      `缺少基线 ${BASELINE_RELATIVE_PATH}；请运行 node --no-warnings scripts/check-bundle-baseline.ts --update`,
    );
  }
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    throw new Error(`基线 ${BASELINE_RELATIVE_PATH} 不是合法 JSON`);
  }
  return assertValidBaseline(raw);
}

export function writeBaseline(root: string, snapshot: BundleBaseline): string {
  const file = baselinePath(root);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(snapshot, null, 2)}\n`);
  return BASELINE_RELATIVE_PATH;
}

export function runBundleCheck({
  root,
  update = false,
}: {
  root: string;
  update?: boolean;
}): BundleCheckResult {
  const analysis = analyzeBundle(root);
  const attribution = validateAttribution(analysis);
  const snapshot = buildSnapshot(analysis);
  if (attribution.length) {
    return { ok: false, exitCode: 1, updated: false, violations: attribution, analysis, snapshot };
  }
  if (update) {
    writeBaseline(root, snapshot);
    return { ok: true, exitCode: 0, updated: true, violations: [], analysis, snapshot };
  }
  const baseline = readBaseline(root);
  const violations = compareBaseline(baseline, snapshot);
  return {
    ok: violations.length === 0,
    exitCode: violations.length === 0 ? 0 : 1,
    updated: false,
    violations,
    analysis,
    snapshot,
  };
}

function formatSize(size: AssetSize): string {
  return `raw=${size.raw} gzip=${size.gzip}`;
}

export function formatSummary(result: BundleCheckResult): string[] {
  const snapshot = result.snapshot;
  const lines = [`入口 JS ${formatSize(snapshot.entry.js)}；CSS ${formatSize(snapshot.entry.css)}`];
  for (const page of PAGE_KEYS) {
    const entry = snapshot.pages[page];
    lines.push(`页面 ${page} 首屏 JS ${formatSize(entry.js)}；CSS ${formatSize(entry.css)}`);
  }
  for (const library of LIBRARY_KEYS) {
    lines.push(
      `库 ${library} chunk 总量 ${formatSize(snapshot.libraries[library].total)}；静态归属 ${JSON.stringify(snapshot.libraries[library].presentIn)}`,
    );
  }
  return lines;
}
