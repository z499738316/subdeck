import { createMcpSchema, migrateMcpSchema } from './mcp-schema.js';
import { migrateAiEndpoints } from './ai-endpoints.js';
import { migrateAiModelTypes } from './ai-model-types.js';
import { migrateAiModels } from './ai-models.js';
import { migrateAiUpstreamKeys } from './ai-upstream-keys.js';
import { migrateTtsResources } from './tts-resources.js';
import { migrateLegacyTvboxAggregates } from './legacy-aggregates.js';
import { migrateAutoSubscriptionLinks } from './auto-subscription-links.js';
import { runPublishConversionMigration } from './publish-conversion.js';
import { runSubscriptionContentCacheClearMigration } from './subscription-content-cache-clear.js';
import { runAiBaseUrlMergeMigration } from './ai-base-url-merge.js';
import {
  run_ensureMcpServersLastErrorCodeColumn,
  run_ensureMcpAggregationServersLastErrorCodeColumn,
  run_ensureSubscriptionChecksErrorCodeColumn,
  run_ensureAggregatesKindColumn,
  run_ensureAggregatesConfigColumn,
  run_ensureAggregatesHiddenColumn,
  run_ensureAggregatesExpiresAtColumn,
  run_ensureMcpAggregationsExpiresAtColumn,
  run_ensureResourcesSourceUrlColumn,
  run_ensureResourcesSourceAutoUpdateColumn,
  run_ensureResourcesSourceIntervalColumn,
  run_ensureResourcesSourceSyncedAtColumn,
  run_ensureResourcesSourceCheckedAtColumn,
  run_ensureResourcesSourceErrorColumn,
  run_ensureResourcesRuleTypeColumn,
  run_ensureResourcesMergedIntoColumn,
  run_updateLegacyRulesKind,
} from './schema-updates.js';
import {
  run_ensureResourcesAiProtocolColumn,
  run_ensureResourcesAiBaseUrlColumn,
  run_ensureResourcesAiModelColumn,
  run_ensureResourcesAiAuthColumn,
  run_ensureResourcesAiKeyColumn,
  run_ensureResourcesAiAllowPrivateColumn,
  run_ensureResourcesAiThinkingPolicyColumn,
  run_ensureResourcesAiEndpointsColumn,
  run_ensureResourcesAiPriceInputColumn,
  run_ensureResourcesAiPriceOutputColumn,
  run_ensureResourcesAiPriceCacheWriteColumn,
  run_ensureResourcesAiPriceCacheReadColumn,
  run_ensureResourcesAiPriceRequestColumn,
  run_ensureResourcesAiMultiplierColumn,
  run_ensureResourcesAiPricingConfiguredColumn,
  run_ensureResourcesAiBillingModeColumn,
  run_ensureResourcesAiBillingExpressionColumn,
  run_ensureResourcesAiBillingUnitColumn,
  run_ensureResourcesAiBillingUnitSizeColumn,
  run_ensureResourcesAiBillingUnitPriceColumn,
  run_ensureResourcesAiBudgetColumn,
  run_ensureResourcesAiKeyStrategyColumn,
  run_ensureResourcesAiModelTypeColumn,
  run_ensureResourcesAiCapabilitiesColumn,
  run_ensureResourcesAiTypeConfigColumn,
  run_ensureResourcesAiLimitsColumn,
  run_ensureResourcesAiModelsColumn,
  run_ensureAiUpstreamKeysSortColumn,
} from './schema-ai-updates.js';
import { runEnsureHostsAutoUpdateColumns } from './hosts-auto-update.js';
import {
  run_ensureAiUsageCountersCharactersColumn,
  run_ensureAiUsageCountersAudioSecondsColumn,
  run_ensureAiUsageCountersImagesColumn,
  run_ensureAiUsageCountersVideoSecondsColumn,
  run_ensureAiUsageCountersEstimatedRequestsColumn,
  run_ensureResourcesTvboxEpgTemplateColumn,
  run_ensureResourcesTvboxLogoTemplateColumn,
  run_ensureAccessLogsModelColumn,
  run_ensureAccessLogsUpstreamModelColumn,
  run_ensureAccessLogsInputTokensColumn,
  run_ensureAccessLogsOutputTokensColumn,
  run_ensureAccessLogsIsStreamColumn,
  run_ensureAccessLogsFirstByteMsColumn,
  run_createAccessLogsKindModelIndex,
  run_upgradeAccessLogsSortIndexes,
} from './schema-runtime-updates.js';

/* AI 资源增量列/多模型/上游密钥排序：按历史顺序补齐，幂等。 */
function runResourceAiSchemaUpdates() {
  run_ensureResourcesAiProtocolColumn();
  run_ensureResourcesAiBaseUrlColumn();
  run_ensureResourcesAiModelColumn();
  run_ensureResourcesAiAuthColumn();
  run_ensureResourcesAiKeyColumn();
  run_ensureResourcesAiAllowPrivateColumn();
  run_ensureResourcesAiThinkingPolicyColumn();
  run_ensureResourcesAiEndpointsColumn();
  run_ensureResourcesAiPriceInputColumn();
  run_ensureResourcesAiPriceOutputColumn();
  run_ensureResourcesAiPriceCacheWriteColumn();
  run_ensureResourcesAiPriceCacheReadColumn();
  run_ensureResourcesAiPriceRequestColumn();
  run_ensureResourcesAiMultiplierColumn();
  run_ensureResourcesAiPricingConfiguredColumn();
  run_ensureResourcesAiBillingModeColumn();
  run_ensureResourcesAiBillingExpressionColumn();
  run_ensureResourcesAiBillingUnitColumn();
  run_ensureResourcesAiBillingUnitSizeColumn();
  run_ensureResourcesAiBillingUnitPriceColumn();
  run_ensureResourcesAiBudgetColumn();
  run_ensureResourcesAiKeyStrategyColumn();
  run_ensureResourcesAiModelTypeColumn();
  run_ensureResourcesAiCapabilitiesColumn();
  run_ensureResourcesAiTypeConfigColumn();
  run_ensureResourcesAiLimitsColumn();
  run_ensureResourcesAiModelsColumn();
  run_ensureAiUpstreamKeysSortColumn();
}

function runSchemaMigrations() {
  migrateMcpSchema();
  createMcpSchema();
  run_ensureMcpServersLastErrorCodeColumn();
  run_ensureMcpAggregationServersLastErrorCodeColumn();
  run_ensureSubscriptionChecksErrorCodeColumn();
  run_ensureAggregatesKindColumn();
  run_ensureAggregatesConfigColumn();
  run_ensureAggregatesHiddenColumn();
  run_ensureAggregatesExpiresAtColumn();
  run_ensureMcpAggregationsExpiresAtColumn();
  run_ensureResourcesSourceUrlColumn();
  run_ensureResourcesSourceAutoUpdateColumn();
  run_ensureResourcesSourceIntervalColumn();
  run_ensureResourcesSourceSyncedAtColumn();
  run_ensureResourcesSourceCheckedAtColumn();
  run_ensureResourcesSourceErrorColumn();
  run_ensureResourcesRuleTypeColumn();
  run_updateLegacyRulesKind();
  runResourceAiSchemaUpdates();
  run_ensureAiUsageCountersCharactersColumn();
  run_ensureAiUsageCountersAudioSecondsColumn();
  run_ensureAiUsageCountersImagesColumn();
  run_ensureAiUsageCountersVideoSecondsColumn();
  run_ensureAiUsageCountersEstimatedRequestsColumn();
  run_ensureResourcesTvboxEpgTemplateColumn();
  run_ensureResourcesTvboxLogoTemplateColumn();
  run_ensureResourcesMergedIntoColumn();
  runEnsureHostsAutoUpdateColumns();
  run_ensureAccessLogsModelColumn();
  run_ensureAccessLogsUpstreamModelColumn();
  run_ensureAccessLogsInputTokensColumn();
  run_ensureAccessLogsOutputTokensColumn();
  run_ensureAccessLogsIsStreamColumn();
  run_ensureAccessLogsFirstByteMsColumn();
  run_createAccessLogsKindModelIndex();
  run_upgradeAccessLogsSortIndexes();
}

export function runMigrations({ parseAiEndpointList }) {
  runSchemaMigrations();
  migrateAiEndpoints();
  migrateAiModelTypes({ parseAiEndpointList });
  migrateAiModels();
  migrateAiUpstreamKeys();
  migrateTtsResources();
  migrateLegacyTvboxAggregates();
  migrateAutoSubscriptionLinks();
  // 发布口径转换最后执行：此时 AI 模型/密钥与旧聚合迁移已完成，覆盖判定能看到全部聚合。
  runPublishConversionMigration();
  // 存量库可能已有 publish marker（不会重跑），内容快照清空用独立 marker 保证执行一次。
  runSubscriptionContentCacheClearMigration();
  // 一次性合并同 base URL 的 AI 资源（方案 2）；必须在发布转换之后，复用其备份。
  runAiBaseUrlMergeMigration();
}
