export const MAIN_SCHEMA_RUNTIME_SQL = `
  /*
   * W2-D4 TVBox / 直播源体检（1.30.0）。只保存 target_hash、host、名称、
   * 状态与网络指标；不保存完整 URL、查询串或响应正文。
   * target_type: site（sites[].api）/ live（lives[].url）/ multirepo（聚合子源）。
   * status: pass / suspect / unknown。
   */
  CREATE TABLE IF NOT EXISTS tvbox_checks (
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

  CREATE INDEX IF NOT EXISTS idx_tvbox_checks_resource
    ON tvbox_checks(resource_id, target_hash, id DESC);
  CREATE INDEX IF NOT EXISTS idx_tvbox_checks_checked
    ON tvbox_checks(checked_at);
  CREATE INDEX IF NOT EXISTS idx_tvbox_checks_run
    ON tvbox_checks(run_id);

  /*
   * W2-D4 批次表。scope_names 只保存资源名称，不保存 URL。
   * sample_channels=1 表示本次开启频道抽样（默认关闭）。
   */
  CREATE TABLE IF NOT EXISTS tvbox_check_runs (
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
    sample_channels    INTEGER NOT NULL DEFAULT 0,
    live_lists         INTEGER NOT NULL DEFAULT 0,
    channels           INTEGER NOT NULL DEFAULT 0,
    bad_lines          INTEGER NOT NULL DEFAULT 0,
    created_at         TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_tvbox_check_runs_started
    ON tvbox_check_runs(started_at DESC);

  /*
   * W2-D4 直播频道缓存。只保存频道名、分组、tvg-id 与目标 host；
   * 不保存频道 URL、台标 URL 或 EPG URL。缓存 24 小时或源内容变更时失效。
   */
  CREATE TABLE IF NOT EXISTS tvbox_live_channels (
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

  CREATE INDEX IF NOT EXISTS idx_tvbox_live_channels_source
    ON tvbox_live_channels(resource_id, target_hash, id DESC);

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
   * 1.30.0 · H 节假日接口化
   *
   * holiday_cache 按「日期所属年份」保存一份成功的远程数据；同一年只保留
   * 最近一次成功结果。source 为来源标识（holiday-cn / timor），source_years
   * 记录该结果来自哪些年份文件，便于审计跨年数据。status 在写入时为 fresh，
   * 读取时按 ai_holiday_refresh_hours 计算是否 stale；conflict 表示跨年冲突，
   * 该年份远程数据整体作废。表只增不改，回滚旧版本保留但不读取。
   */
  CREATE TABLE IF NOT EXISTS holiday_cache (
    year           INTEGER PRIMARY KEY,
    source         TEXT NOT NULL,
    source_years   TEXT NOT NULL DEFAULT '[]',
    holidays_json  TEXT NOT NULL DEFAULT '[]',
    workdays_json  TEXT NOT NULL DEFAULT '[]',
    fetched_at     TEXT NOT NULL,
    checked_at     TEXT NOT NULL,
    etag           TEXT NOT NULL DEFAULT '',
    last_modified  TEXT NOT NULL DEFAULT '',
    entries        INTEGER NOT NULL DEFAULT 0,
    payload_bytes  INTEGER NOT NULL DEFAULT 0,
    papers_json    TEXT NOT NULL DEFAULT '[]',
    status         TEXT NOT NULL DEFAULT 'fresh',
    warnings_json  TEXT NOT NULL DEFAULT '[]'
  );

  /*
   * holiday_fetch_state 按「来源 + 请求年份」记录抓取状态。last_error_code
   * 与 last_error_host 只保存脱敏错误码和 host，不保存响应原文或堆栈。
   */
  CREATE TABLE IF NOT EXISTS holiday_fetch_state (
    source             TEXT NOT NULL,
    year               INTEGER NOT NULL,
    last_attempt_at    TEXT,
    last_success_at    TEXT,
    last_error_at      TEXT,
    last_error_code    TEXT NOT NULL DEFAULT '',
    last_error_host    TEXT NOT NULL DEFAULT '',
    last_http_status   INTEGER NOT NULL DEFAULT 0,
    next_retry_at      TEXT,
    consecutive_failures INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (source, year)
  );

  /* MCP 表在 db.exec 之后由 createMcpSchema() 创建，便于 1.32.0 一次性重建。 */
  /*
   * D11 家庭服务入口与只读状态页。URL 整体加密进 url_cipher，url_host
   * 只保存 host（含端口）供列表展示；公开页不读取该表之外的地址字段。
   * 最近状态从 family_service_checks 派生，不在服务表冗余。
   */
  CREATE TABLE IF NOT EXISTS family_services (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    name             TEXT NOT NULL,
    group_name       TEXT NOT NULL DEFAULT '',
    url_cipher       TEXT NOT NULL,
    url_host         TEXT NOT NULL DEFAULT '',
    allow_private    INTEGER NOT NULL DEFAULT 0,
    enabled          INTEGER NOT NULL DEFAULT 1,
    interval_seconds INTEGER NOT NULL DEFAULT 300,
    created_at       TEXT NOT NULL,
    updated_at       TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_family_services_enabled ON family_services(enabled);
  CREATE INDEX IF NOT EXISTS idx_family_services_group ON family_services(group_name);

  CREATE TABLE IF NOT EXISTS family_service_checks (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    service_id  INTEGER NOT NULL,
    status      TEXT NOT NULL,
    http_status INTEGER NOT NULL DEFAULT 0,
    elapsed_ms  INTEGER NOT NULL DEFAULT 0,
    error_code  TEXT NOT NULL DEFAULT '',
    checked_at  TEXT NOT NULL,
    FOREIGN KEY (service_id) REFERENCES family_services(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_family_checks_service_checked
    ON family_service_checks(service_id, checked_at DESC);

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

  CREATE INDEX IF NOT EXISTS idx_access_logs_created ON access_logs(created_at DESC, id DESC);
  CREATE INDEX IF NOT EXISTS idx_access_logs_kind_created
    ON access_logs(kind, created_at DESC, id DESC);
  CREATE INDEX IF NOT EXISTS idx_access_logs_target_created
    ON access_logs(target_type, target_id, created_at DESC, id DESC);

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
`;
