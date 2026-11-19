import { db } from '../connection.js';
import { ensureColumn } from './mcp-schema.js';

function ensureMcpServersLastErrorCodeColumn() {
  ensureColumn('mcp_servers', 'last_error_code', "TEXT NOT NULL DEFAULT ''");
}

function ensureMcpAggregationServersLastErrorCodeColumn() {
  ensureColumn('mcp_aggregation_servers', 'last_error_code', "TEXT NOT NULL DEFAULT ''");
}

/* 订阅体检的脱敏底层错误码（1.25.0）；旧库幂等补列，历史行默认空串。 */
function ensureSubscriptionChecksErrorCodeColumn() {
  ensureColumn('subscription_checks', 'error_code', "TEXT NOT NULL DEFAULT ''");
}

function ensureAggregatesKindColumn() {
  ensureColumn('aggregates', 'kind', "TEXT NOT NULL DEFAULT 'substore'");
}

function ensureAggregatesConfigColumn() {
  ensureColumn('aggregates', 'config', "TEXT NOT NULL DEFAULT '{}'");
}

/* 订阅卡片生成的单订阅链接复用聚合存储，但不在聚合配置列表中展示。 */
function ensureAggregatesHiddenColumn() {
  ensureColumn('aggregates', 'hidden', 'INTEGER NOT NULL DEFAULT 0');
}

/* 资源的第三方来源链接；只记录来源，导入内容仍保存在 content 中。 */
function ensureResourcesSourceUrlColumn() {
  ensureColumn('resources', 'source_url', "TEXT NOT NULL DEFAULT ''");
}

/* 第三方来源的自动更新配置与最近同步状态。 */
function ensureResourcesSourceAutoUpdateColumn() {
  ensureColumn('resources', 'source_auto_update', 'INTEGER NOT NULL DEFAULT 1');
}

function ensureResourcesSourceIntervalColumn() {
  ensureColumn('resources', 'source_interval', 'INTEGER NOT NULL DEFAULT 21600');
}

function ensureResourcesSourceSyncedAtColumn() {
  ensureColumn('resources', 'source_synced_at', 'TEXT');
}

function ensureResourcesSourceCheckedAtColumn() {
  ensureColumn('resources', 'source_checked_at', 'TEXT');
}

function ensureResourcesSourceErrorColumn() {
  ensureColumn('resources', 'source_error', "TEXT NOT NULL DEFAULT ''");
}

/* 规则子类型（1.19.0）：proxy 代理规则 / replace 书源净化 / toc 书源目录。 */
function ensureResourcesRuleTypeColumn() {
  ensureColumn('resources', 'rule_type', "TEXT NOT NULL DEFAULT 'proxy'");
}

/* 旧版单独的「代理规则」资源统一并入「规则」+ proxy。 */
function updateLegacyRulesKind() {
  db.exec("UPDATE resources SET kind = 'rules', rule_type = 'proxy' WHERE kind = 'mihomo_rules'");
}

export function run_ensureMcpServersLastErrorCodeColumn() {
  ensureMcpServersLastErrorCodeColumn();
}

export function run_ensureMcpAggregationServersLastErrorCodeColumn() {
  ensureMcpAggregationServersLastErrorCodeColumn();
}

export function run_ensureSubscriptionChecksErrorCodeColumn() {
  ensureSubscriptionChecksErrorCodeColumn();
}

export function run_ensureAggregatesKindColumn() {
  ensureAggregatesKindColumn();
}

export function run_ensureAggregatesConfigColumn() {
  ensureAggregatesConfigColumn();
}

export function run_ensureAggregatesHiddenColumn() {
  ensureAggregatesHiddenColumn();
}

export function run_ensureResourcesSourceUrlColumn() {
  ensureResourcesSourceUrlColumn();
}

export function run_ensureResourcesSourceAutoUpdateColumn() {
  ensureResourcesSourceAutoUpdateColumn();
}

export function run_ensureResourcesSourceIntervalColumn() {
  ensureResourcesSourceIntervalColumn();
}

export function run_ensureResourcesSourceSyncedAtColumn() {
  ensureResourcesSourceSyncedAtColumn();
}

export function run_ensureResourcesSourceCheckedAtColumn() {
  ensureResourcesSourceCheckedAtColumn();
}

export function run_ensureResourcesSourceErrorColumn() {
  ensureResourcesSourceErrorColumn();
}

export function run_ensureResourcesRuleTypeColumn() {
  ensureResourcesRuleTypeColumn();
}

export function run_updateLegacyRulesKind() {
  updateLegacyRulesKind();
}
