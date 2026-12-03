import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Database } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RESULT_PREFIX = 'S48_BOOT_RESULT=';
const MCP_TABLES = [
  'mcp_aggregation_servers',
  'mcp_aggregation_tools',
  'mcp_aggregations',
  'mcp_profile_tools',
  'mcp_profiles',
  'mcp_servers',
  'mcp_tokens',
  'mcp_tool_cache',
  'mcp_tool_prefs',
];
const EXPECTED_INDEXES = [
  'idx_access_logs_created',
  'idx_access_logs_kind_created',
  'idx_access_logs_kind_model',
  'idx_access_logs_target_created',
  'idx_aggregate_versions_aggregate',
  'idx_aggregate_versions_created',
  'idx_aggregates_updated',
  'idx_ai_upstream_keys_resource',
  'idx_ai_upstream_keys_resource_sort',
  'idx_ai_usage_counters_period',
  'idx_audit_logs_action_created',
  'idx_audit_logs_created',
  'idx_book_source_check_runs_started',
  'idx_book_source_checks_checked',
  'idx_book_source_checks_hash',
  'idx_book_source_checks_run',
  'idx_family_checks_service_checked',
  'idx_family_services_enabled',
  'idx_family_services_group',
  'idx_host_install_links_host',
  'idx_host_samples_host_time',
  'idx_host_samples_time',
  'idx_hosts_group',
  'idx_mcp_agg_servers_agg',
  'idx_mcp_servers_direct',
  'idx_mcp_servers_enabled',
  'idx_mcp_tokens_endpoint',
  'idx_mcp_tokens_hash',
  'idx_notification_deliveries_created',
  'idx_resource_versions_created',
  'idx_resource_versions_hash',
  'idx_resource_versions_resource',
  'idx_resources_kind',
  'idx_resources_merged_into',
  'idx_service_heartbeats_checked',
  'idx_service_heartbeats_monitor_checked',
  'idx_service_monitors_due',
  'idx_subscription_checks_checked',
  'idx_subscription_checks_name',
  'idx_tvbox_check_runs_started',
  'idx_tvbox_checks_checked',
  'idx_tvbox_checks_resource',
  'idx_tvbox_checks_run',
  'idx_tvbox_live_channels_source',
];
const EXPECTED_COLUMNS = {
  access_logs: {
    id: ['INTEGER', 0, null, 1],
    created_at: ['TEXT', 1, null, 0],
    kind: ['TEXT', 1, null, 0],
    target_type: ['TEXT', 1, null, 0],
    target_id: ['INTEGER', 0, null, 0],
    target_name: ['TEXT', 1, "''", 0],
    slug: ['TEXT', 1, "''", 0],
    variant: ['TEXT', 1, "''", 0],
    method: ['TEXT', 1, "''", 0],
    path: ['TEXT', 1, "''", 0],
    status: ['INTEGER', 1, '0', 0],
    bytes: ['INTEGER', 1, '0', 0],
    duration_ms: ['INTEGER', 1, '0', 0],
    ip: ['TEXT', 1, "''", 0],
    user_agent: ['TEXT', 1, "''", 0],
    detail: ['TEXT', 1, "'{}'", 0],
    model: ['TEXT', 1, "''", 0],
    upstream_model: ['TEXT', 1, "''", 0],
    input_tokens: ['INTEGER', 1, '0', 0],
    output_tokens: ['INTEGER', 1, '0', 0],
    is_stream: ['INTEGER', 1, '0', 0],
    first_byte_ms: ['INTEGER', 1, '0', 0],
  },
  aggregate_tvbox_cache: {
    aggregate_id: ['INTEGER', 0, null, 1],
    content: ['TEXT', 1, null, 0],
    cached_at: ['TEXT', 1, null, 0],
    signature: ['TEXT', 1, "''", 0],
    last_error: ['TEXT', 0, null, 0],
  },
  subscription_content_cache: {
    aggregate_id: ['INTEGER', 1, null, 1],
    format_id: ['TEXT', 1, null, 2],
    signature: ['TEXT', 1, null, 0],
    content: ['TEXT', 1, null, 0],
    cached_at: ['TEXT', 1, null, 0],
    last_error: ['TEXT', 0, null, 0],
    last_failed_at: ['TEXT', 0, null, 0],
  },
  aggregate_versions: {
    id: ['INTEGER', 0, null, 1],
    aggregate_id: ['INTEGER', 1, null, 0],
    version_no: ['INTEGER', 1, null, 0],
    created_at: ['TEXT', 1, null, 0],
    actor: ['TEXT', 1, "''", 0],
    source: ['TEXT', 1, null, 0],
    content_bytes: ['INTEGER', 1, '0', 0],
    content_hash: ['TEXT', 1, null, 0],
    summary: ['TEXT', 1, "'{}'", 0],
    config_json: ['TEXT', 1, "'{}'", 0],
    restored_from_version_no: ['INTEGER', 0, null, 0],
  },
  aggregates: {
    id: ['INTEGER', 0, null, 1],
    slug: ['TEXT', 1, null, 0],
    name: ['TEXT', 1, null, 0],
    collection: ['TEXT', 1, null, 0],
    rule_ids: ['TEXT', 1, "'[]'", 0],
    rule_policies: ['TEXT', 1, "'{}'", 0],
    options: ['TEXT', 1, "'{}'", 0],
    access_token: ['TEXT', 0, null, 0],
    enabled: ['INTEGER', 1, '1', 0],
    revision: ['INTEGER', 1, '1', 0],
    cached_content: ['TEXT', 0, null, 0],
    cached_at: ['TEXT', 0, null, 0],
    created_at: ['TEXT', 1, null, 0],
    updated_at: ['TEXT', 1, null, 0],
    kind: ['TEXT', 1, "'substore'", 0],
    config: ['TEXT', 1, "'{}'", 0],
    hidden: ['INTEGER', 1, '0', 0],
    expires_at: ['TEXT', 0, null, 0],
  },
  ai_upstream_keys: {
    id: ['INTEGER', 0, null, 1],
    resource_id: ['INTEGER', 1, null, 0],
    name: ['TEXT', 1, null, 0],
    key_cipher: ['TEXT', 1, null, 0],
    key_prefix: ['TEXT', 1, "''", 0],
    enabled: ['INTEGER', 1, '1', 0],
    weight: ['INTEGER', 1, '10', 0],
    sort: ['INTEGER', 1, '0', 0],
    created_at: ['TEXT', 1, null, 0],
    last_used_at: ['TEXT', 0, null, 0],
    cooldown_until: ['TEXT', 0, null, 0],
    failure_count: ['INTEGER', 1, '0', 0],
    last_error_code: ['TEXT', 1, "''", 0],
  },
  ai_usage_counters: {
    scope_type: ['TEXT', 1, null, 1],
    scope_id: ['INTEGER', 1, null, 2],
    period_type: ['TEXT', 1, null, 3],
    period_key: ['TEXT', 1, null, 4],
    tokens_in: ['INTEGER', 1, '0', 0],
    tokens_out: ['INTEGER', 1, '0', 0],
    requests: ['INTEGER', 1, '0', 0],
    billable_requests: ['INTEGER', 1, '0', 0],
    cost: ['REAL', 1, '0', 0],
    cost_unknown: ['INTEGER', 1, '0', 0],
    characters: ['INTEGER', 1, '0', 0],
    audio_seconds: ['REAL', 1, '0', 0],
    images: ['INTEGER', 1, '0', 0],
    video_seconds: ['REAL', 1, '0', 0],
    estimated_requests: ['INTEGER', 1, '0', 0],
    soft_alert_at: ['TEXT', 0, null, 0],
    hard_alert_at: ['TEXT', 0, null, 0],
    updated_at: ['TEXT', 1, null, 0],
  },
  audit_logs: {
    id: ['INTEGER', 0, null, 1],
    created_at: ['TEXT', 1, null, 0],
    action: ['TEXT', 1, null, 0],
    target_type: ['TEXT', 1, "''", 0],
    target_id: ['INTEGER', 0, null, 0],
    target_name: ['TEXT', 1, "''", 0],
    detail: ['TEXT', 1, "'{}'", 0],
    username: ['TEXT', 1, "''", 0],
    ip: ['TEXT', 1, "''", 0],
    user_agent: ['TEXT', 1, "''", 0],
  },
  book_source_check_runs: {
    run_id: ['TEXT', 0, null, 1],
    trigger: ['TEXT', 1, "'manual'", 0],
    scope_mode: ['TEXT', 1, "'all'", 0],
    scope_resource_ids: ['TEXT', 1, "'[]'", 0],
    scope_names: ['TEXT', 1, "'[]'", 0],
    started_at: ['TEXT', 1, null, 0],
    finished_at: ['TEXT', 0, null, 0],
    total: ['INTEGER', 1, '0', 0],
    checked: ['INTEGER', 1, '0', 0],
    passed: ['INTEGER', 1, '0', 0],
    suspect: ['INTEGER', 1, '0', 0],
    unknown: ['INTEGER', 1, '0', 0],
    not_started: ['INTEGER', 1, '0', 0],
    cancelled: ['INTEGER', 1, '0', 0],
    timed_out: ['INTEGER', 1, '0', 0],
    interrupted: ['INTEGER', 1, '0', 0],
    request_count: ['INTEGER', 1, '0', 0],
    duration_ms: ['INTEGER', 1, '0', 0],
    skipped_resources: ['TEXT', 1, "'[]'", 0],
    created_at: ['TEXT', 1, null, 0],
  },
  book_source_checks: {
    id: ['INTEGER', 0, null, 1],
    run_id: ['TEXT', 1, "''", 0],
    source_hash: ['TEXT', 1, null, 0],
    source_name: ['TEXT', 1, "''", 0],
    source_group: ['TEXT', 1, "''", 0],
    host: ['TEXT', 1, "''", 0],
    l2_host: ['TEXT', 1, "''", 0],
    status: ['TEXT', 1, null, 0],
    reason_code: ['TEXT', 1, "''", 0],
    stage: ['TEXT', 1, "''", 0],
    probe_level: ['TEXT', 1, "'site'", 0],
    http_status_l1: ['INTEGER', 1, '0', 0],
    http_status_l2: ['INTEGER', 1, '0', 0],
    attempts_l1: ['INTEGER', 1, '1', 0],
    attempts_l2: ['INTEGER', 1, '0', 0],
    redirects: ['INTEGER', 1, '0', 0],
    elapsed_ms: ['INTEGER', 1, '0', 0],
    body_bytes: ['INTEGER', 1, '0', 0],
    truncated: ['INTEGER', 1, '0', 0],
    trigger: ['TEXT', 1, "'manual'", 0],
    checked_at: ['TEXT', 1, null, 0],
    created_at: ['TEXT', 1, null, 0],
  },
  family_service_checks: {
    id: ['INTEGER', 0, null, 1],
    service_id: ['INTEGER', 1, null, 0],
    status: ['TEXT', 1, null, 0],
    http_status: ['INTEGER', 1, '0', 0],
    elapsed_ms: ['INTEGER', 1, '0', 0],
    error_code: ['TEXT', 1, "''", 0],
    checked_at: ['TEXT', 1, null, 0],
  },
  family_services: {
    id: ['INTEGER', 0, null, 1],
    name: ['TEXT', 1, null, 0],
    group_name: ['TEXT', 1, "''", 0],
    url_cipher: ['TEXT', 1, null, 0],
    url_host: ['TEXT', 1, "''", 0],
    allow_private: ['INTEGER', 1, '0', 0],
    enabled: ['INTEGER', 1, '1', 0],
    interval_seconds: ['INTEGER', 1, '300', 0],
    created_at: ['TEXT', 1, null, 0],
    updated_at: ['TEXT', 1, null, 0],
  },
  holiday_cache: {
    year: ['INTEGER', 0, null, 1],
    source: ['TEXT', 1, null, 0],
    source_years: ['TEXT', 1, "'[]'", 0],
    holidays_json: ['TEXT', 1, "'[]'", 0],
    workdays_json: ['TEXT', 1, "'[]'", 0],
    fetched_at: ['TEXT', 1, null, 0],
    checked_at: ['TEXT', 1, null, 0],
    etag: ['TEXT', 1, "''", 0],
    last_modified: ['TEXT', 1, "''", 0],
    entries: ['INTEGER', 1, '0', 0],
    payload_bytes: ['INTEGER', 1, '0', 0],
    papers_json: ['TEXT', 1, "'[]'", 0],
    status: ['TEXT', 1, "'fresh'", 0],
    warnings_json: ['TEXT', 1, "'[]'", 0],
  },
  holiday_fetch_state: {
    source: ['TEXT', 1, null, 1],
    year: ['INTEGER', 1, null, 2],
    last_attempt_at: ['TEXT', 0, null, 0],
    last_success_at: ['TEXT', 0, null, 0],
    last_error_at: ['TEXT', 0, null, 0],
    last_error_code: ['TEXT', 1, "''", 0],
    last_error_host: ['TEXT', 1, "''", 0],
    last_http_status: ['INTEGER', 1, '0', 0],
    next_retry_at: ['TEXT', 0, null, 0],
    consecutive_failures: ['INTEGER', 1, '0', 0],
  },
  mcp_aggregation_servers: {
    id: ['INTEGER', 0, null, 1],
    aggregation_id: ['INTEGER', 1, null, 0],
    name: ['TEXT', 1, null, 0],
    slug: ['TEXT', 1, null, 0],
    transport: ['TEXT', 1, null, 0],
    config_cipher: ['TEXT', 1, null, 0],
    host: ['TEXT', 1, "''", 0],
    enabled: ['INTEGER', 1, '1', 0],
    last_check_status: ['TEXT', 1, "''", 0],
    last_check_at: ['TEXT', 0, null, 0],
    last_error: ['TEXT', 1, "''", 0],
    last_error_code: ['TEXT', 1, "''", 0],
    created_at: ['TEXT', 1, null, 0],
    updated_at: ['TEXT', 1, null, 0],
  },
  mcp_aggregation_tools: {
    aggregation_id: ['INTEGER', 1, null, 1],
    server_id: ['INTEGER', 1, null, 2],
    tool_name: ['TEXT', 1, null, 3],
    enabled: ['INTEGER', 1, '0', 0],
  },
  mcp_aggregations: {
    id: ['INTEGER', 0, null, 1],
    name: ['TEXT', 1, null, 0],
    slug: ['TEXT', 1, null, 0],
    description: ['TEXT', 1, "''", 0],
    enabled: ['INTEGER', 1, '1', 0],
    expires_at: ['TEXT', 0, null, 0],
    created_at: ['TEXT', 1, null, 0],
    updated_at: ['TEXT', 1, null, 0],
  },
  mcp_profile_tools: {
    profile_key: ['TEXT', 1, null, 1],
    tool_name: ['TEXT', 1, null, 2],
    enabled: ['INTEGER', 1, '1', 0],
  },
  mcp_profiles: {
    id: ['INTEGER', 0, null, 1],
    key: ['TEXT', 1, null, 0],
    name: ['TEXT', 1, null, 0],
    description: ['TEXT', 1, "''", 0],
    readonly: ['INTEGER', 1, '1', 0],
    created_at: ['TEXT', 1, null, 0],
    updated_at: ['TEXT', 1, null, 0],
  },
  mcp_servers: {
    id: ['INTEGER', 0, null, 1],
    name: ['TEXT', 1, null, 0],
    slug: ['TEXT', 1, null, 0],
    transport: ['TEXT', 1, null, 0],
    config_cipher: ['TEXT', 1, null, 0],
    host: ['TEXT', 1, "''", 0],
    enabled: ['INTEGER', 1, '1', 0],
    direct_enabled: ['INTEGER', 1, '0', 0],
    builtin: ['INTEGER', 1, '0', 0],
    locked: ['INTEGER', 1, '0', 0],
    last_check_status: ['TEXT', 1, "''", 0],
    last_check_at: ['TEXT', 0, null, 0],
    last_error: ['TEXT', 1, "''", 0],
    last_error_code: ['TEXT', 1, "''", 0],
    created_at: ['TEXT', 1, null, 0],
    updated_at: ['TEXT', 1, null, 0],
  },
  mcp_tokens: {
    id: ['INTEGER', 0, null, 1],
    name: ['TEXT', 1, null, 0],
    endpoint_type: ['TEXT', 1, "'resource'", 0],
    endpoint_id: ['INTEGER', 1, '0', 0],
    profile: ['TEXT', 1, "'readonly'", 0],
    token_hash: ['TEXT', 1, null, 0],
    token_prefix: ['TEXT', 1, null, 0],
    scopes: ['TEXT', 1, "'read'", 0],
    tool_scope: ['TEXT', 1, "'[]'", 0],
    rate_limit: ['INTEGER', 1, '60', 0],
    expires_at: ['TEXT', 0, null, 0],
    last_used_at: ['TEXT', 0, null, 0],
    enabled: ['INTEGER', 1, '1', 0],
    revoked_at: ['TEXT', 0, null, 0],
    created_at: ['TEXT', 1, null, 0],
  },
  mcp_tool_cache: {
    server_kind: ['TEXT', 1, null, 1],
    server_id: ['INTEGER', 1, null, 2],
    tools_json: ['TEXT', 1, "'[]'", 0],
    tool_count: ['INTEGER', 1, '0', 0],
    last_seen_at: ['TEXT', 0, null, 0],
    last_error: ['TEXT', 1, "''", 0],
  },
  mcp_tool_prefs: {
    server_id: ['INTEGER', 1, '0', 1],
    tool_name: ['TEXT', 1, null, 2],
    enabled: ['INTEGER', 1, null, 0],
    updated_at: ['TEXT', 1, null, 0],
  },
  notification_channels: {
    id: ['INTEGER', 0, null, 1],
    name: ['TEXT', 1, null, 0],
    type: ['TEXT', 1, null, 0],
    enabled: ['INTEGER', 1, '1', 0],
    events: ['TEXT', 1, '\'["source_sync_failed","subscription_threshold"]\'', 0],
    allow_private: ['INTEGER', 1, '0', 0],
    config_encrypted: ['TEXT', 1, "''", 0],
    last_test_at: ['TEXT', 0, null, 0],
    created_at: ['TEXT', 1, null, 0],
    updated_at: ['TEXT', 1, null, 0],
  },
  notification_deliveries: {
    id: ['INTEGER', 0, null, 1],
    created_at: ['TEXT', 1, null, 0],
    event_type: ['TEXT', 1, null, 0],
    object_name: ['TEXT', 1, "''", 0],
    channel_id: ['INTEGER', 0, null, 0],
    channel_name: ['TEXT', 1, "''", 0],
    result: ['TEXT', 1, null, 0],
    reason: ['TEXT', 1, "''", 0],
    attempts: ['INTEGER', 1, '0', 0],
    duration_ms: ['INTEGER', 1, '0', 0],
  },
  notification_event_state: {
    event_type: ['TEXT', 1, null, 1],
    event_key: ['TEXT', 1, null, 2],
    object_name: ['TEXT', 1, "''", 0],
    last_dispatched_at: ['TEXT', 1, null, 0],
  },
  resource_versions: {
    id: ['INTEGER', 0, null, 1],
    resource_id: ['INTEGER', 1, null, 0],
    version_no: ['INTEGER', 1, null, 0],
    created_at: ['TEXT', 1, null, 0],
    actor: ['TEXT', 1, "''", 0],
    source: ['TEXT', 1, null, 0],
    content_bytes: ['INTEGER', 1, '0', 0],
    content_hash: ['TEXT', 1, null, 0],
    summary: ['TEXT', 1, "'{}'", 0],
    restored_from_version_no: ['INTEGER', 0, null, 0],
    payload_version: ['INTEGER', 1, '1', 0],
    ai_flags: ['TEXT', 0, null, 0],
    payload_encrypted: ['TEXT', 1, "''", 0],
  },
  resources: {
    id: ['INTEGER', 0, null, 1],
    slug: ['TEXT', 1, null, 0],
    name: ['TEXT', 1, null, 0],
    kind: ['TEXT', 1, null, 0],
    behavior: ['TEXT', 1, "'classical'", 0],
    format: ['TEXT', 1, "'text'", 0],
    interval: ['INTEGER', 1, '86400', 0],
    description: ['TEXT', 1, "''", 0],
    content: ['TEXT', 1, "''", 0],
    access_token: ['TEXT', 0, null, 0],
    enabled: ['INTEGER', 1, '1', 0],
    revision: ['INTEGER', 1, '1', 0],
    created_at: ['TEXT', 1, null, 0],
    updated_at: ['TEXT', 1, null, 0],
    source_url: ['TEXT', 1, "''", 0],
    source_auto_update: ['INTEGER', 1, '1', 0],
    source_interval: ['INTEGER', 1, '21600', 0],
    source_synced_at: ['TEXT', 0, null, 0],
    source_checked_at: ['TEXT', 0, null, 0],
    source_error: ['TEXT', 1, "''", 0],
    rule_type: ['TEXT', 1, "'proxy'", 0],
    ai_protocol: ['TEXT', 1, "''", 0],
    ai_base_url: ['TEXT', 1, "''", 0],
    ai_model: ['TEXT', 1, "''", 0],
    ai_auth: ['TEXT', 1, "''", 0],
    ai_key: ['TEXT', 1, "''", 0],
    ai_allow_private: ['INTEGER', 1, '0', 0],
    ai_thinking_policy: ['TEXT', 1, "'auto'", 0],
    ai_endpoints: ['TEXT', 1, "'[]'", 0],
    ai_price_input: ['REAL', 1, '0', 0],
    ai_price_output: ['REAL', 1, '0', 0],
    ai_price_cache_write: ['REAL', 1, '0', 0],
    ai_price_cache_read: ['REAL', 1, '0', 0],
    ai_price_request: ['REAL', 1, '0', 0],
    ai_multiplier: ['REAL', 1, '1', 0],
    ai_pricing_configured: ['INTEGER', 1, '0', 0],
    ai_billing_mode: ['TEXT', 1, "'usage'", 0],
    ai_billing_expression: ['TEXT', 1, "''", 0],
    ai_billing_unit: ['TEXT', 1, "''", 0],
    ai_billing_unit_size: ['INTEGER', 1, '0', 0],
    ai_billing_unit_price: ['REAL', 1, '0', 0],
    ai_budget: ['TEXT', 1, "''", 0],
    ai_key_strategy: ['TEXT', 1, "'rotate'", 0],
    ai_model_type: ['TEXT', 1, "''", 0],
    ai_capabilities: ['TEXT', 1, "'[]'", 0],
    ai_type_config: ['TEXT', 1, "'{}'", 0],
    ai_limits: ['TEXT', 1, "'{}'", 0],
    // AI 多模型 P1a：JSON 数组，旧行默认 '[]'，启动回填单条。
    ai_models: ['TEXT', 1, "'[]'", 0],
    tvbox_epg_template: ['TEXT', 1, "''", 0],
    tvbox_logo_template: ['TEXT', 1, "''", 0],
    // 2.6.0 一次性合并：旧 AI 资源归档指针；NULL = 当前资源。
    merged_into: ['INTEGER', 0, null, 0],
  },
  settings: {
    key: ['TEXT', 0, null, 1],
    value: ['TEXT', 1, null, 0],
  },
  subscription_access_tokens: {
    name: ['TEXT', 0, null, 1],
    secret_encrypted: ['TEXT', 1, null, 0],
    updated_at: ['TEXT', 1, null, 0],
  },
  subscription_checks: {
    id: ['INTEGER', 0, null, 1],
    subscription_name: ['TEXT', 1, null, 0],
    display_name: ['TEXT', 1, "''", 0],
    trigger: ['TEXT', 1, "'manual'", 0],
    status: ['TEXT', 1, null, 0],
    http_status: ['INTEGER', 1, '0', 0],
    ttfb_ms: ['INTEGER', 1, '0', 0],
    error_kind: ['TEXT', 1, "''", 0],
    error_code: ['TEXT', 1, "''", 0],
    host: ['TEXT', 1, "''", 0],
    content_type: ['TEXT', 1, "''", 0],
    upload: ['INTEGER', 0, null, 0],
    download: ['INTEGER', 0, null, 0],
    total: ['INTEGER', 0, null, 0],
    expire: ['INTEGER', 0, null, 0],
    userinfo_present: ['INTEGER', 1, '0', 0],
    no_flow: ['INTEGER', 1, '0', 0],
    config_signature: ['TEXT', 1, "''", 0],
    checked_at: ['TEXT', 1, null, 0],
    created_at: ['TEXT', 1, null, 0],
  },
  subscription_states: {
    name: ['TEXT', 0, null, 1],
    enabled: ['INTEGER', 1, '1', 0],
    updated_at: ['TEXT', 1, null, 0],
  },
  tvbox_cache: {
    resource_id: ['INTEGER', 0, null, 1],
    content: ['TEXT', 1, null, 0],
    cached_at: ['TEXT', 1, null, 0],
    signature: ['TEXT', 1, "''", 0],
    last_error: ['TEXT', 0, null, 0],
  },
  tvbox_check_runs: {
    run_id: ['TEXT', 0, null, 1],
    trigger: ['TEXT', 1, "'manual'", 0],
    scope_mode: ['TEXT', 1, "'all'", 0],
    scope_resource_ids: ['TEXT', 1, "'[]'", 0],
    scope_names: ['TEXT', 1, "'[]'", 0],
    started_at: ['TEXT', 1, null, 0],
    finished_at: ['TEXT', 0, null, 0],
    total: ['INTEGER', 1, '0', 0],
    checked: ['INTEGER', 1, '0', 0],
    passed: ['INTEGER', 1, '0', 0],
    suspect: ['INTEGER', 1, '0', 0],
    unknown: ['INTEGER', 1, '0', 0],
    not_started: ['INTEGER', 1, '0', 0],
    cancelled: ['INTEGER', 1, '0', 0],
    timed_out: ['INTEGER', 1, '0', 0],
    interrupted: ['INTEGER', 1, '0', 0],
    request_count: ['INTEGER', 1, '0', 0],
    duration_ms: ['INTEGER', 1, '0', 0],
    sample_channels: ['INTEGER', 1, '0', 0],
    live_lists: ['INTEGER', 1, '0', 0],
    channels: ['INTEGER', 1, '0', 0],
    bad_lines: ['INTEGER', 1, '0', 0],
    created_at: ['TEXT', 1, null, 0],
  },
  tvbox_checks: {
    id: ['INTEGER', 0, null, 1],
    run_id: ['TEXT', 1, "''", 0],
    resource_id: ['INTEGER', 0, null, 0],
    resource_name: ['TEXT', 1, "''", 0],
    target_hash: ['TEXT', 1, null, 0],
    target_type: ['TEXT', 1, "'site'", 0],
    target_name: ['TEXT', 1, "''", 0],
    host: ['TEXT', 1, "''", 0],
    status: ['TEXT', 1, null, 0],
    reason_code: ['TEXT', 1, "''", 0],
    http_status: ['INTEGER', 1, '0', 0],
    redirects: ['INTEGER', 1, '0', 0],
    elapsed_ms: ['INTEGER', 1, '0', 0],
    body_bytes: ['INTEGER', 1, '0', 0],
    attempts: ['INTEGER', 1, '1', 0],
    channel_count: ['INTEGER', 1, '0', 0],
    group_count: ['INTEGER', 1, '0', 0],
    bad_line_count: ['INTEGER', 1, '0', 0],
    parse_status: ['TEXT', 1, "''", 0],
    trigger: ['TEXT', 1, "'manual'", 0],
    checked_at: ['TEXT', 1, null, 0],
    created_at: ['TEXT', 1, null, 0],
  },
  tvbox_live_channels: {
    id: ['INTEGER', 0, null, 1],
    resource_id: ['INTEGER', 1, null, 0],
    target_hash: ['TEXT', 1, null, 0],
    run_id: ['TEXT', 1, "''", 0],
    channel_index: ['INTEGER', 1, '0', 0],
    channel_name: ['TEXT', 1, "''", 0],
    group_name: ['TEXT', 1, "''", 0],
    tvg_id: ['TEXT', 1, "''", 0],
    host: ['TEXT', 1, "''", 0],
    reachable: ['TEXT', 1, "'untested'", 0],
    checked_at: ['TEXT', 1, null, 0],
    created_at: ['TEXT', 1, null, 0],
  },
  hosts: {
    id: ['INTEGER', 0, null, 1],
    name: ['TEXT', 1, null, 0],
    name_key: ['TEXT', 1, null, 0],
    group_name: ['TEXT', 1, "''", 0],
    token_cipher: ['TEXT', 1, null, 0],
    token_hash: ['TEXT', 1, null, 0],
    token_hint: ['TEXT', 1, "''", 0],
    expires_at: ['TEXT', 0, null, 0],
    tags: ['TEXT', 1, "'[]'", 0],
    last_seen_at: ['TEXT', 0, null, 0],
    last_seen_ms: ['INTEGER', 1, '0', 0],
    last_ts: ['INTEGER', 1, '0', 0],
    last_sample_json: ['TEXT', 1, "''", 0],
    last_agent_version: ['TEXT', 1, "''", 0],
    last_rotated_at: ['TEXT', 0, null, 0],
    auto_update: ['INTEGER', 1, '0', 0],
    last_upgrade_status: ['TEXT', 1, "''", 0],
    last_upgrade_from: ['TEXT', 1, "''", 0],
    last_upgrade_to: ['TEXT', 1, "''", 0],
    last_upgrade_error: ['TEXT', 1, "''", 0],
    last_upgrade_at: ['TEXT', 1, "''", 0],
    created_at: ['TEXT', 1, null, 0],
    updated_at: ['TEXT', 1, null, 0],
  },
  host_install_links: {
    id_hash: ['TEXT', 0, null, 1],
    host_id: ['INTEGER', 1, null, 0],
    token_hash: ['TEXT', 1, null, 0],
    base_url: ['TEXT', 1, null, 0],
    created_ms: ['INTEGER', 1, null, 0],
    expires_ms: ['INTEGER', 1, null, 0],
    used_ms: ['INTEGER', 0, null, 0],
  },
  host_samples: {
    id: ['INTEGER', 0, null, 1],
    host_id: ['INTEGER', 1, null, 0],
    sampled_at: ['TEXT', 1, null, 0],
    received_ms: ['INTEGER', 1, null, 0],
    ts: ['INTEGER', 1, null, 0],
    cpu_pct: ['REAL', 1, null, 0],
    mem_total_bytes: ['INTEGER', 1, null, 0],
    mem_used_bytes: ['INTEGER', 1, null, 0],
    disk_total_bytes: ['INTEGER', 1, null, 0],
    disk_used_bytes: ['INTEGER', 1, null, 0],
    net_rx_total_bytes: ['INTEGER', 1, null, 0],
    net_tx_total_bytes: ['INTEGER', 1, null, 0],
    load1: ['REAL', 1, null, 0],
    load5: ['REAL', 1, null, 0],
    load15: ['REAL', 1, null, 0],
    uptime_seconds: ['INTEGER', 1, null, 0],
    ip: ['TEXT', 1, "''", 0],
  },
  service_monitors: {
    id: ['INTEGER', 0, null, 1],
    name: ['TEXT', 1, null, 0],
    name_key: ['TEXT', 1, null, 0],
    type: ['TEXT', 1, null, 0],
    group_name: ['TEXT', 1, "''", 0],
    target_cipher: ['TEXT', 1, null, 0],
    target_summary_cipher: ['TEXT', 1, null, 0],
    method: ['TEXT', 1, "'GET'", 0],
    expected_status: ['INTEGER', 1, '200', 0],
    interval_seconds: ['INTEGER', 1, '60', 0],
    timeout_seconds: ['INTEGER', 1, '10', 0],
    retries: ['INTEGER', 1, '0', 0],
    notify_enabled: ['INTEGER', 1, '1', 0],
    enabled: ['INTEGER', 1, '1', 0],
    status: ['TEXT', 1, "'pending'", 0],
    last_checked_at: ['TEXT', 0, null, 0],
    last_up_at: ['TEXT', 0, null, 0],
    last_down_at: ['TEXT', 0, null, 0],
    last_response_ms: ['INTEGER', 0, null, 0],
    last_error_type: ['TEXT', 1, "''", 0],
    last_http_status: ['INTEGER', 1, '0', 0],
    cert_expires_at: ['TEXT', 0, null, 0],
    last_redirects: ['INTEGER', 1, '0', 0],
    last_attempts: ['INTEGER', 1, '0', 0],
    last_notified_status: ['TEXT', 1, "''", 0],
    last_notified_at: ['TEXT', 0, null, 0],
    last_notify_result: ['TEXT', 1, "''", 0],
    last_notify_detail: ['TEXT', 1, "''", 0],
    target_version: ['INTEGER', 1, '1', 0],
    created_at: ['TEXT', 1, null, 0],
    updated_at: ['TEXT', 1, null, 0],
  },
  service_heartbeats: {
    id: ['INTEGER', 0, null, 1],
    monitor_id: ['INTEGER', 1, null, 0],
    status: ['TEXT', 1, null, 0],
    checked_at: ['TEXT', 1, null, 0],
    response_ms: ['INTEGER', 0, null, 0],
    attempts: ['INTEGER', 1, '1', 0],
    error_type: ['TEXT', 1, "''", 0],
    http_status: ['INTEGER', 1, '0', 0],
    cert_expires_at: ['TEXT', 0, null, 0],
    redirects: ['INTEGER', 1, '0', 0],
  },
};
const AI_MIGRATION_CHILD = `
  const module = await import('./src/db.js');
  const { db, migrateAiEndpoints, migrateAiModelTypes, migrateTtsResources } = module;
  // 新迁移尚未经 db.js 门面导出；启动序列由 runMigrations 直接调用，测试同路径导入。
  const { migrateAiModels } = await import('./src/db/migrations/ai-models.js');
  const insert = db.prepare(\`INSERT INTO resources
    (slug, name, kind, behavior, format, interval, description, content,
     ai_protocol, ai_endpoints, ai_base_url, ai_model, ai_model_type,
     ai_type_config, ai_key, ai_auth, created_at, updated_at)
    VALUES (?, ?, 'ai_model', 'classical', 'text', 86400, '', '', ?, ?, ?, ?, ?, ?, ?, ?, '', '')\`);
  insert.run('s48boot-endpoints', 's48boot-endpoints', 'openai', '[]',
    'https://s48boot.example.test/v1/chat/completions', 's48boot-chat', '', '{}', 's48boot-cipher', 'auto');
  insert.run('s48boot-type', 's48boot-type', 'openai',
    JSON.stringify([{ type: 'embeddings', path: '/v1/embeddings', method: 'POST' }]),
    'https://s48boot.example.test', 's48boot-embedding', '', '{}', 's48boot-cipher', 'auto');
  insert.run('s48boot-tts', 's48boot-tts', 'openai',
    JSON.stringify([{ type: 'audio-speech', path: '/v1/audio/speech', method: 'POST' }]),
    'https://s48boot.example.test', 's48boot-tts', 'tts',
    JSON.stringify({ voices: ['s48boot-voice'], formats: ['mp3'] }), 's48boot-cipher', 'auto');
  // 旧资源级 configured=true 价格：迁移应复制到被转换的模型行。
  db.prepare(\`UPDATE resources SET ai_pricing_configured = 1, ai_billing_mode = 'usage',
    ai_price_input = 4, ai_billing_unit = 'tokens', ai_billing_unit_size = 1000000
    WHERE slug = 's48boot-type'\`).run();
  const snapshots = () => Object.fromEntries(['s48boot-endpoints', 's48boot-type', 's48boot-tts'].map((slug) => [
    slug,
    db.prepare('SELECT ai_protocol, ai_endpoints, ai_base_url, ai_model, ai_models, ai_model_type, ai_type_config, ai_pricing_configured, ai_price_input FROM resources WHERE slug = ?').get(slug),
  ]));
  const backupCount = () => fs.readdirSync(process.env.DATA_DIR).filter((name) => name.startsWith('subdeck.db.bak-tts-')).length;
  try {
    const first = [migrateAiEndpoints(), migrateAiModelTypes(), migrateAiModels(), migrateTtsResources()];
    const before = snapshots();
    const backups = backupCount();
    const second = [migrateAiEndpoints(), migrateAiModelTypes(), migrateAiModels(), migrateTtsResources()];
    process.stdout.write(${JSON.stringify(RESULT_PREFIX)} + JSON.stringify({ first, before, second, after: snapshots(), backupsBefore: backups, backupsAfter: backupCount() }));
  } finally {
    db.close();
  }
`;

function childStatus(dataDir, source, preload = '') {
  const args = ['--no-warnings', '--input-type=module', '-'];
  if (preload) args.unshift('--import', preload);
  return spawnSync(process.execPath, args, {
    cwd: ROOT,
    input: source,
    env: {
      PATH: process.env.PATH,
      DATA_DIR: dataDir,
      SUB_DECK_HOLIDAY_SCHEDULER: '0',
      PROXY_SECRET: '',
      ADMIN_PASSWORD: '',
      S48_TRACE: path.join(dataDir, 'renames.txt'),
    },
    encoding: 'utf8',
    timeout: 30000,
    maxBuffer: 1 << 20,
  });
}

function runChild(dataDir, source, preload = '') {
  const result = childStatus(dataDir, source, preload);
  assert.equal(result.error, undefined, '启动子进程必须正常结束');
  const stderr = result.stderr
    .split('\n')
    .filter(
      (line) =>
        line.includes('ERR_INVALID') || line.includes('SyntaxError') || line.includes('Error:'),
    )
    .join(' ')
    .replaceAll(dataDir, '[temp]')
    .slice(0, 500);
  assert.equal(result.status, 0, `启动子进程必须成功 ${stderr}`);
  const start = result.stdout.lastIndexOf(RESULT_PREFIX);
  assert.notEqual(start, -1, '启动子进程必须返回结构化结果');
  return JSON.parse(result.stdout.slice(start + RESULT_PREFIX.length).trim());
}

function probe(dataDir, preload = '') {
  return runChild(
    dataDir,
    `const { db } = await import('./src/db.js');
     try { process.stdout.write(${JSON.stringify(RESULT_PREFIX)} + JSON.stringify({ ok: true })); }
     finally { db.close(); }`,
    preload,
  );
}

// S6-Opt-3：access_logs 3 个排序索引必须包含 id DESC 作为稳定排序 tiebreak。
const EXPECTED_SORT_INDEX_COLUMNS = {
  idx_access_logs_created: [
    ['created_at', 1],
    ['id', 1],
  ],
  idx_access_logs_kind_created: [
    ['kind', 0],
    ['created_at', 1],
    ['id', 1],
  ],
  idx_access_logs_target_created: [
    ['target_type', 0],
    ['target_id', 0],
    ['created_at', 1],
    ['id', 1],
  ],
};

function sortIndexColumns(db) {
  return Object.fromEntries(
    Object.keys(EXPECTED_SORT_INDEX_COLUMNS).map((name) => [
      name,
      db
        .prepare(`PRAGMA index_xinfo(${name})`)
        .all()
        .filter((row) => Number(row.key) === 1)
        .map((row) => [row.name, Number(row.desc)]),
    ]),
  );
}

function createLegacyAccessLogsDb(dataDir) {
  withDb(dataDir, (db) => {
    db.exec(`
      CREATE TABLE access_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        created_at TEXT NOT NULL,
        kind TEXT NOT NULL,
        target_type TEXT NOT NULL DEFAULT '',
        target_id INTEGER
      );
      CREATE INDEX idx_access_logs_created ON access_logs(created_at DESC);
      CREATE INDEX idx_access_logs_kind_created ON access_logs(kind, created_at DESC);
      CREATE INDEX idx_access_logs_target_created ON access_logs(target_type, target_id, created_at DESC);
    `);
    const insert = db.prepare(
      'INSERT INTO access_logs (created_at, kind, target_type, target_id) VALUES (?, ?, ?, ?)',
    );
    for (let index = 0; index < 200; index += 1) {
      insert.run(
        `2026-11-${String((index % 24) + 1).padStart(2, '0')}T00:00:00.000Z`,
        index % 2 === 0 ? 'ai' : 'subscription',
        index % 2 === 0 ? 'ai_model' : 'aggregate',
        1,
      );
    }
  });
}

function legacyDbSnapshot(dataDir) {
  const since = '2026-01-01T00:00:00.000Z';
  const planQueries = [
    [
      'SELECT id FROM access_logs WHERE kind=? AND created_at>=? ORDER BY created_at DESC, id DESC LIMIT 50',
      ['ai', since],
    ],
    [
      'SELECT id FROM access_logs WHERE created_at>=? ORDER BY created_at DESC, id DESC LIMIT 50',
      [since],
    ],
    [
      'SELECT id FROM access_logs WHERE target_type=? AND target_id=? ORDER BY created_at DESC, id DESC LIMIT 10',
      ['ai_model', 1],
    ],
  ];
  return withDb(dataDir, (db) => ({
    schemaVersion: Number(db.prepare('PRAGMA schema_version').get().schema_version),
    columns: sortIndexColumns(db),
    rows: Number(db.prepare('SELECT COUNT(*) AS n FROM access_logs').get().n),
    plans: planQueries.map(([sql, params]) =>
      db
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all(...params)
        .map((row) => row.detail),
    ),
  }));
}

test('旧索引库：迁移重建含 id DESC 的排序索引，第二次加载零 DDL', () => {
  withTempDir((dataDir) => {
    createLegacyAccessLogsDb(dataDir);
    probe(dataDir);
    const afterFirst = legacyDbSnapshot(dataDir);
    assert.deepEqual(afterFirst.columns, EXPECTED_SORT_INDEX_COLUMNS);
    assert.equal(afterFirst.rows, 200);
    for (const plan of afterFirst.plans) {
      assert.ok(!plan.some((line) => line.includes('USE TEMP B-TREE')), plan.join(' / '));
    }
    probe(dataDir);
    const afterSecond = legacyDbSnapshot(dataDir);
    assert.equal(afterSecond.schemaVersion, afterFirst.schemaVersion, '第二次加载不得 DDL');
    assert.deepEqual(afterSecond.columns, afterFirst.columns);
    assert.equal(afterSecond.rows, 200);
    assertIntegrity(dataDir);
  });
});

function withTempDir(run) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-db-boot-'));
  try {
    return run(dataDir);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

function withDb(dataDir, run, filename = 'subdeck.db') {
  const db = new Database(path.join(dataDir, filename));
  try {
    return run(db);
  } finally {
    db.close();
  }
}

function schemaSnapshot(dataDir) {
  return withDb(dataDir, (db) => {
    const tables = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all()
      .map((row) => row.name);
    const columns = Object.fromEntries(
      tables.map((table) => [
        table,
        Object.fromEntries(
          db
            .prepare(`PRAGMA table_info(${table})`)
            .all()
            .map((row) => [row.name, [row.type, row.notnull, row.dflt_value, row.pk]]),
        ),
      ]),
    );
    const indexes = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all()
      .map((row) => row.name);
    return { tables, columns, indexes };
  });
}

function assertIntegrity(dataDir) {
  withDb(dataDir, (db) => {
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  });
}

function createLegacyWal(dataDir) {
  const db = new Database(path.join(dataDir, 'configdeck.db'));
  db.exec(
    'PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0; CREATE TABLE s48boot_probe (value TEXT);',
  );
  db.prepare('INSERT INTO s48boot_probe (value) VALUES (?)').run('s48boot-main');
  db.prepare('INSERT INTO s48boot_probe (value) VALUES (?)').run('s48boot-wal');
  assert.ok(fs.existsSync(path.join(dataDir, 'configdeck.db-wal')));
  assert.ok(fs.existsSync(path.join(dataDir, 'configdeck.db-shm')));
  return db;
}

function createRenameTrace() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-db-boot-trace-'));
  const preload = path.join(dataDir, 'hooks.mjs');
  const loader = path.join(dataDir, 'loader.mjs');
  const proxy = path.join(dataDir, 'fs-proxy.mjs');
  const script = `import { register } from 'node:module';
    register('./loader.mjs', import.meta.url);
    `;
  fs.writeFileSync(preload, script, { mode: 0o600 });
  const instrumentedFs = `import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    const original = fs.renameSync;
    fs.renameSync = (from, to) => {
      fs.appendFileSync(${JSON.stringify(path.join(dataDir, 'renames.txt'))}, String(from).split('/').pop() + '\\n');
      return original(from, to);
    };
    syncBuiltinESMExports();
    export * from 'node:fs';
    export default fs;`;
  fs.writeFileSync(proxy, instrumentedFs, { mode: 0o600 });
  const hook = `import { pathToFileURL } from 'node:url';
    const originalUrl = pathToFileURL(${JSON.stringify(path.join(ROOT, 'src/db.js'))}).href;
    const connectionUrl = pathToFileURL(${JSON.stringify(path.join(ROOT, 'src/db/connection.js'))}).href;
    const proxyUrl = pathToFileURL(${JSON.stringify(proxy)}).href;
    export async function resolve(specifier, context, nextResolve) {
      if (specifier === 'node:fs' && context.parentURL?.includes('s48boot-rename-trace')) return { url: proxyUrl, shortCircuit: true };
      const resolved = await nextResolve(specifier, context);
      if (resolved.url === originalUrl || resolved.url === connectionUrl) return { ...resolved, url: resolved.url + '?s48boot-rename-trace' };
      return resolved;
    }`;
  fs.writeFileSync(loader, hook, { mode: 0o600 });
  fs.writeFileSync(path.join(dataDir, 'renames.txt'), '', { mode: 0o600 });
  return { dataDir, preload, trace: path.join(dataDir, 'renames.txt') };
}

const MINIMAL_LEGACY_COLUMNS = Object.fromEntries(
  Object.entries(EXPECTED_COLUMNS.resources).filter(
    ([name]) => !['access_token', 'enabled', 'revision'].includes(name),
  ),
);

test('全新库：41 表、完整列属性和 44 索引，重复加载保持一致', () => {
  withTempDir((dataDir) => {
    probe(dataDir);
    assert.deepEqual(schemaSnapshot(dataDir), {
      tables: Object.keys(EXPECTED_COLUMNS).sort(),
      columns: EXPECTED_COLUMNS,
      indexes: EXPECTED_INDEXES,
    });
    assertIntegrity(dataDir);
    probe(dataDir);
    assert.deepEqual(schemaSnapshot(dataDir).columns, EXPECTED_COLUMNS);
    withDb(dataDir, (db) => assert.deepEqual(sortIndexColumns(db), EXPECTED_SORT_INDEX_COLUMNS));
    assertIntegrity(dataDir);
  });
});

test('旧名库：有效 WAL/SHM 按 wal、shm、主库改名且数据可读', () => {
  withTempDir((dataDir) => {
    const trace = createRenameTrace();
    const legacy = createLegacyWal(dataDir);
    try {
      runChild(
        dataDir,
        `const { db } = await import('./src/db.js');
        try {
          const count = db.prepare('SELECT COUNT(*) AS count FROM s48boot_probe').get().count;
          process.stdout.write(${JSON.stringify(RESULT_PREFIX)} + JSON.stringify({ count }));
        } finally { db.close(); }`,
        trace.preload,
      );
      assert.deepEqual(fs.readFileSync(trace.trace, 'utf8').trim().split('\n'), [
        'configdeck.db-wal',
        'configdeck.db-shm',
        'configdeck.db',
      ]);
      for (const name of ['configdeck.db', 'configdeck.db-wal', 'configdeck.db-shm']) {
        assert.equal(fs.existsSync(path.join(dataDir, name)), false);
      }
      for (const name of ['subdeck.db', 'subdeck.db-wal', 'subdeck.db-shm']) {
        assert.equal(fs.existsSync(path.join(dataDir, name)), true);
      }
      withDb(dataDir, (db) =>
        assert.equal(db.prepare('SELECT COUNT(*) AS count FROM s48boot_probe').get().count, 2),
      );
      assertIntegrity(dataDir);
    } finally {
      legacy.close();
      fs.rmSync(trace.dataDir, { recursive: true, force: true });
    }
  });
});

test('旧名库：目标 sidecar 已存在时源与目标保留，主库仍迁移', () => {
  withTempDir((dataDir) => {
    const legacy = createLegacyWal(dataDir);
    fs.writeFileSync(path.join(dataDir, 'subdeck.db-wal'), 's48boot-existing-target');
    const targetBefore = fs.statSync(path.join(dataDir, 'subdeck.db-wal'));
    const trace = createRenameTrace();
    try {
      const result = childStatus(
        dataDir,
        `const { db } = await import('./src/db.js');
         db.close();`,
        trace.preload,
      );
      assert.equal(result.status, 1);
      assert.ok(result.stderr.includes('disk I/O error'));
      assert.deepEqual(fs.readFileSync(trace.trace, 'utf8').trim().split('\n'), [
        'configdeck.db-shm',
        'configdeck.db',
      ]);
      const targetAfter = fs.statSync(path.join(dataDir, 'subdeck.db-wal'));
      assert.equal(targetAfter.dev, targetBefore.dev);
      assert.equal(targetAfter.ino, targetBefore.ino);
    } finally {
      legacy.close();
      fs.rmSync(trace.dataDir, { recursive: true, force: true });
    }
  });
});

test('旧 MCP 缺 slug：九表重建、版本标记，重复启动结构不变', () => {
  withTempDir((dataDir) => {
    const fixture = fs.readFileSync(path.join(ROOT, 'test/fixtures/legacy-1.31.0-mcp.sql'), 'utf8');
    withDb(dataDir, (db) => db.exec(fixture));
    probe(dataDir);
    const first = schemaSnapshot(dataDir);
    for (const table of MCP_TABLES) assert.deepEqual(first.columns[table], EXPECTED_COLUMNS[table]);
    assert.ok(first.columns.mcp_servers.slug);
    withDb(dataDir, (db) =>
      assert.equal(
        db.prepare("SELECT value FROM settings WHERE key = 'mcp_schema_version'").get().value,
        '2',
      ),
    );
    assertIntegrity(dataDir);
    probe(dataDir);
    assert.deepEqual(schemaSnapshot(dataDir), first);
    assertIntegrity(dataDir);
  });
});

test('AI endpoints、model types、模型列表、TTS：按序迁移且第二轮零变化', () => {
  withTempDir((dataDir) => {
    const result = runChild(dataDir, `import fs from 'node:fs';\n${AI_MIGRATION_CHILD}`);
    assert.equal(result.first[0], null);
    assert.equal(result.first[1], null);
    assert.equal(result.first[2], null);
    assert.deepEqual(result.first[3], { total: 1, migrated: 1, skipped: 0, failed: 0 });
    const endpoints = JSON.parse(result.before['s48boot-endpoints'].ai_endpoints);
    assert.equal(endpoints[0].path, '/v1/chat/completions');
    assert.equal(result.before['s48boot-endpoints'].ai_base_url, 'https://s48boot.example.test');
    assert.equal(result.before['s48boot-type'].ai_model_type, 'embedding');
    // 多模型迁移：旧 ai_model 生成单行单映射，镜像 ai_model = 首映射；
    // 旧资源级 configured=true 价格复制到被转换行。
    const chatModels = JSON.parse(result.before['s48boot-endpoints'].ai_models);
    assert.deepEqual(chatModels[0].model, 's48boot-chat');
    assert.deepEqual(chatModels[0].mappings, ['s48boot-chat']);
    assert.equal(Object.hasOwn(chatModels[0], 'upstream'), false);
    assert.equal(result.before['s48boot-endpoints'].ai_model, 's48boot-chat');
    const embedModels = JSON.parse(result.before['s48boot-type'].ai_models);
    assert.equal(embedModels[0].model, 's48boot-embedding');
    assert.equal(embedModels[0].pricing.configured, true);
    assert.equal(embedModels[0].pricing.input, 4);
    assert.equal(result.before['s48boot-type'].ai_model, 's48boot-embedding');
    // 镜像 ai_endpoints = 首启用行端点（含 name）；第二次启动不得被旧端点迁移剥离。
    const ttsRow = JSON.parse(result.before['s48boot-tts'].ai_models)[0];
    assert.deepEqual(JSON.parse(result.before['s48boot-tts'].ai_endpoints), ttsRow.endpoints);
    assert.deepEqual(JSON.parse(result.before['s48boot-tts'].ai_type_config), {
      defaultVoice: 's48boot-voice',
      provider: 'openai',
    });
    // 第二轮启动必须零变化：包含 ai_endpoints 镜像 = 首启用行端点（name 不能丢）。
    assert.deepEqual(result.after, result.before);
    assert.equal(result.second[0], null);
    assert.equal(result.second[1], null);
    assert.equal(result.second[2], null);
    assert.deepEqual(result.second[3], { total: 1, migrated: 0, skipped: 1, failed: 0 });
    assert.ok(result.backupsBefore > 0);
    assert.equal(result.backupsAfter, result.backupsBefore);
    assertIntegrity(dataDir);
  });
});

test('ensureColumn 重入：旧库重复加载只补一次目标列', () => {
  withTempDir((dataDir) => {
    withDb(dataDir, (db) => {
      db.exec(
        'CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE resources (id INTEGER PRIMARY KEY, slug TEXT NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL, behavior TEXT NOT NULL, format TEXT NOT NULL, interval INTEGER NOT NULL, description TEXT NOT NULL, content TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);',
      );
    });
    probe(dataDir);
    probe(dataDir);
    const resources = schemaSnapshot(dataDir).columns.resources;
    assert.equal(Object.keys(resources).filter((name) => name === 'source_url').length, 1);
    assert.equal(Object.keys(resources).filter((name) => name === 'ai_model_type').length, 1);
    assert.deepEqual(Object.keys(resources), Object.keys(MINIMAL_LEGACY_COLUMNS));
    const names = withDb(dataDir, (db) =>
      db
        .prepare('PRAGMA table_info(resources)')
        .all()
        .map((row) => row.name),
    );
    assert.equal(new Set(names).size, names.length);
    assertIntegrity(dataDir);
  });
});
