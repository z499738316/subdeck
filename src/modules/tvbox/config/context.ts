import type { PreparedSource, SiteMergeResult } from '../merge/sites.js';
import type { TopLevelResult } from '../merge/top-level.js';
import type { MultiRepoChild } from '../normalize/multi-repo.js';
import type { TvboxSpecOptions, TvboxSpecResult, TvboxSpecValue } from '../normalize/spec.js';

/*
 * buildTvboxConfig 的单次调用状态（S4-7 从 src/tvbox.js 搬移）：原函数内的闭包变量
 * （warnings / sourceErrors / criticalErrors / configs / seenRemoteUrls / budget）
 * 改为每次调用新建的 ctx，在同一次调用的所有分支间共享；本目录没有模块级可变状态。
 */

/** 分支/关键错误：name 来自资源/源名称（外部 JSON 原值），message 为既有错误文案。 */
export type SourceError = { name: unknown; message: string };

export type FetchedText = {
  text: string;
  bytes: number;
  finalUrl: string;
  contentType: string;
};

export type DecodedPayload = { kind: string; text: string };

/** 单个可合并源（本机资源/内联 custom/远程单仓或多仓子项）。 */
export type LoadedConfig = {
  name: unknown;
  kind: string;
  url?: string;
  resourceId?: unknown;
  slug?: unknown;
  decodedKind?: string;
  bytes?: number;
  config: Record<string, unknown>;
  multiRepo?: boolean;
  parentName?: unknown;
  baseUrl?: string;
  headers?: Record<string, string>;
};

export type BranchResult = { configs: LoadedConfig[]; errors: SourceError[] };

/** 注入依赖（core/build.ts 以冻结对象提供；本目录不反向引用根门面）。 */
export type BuildDeps = {
  normalizeTvboxSpec: (input: unknown) => TvboxSpecResult;
  isTvboxMultiRepo: (config: unknown) => boolean;
  validateTvboxConfig: (
    config: unknown,
    label?: string,
    options?: { allowMultiRepo?: boolean },
  ) => unknown;
  resolveRelativeTvboxUrls: (config: Record<string, unknown>, baseUrl: string) => number;
  normalizeMultiRepoChildren: (
    rawUrls: unknown,
    baseUrl: string | undefined,
    parentName: unknown,
    parentHeaders: Record<string, string>,
    warnings: string[],
  ) => MultiRepoChild[];
  mapWithConcurrency: <T, R>(
    items: T[],
    limit: number,
    worker: (item: T, index: number) => Promise<R>,
  ) => Promise<R[]>;
  fetchRemoteText: (
    url: unknown,
    options?: { headers?: Record<string, string> },
  ) => Promise<FetchedText>;
  decodeTvboxPayload: (input: unknown) => DecodedPayload;
  parseTvboxJson: (text: unknown, label?: string) => Record<string, unknown>;
  uniqueSourceSlug: (value: unknown, index: number, usedSlugs: Set<string>) => string;
  prepareSource: (source: LoadedConfig, index: number, warnings: string[]) => PreparedSource;
  mergeSites: (
    preparedSources: PreparedSource[],
    options: TvboxSpecOptions,
    warnings: string[],
  ) => SiteMergeResult;
  mergeTopLevel: (
    preparedSources: PreparedSource[],
    mergedSites: Record<string, unknown>[],
    options: TvboxSpecOptions,
    warnings: string[],
  ) => TopLevelResult;
  sourceOrigin: (value: string) => string;
  MULTI_REPO_CONCURRENCY: number;
  TVBOX_MAX_EXPANDED_SOURCES: number;
};

export type BuildContext = {
  value: TvboxSpecValue;
  warnings: string[];
  sourceErrors: SourceError[];
  criticalErrors: SourceError[];
  configs: LoadedConfig[];
  seenRemoteUrls: Set<string>;
  budget: { remaining: number };
  deps: BuildDeps;
};

export function sourceErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** deps 由 src/tvbox.js 以冻结对象注入；本目录不反向引用 tvbox.js。 */
export function createBuildContext(
  normalized: { value: TvboxSpecValue; warnings: string[] },
  deps: BuildDeps,
): BuildContext {
  const value = normalized.value;
  const warnings = [...normalized.warnings];
  const sourceErrors: SourceError[] = [];
  // 子源部分失败仍可发布最新结果；只有整个配置源没有任何可用线路时才计入关键错误，
  // 用于决定是否回退旧缓存，避免多仓中少量死链导致缓存永远无法刷新。
  const criticalErrors: SourceError[] = [];
  const configs: LoadedConfig[] = [];
  const seenRemoteUrls = new Set<string>();
  const budget = { remaining: deps.TVBOX_MAX_EXPANDED_SOURCES };
  return { value, warnings, sourceErrors, criticalErrors, configs, seenRemoteUrls, budget, deps };
}

export function pushCriticalError(ctx: BuildContext, error: SourceError): void {
  ctx.sourceErrors.push(error);
  ctx.criticalErrors.push(error);
}

export function addBranchResult(ctx: BuildContext, branch: BranchResult): void {
  ctx.configs.push(...branch.configs);
  if (branch.configs.length) {
    ctx.sourceErrors.push(...branch.errors);
    return;
  }
  for (const error of branch.errors) pushCriticalError(ctx, error);
}

export function claimRemoteUrl(ctx: BuildContext, urlValue: string, label: string): boolean {
  let key: string;
  try {
    const parsed = new URL(urlValue);
    parsed.hash = '';
    key = parsed.href;
  } catch {
    return true;
  }
  if (ctx.seenRemoteUrls.has(key)) {
    ctx.warnings.push(`${label}地址重复，已跳过`);
    return false;
  }
  ctx.seenRemoteUrls.add(key);
  return true;
}
