-- 3.0 baseline schema（3.0-B2）。
--
-- 约定：
-- - 本文件由迁移 runner 在 BEGIN IMMEDIATE 中执行；不得包含 PRAGMA 或事务控制语句。
-- - runner 负责建 schema_migrations；本文件不创建它。
-- - 表名复数、列名 snake_case；时间列后缀 _at（epoch 毫秒/秒列 _ms/_ts 为文档化例外）；
--   布尔列 INTEGER NOT NULL DEFAULT ... CHECK (x IN (0,1))；索引 idx_*，唯一索引 uq_*。
-- - 每个外键显式 ON DELETE；非外键的弱引用列在 docs/schema-3.0.md 登记例外。
-- - 资产/配置表沿用 2.10.2 表名；family_services / family_service_checks 不进入 3.0。
-- - 派生/历史表保留结构，迁移时默认重置（见 docs/schema-3.0.md §2）。

-- ---------------------------------------------------------------------------
-- 元数据（metadata）
-- ---------------------------------------------------------------------------

CREATE TABLE app_meta (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 预留：3.0-B1/B2 仍使用进程内会话；本表空置，不参与运行时读写。
CREATE TABLE auth_sessions (
  id           TEXT PRIMARY KEY,
  token_hash   TEXT NOT NULL,
  username     TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  expires_at   TEXT NOT NULL,
  last_seen_at TEXT
);

CREATE UNIQUE INDEX uq_auth_sessions_token_hash ON auth_sessions(token_hash);

-- 设置键值表（资产/配置）。密文只存在于登记的 settings 键，不是整列密文。
CREATE TABLE settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- ---------------------------------------------------------------------------
-- 资源资产（asset）
-- ---------------------------------------------------------------------------

CREATE TABLE resources (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  slug         TEXT NOT NULL,
  name         TEXT NOT NULL,
  kind         TEXT NOT NULL,
  behavior     TEXT NOT NULL DEFAULT 'classical',
  format       TEXT NOT NULL DEFAULT 'text',
  interval     INTEGER NOT NULL DEFAULT 86400,
  description  TEXT NOT NULL DEFAULT '',
  content      TEXT NOT NULL DEFAULT '',
  enabled      INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  revision     INTEGER NOT NULL DEFAULT 1,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  source_url   TEXT NOT NULL DEFAULT '',
  source_auto_update INTEGER NOT NULL DEFAULT 1 CHECK (source_auto_update IN (0,1)),
  source_interval INTEGER NOT NULL DEFAULT 21600,
  source_synced_at TEXT,
  source_checked_at TEXT,
  source_error TEXT NOT NULL DEFAULT '',
  rule_type    TEXT NOT NULL DEFAULT 'proxy',
  ai_protocol  TEXT NOT NULL DEFAULT '',
  ai_base_url  TEXT NOT NULL DEFAULT '',
  ai_model     TEXT NOT NULL DEFAULT '',
  ai_auth      TEXT NOT NULL DEFAULT '',
  ai_allow_private INTEGER NOT NULL DEFAULT 0 CHECK (ai_allow_private IN (0,1)),
  ai_thinking_policy TEXT NOT NULL DEFAULT 'auto',
  ai_endpoints TEXT NOT NULL DEFAULT '[]',
  ai_price_input REAL NOT NULL DEFAULT 0,
  ai_price_output REAL NOT NULL DEFAULT 0,
  ai_price_cache_write REAL NOT NULL DEFAULT 0,
  ai_price_cache_read REAL NOT NULL DEFAULT 0,
  ai_price_request REAL NOT NULL DEFAULT 0,
  ai_multiplier REAL NOT NULL DEFAULT 1,
  ai_pricing_configured INTEGER NOT NULL DEFAULT 0 CHECK (ai_pricing_configured IN (0,1)),
  ai_billing_mode TEXT NOT NULL DEFAULT 'usage',
  ai_billing_expression TEXT NOT NULL DEFAULT '',
  ai_billing_unit TEXT NOT NULL DEFAULT '',
  ai_billing_unit_size INTEGER NOT NULL DEFAULT 0,
  ai_billing_unit_price REAL NOT NULL DEFAULT 0,
  ai_budget    TEXT NOT NULL DEFAULT '',
  ai_key_strategy TEXT NOT NULL DEFAULT 'rotate',
  ai_model_type TEXT NOT NULL DEFAULT '',
  ai_capabilities TEXT NOT NULL DEFAULT '[]',
  ai_type_config TEXT NOT NULL DEFAULT '{}',
  ai_limits    TEXT NOT NULL DEFAULT '{}',
  ai_models    TEXT NOT NULL DEFAULT '[]',
  tvbox_epg_template TEXT NOT NULL DEFAULT '',
  tvbox_logo_template TEXT NOT NULL DEFAULT '',
  merged_into  INTEGER
);

CREATE UNIQUE INDEX uq_resources_slug ON resources(slug);
CREATE INDEX idx_resources_kind ON resources(kind);
CREATE INDEX idx_resources_merged_into ON resources(merged_into);

-- 资源版本历史（资产）。payload_encrypted 为 AES-256-GCM 密文，不重加密、不落明文。
CREATE TABLE resource_versions (
  id                       INTEGER PRIMARY KEY AUTOINCREMENT,
  resource_id              INTEGER NOT NULL,
  version_no               INTEGER NOT NULL,
  created_at               TEXT NOT NULL,
  actor                    TEXT NOT NULL DEFAULT '',
  source                   TEXT NOT NULL,
  content_bytes            INTEGER NOT NULL DEFAULT 0,
  content_hash             TEXT NOT NULL,
  summary                  TEXT NOT NULL DEFAULT '{}',
  restored_from_version_no INTEGER,
  payload_version          INTEGER NOT NULL DEFAULT 1,
  ai_flags                 TEXT,
  payload_encrypted        TEXT NOT NULL DEFAULT '',
  FOREIGN KEY (resource_id) REFERENCES resources(id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX uq_resource_versions_resource_version
  ON resource_versions(resource_id, version_no);
CREATE INDEX idx_resource_versions_resource
  ON resource_versions(resource_id, version_no DESC);
CREATE INDEX idx_resource_versions_hash
  ON resource_versions(resource_id, content_hash);
CREATE INDEX idx_resource_versions_created ON resource_versions(created_at);

-- 聚合资产（asset）。资源/聚合的公开链接只属于聚合；access_token 保留（可选访问密钥）。
CREATE TABLE aggregates (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  slug           TEXT NOT NULL,
  name           TEXT NOT NULL,
  collection     TEXT NOT NULL,
  rule_ids       TEXT NOT NULL DEFAULT '[]',
  rule_policies  TEXT NOT NULL DEFAULT '{}',
  options        TEXT NOT NULL DEFAULT '{}',
  access_token   TEXT,
  enabled        INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  revision       INTEGER NOT NULL DEFAULT 1,
  expires_at     TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  kind           TEXT NOT NULL DEFAULT 'substore',
  config         TEXT NOT NULL DEFAULT '{}',
  hidden         INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0,1))
);

CREATE UNIQUE INDEX uq_aggregates_slug ON aggregates(slug);
CREATE INDEX idx_aggregates_updated ON aggregates(updated_at DESC);

CREATE TABLE aggregate_versions (
  id                       INTEGER PRIMARY KEY AUTOINCREMENT,
  aggregate_id             INTEGER NOT NULL,
  version_no               INTEGER NOT NULL,
  created_at               TEXT NOT NULL,
  actor                    TEXT NOT NULL DEFAULT '',
  source                   TEXT NOT NULL,
  content_bytes            INTEGER NOT NULL DEFAULT 0,
  content_hash             TEXT NOT NULL,
  summary                  TEXT NOT NULL DEFAULT '{}',
  config_json              TEXT NOT NULL DEFAULT '{}',
  restored_from_version_no INTEGER,
  FOREIGN KEY (aggregate_id) REFERENCES aggregates(id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX uq_aggregate_versions_aggregate_version
  ON aggregate_versions(aggregate_id, version_no);
CREATE INDEX idx_aggregate_versions_aggregate
  ON aggregate_versions(aggregate_id, version_no DESC);
CREATE INDEX idx_aggregate_versions_created ON aggregate_versions(created_at);

CREATE TABLE ai_upstream_keys (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  resource_id     INTEGER NOT NULL,
  name            TEXT NOT NULL,
  key_cipher      TEXT NOT NULL,
  key_prefix      TEXT NOT NULL DEFAULT '',
  enabled         INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  weight          INTEGER NOT NULL DEFAULT 10,
  sort            INTEGER NOT NULL DEFAULT 0,
  created_at      TEXT NOT NULL,
  last_used_at    TEXT,
  cooldown_until  TEXT,
  failure_count   INTEGER NOT NULL DEFAULT 0,
  last_error_code TEXT NOT NULL DEFAULT '',
  FOREIGN KEY (resource_id) REFERENCES resources(id) ON DELETE CASCADE
);

CREATE INDEX idx_ai_upstream_keys_resource ON ai_upstream_keys(resource_id, id ASC);
CREATE INDEX idx_ai_upstream_keys_resource_sort
  ON ai_upstream_keys(resource_id, sort ASC, id ASC);

CREATE TABLE ai_usage_counters (
  scope_type        TEXT NOT NULL,
  scope_id          INTEGER NOT NULL,
  period_type       TEXT NOT NULL,
  period_key        TEXT NOT NULL,
  tokens_in         INTEGER NOT NULL DEFAULT 0,
  tokens_out        INTEGER NOT NULL DEFAULT 0,
  requests          INTEGER NOT NULL DEFAULT 0,
  billable_requests INTEGER NOT NULL DEFAULT 0,
  cost              REAL NOT NULL DEFAULT 0,
  cost_unknown      INTEGER NOT NULL DEFAULT 0,
  characters        INTEGER NOT NULL DEFAULT 0,
  audio_seconds     REAL NOT NULL DEFAULT 0,
  images            INTEGER NOT NULL DEFAULT 0,
  video_seconds     REAL NOT NULL DEFAULT 0,
  estimated_requests INTEGER NOT NULL DEFAULT 0,
  soft_alert_at     TEXT,
  hard_alert_at     TEXT,
  updated_at        TEXT NOT NULL,
  PRIMARY KEY (scope_type, scope_id, period_type, period_key)
);

CREATE INDEX idx_ai_usage_counters_period ON ai_usage_counters(period_type, period_key);

-- 订阅（资产/配置）。订阅内容由 Sub-Store 管理，这里只存启停与独立访问密钥密文。
CREATE TABLE subscription_states (
  name       TEXT PRIMARY KEY,
  enabled    INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  updated_at TEXT NOT NULL
);

CREATE TABLE subscription_access_tokens (
  name             TEXT PRIMARY KEY,
  secret_encrypted TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);

CREATE TABLE notification_channels (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  name             TEXT NOT NULL,
  type             TEXT NOT NULL,
  enabled          INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  events           TEXT NOT NULL DEFAULT '["source_sync_failed","subscription_threshold"]',
  allow_private    INTEGER NOT NULL DEFAULT 0 CHECK (allow_private IN (0,1)),
  config_encrypted TEXT NOT NULL DEFAULT '',
  last_test_at     TEXT,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);

CREATE UNIQUE INDEX uq_notification_channels_name ON notification_channels(name);

CREATE TABLE notification_event_state (
  event_type         TEXT NOT NULL,
  event_key          TEXT NOT NULL,
  object_name        TEXT NOT NULL DEFAULT '',
  last_dispatched_at TEXT NOT NULL,
  PRIMARY KEY (event_type, event_key)
);

-- ---------------------------------------------------------------------------
-- 监控资产（asset）
-- ---------------------------------------------------------------------------

CREATE TABLE hosts (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  name               TEXT NOT NULL,
  name_key           TEXT NOT NULL,
  group_name         TEXT NOT NULL DEFAULT '',
  token_cipher       TEXT NOT NULL,
  token_hash         TEXT NOT NULL,
  token_hint         TEXT NOT NULL DEFAULT '',
  expires_at         TEXT,
  tags               TEXT NOT NULL DEFAULT '[]',
  last_seen_at       TEXT,
  last_seen_ms       INTEGER NOT NULL DEFAULT 0,
  last_ts            INTEGER NOT NULL DEFAULT 0,
  last_sample_json   TEXT NOT NULL DEFAULT '',
  last_agent_version TEXT NOT NULL DEFAULT '',
  last_rotated_at    TEXT,
  auto_update        INTEGER NOT NULL DEFAULT 0 CHECK (auto_update IN (0,1)),
  last_upgrade_status TEXT NOT NULL DEFAULT '',
  last_upgrade_from  TEXT NOT NULL DEFAULT '',
  last_upgrade_to    TEXT NOT NULL DEFAULT '',
  last_upgrade_error TEXT NOT NULL DEFAULT '',
  last_upgrade_at    TEXT NOT NULL DEFAULT '',
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL
);

CREATE UNIQUE INDEX uq_hosts_name_key ON hosts(name_key);
CREATE UNIQUE INDEX uq_hosts_token_hash ON hosts(token_hash);
CREATE INDEX idx_hosts_group ON hosts(group_name);

CREATE TABLE service_monitors (
  id                    INTEGER PRIMARY KEY AUTOINCREMENT,
  name                  TEXT NOT NULL,
  name_key              TEXT NOT NULL,
  type                  TEXT NOT NULL,
  group_name            TEXT NOT NULL DEFAULT '',
  target_cipher         TEXT NOT NULL,
  target_summary_cipher TEXT NOT NULL,
  method                TEXT NOT NULL DEFAULT 'GET',
  expected_status       INTEGER NOT NULL DEFAULT 200,
  interval_seconds      INTEGER NOT NULL DEFAULT 60,
  timeout_seconds       INTEGER NOT NULL DEFAULT 10,
  retries               INTEGER NOT NULL DEFAULT 0,
  notify_enabled        INTEGER NOT NULL DEFAULT 1 CHECK (notify_enabled IN (0,1)),
  enabled               INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  status                TEXT NOT NULL DEFAULT 'pending',
  last_checked_at       TEXT,
  last_up_at            TEXT,
  last_down_at          TEXT,
  last_response_ms      INTEGER,
  last_error_type       TEXT NOT NULL DEFAULT '',
  last_http_status      INTEGER NOT NULL DEFAULT 0,
  cert_expires_at       TEXT,
  last_redirects        INTEGER NOT NULL DEFAULT 0,
  last_attempts         INTEGER NOT NULL DEFAULT 0,
  last_notified_status  TEXT NOT NULL DEFAULT '',
  last_notified_at      TEXT,
  last_notify_result    TEXT NOT NULL DEFAULT '',
  last_notify_detail    TEXT NOT NULL DEFAULT '',
  target_version        INTEGER NOT NULL DEFAULT 1,
  created_at            TEXT NOT NULL,
  updated_at            TEXT NOT NULL
);

CREATE UNIQUE INDEX uq_service_monitors_name_key ON service_monitors(name_key);
CREATE INDEX idx_service_monitors_due ON service_monitors(enabled, last_checked_at);

-- ---------------------------------------------------------------------------
-- MCP（资产/配置）
-- ---------------------------------------------------------------------------

CREATE TABLE mcp_servers (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  name              TEXT NOT NULL,
  slug              TEXT NOT NULL,
  transport         TEXT NOT NULL,
  config_cipher     TEXT NOT NULL,
  host              TEXT NOT NULL DEFAULT '',
  enabled           INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  direct_enabled    INTEGER NOT NULL DEFAULT 0 CHECK (direct_enabled IN (0,1)),
  builtin           INTEGER NOT NULL DEFAULT 0 CHECK (builtin IN (0,1)),
  locked            INTEGER NOT NULL DEFAULT 0 CHECK (locked IN (0,1)),
  last_check_status TEXT NOT NULL DEFAULT '',
  last_check_at     TEXT,
  last_error        TEXT NOT NULL DEFAULT '',
  last_error_code   TEXT NOT NULL DEFAULT '',
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL
);

CREATE UNIQUE INDEX uq_mcp_servers_slug ON mcp_servers(slug);
CREATE INDEX idx_mcp_servers_enabled ON mcp_servers(enabled);
CREATE INDEX idx_mcp_servers_direct ON mcp_servers(direct_enabled);

CREATE TABLE mcp_profiles (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  key         TEXT NOT NULL,
  name        TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  readonly    INTEGER NOT NULL DEFAULT 1 CHECK (readonly IN (0,1)),
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

CREATE UNIQUE INDEX uq_mcp_profiles_key ON mcp_profiles(key);

-- profile_key 是逻辑引用（内置 profile 与用户 profile 共用），不设 FK。
CREATE TABLE mcp_profile_tools (
  profile_key TEXT NOT NULL,
  tool_name   TEXT NOT NULL,
  enabled     INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  PRIMARY KEY (profile_key, tool_name)
);

-- server_id 是多态标识（0 = 内置工具集），不设 FK。
CREATE TABLE mcp_tool_prefs (
  server_id  INTEGER NOT NULL DEFAULT 0,
  tool_name  TEXT NOT NULL,
  enabled    INTEGER NOT NULL CHECK (enabled IN (0,1)),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (server_id, tool_name)
);

CREATE TABLE mcp_tokens (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  name          TEXT NOT NULL,
  endpoint_type TEXT NOT NULL DEFAULT 'resource',
  endpoint_id   INTEGER NOT NULL DEFAULT 0,
  profile       TEXT NOT NULL DEFAULT 'readonly',
  token_hash    TEXT NOT NULL,
  token_prefix  TEXT NOT NULL,
  scopes        TEXT NOT NULL DEFAULT 'read',
  tool_scope    TEXT NOT NULL DEFAULT '[]',
  rate_limit    INTEGER NOT NULL DEFAULT 60,
  expires_at    TEXT,
  last_used_at  TEXT,
  enabled       INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  revoked_at    TEXT,
  created_at    TEXT NOT NULL
);

CREATE UNIQUE INDEX uq_mcp_tokens_token_hash ON mcp_tokens(token_hash);
CREATE INDEX idx_mcp_tokens_hash ON mcp_tokens(token_hash);
CREATE INDEX idx_mcp_tokens_endpoint ON mcp_tokens(endpoint_type, endpoint_id);

CREATE TABLE mcp_aggregations (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL,
  slug        TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  enabled     INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  expires_at  TEXT,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

CREATE UNIQUE INDEX uq_mcp_aggregations_slug ON mcp_aggregations(slug);

CREATE TABLE mcp_aggregation_servers (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  aggregation_id    INTEGER NOT NULL,
  name              TEXT NOT NULL,
  slug              TEXT NOT NULL,
  transport         TEXT NOT NULL,
  config_cipher     TEXT NOT NULL,
  host              TEXT NOT NULL DEFAULT '',
  enabled           INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  last_check_status TEXT NOT NULL DEFAULT '',
  last_check_at     TEXT,
  last_error        TEXT NOT NULL DEFAULT '',
  last_error_code   TEXT NOT NULL DEFAULT '',
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL,
  FOREIGN KEY (aggregation_id) REFERENCES mcp_aggregations(id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX uq_mcp_aggregation_servers_aggregation_slug
  ON mcp_aggregation_servers(aggregation_id, slug);
CREATE INDEX idx_mcp_agg_servers_agg ON mcp_aggregation_servers(aggregation_id);

CREATE TABLE mcp_aggregation_tools (
  aggregation_id INTEGER NOT NULL,
  server_id      INTEGER NOT NULL,
  tool_name      TEXT NOT NULL,
  enabled        INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0,1)),
  PRIMARY KEY (aggregation_id, server_id, tool_name)
);

-- ---------------------------------------------------------------------------
-- 派生/历史（derived）：保留结构，2.10.2 → 3.0 迁移默认重置
-- ---------------------------------------------------------------------------

CREATE TABLE tvbox_cache (
  resource_id INTEGER PRIMARY KEY,
  content     TEXT NOT NULL,
  cached_at   TEXT NOT NULL,
  signature   TEXT NOT NULL DEFAULT '',
  last_error  TEXT,
  FOREIGN KEY (resource_id) REFERENCES resources(id) ON DELETE CASCADE
);

CREATE TABLE aggregate_tvbox_cache (
  aggregate_id INTEGER PRIMARY KEY,
  content      TEXT NOT NULL,
  cached_at    TEXT NOT NULL,
  signature    TEXT NOT NULL DEFAULT '',
  last_error   TEXT,
  FOREIGN KEY (aggregate_id) REFERENCES aggregates(id) ON DELETE CASCADE
);

CREATE TABLE subscription_content_cache (
  aggregate_id   INTEGER NOT NULL,
  format_id      TEXT NOT NULL,
  signature      TEXT NOT NULL,
  content        TEXT NOT NULL,
  cached_at      TEXT NOT NULL,
  last_error     TEXT,
  last_failed_at TEXT,
  PRIMARY KEY (aggregate_id, format_id),
  FOREIGN KEY (aggregate_id) REFERENCES aggregates(id) ON DELETE CASCADE
);

CREATE TABLE subscription_checks (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  subscription_name TEXT NOT NULL,
  display_name      TEXT NOT NULL DEFAULT '',
  trigger           TEXT NOT NULL DEFAULT 'manual',
  status            TEXT NOT NULL,
  http_status       INTEGER NOT NULL DEFAULT 0,
  ttfb_ms           INTEGER NOT NULL DEFAULT 0,
  error_kind        TEXT NOT NULL DEFAULT '',
  error_code        TEXT NOT NULL DEFAULT '',
  host              TEXT NOT NULL DEFAULT '',
  content_type      TEXT NOT NULL DEFAULT '',
  upload            INTEGER,
  download          INTEGER,
  total             INTEGER,
  expire            INTEGER,
  userinfo_present  INTEGER NOT NULL DEFAULT 0 CHECK (userinfo_present IN (0,1)),
  no_flow           INTEGER NOT NULL DEFAULT 0 CHECK (no_flow IN (0,1)),
  config_signature  TEXT NOT NULL DEFAULT '',
  checked_at        TEXT NOT NULL,
  created_at        TEXT NOT NULL
);

CREATE INDEX idx_subscription_checks_name ON subscription_checks(subscription_name, id DESC);
CREATE INDEX idx_subscription_checks_checked ON subscription_checks(checked_at);

CREATE TABLE book_source_checks (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id         TEXT NOT NULL DEFAULT '',
  source_hash    TEXT NOT NULL,
  source_name    TEXT NOT NULL DEFAULT '',
  source_group   TEXT NOT NULL DEFAULT '',
  host           TEXT NOT NULL DEFAULT '',
  l2_host        TEXT NOT NULL DEFAULT '',
  status         TEXT NOT NULL,
  reason_code    TEXT NOT NULL DEFAULT '',
  stage          TEXT NOT NULL DEFAULT '',
  probe_level    TEXT NOT NULL DEFAULT 'site',
  http_status_l1 INTEGER NOT NULL DEFAULT 0,
  http_status_l2 INTEGER NOT NULL DEFAULT 0,
  attempts_l1    INTEGER NOT NULL DEFAULT 1,
  attempts_l2    INTEGER NOT NULL DEFAULT 0,
  redirects      INTEGER NOT NULL DEFAULT 0,
  elapsed_ms     INTEGER NOT NULL DEFAULT 0,
  body_bytes     INTEGER NOT NULL DEFAULT 0,
  truncated      INTEGER NOT NULL DEFAULT 0 CHECK (truncated IN (0,1)),
  trigger        TEXT NOT NULL DEFAULT 'manual',
  checked_at     TEXT NOT NULL,
  created_at     TEXT NOT NULL
);

CREATE INDEX idx_book_source_checks_hash ON book_source_checks(source_hash, id DESC);
CREATE INDEX idx_book_source_checks_checked ON book_source_checks(checked_at);
CREATE INDEX idx_book_source_checks_run ON book_source_checks(run_id);

CREATE TABLE book_source_check_runs (
  run_id             TEXT PRIMARY KEY,
  trigger            TEXT NOT NULL DEFAULT 'manual',
  scope_mode         TEXT NOT NULL DEFAULT 'all',
  scope_resource_ids TEXT NOT NULL DEFAULT '[]',
  scope_names        TEXT NOT NULL DEFAULT '[]',
  started_at         TEXT NOT NULL,
  finished_at        TEXT,
  total              INTEGER NOT NULL DEFAULT 0,
  checked            INTEGER NOT NULL DEFAULT 0,
  passed             INTEGER NOT NULL DEFAULT 0,
  suspect            INTEGER NOT NULL DEFAULT 0,
  unknown            INTEGER NOT NULL DEFAULT 0,
  not_started        INTEGER NOT NULL DEFAULT 0,
  cancelled          INTEGER NOT NULL DEFAULT 0,
  timed_out          INTEGER NOT NULL DEFAULT 0,
  interrupted        INTEGER NOT NULL DEFAULT 0,
  request_count      INTEGER NOT NULL DEFAULT 0,
  duration_ms        INTEGER NOT NULL DEFAULT 0,
  skipped_resources  TEXT NOT NULL DEFAULT '[]',
  created_at         TEXT NOT NULL
);

CREATE INDEX idx_book_source_check_runs_started ON book_source_check_runs(started_at DESC);

CREATE TABLE tvbox_checks (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id           TEXT NOT NULL DEFAULT '',
  resource_id      INTEGER,
  resource_name    TEXT NOT NULL DEFAULT '',
  target_hash      TEXT NOT NULL,
  target_type      TEXT NOT NULL DEFAULT 'site',
  target_name      TEXT NOT NULL DEFAULT '',
  host             TEXT NOT NULL DEFAULT '',
  status           TEXT NOT NULL,
  reason_code      TEXT NOT NULL DEFAULT '',
  http_status      INTEGER NOT NULL DEFAULT 0,
  redirects        INTEGER NOT NULL DEFAULT 0,
  elapsed_ms       INTEGER NOT NULL DEFAULT 0,
  body_bytes       INTEGER NOT NULL DEFAULT 0,
  attempts         INTEGER NOT NULL DEFAULT 1,
  channel_count    INTEGER NOT NULL DEFAULT 0,
  group_count      INTEGER NOT NULL DEFAULT 0,
  bad_line_count   INTEGER NOT NULL DEFAULT 0,
  parse_status     TEXT NOT NULL DEFAULT '',
  trigger          TEXT NOT NULL DEFAULT 'manual',
  checked_at       TEXT NOT NULL,
  created_at       TEXT NOT NULL
);

CREATE INDEX idx_tvbox_checks_resource ON tvbox_checks(resource_id, target_hash, id DESC);
CREATE INDEX idx_tvbox_checks_checked ON tvbox_checks(checked_at);
CREATE INDEX idx_tvbox_checks_run ON tvbox_checks(run_id);

CREATE TABLE tvbox_check_runs (
  run_id             TEXT PRIMARY KEY,
  trigger            TEXT NOT NULL DEFAULT 'manual',
  scope_mode         TEXT NOT NULL DEFAULT 'all',
  scope_resource_ids TEXT NOT NULL DEFAULT '[]',
  scope_names        TEXT NOT NULL DEFAULT '[]',
  started_at         TEXT NOT NULL,
  finished_at        TEXT,
  total              INTEGER NOT NULL DEFAULT 0,
  checked            INTEGER NOT NULL DEFAULT 0,
  passed             INTEGER NOT NULL DEFAULT 0,
  suspect            INTEGER NOT NULL DEFAULT 0,
  unknown            INTEGER NOT NULL DEFAULT 0,
  not_started        INTEGER NOT NULL DEFAULT 0,
  cancelled          INTEGER NOT NULL DEFAULT 0,
  timed_out          INTEGER NOT NULL DEFAULT 0,
  interrupted        INTEGER NOT NULL DEFAULT 0,
  request_count      INTEGER NOT NULL DEFAULT 0,
  duration_ms        INTEGER NOT NULL DEFAULT 0,
  sample_channels    INTEGER NOT NULL DEFAULT 0 CHECK (sample_channels IN (0,1)),
  live_lists         INTEGER NOT NULL DEFAULT 0,
  channels           INTEGER NOT NULL DEFAULT 0,
  bad_lines          INTEGER NOT NULL DEFAULT 0,
  created_at         TEXT NOT NULL
);

CREATE INDEX idx_tvbox_check_runs_started ON tvbox_check_runs(started_at DESC);

CREATE TABLE tvbox_live_channels (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  resource_id   INTEGER NOT NULL,
  target_hash   TEXT NOT NULL,
  run_id        TEXT NOT NULL DEFAULT '',
  channel_index INTEGER NOT NULL DEFAULT 0,
  channel_name  TEXT NOT NULL DEFAULT '',
  group_name    TEXT NOT NULL DEFAULT '',
  tvg_id        TEXT NOT NULL DEFAULT '',
  host          TEXT NOT NULL DEFAULT '',
  reachable     TEXT NOT NULL DEFAULT 'untested',
  checked_at    TEXT NOT NULL,
  created_at    TEXT NOT NULL
);

CREATE INDEX idx_tvbox_live_channels_source
  ON tvbox_live_channels(resource_id, target_hash, id DESC);

CREATE TABLE host_samples (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  host_id            INTEGER NOT NULL,
  sampled_at         TEXT NOT NULL,
  received_ms        INTEGER NOT NULL,
  ts                 INTEGER NOT NULL,
  cpu_pct            REAL NOT NULL,
  mem_total_bytes    INTEGER NOT NULL,
  mem_used_bytes     INTEGER NOT NULL,
  disk_total_bytes   INTEGER NOT NULL,
  disk_used_bytes    INTEGER NOT NULL,
  net_rx_total_bytes INTEGER NOT NULL,
  net_tx_total_bytes INTEGER NOT NULL,
  load1              REAL NOT NULL,
  load5              REAL NOT NULL,
  load15             REAL NOT NULL,
  uptime_seconds     INTEGER NOT NULL,
  ip                 TEXT NOT NULL DEFAULT '',
  FOREIGN KEY (host_id) REFERENCES hosts(id) ON DELETE CASCADE
);

CREATE INDEX idx_host_samples_host_time ON host_samples(host_id, received_ms DESC);
CREATE INDEX idx_host_samples_time ON host_samples(received_ms);

CREATE TABLE host_install_links (
  id_hash    TEXT PRIMARY KEY,
  host_id    INTEGER NOT NULL,
  token_hash TEXT NOT NULL,
  base_url   TEXT NOT NULL,
  created_ms INTEGER NOT NULL,
  expires_ms INTEGER NOT NULL,
  used_ms    INTEGER,
  FOREIGN KEY (host_id) REFERENCES hosts(id) ON DELETE CASCADE
);

CREATE INDEX idx_host_install_links_host ON host_install_links(host_id);

CREATE TABLE service_heartbeats (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  monitor_id      INTEGER NOT NULL,
  status          TEXT NOT NULL,
  checked_at      TEXT NOT NULL,
  response_ms     INTEGER,
  attempts        INTEGER NOT NULL DEFAULT 1,
  error_type      TEXT NOT NULL DEFAULT '',
  http_status     INTEGER NOT NULL DEFAULT 0,
  cert_expires_at TEXT,
  redirects       INTEGER NOT NULL DEFAULT 0,
  FOREIGN KEY (monitor_id) REFERENCES service_monitors(id) ON DELETE CASCADE
);

CREATE INDEX idx_service_heartbeats_monitor_checked
  ON service_heartbeats(monitor_id, checked_at DESC, id DESC);
CREATE INDEX idx_service_heartbeats_checked ON service_heartbeats(checked_at);

CREATE TABLE notification_deliveries (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at   TEXT NOT NULL,
  event_type   TEXT NOT NULL,
  object_name  TEXT NOT NULL DEFAULT '',
  channel_id   INTEGER,
  channel_name TEXT NOT NULL DEFAULT '',
  result       TEXT NOT NULL,
  reason       TEXT NOT NULL DEFAULT '',
  attempts     INTEGER NOT NULL DEFAULT 0,
  duration_ms  INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX idx_notification_deliveries_created ON notification_deliveries(created_at DESC);

CREATE TABLE mcp_tool_cache (
  server_kind  TEXT NOT NULL,
  server_id    INTEGER NOT NULL,
  tools_json   TEXT NOT NULL DEFAULT '[]',
  tool_count   INTEGER NOT NULL DEFAULT 0,
  last_seen_at TEXT,
  last_error   TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (server_kind, server_id)
);

CREATE TABLE holiday_cache (
  year          INTEGER PRIMARY KEY,
  source        TEXT NOT NULL,
  source_years  TEXT NOT NULL DEFAULT '[]',
  holidays_json TEXT NOT NULL DEFAULT '[]',
  workdays_json TEXT NOT NULL DEFAULT '[]',
  fetched_at    TEXT NOT NULL,
  checked_at    TEXT NOT NULL,
  etag          TEXT NOT NULL DEFAULT '',
  last_modified TEXT NOT NULL DEFAULT '',
  entries       INTEGER NOT NULL DEFAULT 0,
  payload_bytes INTEGER NOT NULL DEFAULT 0,
  papers_json   TEXT NOT NULL DEFAULT '[]',
  status        TEXT NOT NULL DEFAULT 'fresh',
  warnings_json TEXT NOT NULL DEFAULT '[]'
);

CREATE TABLE holiday_fetch_state (
  source               TEXT NOT NULL,
  year                 INTEGER NOT NULL,
  last_attempt_at      TEXT,
  last_success_at      TEXT,
  last_error_at        TEXT,
  last_error_code      TEXT NOT NULL DEFAULT '',
  last_error_host      TEXT NOT NULL DEFAULT '',
  last_http_status     INTEGER NOT NULL DEFAULT 0,
  next_retry_at        TEXT,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (source, year)
);

-- ---------------------------------------------------------------------------
-- 日志/审计（derived + 合规历史）
-- ---------------------------------------------------------------------------

-- 访问日志：派生数据，迁移默认重置；request_id 与 3.0 请求上下文同名。
CREATE TABLE access_logs (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at   TEXT NOT NULL,
  kind         TEXT NOT NULL,
  target_type  TEXT NOT NULL,
  target_id    INTEGER,
  target_name  TEXT NOT NULL DEFAULT '',
  slug         TEXT NOT NULL DEFAULT '',
  variant      TEXT NOT NULL DEFAULT '',
  method       TEXT NOT NULL DEFAULT '',
  path         TEXT NOT NULL DEFAULT '',
  status       INTEGER NOT NULL DEFAULT 0,
  bytes        INTEGER NOT NULL DEFAULT 0,
  duration_ms  INTEGER NOT NULL DEFAULT 0,
  ip           TEXT NOT NULL DEFAULT '',
  user_agent   TEXT NOT NULL DEFAULT '',
  detail       TEXT NOT NULL DEFAULT '{}',
  model        TEXT NOT NULL DEFAULT '',
  upstream_model TEXT NOT NULL DEFAULT '',
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  is_stream    INTEGER NOT NULL DEFAULT 0 CHECK (is_stream IN (0,1)),
  first_byte_ms INTEGER NOT NULL DEFAULT 0,
  request_id   TEXT NOT NULL DEFAULT ''
);

CREATE INDEX idx_access_logs_created ON access_logs(created_at DESC, id DESC);
CREATE INDEX idx_access_logs_kind_created ON access_logs(kind, created_at DESC, id DESC);
CREATE INDEX idx_access_logs_target_created
  ON access_logs(target_type, target_id, created_at DESC, id DESC);
CREATE INDEX idx_access_logs_kind_model ON access_logs(kind, model);
CREATE INDEX idx_access_logs_request_id ON access_logs(request_id);

-- 审计日志：合规历史，迁移默认复制；request_id 与错误体/访问日志同名。
CREATE TABLE audit_logs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at  TEXT NOT NULL,
  action      TEXT NOT NULL,
  target_type TEXT NOT NULL DEFAULT '',
  target_id   INTEGER,
  target_name TEXT NOT NULL DEFAULT '',
  detail      TEXT NOT NULL DEFAULT '{}',
  username    TEXT NOT NULL DEFAULT '',
  ip          TEXT NOT NULL DEFAULT '',
  user_agent  TEXT NOT NULL DEFAULT '',
  request_id  TEXT NOT NULL DEFAULT ''
);

CREATE INDEX idx_audit_logs_created ON audit_logs(created_at DESC);
CREATE INDEX idx_audit_logs_action_created ON audit_logs(action, created_at DESC);
CREATE INDEX idx_audit_logs_request_id ON audit_logs(request_id);
