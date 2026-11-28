/**
 * 聚合门面（S6-6b-1）：实现归位 src/modules/aggregates/core/，7 处聚合表 SQL 归
 * src/db/aggregates.js（经 src/db.js 增量 re-export 暴露）。本文件只做 re-export，
 * 公共导出名称/typeof/arity 与 base 一致。
 */
export {
  AGGREGATE_FORMATS,
  AGGREGATE_GROUPS,
  AGGREGATE_KINDS,
  AGGREGATE_POLICIES,
  DEFAULT_AGGREGATE_OPTIONS,
  DEFAULT_RULES_AGGREGATE_CONFIG,
  aggregatePublicPath,
  aggregateSubscriptionNames,
  buildBookSourceAggregateContent,
  buildFileAggregateContent,
  buildRulesAggregateContent,
  deleteAggregate,
  fetchAggregateFormat,
  findAggregateById,
  findAggregateBySlug,
  findAggregateBySlugAndKind,
  generateAggregateConfig,
  getAggregateFormats,
  insertAggregate,
  listAggregates,
  normalizeAggregateInput,
  normalizeAiStrategy,
  previewAggregateConfig,
  renderAggregateContent,
  resolveAggregateFormat,
  rowToAggregate,
  serializeAggregate,
  updateAggregate,
} from './modules/aggregates/core/index.js';
