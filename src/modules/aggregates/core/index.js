// 聚合域公共导出（S6-6b-1）：只做 re-export，由根门面 src/aggregates.js 转出。
export {
  AGGREGATE_FORMATS,
  AGGREGATE_GROUPS,
  AGGREGATE_KINDS,
  AGGREGATE_POLICIES,
  DEFAULT_AGGREGATE_OPTIONS,
  DEFAULT_RULES_AGGREGATE_CONFIG,
  normalizeAggregateInput,
  normalizeAiStrategy,
  buildFileAggregateContent,
  buildRulesAggregateContent,
  renderAggregateContent,
} from './shared-deps.js';
export { aggregatePublicPath, getAggregateFormats, resolveAggregateFormat } from './formats.js';
export { aggregateSubscriptionNames, rowToAggregate } from './rows.js';
export { serializeAggregate } from './stats.js';
export {
  findAggregateById,
  findAggregateBySlug,
  findAggregateBySlugAndKind,
  listAggregates,
} from './queries.js';
export { fetchAggregateFormat, generateAggregateConfig, previewAggregateConfig } from './config.js';
export { buildBookSourceAggregateContent } from './book-source-content.js';
export { deleteAggregate, insertAggregate, updateAggregate } from './writes.js';
export {
  aggregateContentErrorSummary,
  aggregateContentMembership,
  clearAggregateContentCache,
  getAggregateContentCacheInfo,
  inspectAggregateContentCache,
  isAllMembersDisabledError,
  markAggregateContentCacheFailure,
  saveAggregateContentCache,
} from './content-cache.js';
