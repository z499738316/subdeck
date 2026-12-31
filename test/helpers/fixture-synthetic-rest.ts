// 合成夹具的后半部分表：体检、通知、日志、MCP、插件宿主与 AI 工作台。
import type { Database } from 'node:sqlite';
import { encryptWithKey } from '../../tools/fixture/crypto.ts';
import { insert } from './fixture-synthetic-insert.ts';

interface SyntheticTokens {
  hiddenToken: string;
  resourceSlug: string;
  subscription: string;
  runId: string;
  tvRunId: string;
  targetHash: string;
}

interface McpKeyValue {
  key: string;
  value: string;
}

interface McpTransportConfig {
  command: string;
  args: string[];
  url?: string;
  env: McpKeyValue[];
  headers: McpKeyValue[];
  allowPrivate: boolean;
  cwd: string;
  timeout: number;
}

interface McpConfigs {
  stdioConfig: McpTransportConfig;
  httpConfig: McpTransportConfig;
}

const NOW = '2026-11-01T00:00:00.000Z';

function insertSubscriptionChecks(db: Database, prodKey: Buffer, now: string): void {
  insert(db, 'subscription_states', { name: '真实订阅', enabled: 1, updated_at: now });
  insert(db, 'subscription_access_tokens', {
    name: '真实订阅',
    secret_encrypted: encryptWithKey(prodKey, 'REAL_SUB_TOKEN'),
    updated_at: now,
  });
  insert(db, 'subscription_checks', {
    subscription_name: '真实订阅',
    display_name: '真实订阅别名',
    status: 'ok',
    host: 'real-sub.example.com:8443',
    config_signature: 'e'.repeat(40),
    checked_at: now,
    created_at: now,
  });
  // A4：订阅统计摘要与测速。
  insert(db, 'subscription_node_stats', {
    aggregate_id: 1,
    format: 'mihomo',
    member_sequence: 'REAL_MEMBER_SEQUENCE',
    stats_at: now,
    node_count: 12,
    dedupe_count: 10,
    duplicate_count: 2,
    protocol_counts: JSON.stringify({ shadowsocks: 7, vmess: 3 }),
    region_counts: JSON.stringify({ 香港: 6, 日本: 4 }),
    partial: 0,
    unchanged: 0,
    repeat_count: 0,
  });
  insert(db, 'subscription_node_stats_state', {
    aggregate_id: 1,
    format: 'mihomo',
    last_attempt_at: now,
    last_failure: 'timeout',
    member_epoch: 3,
  });
  insert(db, 'subscription_speedtest_results', {
    aggregate_id: 1,
    node_name: '真实节点',
    protocol: 'shadowsocks',
    layer: 'tcp',
    latency_ms: 120,
    ok: 1,
    failure: '',
    run_seq: 1,
    measured_at: now,
  });
}

function insertBookChecks(db: Database, tokens: SyntheticTokens, now: string): void {
  insert(db, 'book_source_checks', {
    run_id: tokens.runId,
    source_hash: 'f'.repeat(64),
    source_name: '真实书名',
    source_group: '真实合集',
    host: 'book.real.example.com',
    l2_host: 'l2.real.example.com',
    status: 'ok',
    checked_at: now,
    created_at: now,
  });
  insert(db, 'book_source_check_runs', {
    run_id: tokens.runId,
    scope_names: JSON.stringify(['真实合集']),
    scope_resource_ids: '[1]',
    started_at: now,
    created_at: now,
  });
}

function insertTvboxChecks(db: Database, tokens: SyntheticTokens, now: string): void {
  insert(db, 'tvbox_checks', {
    run_id: tokens.tvRunId,
    resource_id: 1,
    resource_name: '真实资源名',
    target_hash: tokens.targetHash,
    target_name: '真实站点名',
    host: 'tv.real.example.com:8080',
    status: 'pass',
    checked_at: now,
    created_at: now,
  });
  insert(db, 'tvbox_check_runs', {
    run_id: tokens.tvRunId,
    scope_names: JSON.stringify(['真实资源名']),
    started_at: now,
    created_at: now,
  });
  insert(db, 'tvbox_live_channels', {
    resource_id: 1,
    target_hash: tokens.targetHash,
    run_id: tokens.tvRunId,
    channel_name: '真实频道',
    group_name: '真实分组',
    tvg_id: 'real-tvg',
    host: 'iptv.real.example.com:9000',
    checked_at: now,
    created_at: now,
  });
}

function insertChecks(db: Database, prodKey: Buffer, tokens: SyntheticTokens): void {
  insertSubscriptionChecks(db, prodKey, NOW);
  insertBookChecks(db, tokens, NOW);
  insertTvboxChecks(db, tokens, NOW);
}

function insertNotificationRows(db: Database, prodKey: Buffer, now: string): void {
  insert(db, 'notification_channels', {
    name: '真实渠道',
    type: 'webhook',
    events: '["source_sync_failed"]',
    config_encrypted: encryptWithKey(
      prodKey,
      JSON.stringify({
        type: 'webhook',
        url: 'https://hooks.real.example.com/x',
        headerName: 'X-Auth',
        headerValue: 'REAL_HEADER',
        signingSecret: 'REALSIGN',
      }),
    ),
    created_at: now,
    updated_at: now,
  });
  insert(db, 'notification_deliveries', {
    created_at: now,
    event_type: 'source_sync_failed',
    object_name: '真实资源名',
    channel_id: 1,
    channel_name: '真实渠道',
    result: 'success',
  });
  insert(db, 'notification_event_state', {
    event_type: 'source_sync_failed',
    event_key: '真实资源名',
    object_name: '真实资源名',
    last_dispatched_at: now,
  });
}

function insertHolidayRows(db: Database, now: string): void {
  insert(db, 'holiday_cache', {
    year: 2026,
    source: 'holiday-cn',
    source_years: '[2026]',
    holidays_json: '[]',
    workdays_json: '[]',
    fetched_at: now,
    checked_at: now,
  });
  insert(db, 'holiday_fetch_state', {
    source: 'holiday-cn',
    year: 2026,
    last_error_host: 'cdn.jsdelivr.net',
  });
}

// A2：告警/提醒去重状态（纯状态，最小动作；依赖 hosts/monitors/aggregates/mcp 父行）。
function insertAlertStateRows(db: Database, now: string): void {
  insert(db, 'host_alert_state', {
    host_id: 1,
    metric: 'cpu',
    last_attempt_at: now,
    last_alert_at: now,
  });
  insert(db, 'service_cert_notice_state', {
    monitor_id: 1,
    cert_expires_at: '2026-12-01T00:00:00.000Z',
    tier: 1,
    last_attempt_at: now,
    sent_at: now,
  });
  insert(db, 'aggregate_expiry_notice_state', {
    aggregate_id: 2,
    expires_at: '2026-12-01T00:00:00.000Z',
    kind: 'expiring',
    last_attempt_at: now,
    sent_at: now,
  });
  insert(db, 'mcp_aggregate_expiry_notice_state', {
    aggregation_id: 1,
    expires_at: '2026-12-01T00:00:00.000Z',
    kind: 'expired',
    last_attempt_at: now,
    sent_at: now,
  });
  insert(db, 'monitor_maintenance_notify_state', {
    monitor_id: 1,
    pending_down: 1,
    updated_at: now,
  });
  insert(db, 'resource_change_notify_state', {
    resource_id: 1,
    last_notified_at: now,
  });
}

// A5：维护窗口与状态页事件。
function insertStatusEventRows(db: Database, now: string): void {
  insert(db, 'monitor_maintenance_windows', {
    id: 1,
    title: '真实维护窗口',
    scope_type: 'monitors',
    scope_monitor_ids: '[1]',
    scope_group: '真实分组',
    starts_at: now,
    ends_at: '2026-11-02T00:00:00.000Z',
    note: '真实窗口备注',
    created_at: now,
    updated_at: now,
  });
  insert(db, 'status_page_events', {
    id: 1,
    title: '真实状态事件',
    status: 'investigating',
    scope_type: 'all',
    scope_monitor_ids: '[]',
    scope_group: '真实分组',
    created_at: now,
    updated_at: now,
  });
  insert(db, 'status_page_event_updates', {
    id: 1,
    event_id: 1,
    status: 'identified',
    note: '真实事件更新',
    created_at: now,
  });
}

function insertNotificationsState(db: Database, prodKey: Buffer): void {
  insertNotificationRows(db, prodKey, NOW);
  insertHolidayRows(db, NOW);
  insertAlertStateRows(db, NOW);
  insertStatusEventRows(db, NOW);
}

function insertAccessAuditLogs(db: Database): void {
  const now = NOW;
  insert(db, 'access_logs', {
    created_at: now,
    kind: 'subscription',
    target_type: 'aggregate',
    target_id: 1,
    target_name: '真实整包',
    slug: 'real-profile',
    method: 'GET',
    path: '/sub/真实资源slug',
    status: 200,
    bytes: 123,
    ip: '198.51.100.53',
    user_agent: 'Mozilla/5.0 RealBrowser',
    request_id: 'real-request-id',
    detail: JSON.stringify({
      resource_name: '真实资源名',
      host: 'real.example.com',
      request_id: 'real-request-id',
      model: 'private-model-中文',
    }),
  });
  insert(db, 'audit_logs', {
    created_at: now,
    action: 'settings.update',
    target_type: 'settings',
    target_name: '真实资源名',
    request_id: 'real-request-id',
    detail: JSON.stringify({
      summary: { url: 'https://real.example.com/x', query: { token: 'REAL_TOKEN' } },
      secret: 'set',
      token_prefix: 'sdk_real1234',
    }),
    username: 'realadmin',
    ip: '198.51.100.53',
    user_agent: 'Mozilla/5.0 RealBrowser',
  });
  insert(db, 'audit_logs', {
    created_at: now,
    action: 'mcp.token.create',
    detail: '{"token":"sdk_real1234"}',
    username: 'mcp:真实MCP',
  });
}

// A6：AI 请求采样（request_id 与访问/审计日志同值，验证三表同映射）。
function insertAiRequestSampleRow(db: Database): void {
  const now = NOW;
  insert(db, 'ai_request_samples', {
    created_at: now,
    request_id: 'real-request-id',
    aggregate_id: 1,
    aggregate_name: '真实整包',
    resource_id: 1,
    resource_name: '真实资源名',
    client_model: '私有模型-中文',
    upstream_model: 'private-upstream-模型',
    protocol: 'anthropic',
    endpoint_type: 'messages',
    is_stream: 1,
    candidate_index: 1,
    attempts: 2,
    upstream_status: 200,
    client_status: 200,
    response_type: 'json',
    usage_source: 'upstream',
    first_byte_ms: 120,
    duration_ms: 1500,
    input_tokens: 100,
    output_tokens: 50,
    message_count: 2,
    has_system: 1,
    tool_count: 0,
    max_tokens: 8192,
    stop_reason: 'end_turn',
    error_category: 'none',
    stream_error: 0,
    abort_stage: '',
  });
}

function insertLogs(db: Database): void {
  insertAccessAuditLogs(db);
  insertAiRequestSampleRow(db);
}

function buildMcpConfigs(): McpConfigs {
  return {
    stdioConfig: {
      command: 'real-command',
      args: ['--token', 'REALARG'],
      env: [{ key: 'TOKEN', value: 'REALENV' }],
      headers: [],
      allowPrivate: false,
      cwd: '/real/path',
      timeout: 30,
    },
    httpConfig: {
      command: '',
      args: [],
      url: 'https://real-mcp.example.com/mcp',
      env: [],
      headers: [{ key: 'Authorization', value: 'Bearer REAL_HEADER' }],
      allowPrivate: true,
      cwd: '',
      timeout: 30,
    },
  };
}

function insertMcpServersAndProfiles(
  db: Database,
  prodKey: Buffer,
  now: string,
  stdioConfig: McpTransportConfig,
): void {
  insert(db, 'mcp_servers', {
    name: '真实MCP',
    slug: 'real-mcp',
    transport: 'stdio',
    config_cipher: encryptWithKey(prodKey, JSON.stringify(stdioConfig)),
    host: 'mcp.real.example.com',
    last_error: 'real.example.com',
    created_at: now,
    updated_at: now,
  });
  insert(db, 'mcp_profiles', {
    key: 'readonly',
    name: '只读',
    description: '只能读取本地数据，不发起外部网络请求。',
    created_at: now,
    updated_at: now,
  });
  insert(db, 'mcp_profile_tools', {
    profile_key: 'readonly',
    tool_name: 'fixture_tool',
    enabled: 1,
  });
  insert(db, 'mcp_tool_prefs', {
    server_id: 0,
    tool_name: 'fixture_tool',
    enabled: 1,
    updated_at: now,
  });
}

function insertMcpToken(db: Database, now: string): void {
  insert(db, 'mcp_tokens', {
    name: '真实Token',
    endpoint_type: 'aggregation',
    endpoint_id: 1,
    profile: 'readonly',
    token_hash: '9'.repeat(64),
    token_prefix: 'sdk_real1234',
    tool_scope: '["real-mcp__fixture_tool"]',
    created_at: now,
  });
}

function insertMcpAggregations(
  db: Database,
  prodKey: Buffer,
  now: string,
  httpConfig: McpTransportConfig,
): void {
  insert(db, 'mcp_aggregations', {
    name: '真实MCP聚合',
    slug: 'real-mcp-agg',
    description: '真实聚合描述',
    revision: 1,
    created_at: now,
    updated_at: now,
  });
  insert(db, 'mcp_aggregation_servers', {
    aggregation_id: 1,
    name: '真实MCP',
    slug: 'real-mcp',
    transport: 'http',
    config_cipher: encryptWithKey(prodKey, JSON.stringify(httpConfig)),
    host: 'mcp.real.example.com:8443',
    last_error: 'https://real-mcp.example.com',
    created_at: now,
    updated_at: now,
  });
  insert(db, 'mcp_aggregation_tools', {
    aggregation_id: 1,
    server_id: 1,
    tool_name: 'fixture_tool',
    enabled: 1,
  });
}

function insertMcpVersionAndCache(db: Database, now: string): void {
  insert(db, 'mcp_aggregation_versions', {
    id: 1,
    aggregation_id: 1,
    version_no: 1,
    created_at: now,
    actor: 'realadmin',
    source: 'manual',
    content_bytes: 64,
    content_hash: 'REAL_MCP_AGG_HASH',
    summary: '{"mode":"initial"}',
    config_json: JSON.stringify({ endpoints: [{ id: 'REAL_MCP_AGG_PAYLOAD' }] }),
  });
  insert(db, 'mcp_tool_cache', {
    server_kind: 'server',
    server_id: 1,
    tools_json: JSON.stringify([
      {
        name: 'fixture_tool',
        originalName: 'real_original',
        title: '真实工具标题',
        description: '真实工具描述 https://real.example.com',
        annotations: { readOnlyHint: true, destructiveHint: false },
        inputSchema: { type: 'object', properties: { secret: { type: 'string' } } },
      },
    ]),
    tool_count: 1,
    last_seen_at: now,
    last_error: 'real.example.com',
  });
}

function insertMcp(db: Database, prodKey: Buffer): void {
  const { stdioConfig, httpConfig } = buildMcpConfigs();
  insertMcpServersAndProfiles(db, prodKey, NOW, stdioConfig);
  insertMcpToken(db, NOW);
  insertMcpAggregations(db, prodKey, NOW, httpConfig);
  insertMcpVersionAndCache(db, NOW);
}

function insertHostRow(db: Database, prodKey: Buffer): void {
  const now = NOW;
  insert(db, 'hosts', {
    id: 1,
    name: '真实主机',
    name_key: 'real-host-key',
    group_name: '真实分组',
    token_cipher: encryptWithKey(prodKey, 'REAL_HOST_TOKEN'),
    token_hash: 'h'.repeat(64),
    token_hint: 'REAL_HOST_HINT',
    tags: '["真实标签"]',
    last_sample_json: '{"cpu":12}',
    last_agent_version: '2.8.3',
    alert_enabled: 1,
    alert_cpu_pct: 90,
    alert_memory_pct: 90,
    alert_disk_pct: 90,
    alert_load_per_core: 2,
    alert_duration_minutes: 5,
    alert_enabled_at_ms: 0,
    offline_notified: 0,
    offline_suppressed: 0,
    offline_notice_at_ms: 0,
    offline_attempt_at_ms: 0,
    created_at: now,
    updated_at: now,
  });
}

function insertHostDerivedRows(db: Database, prodKey: Buffer): void {
  const now = NOW;
  insert(db, 'host_samples', {
    host_id: 1,
    received_ms: 1,
    ts: 1,
    cpu_pct: 12,
    mem_total_bytes: 1,
    mem_used_bytes: 1,
    disk_total_bytes: 1,
    disk_used_bytes: 1,
    net_rx_total_bytes: 1,
    net_tx_total_bytes: 1,
    load1: 1,
    load5: 1,
    load15: 1,
    uptime_seconds: 1,
    ip: '198.51.100.53',
  });
  insert(db, 'host_install_links', {
    id_hash: 'i'.repeat(64),
    host_id: 1,
    token_hash: 'j'.repeat(64),
    base_url: 'https://install.real.example.com',
    expires_ms: 1,
  });
  insert(db, 'service_monitors', {
    id: 1,
    name: '真实监控',
    name_key: 'real-monitor-key',
    type: 'http',
    group_name: '真实分组',
    target_cipher: encryptWithKey(prodKey, 'https://target.real.example.com/health'),
    target_summary_cipher: encryptWithKey(prodKey, 'real-target-summary'),
    assertions_json: JSON.stringify({ httpStatus: 200 }),
    last_failure_reason: 'keyword_missing',
    created_at: now,
    updated_at: now,
  });
  insert(db, 'service_heartbeats', {
    monitor_id: 1,
    status: 'up',
    checked_at: now,
    response_ms: 42,
  });
}

function insertHostsWithMonitors(db: Database, prodKey: Buffer): void {
  insertHostRow(db, prodKey);
  insertHostDerivedRows(db, prodKey);
}

function insertPlugins(db: Database, prodKey: Buffer): void {
  const now = NOW;
  insert(db, 'host_plugins', {
    id: 'real-plugin',
    name: '真实插件',
    version: '1.2.3',
    type: 'connector',
    description: 'REAL_PLUGIN_DESCRIPTION',
    display_name: '真实显示名',
    manifest_json: 'REAL_PLUGIN_MANIFEST',
    source_kind: 'git',
    source_repo_url: 'https://git.real.example.com/org/repo.git',
    source_path: 'src/plugin',
    source_ref: 'main-branch-ref',
    source_ref_kind: 'branch',
    source_commit: 'REAL_PLUGIN_COMMIT',
    archive_sha256: 'REAL_PLUGIN_ARCHIVE_SHA',
    lockfile_sha256: 'REAL_PLUGIN_LOCKFILE_SHA',
    last_snapshot: 'REAL_PLUGIN_SNAPSHOT',
    installed_at: now,
    updated_at: now,
    health_at: now,
    last_error_category: 'REAL_PLUGIN_ERROR',
    last_error_at: now,
    last_error_message: 'REAL_PLUGIN_ERROR',
    last_status: 'stopped',
    revision: 1,
  });
  insert(db, 'host_plugin_versions', {
    plugin_id: 'real-plugin',
    version: '1.2.2',
    manifest_json: 'REAL_PLUGIN_MANIFEST',
    source_kind: 'upload',
    source_repo_url: 'https://git.real.example.com/org/repo.git',
    source_path: 'src/plugin',
    source_ref: 'main-branch-ref',
    source_ref_kind: 'tag',
    source_commit: 'REAL_PLUGIN_COMMIT',
    archive_sha256: 'REAL_PLUGIN_ARCHIVE_SHA',
    lockfile_sha256: 'REAL_PLUGIN_LOCKFILE_SHA',
    installed_at: now,
  });
  insert(db, 'host_plugin_configs', {
    plugin_id: 'real-plugin',
    config_cipher: encryptWithKey(prodKey, 'REAL_PLUGIN_CONFIG'),
    updated_at: now,
  });
}

function insertWorkbenchCapabilityAndAgents(db: Database, epoch: number): void {
  // 能力注册表（016：启动扫描派生）。
  insert(db, 'ai_workbench_capabilities', {
    id: 1,
    tool_name: 'deck_resources_list',
    operation_id: 'list_resources',
    method: 'GET',
    path: '/api/resources',
    description: '列出订阅控制台的资源清单（能力注册表派生描述，不少于二十字）',
    input_schema: JSON.stringify({ type: 'object', properties: {} }),
    risk: 'read',
    enabled: 1,
    description_override: '真实覆盖描述',
    role_visibility: '[]',
    source: 'route',
    schema_hash: 'k'.repeat(64),
    stale: 0,
    created_at: epoch,
    updated_at: epoch,
  });
  // Agent（017）：内置六角色已随迁移预置（不再造数）；补一行自定义角色（按映射处理）。
  insert(db, 'ai_workbench_agents', {
    id: 7,
    name: '真实自定义角色',
    builtin: 0,
    system_prompt: '真实提示词',
    model_override: '私有模型-中文',
    tool_policy: '[]',
    budget_policy: '{}',
    enabled: 1,
    revision: 1,
    created_at: epoch,
    updated_at: epoch,
  });
}

function insertWorkbenchConversationsAndRuns(db: Database, epoch: number): void {
  insert(db, 'ai_workbench_conversations', {
    id: 1,
    title: '真实会话',
    status: 'active',
    created_at: epoch,
    updated_at: epoch,
    last_message_at: epoch,
  });
  insert(db, 'ai_workbench_runs', {
    id: 1,
    conversation_id: 1,
    source: 'conversation',
    agent_id: 7,
    agent_reason: 'specified',
    status: 'running',
    input: '真实输入',
    title: '真实运行',
    model: '私有模型-中文',
    budget_usage: '{"rounds":2}',
    usage_json: '[]',
    tokens_in: 100,
    tokens_out: 50,
    rounds: 1,
    tool_calls: 0,
    event_cursor: 1,
    interrupted: 0,
    summary_json: '{}',
    started_by: 'realadmin',
    created_at: epoch,
  });
  insert(db, 'ai_workbench_messages', {
    id: 1,
    conversation_id: 1,
    run_id: 1,
    role: 'user',
    content: '真实消息内容',
    meta: '{"origin":"user"}',
    interrupted: 0,
    created_at: epoch,
  });
  insert(db, 'ai_workbench_run_events', {
    id: 1,
    run_id: 1,
    seq: 1,
    type: 'run.started',
    payload: '{"status":"running"}',
    created_at: epoch,
  });
  // 提案（018）：target_id 为模型入参原样（2026-12-27 勘误 → M）。
}

// 提案（018）：target_id 为模型入参原样（2026-12-27 勘误 → M）。
function insertWorkbenchProposal(db: Database, epoch: number): void {
  insert(db, 'ai_workbench_proposals', {
    id: 1,
    number_text: 'PB-000001',
    run_id: 1,
    conversation_id: 1,
    tool_name: 'deck_resources_list',
    operation_id: 'list_resources',
    method: 'POST',
    path: '/api/resources/1',
    capability_hash: 'REAL_PROPOSAL_CAPABILITY_HASH',
    kind: 'update',
    target_type: 'resource',
    target_id: 'REAL_TARGET_ID',
    target_revision: 3,
    target_fingerprint: 'REAL_PROPOSAL_FINGERPRINT',
    title: '真实提案',
    payload: 'REAL_PROPOSAL_PAYLOAD',
    diff_json: 'REAL_PROPOSAL_DIFF',
    summary: '真实提案摘要',
    risk: 'write',
    status: 'awaiting_approval',
    proposal_revision: 1,
    failure_kind: 'REAL_PROPOSAL_FAILURE_KIND',
    retryable: 0,
    attempts: 1,
    origin: 'REAL_PROPOSAL_ORIGIN',
    snapshot_json: 'REAL_PROPOSAL_SNAPSHOT',
    snapshot_size: 42,
    snapshot_taken_at: epoch,
    decided_by: 'realadmin',
    decided_at: epoch,
    exec_result: 'REAL_PROPOSAL_EXEC_RESULT',
    created_by: 'realadmin',
    created_at: epoch,
    updated_at: epoch,
  });
  // 知识块（018）：仓库文档派生；按取舍 #2 从严（标题/正文/路径/版本映射、哈希重算）。
}

// 知识块（018）：仓库文档派生；按取舍 #2 从严（标题/正文/路径/版本映射、哈希重算）。
function insertWorkbenchKnowledgeChunk(db: Database, epoch: number): void {
  insert(db, 'ai_workbench_knowledge_chunks', {
    id: 1,
    doc_path: 'docs/README.md',
    doc_version: 'v4.31.0',
    chunk_index: 0,
    title: '真实文档标题',
    content: '真实文档内容',
    content_hash: 'REAL_KNOWLEDGE_HASH',
    token_count: 42,
    built_at: epoch,
  });
}

// 触发器（019，Phase 2 批 1）：名称/表达式/事件键/模板为口述派生文本（哨兵供脱敏映射）；
// webhook_token 本批恒空（不写入）；三个 JSON 配置为声明封闭键集的结构化载体。
function insertWorkbenchTrigger(db: Database, epoch: number): void {
  insert(db, 'ai_workbench_triggers', {
    id: 1,
    name: '真实触发器',
    type: 'cron',
    schedule: '0 8 * * *',
    event_key: null,
    webhook_token: null,
    filter: 'REAL_TRIGGER_FILTER',
    agent_id: null,
    prompt_template: '真实触发器提示词模板',
    delivery: 'REAL_TRIGGER_DELIVERY',
    enabled: 1,
    last_fired_at: null,
    dedupe: 'REAL_TRIGGER_DEDUPE',
    created_by: 'realadmin',
    created_at: epoch,
    updated_at: epoch,
  });
}

// 产出（022，Phase 3 批 1）：标题 / 计划 / 正文 / 创建者为口述派生文本（哨兵）；
// definition / delivery 为结构化载体（哨兵，脱敏时 fail-closed 最小化为 '{}'）。
function insertWorkbenchOutput(db: Database, epoch: number): void {
  insert(db, 'ai_workbench_outputs', {
    id: 1,
    type: 'report',
    title: '真实产出标题',
    definition: 'REAL_OUTPUT_DEFINITION',
    schedule: '0 9 * * 1',
    delivery: 'REAL_OUTPUT_DELIVERY',
    enabled: 1,
    last_generated_at: null,
    content: '真实产出正文',
    created_by: 'realadmin',
    created_at: epoch,
    updated_at: epoch,
  });
}

// 外部 MCP 授权（023，Phase 4 批 7）：工具名/双指纹/创建者为自由文本（哨兵供映射）。
function insertWorkbenchExternalGrant(db: Database, epoch: number): void {
  insert(db, 'ai_workbench_external_mcp_grants', {
    id: 1,
    agent_id: 7,
    server_id: 1,
    tool_name: 'real_external_tool',
    tool_fingerprint: 'REAL_EXTERNAL_TOOL_FP',
    state_fingerprint: 'REAL_EXTERNAL_STATE_FP',
    created_by: 'realadmin',
    created_at: epoch,
  });
}

function insertAiWorkbench(db: Database): void {
  const epoch = Date.parse(NOW);
  insertWorkbenchCapabilityAndAgents(db, epoch);
  insertWorkbenchConversationsAndRuns(db, epoch);
  insertWorkbenchProposal(db, epoch);
  insertWorkbenchKnowledgeChunk(db, epoch);
  insertWorkbenchTrigger(db, epoch);
  insertWorkbenchOutput(db, epoch);
  insertWorkbenchExternalGrant(db, epoch);
}

function insertPatToken(db: Database): void {
  insert(db, 'pat_tokens', {
    id: 1,
    name: '真实PAT',
    permission: 'readwrite',
    token_hash: 'REAL_PAT_DIGEST',
    created_at: NOW,
    expires_at: '2026-12-01T00:00:00.000Z',
  });
}

export function populateSyntheticRest(
  db: Database,
  prodKey: Buffer,
  tokens: SyntheticTokens,
): void {
  // 插入顺序满足外键：hosts/monitors/mcp 父行先于 A2 状态表。
  insertChecks(db, prodKey, tokens);
  insertHostsWithMonitors(db, prodKey);
  insertMcp(db, prodKey);
  insertNotificationsState(db, prodKey);
  insertLogs(db);
  insertPlugins(db, prodKey);
  insertAiWorkbench(db);
  insertPatToken(db);
}
