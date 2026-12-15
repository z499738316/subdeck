/*
 * buildTvboxIndex 实现（S4-7 从 src/tvbox-aggregates.js 搬移）。保持同步；
 * 公开入口由 src/tvbox-aggregates.js 原名再导出，本目录只允许该文件引用。
 */
import { HttpError } from '../../../../infra/errors.js';
import { normalizeTvboxSpec } from '../../../tvbox/core/index.js';
import { addEntry, createIndexContext } from './entries.js';
import { addIndexResource } from './resources.js';
import type {
  IndexAggregateLike,
  IndexContext,
  IndexEntry,
  IndexResourceLike,
  IndexSource,
  NormalizedTvboxSpec,
  SourceError,
} from './entries.js';

export interface TvboxIndexStats {
  sources: number;
  resources: number;
  enabledResources: number;
  singleResources: number;
  multiRepoResources: number;
  multiRepoChildren: number;
  urls: number;
  bytes: number;
  sourceErrors: number;
  skipped: number;
}

export interface TvboxIndexResult {
  config: { urls: Array<{ name: string; url: string }> };
  body: string;
  entries: IndexEntry[];
  stats: TvboxIndexStats;
  warnings: string[];
  sourceErrors: SourceError[];
  sources: IndexSource[];
  partial: boolean;
}

export interface TvboxIndexDeps {
  resolveResource?: ((id: unknown) => IndexResourceLike | null | undefined) | null;
  publicBaseUrl?: string;
  aggregate?: IndexAggregateLike | null;
}

/**
 * 生成 TVBox 多仓索引。只读取本地资源，不访问任何上游地址。
 */
export function buildTvboxIndex(
  spec: object | undefined,
  { resolveResource, publicBaseUrl = '', aggregate = null }: TvboxIndexDeps = {},
): TvboxIndexResult {
  const normalized: NormalizedTvboxSpec = normalizeTvboxSpec(spec);
  if (normalized.value === null) {
    throw new HttpError(400, normalized.errors[0], {
      errors: normalized.errors,
      warnings: normalized.warnings,
    });
  }
  if (normalized.errors.length) {
    throw new HttpError(400, normalized.errors[0], {
      errors: normalized.errors,
      warnings: normalized.warnings,
    });
  }

  const ctx = createIndexContext(normalized, resolveResource, publicBaseUrl, aggregate);
  for (const id of ctx.value.customResourceIds) {
    addIndexResource(ctx, id);
  }

  addLegacySources(ctx);

  if (ctx.value.custom) {
    ctx.warnings.push('内联自定义配置无法转换为多仓地址，已跳过');
  }

  for (const error of ctx.sourceErrors) {
    ctx.warnings.push(`${error.name}：${error.message}`);
  }

  return finishIndex(ctx);
}

/*
 * 旧版聚合允许直接在聚合里填写远程地址。字段已从界面移除，但已有配置
 * 仍然原样输出，避免升级后公开链接少源。
 */
function addLegacySources(ctx: IndexContext): void {
  for (const source of ctx.value.sources) {
    if (!source.enabled) {
      const label = source.name || 'TVBox 源';
      ctx.warnings.push(`「${label}」已停用，已跳过`);
      ctx.sources.push({
        name: source.name,
        kind: 'remote',
        enabled: false,
        multiRepo: false,
        urls: 0,
        bytes: 0,
      });
      continue;
    }
    if (
      addEntry(ctx, source.name, source.url, {
        kind: 'remote',
        resourceName: '',
        multiRepo: false,
      })
    ) {
      ctx.sources.push({
        name: source.name,
        kind: 'remote',
        enabled: true,
        multiRepo: false,
        urls: 1,
        bytes: 0,
      });
    }
  }
}

function finishIndex(ctx: IndexContext): TvboxIndexResult {
  const { entries, warnings, sourceErrors, sources, counts } = ctx;
  if (!entries.length) {
    const message = sourceErrors.length ? '没有可用的 TVBox 多仓地址' : '没有启用中的 TVBox 源';
    throw new HttpError(502, message, {
      errors: [message, ...sourceErrors.map((error) => `${error.name}：${error.message}`)],
      warnings,
      sourceErrors,
    });
  }

  const config = {
    urls: entries.map((entry) => ({ name: entry.name, url: entry.url })),
  };
  const body = JSON.stringify(config);
  const disabledSources = sources.filter((source) => source.enabled === false).length;
  const partial =
    sourceErrors.length > 0 ||
    disabledSources > 0 ||
    counts.selectedResources > counts.enabledResources;
  const stats: TvboxIndexStats = {
    sources: sources.length,
    resources: counts.selectedResources,
    enabledResources: counts.enabledResources,
    singleResources: counts.singleResources,
    multiRepoResources: counts.multiRepoResources,
    multiRepoChildren: counts.multiRepoChildren,
    urls: entries.length,
    bytes: Buffer.byteLength(body, 'utf8'),
    sourceErrors: sourceErrors.length,
    skipped: sourceErrors.length + disabledSources,
  };

  return { config, body, entries, stats, warnings, sourceErrors, sources, partial };
}
