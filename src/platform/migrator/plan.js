/*
 * 迁移计划与源指纹（B2-AC-03）。
 *
 * - RESET/SKIP 分类与旧迁移 marker：决定目标空表与 settings 跳过项；
 * - DERIVED_JSON_COLUMNS：派生表 JSON 抽样，失败只计数并重置；
 * - SOURCE_TABLES / SOURCE_COLUMN_COUNTS：2.10.2 指纹（41 表 + 关键列数）。
 */

/** @typedef {string} JsonColumnKind 期望的 JSON 形状：'array'、'object' 或 'any'（其余按任意合法 JSON） */
/** @typedef {{ column: string, kind: JsonColumnKind, allowNull?: boolean, allowEmpty?: boolean }} JsonColumnSpec */

/**
 * @param {string} column 列名
 * @param {JsonColumnKind} kind 期望的 JSON 形状
 * @param {{ allowNull?: boolean, allowEmpty?: boolean }} [extra] 允许 NULL/空串
 * @returns {Readonly<JsonColumnSpec>}
 */
const json = (column, kind, extra = {}) => Object.freeze({ column, kind, ...extra });
export const RESET_TABLES = Object.freeze([
  'tvbox_cache',
  'aggregate_tvbox_cache',
  'subscription_content_cache',
  'subscription_checks',
  'book_source_checks',
  'book_source_check_runs',
  'tvbox_checks',
  'tvbox_check_runs',
  'tvbox_live_channels',
  'host_samples',
  'host_install_links',
  'service_heartbeats',
  'access_logs',
  'mcp_tool_cache',
  'holiday_cache',
  'holiday_fetch_state',
  'notification_deliveries',
]);

export const SKIP_TABLES = Object.freeze(['family_services', 'family_service_checks']);

export const LEGACY_SETTING_MARKERS = Object.freeze([
  'publish_conversion_v1',
  'subscription_content_cache_clear_v1',
  'ai_base_url_merge_v1',
  'mcp_schema_version',
]);

/**
 * 派生 JSON 抽样扫描：失败只计数并重置（不阻断）。
 * @type {Readonly<Record<string, readonly JsonColumnSpec[]>>}
 */
export const DERIVED_JSON_COLUMNS = Object.freeze({
  tvbox_cache: [json('content', 'any')],
  aggregate_tvbox_cache: [json('content', 'any')],
  book_source_check_runs: [
    json('scope_resource_ids', 'array'),
    json('scope_names', 'array'),
    json('skipped_resources', 'array'),
  ],
  tvbox_check_runs: [json('scope_resource_ids', 'array'), json('scope_names', 'array')],
  mcp_tool_cache: [json('tools_json', 'array')],
  holiday_cache: [
    json('source_years', 'array'),
    json('holidays_json', 'array'),
    json('workdays_json', 'array'),
    json('papers_json', 'array'),
    json('warnings_json', 'array'),
  ],
  access_logs: [json('detail', 'object')],
});

/** 2.10.2 表集合指纹（41 张，含 family_*；schema_migrations 不得存在）。 */
export const SOURCE_TABLES = Object.freeze([
  'access_logs',
  'aggregate_tvbox_cache',
  'aggregate_versions',
  'aggregates',
  'ai_upstream_keys',
  'ai_usage_counters',
  'audit_logs',
  'book_source_check_runs',
  'book_source_checks',
  'family_service_checks',
  'family_services',
  'holiday_cache',
  'holiday_fetch_state',
  'host_install_links',
  'host_samples',
  'hosts',
  'mcp_aggregation_servers',
  'mcp_aggregation_tools',
  'mcp_aggregations',
  'mcp_profile_tools',
  'mcp_profiles',
  'mcp_servers',
  'mcp_tokens',
  'mcp_tool_cache',
  'mcp_tool_prefs',
  'notification_channels',
  'notification_deliveries',
  'notification_event_state',
  'resource_versions',
  'resources',
  'service_heartbeats',
  'service_monitors',
  'settings',
  'subscription_access_tokens',
  'subscription_checks',
  'subscription_content_cache',
  'subscription_states',
  'tvbox_cache',
  'tvbox_check_runs',
  'tvbox_checks',
  'tvbox_live_channels',
]);

/** 2.10.2 关键列数指纹；漂移的源库必须拒绝，防止假夹具或未知版本。 */
export const SOURCE_COLUMN_COUNTS = Object.freeze({
  resources: 51,
  aggregates: 18,
  access_logs: 22,
  audit_logs: 10,
  hosts: 23,
  service_monitors: 31,
});
