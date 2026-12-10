/*
 * 2.10.2 → 3.0 迁移映射（B2-AC-03 / R11）。
 *
 * 这是唯一映射事实源：迁移器只复制这里显式列出的列；源库出现未知表/未知列直接失败。
 * 分类：
 * - copy：资产/配置，保留 ID/时间戳/密文原文；
 * - reset：派生/历史，目标保持空表；
 * - skip：旧版遗留（family_*），只留在 2.10.2 备份。
 */

/** @typedef {string} JsonColumnKind 期望的 JSON 形状：'array'、'object' 或 'any'（其余按任意合法 JSON） */
/** @typedef {{ column: string, kind: JsonColumnKind, allowNull?: boolean, allowEmpty?: boolean }} JsonColumnSpec */
/**
 * @typedef {object} CopyTableSpec
 * @property {'copy'} mode
 * @property {readonly string[]} columns 显式复制的列
 * @property {readonly string[]} dropped 明确丢弃的旧列
 * @property {readonly JsonColumnSpec[]} json 需要校验/重置的 JSON 列
 * @property {readonly string[]} derivedColumns 派生列（如 hosts.last_sample_json）
 */
/** @typedef {{ mode: 'settings', columns: readonly string[] }} SettingsTableSpec */

/**
 * @param {readonly string[]} columns 显式复制的列
 * @param {{ dropped?: readonly string[], json?: readonly JsonColumnSpec[], derivedColumns?: readonly string[] }} [options] 丢弃列/JSON 列/派生列
 * @returns {Readonly<CopyTableSpec>}
 */
function table(columns, options = {}) {
  return Object.freeze({
    mode: 'copy',
    columns: Object.freeze(columns),
    dropped: Object.freeze(options.dropped ?? []),
    json: Object.freeze(options.json ?? []),
    derivedColumns: Object.freeze(options.derivedColumns ?? []),
  });
}

/**
 * @param {string} column 列名
 * @param {JsonColumnKind} kind 期望的 JSON 形状
 * @param {{ allowNull?: boolean, allowEmpty?: boolean }} [extra] 允许 NULL/空串
 * @returns {Readonly<JsonColumnSpec>}
 */
const json = (column, kind, extra = {}) => Object.freeze({ column, kind, ...extra });

/**
 * 唯一映射事实源：表名 → 复制规格（只复制显式列出的列）。
 * @type {Readonly<Record<string, Readonly<CopyTableSpec>>>}
 */
export const COPY_TABLES = Object.freeze({
  resources: table(
    [
      'id',
      'slug',
      'name',
      'kind',
      'behavior',
      'format',
      'interval',
      'description',
      'content',
      'enabled',
      'revision',
      'created_at',
      'updated_at',
      'source_url',
      'source_auto_update',
      'source_interval',
      'source_synced_at',
      'source_checked_at',
      'source_error',
      'rule_type',
      'ai_protocol',
      'ai_base_url',
      'ai_model',
      'ai_auth',
      'ai_allow_private',
      'ai_thinking_policy',
      'ai_endpoints',
      'ai_price_input',
      'ai_price_output',
      'ai_price_cache_write',
      'ai_price_cache_read',
      'ai_price_request',
      'ai_multiplier',
      'ai_pricing_configured',
      'ai_billing_mode',
      'ai_billing_expression',
      'ai_billing_unit',
      'ai_billing_unit_size',
      'ai_billing_unit_price',
      'ai_budget',
      'ai_key_strategy',
      'ai_model_type',
      'ai_capabilities',
      'ai_type_config',
      'ai_limits',
      'ai_models',
      'tvbox_epg_template',
      'tvbox_logo_template',
      'merged_into',
    ],
    {
      dropped: ['access_token', 'ai_key'],
      json: [
        json('ai_endpoints', 'array'),
        json('ai_capabilities', 'array'),
        json('ai_type_config', 'object'),
        json('ai_limits', 'object'),
        json('ai_models', 'array'),
        json('ai_budget', 'object', { allowEmpty: true }),
      ],
    },
  ),
  resource_versions: table(
    [
      'id',
      'resource_id',
      'version_no',
      'created_at',
      'actor',
      'source',
      'content_bytes',
      'content_hash',
      'summary',
      'restored_from_version_no',
      'payload_version',
      'ai_flags',
      'payload_encrypted',
    ],
    {
      json: [
        json('summary', 'object'),
        json('ai_flags', 'object', { allowNull: true, allowEmpty: true }),
      ],
    },
  ),
  aggregates: table(
    [
      'id',
      'slug',
      'name',
      'collection',
      'rule_ids',
      'rule_policies',
      'options',
      'access_token',
      'enabled',
      'revision',
      'expires_at',
      'created_at',
      'updated_at',
      'kind',
      'config',
      'hidden',
    ],
    {
      dropped: ['cached_content', 'cached_at'],
      json: [
        json('rule_ids', 'array'),
        json('rule_policies', 'object'),
        json('options', 'object'),
        json('config', 'object'),
      ],
    },
  ),
  aggregate_versions: table(
    [
      'id',
      'aggregate_id',
      'version_no',
      'created_at',
      'actor',
      'source',
      'content_bytes',
      'content_hash',
      'summary',
      'config_json',
      'restored_from_version_no',
    ],
    { json: [json('summary', 'object'), json('config_json', 'object')] },
  ),
  ai_upstream_keys: table([
    'id',
    'resource_id',
    'name',
    'key_cipher',
    'key_prefix',
    'enabled',
    'weight',
    'sort',
    'created_at',
    'last_used_at',
    'cooldown_until',
    'failure_count',
    'last_error_code',
  ]),
  ai_usage_counters: table([
    'scope_type',
    'scope_id',
    'period_type',
    'period_key',
    'tokens_in',
    'tokens_out',
    'requests',
    'billable_requests',
    'cost',
    'cost_unknown',
    'characters',
    'audio_seconds',
    'images',
    'video_seconds',
    'estimated_requests',
    'soft_alert_at',
    'hard_alert_at',
    'updated_at',
  ]),
  audit_logs: table(
    [
      'id',
      'created_at',
      'action',
      'target_type',
      'target_id',
      'target_name',
      'detail',
      'username',
      'ip',
      'user_agent',
    ],
    { json: [json('detail', 'object')] },
  ),
  hosts: table(
    [
      'id',
      'name',
      'name_key',
      'group_name',
      'token_cipher',
      'token_hash',
      'token_hint',
      'expires_at',
      'tags',
      'last_seen_at',
      'last_seen_ms',
      'last_ts',
      'last_sample_json',
      'last_agent_version',
      'last_rotated_at',
      'auto_update',
      'last_upgrade_status',
      'last_upgrade_from',
      'last_upgrade_to',
      'last_upgrade_error',
      'last_upgrade_at',
      'created_at',
      'updated_at',
    ],
    {
      json: [json('tags', 'array'), json('last_sample_json', 'object')],
      derivedColumns: ['last_sample_json'],
    },
  ),
  service_monitors: table([
    'id',
    'name',
    'name_key',
    'type',
    'group_name',
    'target_cipher',
    'target_summary_cipher',
    'method',
    'expected_status',
    'interval_seconds',
    'timeout_seconds',
    'retries',
    'notify_enabled',
    'enabled',
    'status',
    'last_checked_at',
    'last_up_at',
    'last_down_at',
    'last_response_ms',
    'last_error_type',
    'last_http_status',
    'cert_expires_at',
    'last_redirects',
    'last_attempts',
    'last_notified_status',
    'last_notified_at',
    'last_notify_result',
    'last_notify_detail',
    'target_version',
    'created_at',
    'updated_at',
  ]),
  mcp_servers: table([
    'id',
    'name',
    'slug',
    'transport',
    'config_cipher',
    'host',
    'enabled',
    'direct_enabled',
    'builtin',
    'locked',
    'last_check_status',
    'last_check_at',
    'last_error',
    'last_error_code',
    'created_at',
    'updated_at',
  ]),
  mcp_profiles: table(['id', 'key', 'name', 'description', 'readonly', 'created_at', 'updated_at']),
  mcp_profile_tools: table(['profile_key', 'tool_name', 'enabled']),
  mcp_tool_prefs: table(['server_id', 'tool_name', 'enabled', 'updated_at']),
  mcp_tokens: table(
    [
      'id',
      'name',
      'endpoint_type',
      'endpoint_id',
      'profile',
      'token_hash',
      'token_prefix',
      'scopes',
      'tool_scope',
      'rate_limit',
      'expires_at',
      'last_used_at',
      'enabled',
      'revoked_at',
      'created_at',
    ],
    { json: [json('tool_scope', 'array')] },
  ),
  mcp_aggregations: table([
    'id',
    'name',
    'slug',
    'description',
    'enabled',
    'expires_at',
    'created_at',
    'updated_at',
  ]),
  mcp_aggregation_servers: table([
    'id',
    'aggregation_id',
    'name',
    'slug',
    'transport',
    'config_cipher',
    'host',
    'enabled',
    'last_check_status',
    'last_check_at',
    'last_error',
    'last_error_code',
    'created_at',
    'updated_at',
  ]),
  mcp_aggregation_tools: table(['aggregation_id', 'server_id', 'tool_name', 'enabled']),
  notification_channels: table(
    [
      'id',
      'name',
      'type',
      'enabled',
      'events',
      'allow_private',
      'config_encrypted',
      'last_test_at',
      'created_at',
      'updated_at',
    ],
    { json: [json('events', 'array')] },
  ),
  notification_event_state: table(['event_type', 'event_key', 'object_name', 'last_dispatched_at']),
  subscription_states: table(['name', 'enabled', 'updated_at']),
  subscription_access_tokens: table(['name', 'secret_encrypted', 'updated_at']),
});

/** @type {Readonly<SettingsTableSpec>} */
export const SETTINGS_TABLE = Object.freeze({
  mode: 'settings',
  columns: Object.freeze(['key', 'value']),
});

export const COPY_ORDER = Object.freeze([
  'resources',
  'resource_versions',
  'aggregates',
  'aggregate_versions',
  'ai_upstream_keys',
  'ai_usage_counters',
  'subscription_states',
  'subscription_access_tokens',
  'notification_channels',
  'notification_event_state',
  'hosts',
  'service_monitors',
  'mcp_profiles',
  'mcp_servers',
  'mcp_profile_tools',
  'mcp_tool_prefs',
  'mcp_tokens',
  'mcp_aggregations',
  'mcp_aggregation_servers',
  'mcp_aggregation_tools',
  'audit_logs',
]);
