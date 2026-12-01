/*
 * 聚合域私有依赖桥（S6-6b-1）：把既有 normalize/、config-build/、stats/ 私有目录的
 * 符号集中转出，供 core/ 内其他文件引用。本文件只做 import/re-export，不含领域逻辑；
 * 它同时是这些私有目录的唯一 owner（PRIVATE_DIRS）。
 */
export {
  AGGREGATE_KINDS,
  DEFAULT_AGGREGATE_OPTIONS,
  DEFAULT_AI_MODEL_WEIGHT,
  DEFAULT_RULES_AGGREGATE_CONFIG,
} from '../normalize/constants.js';
export { normalizeAiModelWeights, normalizeAiStrategy } from '../normalize/ai-weights.js';
export { normalizeAggregateInput } from '../normalize/index.js';
export {
  ALL_MEMBERS_DISABLED_CODE,
  resolveAggregateCollection,
} from '../config-build/collection.js';
export { buildAggregateConfig } from '../config-build/generate.js';
export { previewConfigFromInput } from '../config-build/preview.js';
export {
  AGGREGATE_GROUPS,
  AGGREGATE_POLICIES,
  renderAggregateContent,
} from '../config-build/yaml.js';
export { buildRulesAggregateContent } from '../config-build/rules-content.js';
export { buildFileAggregateContent } from '../config-build/file-content.js';
export { AGGREGATE_FORMATS } from '../stats/formats.js';
export { mapRowToAggregate } from '../stats/rows.js';
export { aggregateStats } from '../stats/stats.js';
