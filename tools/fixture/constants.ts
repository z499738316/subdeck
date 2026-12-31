// 夹具生成工具的固定清单与逐表脱敏矩阵声明。
// 只允许出现表名/列名/计数，不得出现任何真实值。
// 表清单权威：src/platform/migrations/sql/001..023 重放结果 + .quality/structure-baseline.json
// 的 tables.fullChain（迁移全链，schema_migrations 由 runner 建 4 列）；
// 一致性由 test/fixture-schema-derived.test.ts 派生断言守卫，漂移即红。

export const TOOL_NAME = 'fixture-snapshot';
export const TOOL_VERSION = '1.7.0';
export const TOOL_MARKER = 'subdeck-fixture-snapshot';
export const MASKING_RULES_VERSION = '2026-12-28.1';
export const SCAN_PATTERNS_VERSION = '2026-11-10.7';

// 与迁移全链（001..023 重放）的业务表一一对应（排除 sqlite_*；schema_migrations
// 也在本清单内，全部 72 表都参与 precheck/脱敏）。
export const TABLE_NAMES = [
  'settings',
  'app_meta',
  'auth_sessions',
  'schema_migrations',
  'resources',
  'resource_versions',
  'aggregates',
  'aggregate_versions',
  'aggregate_access_keys',
  'ai_upstream_keys',
  'ai_usage_counters',
  'aggregate_tvbox_cache',
  'subscription_content_cache',
  'subscription_states',
  'subscription_access_tokens',
  'subscription_checks',
  'subscription_node_stats',
  'subscription_node_stats_state',
  'subscription_speedtest_results',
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
  'mcp_aggregation_versions',
  'mcp_tool_cache',
  'hosts',
  'host_samples',
  'host_install_links',
  'host_alert_state',
  'service_monitors',
  'service_heartbeats',
  'service_cert_notice_state',
  'monitor_maintenance_windows',
  'monitor_maintenance_notify_state',
  'status_page_events',
  'status_page_event_updates',
  'resource_change_notify_state',
  'aggregate_expiry_notice_state',
  'mcp_aggregate_expiry_notice_state',
  'pat_tokens',
  'ai_request_samples',
  'host_plugins',
  'host_plugin_versions',
  'host_plugin_configs',
  'ai_workbench_capabilities',
  'ai_workbench_agents',
  'ai_workbench_conversations',
  'ai_workbench_runs',
  'ai_workbench_messages',
  'ai_workbench_run_events',
  'ai_workbench_proposals',
  'ai_workbench_knowledge_chunks',
  'ai_workbench_triggers',
  'ai_trigger_delivery_records',
  'ai_workbench_outputs',
  'ai_workbench_external_mcp_grants',
];

// 逐表敏感列与处理动作（M/S/A/R/E/C，`S` 也覆盖 M/S 组合）。
// settings 的键是行而不是列，测试与文档按 key 单独处理。
export const SENSITIVE_COLUMN_ACTIONS: Record<string, Record<string, string>> = {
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
    // 4.x 新增敏感形状键（安全 prep T1-8 部分；T1-8 全量派生清单登记为移交项）。
    monitor_status_page_slug: 'M',
    monitor_status_page_token_cipher: 'E',
    monitor_status_page_token_hint: 'M',
    speedtest_target: 'S',
  },
  app_meta: {
    // 键值表，逐行处理（同 settings）：固定产品键整键重写；订阅名派生键按映射后的
    // 名称重派生；未知键 fail-closed（整键映射 + value 清空并计数）。
    key: 'S',
    value: 'S',
  },
  auth_sessions: {
    // 凭据摘要与用户名（001「预留、空置」注释已过时，4.x 会话行真实写入）。
    id: 'M',
    token_hash: 'R',
    username: 'M',
  },
  schema_migrations: {},
  resources: {
    slug: 'M',
    name: 'M',
    description: 'M',
    content: 'S',
    source_url: 'S',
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
  },
  aggregate_versions: {
    config_json: 'S',
    content_bytes: 'R',
    content_hash: 'R',
    actor: 'M',
  },
  aggregate_access_keys: {
    name: 'M',
    remark: 'M',
    key_cipher: 'E',
    key_hint: 'R',
    key_digest: 'R',
    // 限额 JSON：R5 裁决——额度数值可能暴露套餐，未知键数字一律清零（比 AC 更严）。
    budget_json: 'S',
  },
  ai_upstream_keys: {
    name: 'M',
    key_cipher: 'E',
    key_prefix: 'R',
  },
  ai_usage_counters: {},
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
  subscription_node_stats: {
    // sha256({collection, members, epoch}) 截断指纹，可对候选订阅名做字典验证，必须重算。
    member_sequence: 'R',
    protocol_counts: 'S',
    region_counts: 'S',
  },
  subscription_node_stats_state: {
    // last_failure 为封闭失败类别（src/modules/b3b/aggregates/node-stats/record.ts
    // FAILURE_CATEGORIES，写入前已钳制）→ 按保留 + EXACT_VALUES 处理。
  },
  subscription_speedtest_results: {
    node_name: 'M',
    // 无 CHECK 的协议名（节点类型小写）：按自由文本映射（更严）。
    protocol: 'M',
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
    // 与 audit_logs / ai_request_samples 同一映射（三表一致）。
    request_id: 'M',
  },
  audit_logs: {
    target_name: 'M',
    detail: 'S',
    username: 'M',
    ip: 'A',
    user_agent: 'A',
    request_id: 'M',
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
  mcp_aggregation_versions: {
    actor: 'M',
    content_bytes: 'R',
    content_hash: 'R',
    config_json: 'S',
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
  host_alert_state: {},
  service_monitors: {
    name: 'M',
    name_key: 'S',
    group_name: 'M',
    target_cipher: 'E',
    target_summary_cipher: 'E',
    last_notify_detail: 'C',
    // 断言配置 JSON（普通配置，不含目标/凭据）：结构化清洗。
    assertions_json: 'S',
  },
  service_heartbeats: {},
  service_cert_notice_state: {},
  monitor_maintenance_windows: {
    title: 'M',
    scope_group: 'M',
    note: 'M',
  },
  monitor_maintenance_notify_state: {},
  status_page_events: {
    title: 'M',
    scope_group: 'M',
  },
  status_page_event_updates: {
    note: 'M',
  },
  resource_change_notify_state: {},
  aggregate_expiry_notice_state: {},
  mcp_aggregate_expiry_notice_state: {},
  pat_tokens: {
    name: 'M',
    token_hash: 'R',
  },
  ai_request_samples: {
    request_id: 'M',
    aggregate_name: 'M',
    resource_name: 'M',
    client_model: 'M',
    upstream_model: 'M',
  },
  host_plugins: {
    // 插件 id 来自 manifest，属私有命名；三张插件表同一映射。
    id: 'M',
    name: 'M',
    display_name: 'M',
    description: 'M',
    manifest_json: 'S',
    source_repo_url: 'S',
    source_path: 'M',
    source_ref: 'M',
    source_commit: 'R',
    archive_sha256: 'R',
    lockfile_sha256: 'R',
    last_snapshot: 'C',
    last_error_message: 'C',
    // 版本串/错误类别为插件 manifest 自由文本，比 AC（保留）更严：映射/重写。
    version: 'M',
    previous_version: 'M',
    last_error_category: 'M',
  },
  host_plugin_versions: {
    plugin_id: 'M',
    manifest_json: 'S',
    source_repo_url: 'S',
    source_path: 'M',
    source_ref: 'M',
    source_commit: 'R',
    archive_sha256: 'R',
    lockfile_sha256: 'R',
    version: 'M',
  },
  host_plugin_configs: {
    plugin_id: 'M',
    config_cipher: 'E',
  },
  ai_workbench_capabilities: {
    // 能力引用（tool_name/operation_id）与描述按更严处理：映射（安全 prep 取舍 #3）。
    tool_name: 'M',
    operation_id: 'M',
    path: 'S',
    description: 'M',
    input_schema: 'S',
    description_override: 'M',
    role_visibility: 'S',
    // schema_hash 为 64 位 SHA-256（写入层常量形状），由脱敏后的 schema 重算。
    schema_hash: 'R',
  },
  ai_workbench_agents: {
    // 对话角色名/提示词一律映射（含迁移 017 预置的内置六角色，取舍 #3 更严）。
    name: 'M',
    system_prompt: 'M',
    model_override: 'M',
    tool_policy: 'S',
    budget_policy: 'S',
  },
  ai_workbench_conversations: {
    title: 'M',
  },
  ai_workbench_runs: {
    title: 'M',
    input: 'M',
    model: 'M',
    error: 'C',
    budget_usage: 'S',
    usage_json: 'S',
    summary_json: 'S',
    diagnosis_json: 'S',
    started_by: 'M',
  },
  ai_workbench_messages: {
    content: 'M',
    meta: 'S',
  },
  ai_workbench_run_events: {
    payload: 'S',
  },
  ai_workbench_proposals: {
    title: 'M',
    summary: 'M',
    payload: 'S',
    diff_json: 'S',
    origin: 'S',
    snapshot_json: 'S',
    snapshot_size: 'R',
    target_fingerprint: 'R',
    capability_hash: 'R',
    failure_kind: 'M',
    exec_result: 'C',
    decided_by: 'M',
    created_by: 'M',
    // 安全 prep 勘误（2026-12-27）：target_id 为模型入参原样落库，列入 M。
    // 契约钉子：test/fixture-schema-derived.test.ts 断言恒为 M，漂移即红。
    target_id: 'M',
    // 能力引用与编号比 AC（保留）更严：映射。
    number_text: 'M',
    tool_name: 'M',
    operation_id: 'M',
    path: 'S',
  },
  ai_workbench_knowledge_chunks: {
    // 仓库文档派生，但按安全 prep 取舍 #2 从严：正文/标题/路径/版本映射，哈希重算。
    title: 'M',
    content: 'M',
    doc_path: 'M',
    doc_version: 'M',
    content_hash: 'R',
  },
  // 触发器（Phase 2 批 1）：提示词模板 / 时间表达式 / 事件键 / 名称与创建者为模型或
  // 口述派生文本 → M；三个 JSON 配置为结构化载体 → S（结构化解析 + 键值脱敏）；
  // webhook_token 本批恒空（保留空值，永不注入）；枚举 / 布尔 / 计数 / 外键 / 时间戳保留。
  ai_workbench_triggers: {
    name: 'M',
    schedule: 'M',
    event_key: 'M',
    // 本批恒空列：出现即清空（C，掩码器登记 allowedClear），防止任何写入路径带入值。
    webhook_token: 'C',
    filter: 'S',
    prompt_template: 'M',
    delivery: 'S',
    dedupe: 'S',
    created_by: 'M',
  },
  // 投递记录（Phase 2 批 2）：全标量（外键/枚举/计数/时间戳/固定错误类别短语），无敏感列。
  ai_trigger_delivery_records: {},
  // 产出（Phase 3 批 1）：标题 / 计划 / 正文 / 创建者为口述派生文本 → M；definition /
  // delivery 为结构化载体 → S（fail-closed 最小化）；类型 / 启停 / 最近生成时间 / 时间戳保留。
  ai_workbench_outputs: {
    title: 'M',
    definition: 'S',
    schedule: 'M',
    delivery: 'S',
    content: 'M',
    created_by: 'M',
  },
  // 外部 MCP 授权（Phase 4 批 7，迁移 023）：工具名与两枚指纹为自由文本 → 映射；创建者映射；
  // agent_id / server_id / created_at 保留（外键/弱引用/时间戳）。
  ai_workbench_external_mcp_grants: {
    tool_name: 'M',
    tool_fingerprint: 'M',
    state_fingerprint: 'M',
    created_by: 'M',
  },
};

// 已知 JSON/OPML/结构化文本列：只有这些列（或值本身以 { / [ / <opml 开头）
// 才做 pairs/OPML 解析，避免对日志/IP/UA 等普通文本逐值跑结构化正则。
export const STRUCTURED_COLUMNS = new Set([
  'settings.value',
  'app_meta.value',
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
  'aggregate_versions.summary',
  'aggregate_versions.config_json',
  'aggregate_access_keys.budget_json',
  'mcp_aggregation_versions.config_json',
  'aggregate_tvbox_cache.content',
  'subscription_node_stats.protocol_counts',
  'subscription_node_stats.region_counts',
  'service_monitors.assertions_json',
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
  'ai_workbench_capabilities.role_visibility',
  'ai_workbench_capabilities.input_schema',
  'ai_workbench_agents.tool_policy',
  'ai_workbench_agents.budget_policy',
  'ai_workbench_runs.budget_usage',
  'ai_workbench_runs.usage_json',
  'ai_workbench_runs.summary_json',
  'ai_workbench_runs.diagnosis_json',
  'ai_workbench_messages.meta',
  'ai_workbench_run_events.payload',
  'ai_workbench_proposals.payload',
  'ai_workbench_proposals.diff_json',
  'ai_workbench_triggers.filter',
  'ai_workbench_triggers.delivery',
  'ai_workbench_triggers.dedupe',
  'ai_workbench_proposals.origin',
  'ai_workbench_proposals.snapshot_json',
  'ai_workbench_outputs.definition',
  'ai_workbench_outputs.delivery',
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
// 裸列名跨表生效：新增列只允许确实全部是重算哈希形状的列名。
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
