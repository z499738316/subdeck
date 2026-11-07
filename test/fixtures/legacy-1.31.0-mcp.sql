  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS resources (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    slug         TEXT NOT NULL UNIQUE,
    name         TEXT NOT NULL,
    kind         TEXT NOT NULL,
    behavior     TEXT NOT NULL DEFAULT 'classical',
    format       TEXT NOT NULL DEFAULT 'text',
    interval     INTEGER NOT NULL DEFAULT 86400,
    description  TEXT NOT NULL DEFAULT '',
    content      TEXT NOT NULL DEFAULT '',
    access_token TEXT,
    enabled      INTEGER NOT NULL DEFAULT 1,
    revision     INTEGER NOT NULL DEFAULT 1,
    created_at   TEXT NOT NULL,
    updated_at   TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_resources_kind ON resources(kind);

  /*
   * D6 资源版本历史（1.27.0）。payload 为版本化字段的规范化 JSON，
   * 整体使用 DATA_DIR/secret.key 的 AES-256-GCM 加密，表内不落明文。
   * version_no 按资源从 1 单调递增；清理后不回收、不重排。
   * summary/ai_flags 只含计数、字段名与布尔值，不含内容或密钥。
   */
  CREATE TABLE IF NOT EXISTS resource_versions (
    id                      INTEGER PRIMARY KEY AUTOINCREMENT,
    resource_id             INTEGER NOT NULL,
    version_no              INTEGER NOT NULL,
    created_at              TEXT NOT NULL,
    actor                   TEXT NOT NULL DEFAULT '',
    source                  TEXT NOT NULL,
    content_bytes           INTEGER NOT NULL DEFAULT 0,
    content_hash            TEXT NOT NULL,
    summary                 TEXT NOT NULL DEFAULT '{}',
    restored_from_version_no INTEGER,
    payload_version         INTEGER NOT NULL DEFAULT 1,
    ai_flags                TEXT,
    payload_encrypted       TEXT NOT NULL DEFAULT '',
    FOREIGN KEY(resource_id) REFERENCES resources(id) ON DELETE CASCADE,
    UNIQUE(resource_id, version_no)
  );

  CREATE INDEX IF NOT EXISTS idx_resource_versions_resource
    ON resource_versions(resource_id, version_no DESC);
  CREATE INDEX IF NOT EXISTS idx_resource_versions_hash
    ON resource_versions(resource_id, content_hash);
  CREATE INDEX IF NOT EXISTS idx_resource_versions_created
    ON resource_versions(created_at);

  CREATE TABLE IF NOT EXISTS aggregates (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    slug           TEXT NOT NULL UNIQUE,
    name           TEXT NOT NULL,
    collection     TEXT NOT NULL,
    rule_ids       TEXT NOT NULL DEFAULT '[]',
    rule_policies  TEXT NOT NULL DEFAULT '{}',
    options        TEXT NOT NULL DEFAULT '{}',
    access_token   TEXT,
    enabled        INTEGER NOT NULL DEFAULT 1,
    revision       INTEGER NOT NULL DEFAULT 1,
    cached_content TEXT,
    cached_at      TEXT,
    created_at     TEXT NOT NULL,
    updated_at     TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_aggregates_updated ON aggregates(updated_at DESC);

  CREATE TABLE IF NOT EXISTS tvbox_cache (
    resource_id INTEGER PRIMARY KEY,
    content     TEXT NOT NULL,
    cached_at   TEXT NOT NULL,
    signature   TEXT NOT NULL DEFAULT '',
    last_error  TEXT,
    FOREIGN KEY(resource_id) REFERENCES resources(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS aggregate_tvbox_cache (
    aggregate_id INTEGER PRIMARY KEY,
    content      TEXT NOT NULL,
    cached_at    TEXT NOT NULL,
    signature    TEXT NOT NULL DEFAULT '',
    last_error   TEXT,
    FOREIGN KEY(aggregate_id) REFERENCES aggregates(id) ON DELETE CASCADE
  );

  /*
   * 订阅本身由 Sub-Store 管理，没有启停字段。这里单独记录 Sub-Deck 侧的
   * 订阅启停状态：停用后不参与任何订阅聚合，配置成员关系保持不变。
   */
  CREATE TABLE IF NOT EXISTS subscription_states (
    name       TEXT PRIMARY KEY,
    enabled    INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL
  );

  /*
   * 1.26.0 代理订阅独立链接访问密钥。按订阅名归属，改名时跟随、删除时清理。
   * 只保存 AES-256-GCM 密文；读取接口只返回 hasAccessToken 与掩码。
   * 独立链接仍复用隐藏 substore 聚合的 access_token 做公开鉴权，
   * 保存/懒创建时同步写入，普通聚合不受影响。
   */
  CREATE TABLE IF NOT EXISTS subscription_access_tokens (
    name             TEXT PRIMARY KEY,
    secret_encrypted TEXT NOT NULL,
    updated_at       TEXT NOT NULL
  );

  /*
   * D2 订阅体检历史（1.22.0）。只保存 host、状态、TTFB、流量字段与错误类别，
   * 不保存完整订阅 URL 或请求头，避免 token 进入数据库明文。
   * status: ok（2xx 收到响应头）/ failed / unknown（未完成、进程中断）。
   * error_kind 为稳定枚举，展示层负责映射中文。
   * error_code 只保存白名单内的底层网络错误码（如 ECONNREFUSED），
   * 不保存原始异常文本、URL、路径或查询串；旧记录默认空串（1.25.0）。
   * config_signature 是 URL + UA + noFlow 的摘要；与当前订阅配置不一致时，
   * 旧结果标记「配置已变更」，保留展示但不参与阈值判断。
   */
  CREATE TABLE IF NOT EXISTS subscription_checks (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    subscription_name TEXT NOT NULL,
    display_name     TEXT NOT NULL DEFAULT '',
    trigger          TEXT NOT NULL DEFAULT 'manual',
    status           TEXT NOT NULL,
    http_status      INTEGER NOT NULL DEFAULT 0,
    ttfb_ms          INTEGER NOT NULL DEFAULT 0,
    error_kind       TEXT NOT NULL DEFAULT '',
    error_code       TEXT NOT NULL DEFAULT '',
    host             TEXT NOT NULL DEFAULT '',
    content_type     TEXT NOT NULL DEFAULT '',
    upload           INTEGER,
    download         INTEGER,
    total            INTEGER,
    expire           INTEGER,
    userinfo_present INTEGER NOT NULL DEFAULT 0,
    no_flow          INTEGER NOT NULL DEFAULT 0,
    config_signature TEXT NOT NULL DEFAULT '',
    checked_at       TEXT NOT NULL,
    created_at       TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_subscription_checks_name
    ON subscription_checks(subscription_name, id DESC);
  CREATE INDEX IF NOT EXISTS idx_subscription_checks_checked
    ON subscription_checks(checked_at);

  /*
   * D3 书源可达性体检（1.24.0）。只保存 source_hash、host、名称、状态与
   * 网络指标，不保存完整 bookSourceUrl/searchUrl/header/响应正文。
   * 每个 source_hash 的最新一条（id 最大）即当前结论。
   */
  CREATE TABLE IF NOT EXISTS book_source_checks (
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
    truncated      INTEGER NOT NULL DEFAULT 0,
    trigger        TEXT NOT NULL DEFAULT 'manual',
    checked_at     TEXT NOT NULL,
    created_at     TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_book_source_checks_hash
    ON book_source_checks(source_hash, id DESC);
  CREATE INDEX IF NOT EXISTS idx_book_source_checks_checked
    ON book_source_checks(checked_at);
  CREATE INDEX IF NOT EXISTS idx_book_source_checks_run
    ON book_source_checks(run_id);

  /*
   * D3 批次表（1.24.0）。scope_names / skipped_resources 只保存合集名称，
   * 不保存 URL。finished_at 为空表示进程中断或仍在运行。
   */
  CREATE TABLE IF NOT EXISTS book_source_check_runs (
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

  CREATE INDEX IF NOT EXISTS idx_book_source_check_runs_started
    ON book_source_check_runs(started_at DESC);

  /*
   * D5 通知渠道（1.22.0）。配置 JSON（URL、token、设备 key、鉴权头值）
   * 整体使用 AES-256-GCM 加密，接口与页面只返回掩码。
   */
  CREATE TABLE IF NOT EXISTS notification_channels (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    name             TEXT NOT NULL UNIQUE,
    type             TEXT NOT NULL,
    enabled          INTEGER NOT NULL DEFAULT 1,
    events           TEXT NOT NULL DEFAULT '["source_sync_failed","subscription_threshold"]',
    allow_private    INTEGER NOT NULL DEFAULT 0,
    config_encrypted TEXT NOT NULL DEFAULT '',
    last_test_at     TEXT,
    created_at       TEXT NOT NULL,
    updated_at       TEXT NOT NULL
  );

  /*
   * D5 发送记录与事件级 24 小时限频状态。
   * result: success / failed / skipped；reason 只保存脱敏类别或固定文案。
   * 删除渠道不删除发送记录（channel_id 保留，channel_name 为快照）。
   */
  CREATE TABLE IF NOT EXISTS notification_deliveries (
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

  CREATE INDEX IF NOT EXISTS idx_notification_deliveries_created
    ON notification_deliveries(created_at DESC);

  CREATE TABLE IF NOT EXISTS notification_event_state (
    event_type       TEXT NOT NULL,
    event_key        TEXT NOT NULL,
    object_name      TEXT NOT NULL DEFAULT '',
    last_dispatched_at TEXT NOT NULL,
    PRIMARY KEY (event_type, event_key)
  );

  /*
   * 公开链接访问日志与后台操作日志。
   * 访问日志只记录公开订阅/规则/TVBox/AI 网关请求，不记录工作台 API；
   * 查询串不落库，避免 token 等敏感参数进入日志。
   */
  CREATE TABLE IF NOT EXISTS access_logs (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at  TEXT NOT NULL,
    kind        TEXT NOT NULL,
    target_type TEXT NOT NULL,
    target_id   INTEGER,
    target_name TEXT NOT NULL DEFAULT '',
    slug        TEXT NOT NULL DEFAULT '',
    variant     TEXT NOT NULL DEFAULT '',
    method      TEXT NOT NULL DEFAULT '',
    path        TEXT NOT NULL DEFAULT '',
    status      INTEGER NOT NULL DEFAULT 0,
    bytes       INTEGER NOT NULL DEFAULT 0,
    duration_ms INTEGER NOT NULL DEFAULT 0,
    ip          TEXT NOT NULL DEFAULT '',
    user_agent  TEXT NOT NULL DEFAULT '',
    detail      TEXT NOT NULL DEFAULT '{}'
  );

  CREATE INDEX IF NOT EXISTS idx_access_logs_created ON access_logs(created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_access_logs_kind_created
    ON access_logs(kind, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_access_logs_target_created
    ON access_logs(target_type, target_id, created_at DESC);

  CREATE TABLE IF NOT EXISTS audit_logs (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at  TEXT NOT NULL,
    action      TEXT NOT NULL,
    target_type TEXT NOT NULL DEFAULT '',
    target_id   INTEGER,
    target_name TEXT NOT NULL DEFAULT '',
    detail      TEXT NOT NULL DEFAULT '{}',
    username    TEXT NOT NULL DEFAULT '',
    ip          TEXT NOT NULL DEFAULT '',
    user_agent  TEXT NOT NULL DEFAULT ''
  );

  CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_audit_logs_action_created
    ON audit_logs(action, created_at DESC);

-- 1.29.1 运行时由 ensureColumn 补充的列（仅旧版已有的列）。
ALTER TABLE aggregates ADD COLUMN kind TEXT NOT NULL DEFAULT 'substore';
ALTER TABLE aggregates ADD COLUMN config TEXT NOT NULL DEFAULT '{}';
ALTER TABLE aggregates ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;
ALTER TABLE resources ADD COLUMN source_url TEXT NOT NULL DEFAULT '';
ALTER TABLE resources ADD COLUMN source_auto_update INTEGER NOT NULL DEFAULT 1;
ALTER TABLE resources ADD COLUMN source_interval INTEGER NOT NULL DEFAULT 21600;
ALTER TABLE resources ADD COLUMN source_synced_at TEXT;
ALTER TABLE resources ADD COLUMN source_checked_at TEXT;
ALTER TABLE resources ADD COLUMN source_error TEXT NOT NULL DEFAULT '';
ALTER TABLE resources ADD COLUMN rule_type TEXT NOT NULL DEFAULT 'proxy';
ALTER TABLE resources ADD COLUMN ai_protocol TEXT NOT NULL DEFAULT '';
ALTER TABLE resources ADD COLUMN ai_base_url TEXT NOT NULL DEFAULT '';
ALTER TABLE resources ADD COLUMN ai_model TEXT NOT NULL DEFAULT '';
ALTER TABLE resources ADD COLUMN ai_auth TEXT NOT NULL DEFAULT '';
ALTER TABLE resources ADD COLUMN ai_key TEXT NOT NULL DEFAULT '';
ALTER TABLE resources ADD COLUMN ai_allow_private INTEGER NOT NULL DEFAULT 0;
ALTER TABLE resources ADD COLUMN ai_thinking_policy TEXT NOT NULL DEFAULT 'auto';
ALTER TABLE resources ADD COLUMN ai_endpoints TEXT NOT NULL DEFAULT '[]';
ALTER TABLE resources ADD COLUMN ai_price_input REAL NOT NULL DEFAULT 0;
ALTER TABLE resources ADD COLUMN ai_price_output REAL NOT NULL DEFAULT 0;
ALTER TABLE resources ADD COLUMN ai_price_cache_write REAL NOT NULL DEFAULT 0;
ALTER TABLE resources ADD COLUMN ai_price_cache_read REAL NOT NULL DEFAULT 0;
ALTER TABLE resources ADD COLUMN ai_price_request REAL NOT NULL DEFAULT 0;
ALTER TABLE resources ADD COLUMN ai_multiplier REAL NOT NULL DEFAULT 1;
ALTER TABLE resources ADD COLUMN ai_pricing_configured INTEGER NOT NULL DEFAULT 0;
ALTER TABLE resources ADD COLUMN ai_billing_mode TEXT NOT NULL DEFAULT 'usage';
ALTER TABLE resources ADD COLUMN ai_billing_expression TEXT NOT NULL DEFAULT '';
ALTER TABLE access_logs ADD COLUMN model TEXT NOT NULL DEFAULT '';
ALTER TABLE access_logs ADD COLUMN upstream_model TEXT NOT NULL DEFAULT '';
ALTER TABLE access_logs ADD COLUMN input_tokens INTEGER NOT NULL DEFAULT 0;
ALTER TABLE access_logs ADD COLUMN output_tokens INTEGER NOT NULL DEFAULT 0;
ALTER TABLE access_logs ADD COLUMN is_stream INTEGER NOT NULL DEFAULT 0;
ALTER TABLE access_logs ADD COLUMN first_byte_ms INTEGER NOT NULL DEFAULT 0;

-- 1.31.0 MCP 旧结构（1.32.0 只重建这些表，不迁移数据）
CREATE TABLE mcp_servers (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  name              TEXT NOT NULL UNIQUE,
  transport         TEXT NOT NULL,
  config_cipher     TEXT NOT NULL,
  host              TEXT NOT NULL DEFAULT '',
  enabled           INTEGER NOT NULL DEFAULT 1,
  last_check_status TEXT NOT NULL DEFAULT '',
  last_check_at     TEXT,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL
);
CREATE TABLE mcp_profiles (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  key         TEXT NOT NULL UNIQUE,
  name        TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  readonly    INTEGER NOT NULL DEFAULT 1,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE TABLE mcp_profile_tools (
  profile_key TEXT NOT NULL,
  tool_name   TEXT NOT NULL,
  enabled     INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (profile_key, tool_name)
);
CREATE TABLE mcp_tool_prefs (
  tool_name  TEXT PRIMARY KEY,
  enabled    INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE mcp_tokens (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  name         TEXT NOT NULL,
  prefix       TEXT NOT NULL,
  token_hash   TEXT NOT NULL UNIQUE,
  profile      TEXT NOT NULL,
  scope        TEXT NOT NULL DEFAULT 'read',
  rate_limit   INTEGER NOT NULL DEFAULT 60,
  expires_at   TEXT,
  revoked_at   TEXT,
  last_used_at TEXT,
  created_at   TEXT NOT NULL
);

-- 非 MCP 业务数据：升级后必须原样保留
INSERT INTO settings (key, value) VALUES
  ('legacy_setting', 'legacy-value'),
  ('public_base_url', 'https://legacy.example.com'),
  ('mcp_tools_version', '7');
INSERT INTO resources
  (slug, name, kind, behavior, format, interval, description, content, access_token, enabled, revision, created_at, updated_at)
VALUES
  ('legacy-rule', '旧版规则', 'rules', 'classical', 'text', 86400, '', 'legacy-content-payload', NULL, 1, 3,
   '2025-01-01T00:00:00.000Z', '2025-01-02T00:00:00.000Z');
INSERT INTO audit_logs
  (created_at, action, target_type, target_id, target_name, detail, username, ip, user_agent)
VALUES
  ('2025-01-03T00:00:00.000Z', 'mcp.call', 'mcp', 9, 'old-server', '{"tool":"list_resources"}', 'admin', '127.0.0.1', 'legacy'),
  ('2025-01-03T00:00:01.000Z', 'settings.update', 'settings', NULL, '', '{"fields":["publicBaseUrl"]}', 'admin', '127.0.0.1', 'legacy');

-- 旧 MCP 数据：1.32.0 明确不迁移，重建后应为空
INSERT INTO mcp_servers
  (name, transport, config_cipher, host, enabled, last_check_status, created_at, updated_at)
VALUES
  ('old-server', 'stdio', 'old-cipher', '', 1, 'online', '2025-01-01T00:00:00.000Z', '2025-01-01T00:00:00.000Z');
INSERT INTO mcp_profiles (key, name, description, readonly, created_at, updated_at)
VALUES ('readonly', '只读', 'old', 1, '2025-01-01T00:00:00.000Z', '2025-01-01T00:00:00.000Z');
INSERT INTO mcp_profile_tools (profile_key, tool_name, enabled) VALUES ('readonly', 'list_resources', 1);
INSERT INTO mcp_tool_prefs (tool_name, enabled, updated_at) VALUES ('list_resources', 1, '2025-01-01T00:00:00.000Z');
INSERT INTO mcp_tokens (name, prefix, token_hash, profile, scope, rate_limit, created_at)
VALUES ('old-token', 'sdk_deadbeef', 'old-hash-value', 'readonly', 'read', 60, '2025-01-01T00:00:00.000Z');
