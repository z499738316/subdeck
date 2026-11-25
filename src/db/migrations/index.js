import { createMcpSchema, migrateMcpSchema } from './mcp-schema.js';
import { migrateAiEndpoints } from './ai-endpoints.js';
import { migrateAiModelTypes } from './ai-model-types.js';
import { migrateTtsResources } from './tts-resources.js';
import { migrateLegacyTvboxAggregates } from './legacy-aggregates.js';
import { migrateAutoSubscriptionLinks } from './auto-subscription-links.js';
import {
  run_ensureMcpServersLastErrorCodeColumn,
  run_ensureMcpAggregationServersLastErrorCodeColumn,
  run_ensureSubscriptionChecksErrorCodeColumn,
  run_ensureAggregatesKindColumn,
  run_ensureAggregatesConfigColumn,
  run_ensureAggregatesHiddenColumn,
  run_ensureResourcesSourceUrlColumn,
  run_ensureResourcesSourceAutoUpdateColumn,
  run_ensureResourcesSourceIntervalColumn,
  run_ensureResourcesSourceSyncedAtColumn,
  run_ensureResourcesSourceCheckedAtColumn,
  run_ensureResourcesSourceErrorColumn,
  run_ensureResourcesRuleTypeColumn,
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
} from './schema-ai-updates.js';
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

function runSchemaMigrations() {
  migrateMcpSchema();
  createMcpSchema();
  run_ensureMcpServersLastErrorCodeColumn();
  run_ensureMcpAggregationServersLastErrorCodeColumn();
  run_ensureSubscriptionChecksErrorCodeColumn();
  run_ensureAggregatesKindColumn();
  run_ensureAggregatesConfigColumn();
  run_ensureAggregatesHiddenColumn();
  run_ensureResourcesSourceUrlColumn();
  run_ensureResourcesSourceAutoUpdateColumn();
  run_ensureResourcesSourceIntervalColumn();
  run_ensureResourcesSourceSyncedAtColumn();
  run_ensureResourcesSourceCheckedAtColumn();
  run_ensureResourcesSourceErrorColumn();
  run_ensureResourcesRuleTypeColumn();
  run_updateLegacyRulesKind();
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
  run_ensureAiUsageCountersCharactersColumn();
  run_ensureAiUsageCountersAudioSecondsColumn();
  run_ensureAiUsageCountersImagesColumn();
  run_ensureAiUsageCountersVideoSecondsColumn();
  run_ensureAiUsageCountersEstimatedRequestsColumn();
  run_ensureResourcesTvboxEpgTemplateColumn();
  run_ensureResourcesTvboxLogoTemplateColumn();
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
  migrateTtsResources();
  migrateLegacyTvboxAggregates();
  migrateAutoSubscriptionLinks();
}
