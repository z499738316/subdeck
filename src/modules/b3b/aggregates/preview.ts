/* B3b aggregates 预览接线：只读，不写本地库/不建隐藏链接，token 一律掩码。 */
import { HttpError } from '../../../infra/errors.js';
import { mergeBookSources } from '../../legado/core/index.js';
import { previewConfigFromInput } from './config-build/preview-core.js';
import type { NormalizedAggregateValue, PreviewConfigDeps } from './config-build/preview-core.js';
import type { AggregateNormalizeInput } from './normalize.js';
import { buildRulesAggregateContentWithDeps } from './config-build/rules-content-core.js';
import { buildFileAggregateContentWithDeps } from './config-build/file-content-core.js';
import { buildAggregateConfigWithDeps } from './config-build/generate-core.js';
import { renderAggregateContent } from './config-build/yaml.js';
import { buildTvboxIndex } from './tvbox-index/build.js';
import { DEFAULT_AGGREGATE_OPTIONS } from './normalize/constants.js';
import type { InternalAggregate, ResourceView } from './views.js';
import type { ResourceRow } from './repository-data.js';
import type { UpstreamRecord } from '../substore-client.js';
import type { ProfileContentResult } from '../../profile/content/core.js';

interface PreviewFieldError {
  field?: unknown;
  message?: unknown;
}

interface PreviewViews {
  findResourceById(id: unknown): ResourceView | null;
  rowToResource(row: ResourceRow | null): ResourceView | null;
  aggregateSubscriptionNames(aggregate: InternalAggregate): string[];
}

interface PreviewRepository {
  listResourceRowsByKind(kind: unknown): ResourceRow[];
  isSubscriptionEnabled(name: unknown): boolean;
}

interface PreviewContent {
  buildProfileContent(
    aggregate: InternalAggregate,
    options: { baseUrl?: unknown; maskTokens?: boolean; createLinks?: boolean },
  ): ProfileContentResult;
}

interface PreviewSubstore {
  fetchCollectionProxies(name: string): Promise<UpstreamRecord[]>;
  aggregateCollectionName(id: unknown): string;
  ensureAggregateCollection(
    name: string,
    subscriptions: string[],
    options: { displayName?: unknown },
  ): Promise<unknown>;
}

interface PreviewNormalizeResult {
  errors: string[];
  warnings: string[];
  fieldErrors?: PreviewFieldError[];
  value: NormalizedAggregateValue;
}

interface CreateAggregatePreviewDeps {
  views: PreviewViews;
  repository: PreviewRepository;
  content: PreviewContent;
  substore: PreviewSubstore;
  normalizeRaw: (input: AggregateNormalizeInput) => PreviewNormalizeResult;
}

function previewErrors(errors: string[], fieldErrors?: PreviewFieldError[]): HttpError {
  const mapped = fieldErrors?.length
    ? fieldErrors.map((item) => ({
        path: `body.${String(item.field || '')}`.replace(/\.$/, ''),
        message: String(item.message || '字段校验未通过'),
      }))
    : errors.slice(0, 20).map((message) => ({ path: 'body', message }));
  return new HttpError(422, '请求参数校验未通过', {
    code: 'validation_failed',
    fieldErrors: mapped.slice(0, 20),
  });
}

function enabledBookSourceResources(
  aggregate: InternalAggregate,
  views: PreviewViews,
  repository: PreviewRepository,
): ResourceView[] {
  const config: Record<string, unknown> = aggregate.config || {};
  const all = repository
    .listResourceRowsByKind('legado_book_source')
    .map((row) => views.rowToResource(row));
  if (config.mode === 'all') return all;
  const ids = new Set(Array.isArray(config.resourceIds) ? config.resourceIds.map(Number) : []);
  return all.filter((resource) => ids.has(Number(resource.id)));
}

function buildBookSourceContent(
  aggregate: InternalAggregate,
  views: PreviewViews,
  repository: PreviewRepository,
) {
  const resources = enabledBookSourceResources(aggregate, views, repository);
  const result = mergeBookSources(resources, {
    label: `书源订阅「${aggregate.name || '未命名'}」`,
  });
  const skipped = result.skipped || [];
  return {
    content: result.content,
    contentType: result.contentType,
    stats: result.stats,
    skipped,
    warnings: skipped.map((item) => `「${item.name}」${item.reason}，已跳过`),
  };
}

interface TvboxIndexDeps {
  resolveResource: (id: unknown) => ResourceView | null;
  publicBaseUrl: string;
  aggregate: Record<string, unknown>;
}

interface TvboxIndexResult {
  config: { urls: Array<{ name: string; url: string }> };
  entries: object[];
  stats: { multiRepoResources?: unknown } & Record<string, unknown>;
  warnings: string[];
  sourceErrors: object[];
  sources: object[];
  body: string;
}

function buildTvboxPreview(value: Record<string, unknown>, baseUrl: string, views: PreviewViews) {
  // 边界：buildTvboxIndex 是 checkJs:false 的 JS，其 JSDoc 返回注解未列 body/stats 明细；
  // 运行期返回含 body 与 stats.multiRepoResources，这里仅补齐 seam 返回值形状。
  // 边界：同上，JS 的 JSDoc 参数表未列 resolveResource。
  const result = buildTvboxIndex(value.config || {}, {
    resolveResource: (id: unknown) => views.findResourceById(id),
    publicBaseUrl: baseUrl,
    aggregate: value,
  } as TvboxIndexDeps) as TvboxIndexResult;
  return {
    content: result.body,
    contentType: 'application/json; charset=utf-8',
    stats: result.stats,
    warnings: result.warnings,
    multiRepo: Number(result.stats.multiRepoResources) > 0,
  };
}

export function createAggregatePreview({
  views,
  repository,
  content,
  substore,
  normalizeRaw,
}: CreateAggregatePreviewDeps) {
  const deps = Object.freeze({
    normalizeAggregateInput: normalizeRaw,
    normalizeError: previewErrors,
    buildRulesAggregateContent: (aggregate: NormalizedAggregateValue) =>
      buildRulesAggregateContentWithDeps(aggregate, {
        findResourceById: views.findResourceById,
        BEHAVIORS: ['classical', 'domain', 'ipcidr'],
        FORMATS: ['text', 'yaml'],
      }),
    buildBookSourceAggregateContent: (aggregate: NormalizedAggregateValue) =>
      buildBookSourceContent(aggregate, views, repository),
    previewTvboxAggregate: (
      config: unknown,
      baseUrl: string,
      aggregate: NormalizedAggregateValue,
    ) => buildTvboxPreview({ ...aggregate, config }, baseUrl, views),
    buildProfileContent: content.buildProfileContent,
    buildFileAggregateContent: (aggregate: NormalizedAggregateValue) =>
      buildFileAggregateContentWithDeps(aggregate, {
        findResourceById: views.findResourceById,
      }),
    buildAggregateConfig: (aggregate: NormalizedAggregateValue, innerDeps: PreviewConfigDeps) =>
      buildAggregateConfigWithDeps(aggregate, {
        ...innerDeps,
        aggregateSubscriptionNames: views.aggregateSubscriptionNames,
        DEFAULT_AGGREGATE_OPTIONS,
        fetchCollectionProxies: (name: string) => substore.fetchCollectionProxies(name),
        isSubscriptionEnabled: repository.isSubscriptionEnabled,
        aggregateCollectionName: (id: unknown) => substore.aggregateCollectionName(id),
        ensureAggregateCollection: (
          name: string,
          subs: string[],
          options: { displayName?: unknown },
        ) => substore.ensureAggregateCollection(name, subs, options),
      }),
    renderAggregateContent,
    findResourceById: views.findResourceById,
  });

  return function preview(input: unknown, baseUrl: unknown) {
    return previewConfigFromInput(input, baseUrl, deps);
  };
}
