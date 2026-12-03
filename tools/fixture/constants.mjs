// 夹具生成工具的固定清单与逐表脱敏矩阵声明。
// 只允许出现表名/列名/计数，不得出现任何真实值。

export const TOOL_NAME = 'fixture-snapshot';
export const TOOL_VERSION = '1.6.0';
export const TOOL_MARKER = 'subdeck-fixture-snapshot';
export const MASKING_RULES_VERSION = '2026-12-03.1';
export const SCAN_PATTERNS_VERSION = '2026-11-10.7';

// 与 src/db.js 的 CREATE TABLE 一一对应（41 张业务表，排除 sqlite_*）。
export const TABLE_NAMES = [
  'settings',
  'resources',
  'resource_versions',
  'aggregates',
  'aggregate_versions',
  'ai_upstream_keys',
  'ai_usage_counters',
  'tvbox_cache',
  'aggregate_tvbox_cache',
  'subscription_content_cache',
  'subscription_states',
  'subscription_access_tokens',
  'subscription_checks',
  'book_source_checks',
  'book_source_check_runs',
  'tvbox_checks',
  'tvbox_check_runs',
  'tvbox_live_channels',
  'notification_channels',
  'notification_deliveries',
  'notification_event_state',
  'holiday_cache',
  'holiday_fetch_state',
  'family_services',
  'family_service_checks',
  'access_logs',
  'audit_logs',
  'mcp_servers',
  'mcp_profiles',
  'mcp_profile_tools',
  'mcp_tool_prefs',
  'mcp_tokens',
  'mcp_aggregations',
  'mcp_aggregation_servers',
  'mcp_aggregation_tools',
  'mcp_tool_cache',
  'hosts',
  'host_samples',
  'host_install_links',
  'service_monitors',
  'service_heartbeats',
];

// 逐表敏感列与处理动作（M/S/A/R/E/C，`S` 也覆盖 M/S 组合）。
// settings 的键是行而不是列，测试与文档按 key 单独处理。
export const SENSITIVE_COLUMN_ACTIONS = {
  settings: {
    password_hash: 'C',
    admin_username: 'M',
    ai_api_key: 'E',
    family_status_page_token_cipher: 'E',
    family_status_page_slug: 'M',
    public_base_url: 'S',
    ai_base_url: 'S',
    web_search_endpoint: 'S',
    icp_number: 'S',
    police_number: 'S',
    // R7：用户自定义设备标签 / 模型名，不能原样进入夹具。
    client_labels: 'M',
    ai_model: 'M',
  },
  resources: {
    slug: 'M',
    name: 'M',
    description: 'M',
    content: 'S',
    source_url: 'S',
    access_token: 'S',
    ai_key: 'E',
    ai_base_url: 'S',
    ai_model: 'M',
    ai_models: 'S',
    ai_endpoints: 'S',
    ai_type_config: 'S',
    ai_limits: 'S',
    tvbox_epg_template: 'S',
    tvbox_logo_template: 'S',
    source_error: 'C',
  },
  resource_versions: {
    payload_encrypted: 'E',
    content_hash: 'R',
    actor: 'M',
  },
  aggregates: {
    slug: 'M',
    name: 'M',
    collection: 'M',
    access_token: 'S',
    config: 'S',
    rule_policies: 'S',
    options: 'S',
    cached_content: 'C',
    cached_at: 'C',
  },
  aggregate_versions: {
    config_json: 'S',
    content_bytes: 'R',
    content_hash: 'R',
    actor: 'M',
  },
  ai_upstream_keys: {
    name: 'M',
    key_cipher: 'E',
    key_prefix: 'R',
  },
  ai_usage_counters: {},
  tvbox_cache: {
    content: 'S',
    signature: 'R',
    last_error: 'C',
  },
  aggregate_tvbox_cache: {
    content: 'S',
    signature: 'R',
    last_error: 'C',
  },
  subscription_content_cache: {
    content: 'C',
    signature: 'R',
    last_error: 'C',
  },
  subscription_states: {
    name: 'M',
  },
  subscription_access_tokens: {
    name: 'M',
    secret_encrypted: 'E',
  },
  subscription_checks: {
    subscription_name: 'M',
    display_name: 'M',
    host: 'M',
    content_type: 'S',
    config_signature: 'R',
  },
  book_source_checks: {
    run_id: 'M',
    source_hash: 'R',
    source_name: 'M',
    source_group: 'M',
    host: 'M',
    l2_host: 'M',
  },
  book_source_check_runs: {
    run_id: 'M',
    scope_names: 'M',
    skipped_resources: 'M',
  },
  tvbox_checks: {
    run_id: 'M',
    resource_name: 'M',
    target_name: 'M',
    target_hash: 'R',
    host: 'M',
  },
  tvbox_check_runs: {
    run_id: 'M',
    scope_names: 'M',
  },
  tvbox_live_channels: {
    target_hash: 'R',
    run_id: 'M',
    channel_name: 'M',
    group_name: 'M',
    tvg_id: 'M',
    host: 'M',
  },
  notification_channels: {
    name: 'M',
    config_encrypted: 'E',
  },
  notification_deliveries: {
    object_name: 'M',
    channel_name: 'M',
  },
  notification_event_state: {
    event_key: 'M',
    object_name: 'M',
  },
  holiday_cache: {
    papers_json: 'S',
  },
  holiday_fetch_state: {
    last_error_host: 'M',
  },
  family_services: {
    name: 'M',
    group_name: 'M',
    url_cipher: 'E',
    url_host: 'M',
  },
  family_service_checks: {},
  access_logs: {
    target_name: 'M',
    slug: 'M',
    path: 'M',
    ip: 'A',
    user_agent: 'A',
    detail: 'S',
    variant: 'S',
    model: 'M',
    upstream_model: 'M',
  },
  audit_logs: {
    target_name: 'M',
    detail: 'S',
    username: 'M',
    ip: 'A',
    user_agent: 'A',
  },
  mcp_servers: {
    name: 'M',
    slug: 'M',
    config_cipher: 'E',
    host: 'M',
    last_error: 'C',
  },
  mcp_profiles: {},
  mcp_profile_tools: {
    tool_name: 'M',
  },
  mcp_tool_prefs: {
    tool_name: 'M',
  },
  mcp_tokens: {
    name: 'M',
    token_hash: 'R',
    token_prefix: 'R',
    tool_scope: 'M',
  },
  mcp_aggregations: {
    name: 'M',
    description: 'M',
    slug: 'M',
  },
  mcp_aggregation_servers: {
    name: 'M',
    slug: 'M',
    config_cipher: 'E',
    host: 'M',
    last_error: 'C',
  },
  mcp_aggregation_tools: {
    tool_name: 'M',
  },
  mcp_tool_cache: {
    tools_json: 'S',
    tool_count: 'R',
    last_error: 'C',
  },
  hosts: {
    name: 'M',
    name_key: 'S',
    group_name: 'M',
    token_cipher: 'E',
    token_hash: 'S',
    token_hint: 'M',
    tags: 'M',
    last_sample_json: 'S',
  },
  host_samples: {
    ip: 'S',
  },
  host_install_links: {
    id_hash: 'S',
    token_hash: 'S',
    base_url: 'S',
  },
  service_monitors: {
    name: 'M',
    name_key: 'S',
    group_name: 'M',
    target_cipher: 'E',
    target_summary_cipher: 'E',
    last_notify_detail: 'C',
  },
  service_heartbeats: {},
};

// 已知 JSON/OPML/结构化文本列：只有这些列（或值本身以 { / [ / <opml 开头）
// 才做 pairs/OPML 解析，避免对日志/IP/UA 等普通文本逐值跑结构化正则。
export const STRUCTURED_COLUMNS = new Set([
  'settings.value',
  'resources.content',
  'resources.ai_endpoints',
  'resources.ai_models',
  'resources.ai_type_config',
  'resources.ai_limits',
  'resource_versions.summary',
  'resource_versions.ai_flags',
  'aggregates.rule_ids',
  'aggregates.rule_policies',
  'aggregates.options',
  'aggregates.config',
  'aggregates.cached_content',
  'aggregate_versions.summary',
  'aggregate_versions.config_json',
  'tvbox_cache.content',
  'aggregate_tvbox_cache.content',
  'notification_channels.events',
  'book_source_check_runs.scope_resource_ids',
  'book_source_check_runs.scope_names',
  'book_source_check_runs.skipped_resources',
  'tvbox_check_runs.scope_resource_ids',
  'tvbox_check_runs.scope_names',
  'mcp_tokens.tool_scope',
  'mcp_tool_cache.tools_json',
  'holiday_cache.papers_json',
  'access_logs.detail',
  'audit_logs.detail',
]);

// 整列都是公开枚举（状态/动作/类型）的列：等值扫描只做整值比对意义不大，
// 且这些值会出现在错误报告/日志里造成大量噪声；仅豁免等值检查，
// 原始敏感扫描（scan.mjs）仍然照常执行。
export const PUBLIC_ENUM_COLUMNS = new Set([
  'settings.key',
  'resources.kind',
  'aggregates.kind',
  'notification_channels.events',
  'book_source_checks.reason_code',
  'tvbox_checks.reason_code',
  'audit_logs.action',
  'audit_logs.target_type',
  'access_logs.kind',
  'access_logs.target_type',
]);

// URL 路径中允许保留的公共段；其余段一律映射为 p<8hex>。
export const SAFE_URL_PATH_SEGMENTS = [
  'v1',
  'v1beta',
  'messages',
  'chat',
  'completions',
  'responses',
  'embeddings',
  'images',
  'generations',
  'audio',
  'speech',
  'models',
  'rerank',
  'moderations',
  'files',
  'batches',
  'assistants',
  'threads',
  'runs',
  'status',
  'sub',
  'rules',
  'tvbox',
  'booksource',
  'cc',
  'mcp',
  's',
  'g',
];

// 这些列本身存的是脱敏后重算的哈希/签名，扫描 token 模式时按列豁免。
export const HASH_COLUMNS = new Set([
  'content_hash',
  'source_hash',
  'target_hash',
  'config_signature',
  'signature',
  'token_hash',
]);

// 允许出现在夹具里的网络标识范围。
export const ALLOWED_HOST_SUFFIXES = ['.example.test'];
export const ALLOWED_IPV4_CIDRS = ['192.0.2.0/24', '198.51.100.0/24', '203.0.113.0/24'];
export const ALLOWED_IPV6_PREFIX = '2001:db8:';
export const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', '[::1]']);

// 真实 content_bytes 超过该值时不再构造等长 payload，按 C 清空并计数。
export const MAX_VERSION_PAYLOAD_BYTES = 2 * 1024 * 1024;

export const PRODUCTION_DOMAIN_PATTERNS = [/subdeck\.gow\.cc/i, /(^|[^a-z0-9-])gow\.cc/i];

export const UA_SIGNATURES = [
  'Mozilla/',
  'curl/',
  'Wget/',
  'python-requests',
  'okhttp/',
  'Go-http-client',
  'Clash',
  'sing-box',
  'Surge',
  'Quantumult',
  'Shadowrocket',
  'v2rayN',
  'Stash',
  'Hiddify',
  'Mihomo',
];
