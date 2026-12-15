/* B3b aggregates 预览接线：只读，不写本地库/不建隐藏链接，token 一律掩码。 */
import { secureToken } from '../../b3c/hash.js';
import { HttpError } from '../../../infra/errors.js';
import { moduleLogger } from '../../../infra/logger.js';
import { mergeBookSources, orderBookSourceResources } from '../../legado/core/index.js';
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

type ProfileContentOptions = {
  baseUrl?: unknown;
  maskTokens: boolean;
  createLinks: boolean;
  existingSubscriptions?: Set<string> | null;
  allowSoftSkipped?: boolean;
};

function profileContentAggregate(aggregate: NormalizedAggregateValue): InternalAggregate {
  return {
    ...aggregate,
    ruleIds: aggregate.ruleIds || [],
    accessToken: aggregate.accessToken || '',
  };
}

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
    options: ProfileContentOptions,
  ): ProfileContentResult;
}

interface PreviewSubstore {
  fetchCollectionProxies(name: string): Promise<UpstreamRecord[]>;
  aggregateCollectionName(id: unknown): string;
  ensureAggregateCollection(
    name: string,
    subscriptions: string[],
    options: {
      displayName?: unknown;
      force?: boolean;
      revision?: unknown;
      readCurrentRevision?: (() => unknown) | null;
    },
  ): Promise<unknown>;
  deleteAggregateCollection(name: string): Promise<void>;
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
  resolveExistingSubscriptions?: (names: string[]) => Promise<Set<string>>;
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
  aggregate: NormalizedAggregateValue,
  views: PreviewViews,
  repository: PreviewRepository,
): ResourceView[] {
  const config: Record<string, unknown> = aggregate.config || {};
  const all = repository
    .listResourceRowsByKind('legado_book_source')
    .map((row) => views.rowToResource(row))
    .filter((resource): resource is ResourceView => resource !== null);
  if (config.mode === 'all') return all;
  return orderBookSourceResources(all, config.resourceIds);
}

function buildBookSourceContent(
  aggregate: NormalizedAggregateValue,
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

function buildTvboxPreview(value: NormalizedAggregateValue, baseUrl: string, views: PreviewViews) {
  const result = buildTvboxIndex(value.config || {}, {
    resolveResource: (id: unknown) => views.findResourceById(id),
    publicBaseUrl: baseUrl,
    aggregate: value,
  });
  return {
    content: result.body,
    contentType: 'application/json; charset=utf-8',
    stats: result.stats,
    warnings: result.warnings,
    multiRepo: Number(result.stats.multiRepoResources) > 0,
  };
}

function createTempCollectionBuilder(
  views: PreviewViews,
  repository: PreviewRepository,
  substore: PreviewSubstore,
) {
  return async (aggregate: NormalizedAggregateValue, innerDeps: PreviewConfigDeps) => {
    // 每次预览使用服务端随机临时集合，并发请求互不共享，结束后在 finally 清理。
    const tempName = `__subdeck_preview_${secureToken(16)}`;
    let cleanupNeeded = false;
    try {
      return await buildAggregateConfigWithDeps(aggregate, {
        ...innerDeps,
        aggregateSubscriptionNames: views.aggregateSubscriptionNames,
        DEFAULT_AGGREGATE_OPTIONS,
        fetchCollectionProxies: (name: string) => substore.fetchCollectionProxies(name),
        isSubscriptionEnabled: repository.isSubscriptionEnabled,
        aggregateCollectionName: () => tempName,
        ensureAggregateCollection: (
          name: string,
          subs: string[],
          options: { displayName?: unknown },
        ) => {
          cleanupNeeded = true;
          return substore.ensureAggregateCollection(tempName, subs, options);
        },
      });
    } finally {
      if (cleanupNeeded) {
        try {
          await substore.deleteAggregateCollection(tempName);
        } catch {
          moduleLogger('aggregate-preview').warn('预览临时集合清理失败', {});
        }
      }
    }
  };
}

function createPreviewDeps({
  views,
  repository,
  content,
  substore,
  normalizeRaw,
  resolveExistingSubscriptions,
}: CreateAggregatePreviewDeps) {
  return Object.freeze({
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
      config: Record<string, unknown>,
      baseUrl: string,
      aggregate: NormalizedAggregateValue,
    ) => buildTvboxPreview({ ...aggregate, config }, baseUrl, views),
    buildProfileContent: (aggregate: NormalizedAggregateValue, options: ProfileContentOptions) =>
      content.buildProfileContent(profileContentAggregate(aggregate), options),
    resolveExistingSubscriptions,
    buildFileAggregateContent: (aggregate: NormalizedAggregateValue) =>
      buildFileAggregateContentWithDeps(aggregate, {
        findResourceById: views.findResourceById,
      }),
    buildAggregateConfig: createTempCollectionBuilder(views, repository, substore),
    renderAggregateContent,
    findResourceById: views.findResourceById,
  });
}

export function createAggregatePreview(deps: CreateAggregatePreviewDeps) {
  const built = createPreviewDeps(deps);
  return function preview(input: unknown, baseUrl: unknown) {
    return previewConfigFromInput(input, baseUrl, built);
  };
}
