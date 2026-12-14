/*
 * buildTvboxConfig 实现（S4-7 从 src/tvbox.js 搬移）。执行结构与搬移前一致：
 * 本机源按 customResourceIds 顺序串行 await → 内联 custom → 远程 sources 用
 * Promise.allSettled 并发拉取并按下标合并；多仓子源由注入的 mapWithConcurrency 限流。
 * 公开入口仍是 src/tvbox.js 的 buildTvboxConfig(spec, { resolveResource })，
 * 它把私有依赖以冻结 deps 注入本函数；本目录只允许 src/tvbox.js 引用。
 */
import { HttpError } from '../../../infra/errors.js';
import {
  addBranchResult,
  createBuildContext,
  pushCriticalError,
  sourceErrorMessage,
} from './context.js';
import type { BuildContext, BuildDeps, SourceError } from './context.js';
import {
  loadConfigTree,
  loadInlineCustom,
  loadRemoteSource,
  resolveCustomResource,
  resourceBranchInput,
} from './load.js';
import type { ResolveResourceFn } from './load.js';
import type { PreparedSource, RenamedSite, SiteMergeResult } from '../merge/sites.js';
import type { TopLevelResult } from '../merge/top-level.js';
import type { TvboxSpecValue } from '../normalize/spec.js';

export type SourceSummary = {
  name: unknown;
  kind: string;
  origin: string;
  resourceId: unknown;
  decodedKind: string;
  bytes: number | undefined;
  sites: number;
  lives: number;
  parses: number;
  jarInjected: number;
  multiRepo: boolean;
  parentName: unknown;
};

export type BuildStats = {
  configuredSources: number;
  sources: number;
  remoteSources: number;
  multiRepoChildren: number;
  customResources: number;
  inlineCustom: number;
  sitesInput: number;
  sites: number;
  duplicatesMerged: number;
  duplicatesKept: number;
  keyCollisionsRenamed: number;
  jarInjected: number;
  jarFilledFromDuplicate: number;
  jarPreferredFromDuplicate: number;
  jarConflicts: number;
  sitesWithoutJar: number;
  lives: number;
  parses: number;
  rules: number;
  doh: number;
  ads: number;
  proxy: number;
  bytes: number;
  warnings: number;
  sourceErrors: number;
  criticalErrors: number;
  renamed: RenamedSite[];
  conflicts: Record<string, number>;
};

export type BuildResult = {
  config: Record<string, unknown>;
  stats: BuildStats;
  warnings: string[];
  sourceErrors: SourceError[];
  criticalErrors: SourceError[];
  sources: SourceSummary[];
};

/**
 * 拉取并合并所有源。
 * resolveResource 用于读取 Sub-Deck 内已有的 tvbox_json 自定义资源。
 */
export async function buildConfigFromSpec(
  spec: unknown,
  resolveResource: ResolveResourceFn | null | undefined,
  deps: BuildDeps,
): Promise<BuildResult> {
  const normalized = deps.normalizeTvboxSpec(spec);
  if (normalized.errors.length) {
    throw new HttpError(400, normalized.errors[0], {
      errors: normalized.errors,
      warnings: normalized.warnings,
    });
  }

  // 边界：normalizeTvboxSpec 仅在 errors 非空时返回 value:null，上一分支已拦截。
  const ctx = createBuildContext(normalized as { value: TvboxSpecValue; warnings: string[] }, deps);
  for (const id of ctx.value.customResourceIds) {
    const resource = resolveCustomResource(ctx, resolveResource, id);
    if (!resource) continue;
    try {
      const branch = await loadConfigTree(ctx, resourceBranchInput(ctx, resource));
      addBranchResult(ctx, branch);
    } catch (err) {
      pushCriticalError(ctx, {
        name: resource.name,
        message: sourceErrorMessage(err),
      });
    }
  }

  loadInlineCustom(ctx);

  const enabledSources = ctx.value.sources.filter((source) => source.enabled);
  if (enabledSources.length) {
    const results = await Promise.allSettled(
      enabledSources.map((source) => loadRemoteSource(ctx, source)),
    );
    for (const [index, result] of results.entries()) {
      if (result.status === 'fulfilled') {
        addBranchResult(ctx, result.value);
      } else {
        const source = enabledSources[index];
        pushCriticalError(ctx, {
          name: source.name,
          message: sourceErrorMessage(result.reason),
        });
      }
    }
  }

  return finishConfig(ctx);
}

function finishConfig(ctx: BuildContext): BuildResult {
  const { uniqueSourceSlug, prepareSource, mergeSites, mergeTopLevel } = ctx.deps;
  const { value, warnings, sourceErrors, configs } = ctx;
  for (const error of sourceErrors) {
    warnings.push(`${error.name}：${error.message}`);
  }

  if (!configs.length) {
    const message = sourceErrors.length ? '所有 TVBox 源都加载失败' : '没有启用的 TVBox 源';
    throw new HttpError(502, message, {
      errors: [message],
      warnings,
      sourceErrors,
    });
  }

  const usedSlugs = new Set<string>();
  const prepared = configs.map((source, index) => {
    const slug = uniqueSourceSlug(source.slug || source.name, index, usedSlugs);
    return prepareSource({ ...source, slug }, index, warnings);
  });

  const siteResult = mergeSites(prepared, value.options, warnings);
  const topResult = mergeTopLevel(prepared, siteResult.sites, value.options, warnings);
  const outputConfig = topResult.config;
  const uniqueWarnings = [...new Set(warnings)];
  const stats = buildStats(ctx, prepared, siteResult, topResult, uniqueWarnings);

  return {
    config: outputConfig,
    stats,
    warnings: uniqueWarnings,
    sourceErrors,
    criticalErrors: ctx.criticalErrors,
    sources: summarizeSources(prepared, ctx.deps.sourceOrigin),
  };
}

function buildStats(
  ctx: BuildContext,
  prepared: PreparedSource[],
  siteResult: SiteMergeResult,
  topResult: TopLevelResult,
  uniqueWarnings: string[],
): BuildStats {
  const { value, sourceErrors, criticalErrors } = ctx;
  const outputConfig = topResult.config;
  return {
    configuredSources: value.sources.length,
    sources: prepared.length,
    remoteSources: prepared.filter((source) => source.kind === 'remote').length,
    multiRepoChildren: prepared.filter((source) => source.multiRepo).length,
    customResources: prepared.filter((source) => source.kind === 'resource').length,
    inlineCustom: prepared.filter((source) => source.kind === 'inline').length,
    sitesInput: siteResult.stats.input,
    sites: Array.isArray(outputConfig.sites) ? outputConfig.sites.length : 0,
    duplicatesMerged: siteResult.stats.duplicatesMerged,
    duplicatesKept: siteResult.stats.duplicatesKept,
    keyCollisionsRenamed: siteResult.stats.keyCollisionsRenamed,
    jarInjected: prepared.reduce((sum, source) => sum + source.stats.jarInjected, 0),
    jarFilledFromDuplicate:
      siteResult.stats.jarFilledFromDuplicate + siteResult.stats.jarPreferredFromDuplicate,
    jarPreferredFromDuplicate: siteResult.stats.jarPreferredFromDuplicate,
    jarConflicts: siteResult.stats.jarConflicts,
    sitesWithoutJar: siteResult.stats.sitesWithoutJar,
    lives: topResult.stats.lives,
    parses: topResult.stats.parses,
    rules: topResult.stats.rules,
    doh: topResult.stats.doh,
    ads: topResult.stats.ads,
    proxy: topResult.stats.proxy,
    bytes: Buffer.byteLength(JSON.stringify(outputConfig), 'utf8'),
    warnings: uniqueWarnings.length,
    sourceErrors: sourceErrors.length,
    criticalErrors: criticalErrors.length,
    renamed: siteResult.stats.renamed,
    conflicts: topResult.conflicts,
  };
}

function summarizeSources(
  prepared: PreparedSource[],
  sourceOrigin: (value: string) => string,
): SourceSummary[] {
  return prepared.map((source) => ({
    name: source.name,
    kind: source.kind,
    origin: source.url ? sourceOrigin(source.url) : '',
    resourceId: source.resourceId,
    decodedKind: source.decodedKind || '',
    bytes: source.bytes,
    sites: source.stats.validSites,
    lives: Array.isArray(source.config.lives) ? source.config.lives.length : 0,
    parses: Array.isArray(source.config.parses) ? source.config.parses.length : 0,
    jarInjected: source.stats.jarInjected,
    multiRepo: Boolean(source.multiRepo),
    parentName: source.parentName || '',
  }));
}
