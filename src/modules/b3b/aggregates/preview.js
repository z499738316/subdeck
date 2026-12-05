/* B3b aggregates 预览接线：只读，不写本地库/不建隐藏链接，token 一律掩码。 */
import { HttpError } from '../../../infra/errors.js';
import { mergeBookSources } from '../../legado/core/index.js';
import { previewConfigFromInput } from './config-build/preview-core.js';
import { buildRulesAggregateContentWithDeps } from './config-build/rules-content-core.js';
import { buildFileAggregateContentWithDeps } from './config-build/file-content-core.js';
import { buildAggregateConfigWithDeps } from './config-build/generate-core.js';
import { renderAggregateContent } from './config-build/yaml.js';
import { buildTvboxIndex } from './tvbox-index/build.js';
import { DEFAULT_AGGREGATE_OPTIONS } from './normalize/constants.js';

function previewErrors(errors, fieldErrors) {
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

function enabledBookSourceResources(aggregate, views, repository) {
  const config = aggregate.config || {};
  const all = repository
    .listResourceRowsByKind('legado_book_source')
    .map((row) => views.rowToResource(row));
  if (config.mode === 'all') return all;
  const ids = new Set(Array.isArray(config.resourceIds) ? config.resourceIds.map(Number) : []);
  return all.filter((resource) => ids.has(Number(resource.id)));
}

function buildBookSourceContent(aggregate, views, repository) {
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

function buildTvboxPreview(value, baseUrl, views) {
  const result = buildTvboxIndex(value.config || {}, {
    resolveResource: (id) => views.findResourceById(id),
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

export function createAggregatePreview({ views, repository, content, substore, normalizeRaw }) {
  const deps = Object.freeze({
    normalizeAggregateInput: normalizeRaw,
    normalizeError: previewErrors,
    buildRulesAggregateContent: (aggregate) =>
      buildRulesAggregateContentWithDeps(aggregate, {
        findResourceById: views.findResourceById,
        BEHAVIORS: ['classical', 'domain', 'ipcidr'],
        FORMATS: ['text', 'yaml'],
      }),
    buildBookSourceAggregateContent: (aggregate) =>
      buildBookSourceContent(aggregate, views, repository),
    previewTvboxAggregate: (config, baseUrl, aggregate) =>
      buildTvboxPreview({ ...aggregate, config }, baseUrl, views),
    buildProfileContent: content.buildProfileContent,
    buildFileAggregateContent: (aggregate) =>
      buildFileAggregateContentWithDeps(aggregate, {
        findResourceById: views.findResourceById,
      }),
    buildAggregateConfig: (aggregate, innerDeps) =>
      buildAggregateConfigWithDeps(aggregate, {
        ...innerDeps,
        aggregateSubscriptionNames: views.aggregateSubscriptionNames,
        DEFAULT_AGGREGATE_OPTIONS,
        fetchCollectionProxies: (name) => substore.fetchCollectionProxies(name),
        isSubscriptionEnabled: repository.isSubscriptionEnabled,
        aggregateCollectionName: (id) => substore.aggregateCollectionName(id),
        ensureAggregateCollection: (name, subs, options) =>
          substore.ensureAggregateCollection(name, subs, options),
      }),
    renderAggregateContent,
    findResourceById: views.findResourceById,
  });

  return function preview(input, baseUrl) {
    return previewConfigFromInput(input, baseUrl, deps);
  };
}
