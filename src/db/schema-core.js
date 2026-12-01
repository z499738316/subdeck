export const MAIN_SCHEMA_CORE_SQL = `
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
    expires_at     TEXT,
    created_at     TEXT NOT NULL,
    updated_at     TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_aggregates_updated ON aggregates(updated_at DESC);

  /*
   * W3-D1 整包配置版本（1.30.0）。只记录 profile 聚合的配置快照；
   * config_json 不含访问密钥/订阅 URL，仅用于 diff 与恢复。
   */
  CREATE TABLE IF NOT EXISTS aggregate_versions (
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
    FOREIGN KEY(aggregate_id) REFERENCES aggregates(id) ON DELETE CASCADE,
    UNIQUE(aggregate_id, version_no)
  );

  CREATE INDEX IF NOT EXISTS idx_aggregate_versions_aggregate
    ON aggregate_versions(aggregate_id, version_no DESC);
  CREATE INDEX IF NOT EXISTS idx_aggregate_versions_created
    ON aggregate_versions(created_at);

  /*
   * 上游密钥有序列表（P1a 1a）：本表是唯一密钥列表（原 resources.ai_key
   * 启动迁移为第一行，旧列保留供回滚）。按 sort ASC, id ASC 使用第一个启用密钥；
   * weight 保留但不再参与选择，无 is_default 列。key_cipher 使用
   * DATA_DIR/secret.key 的 AES-256-GCM 加密，key_prefix 只保存掩码。
   * cooldown_until 为 ISO 时间；last_error_code 只保存状态码或稳定枚举，
   * 不保存上游错误原文。删除资源时级联删除。
   */
  CREATE TABLE IF NOT EXISTS ai_upstream_keys (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    resource_id     INTEGER NOT NULL,
    name            TEXT NOT NULL,
    key_cipher      TEXT NOT NULL,
    key_prefix      TEXT NOT NULL DEFAULT '',
    enabled         INTEGER NOT NULL DEFAULT 1,
    weight          INTEGER NOT NULL DEFAULT 10,
    sort            INTEGER NOT NULL DEFAULT 0,
    created_at      TEXT NOT NULL,
    last_used_at    TEXT,
    cooldown_until  TEXT,
    failure_count   INTEGER NOT NULL DEFAULT 0,
    last_error_code TEXT NOT NULL DEFAULT '',
    FOREIGN KEY(resource_id) REFERENCES resources(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_ai_upstream_keys_resource
    ON ai_upstream_keys(resource_id, id ASC);

  /*
   * P1a 第二轮：sort（额外密钥顺序）由本表列 + 启动迁移补列/回填；
   * (resource_id, sort, id) 索引也在迁移里创建——旧库表没有 sort 列时，
   * 这里直接 CREATE INDEX 会在补列前失败，因此不在 schema SQL 里创建。
   */

  /*
   * D8 预算用量计数（1.30.0）。主键为作用域 + 周期四元组，
   * period_key 固定按 Asia/Shanghai 生成（日 YYYY-MM-DD / 月 YYYY-MM）。
   * cost_unknown 记录本周期费用未知的请求数；soft_alert_at /
   * hard_alert_at 用于保证每个作用域每个周期每类告警最多一次，
   * 进程重启后仍然有效。计数只增不减，按周期键保留 13 个月。
   */
  CREATE TABLE IF NOT EXISTS ai_usage_counters (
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

  CREATE INDEX IF NOT EXISTS idx_ai_usage_counters_period
    ON ai_usage_counters(period_type, period_key);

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
   * 代理订阅内容快照（2.7.0）：每个「聚合 × 输出格式」保留最近一次成功内容，
   * 上游/引擎失败且签名匹配时回退。content 含节点凭据，明文存本地库，与
   * aggregate_tvbox_cache 同级；last_error 只存脱敏类别摘要（≤1000 字符）。
   * 聚合删除级联；发布/升级迁移清空一次；普通重启不清空。
   */
  CREATE TABLE IF NOT EXISTS subscription_content_cache (
    aggregate_id   INTEGER NOT NULL,
    format_id      TEXT    NOT NULL,
    signature      TEXT    NOT NULL,
    content        TEXT    NOT NULL,
    cached_at      TEXT    NOT NULL,
    last_error     TEXT,
    last_failed_at TEXT,
    PRIMARY KEY (aggregate_id, format_id),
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
`;
