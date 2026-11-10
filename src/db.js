import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  aiBillingUnitCompatible,
  aiDefaultBillingUnit,
  aiDefaultBillingUnitSize,
  aiEndpointInfo,
  aiEndpointSemantic,
  buildAiEndpointUrl,
  defaultAiEndpoints,
  inferAiModelType,
  normalizeAiAuthMode,
  normalizeAiBillingUnit,
  normalizeAiEndpointType,
  normalizeAiModelType,
  AI_TTS_PROVIDERS,
  AI_TTS_RESAVE_MESSAGE,
  ttsResaveReasons,
} from './shared/ai/protocol/index.js';
import { DATA_DIR } from './paths.js';
import { encryptSecret, decryptSecret } from './crypto.js';
import { parseAiBudget, serializeAiBudget } from './shared/ai/budget-config.js';

export const DB_PATH = path.join(DATA_DIR, 'subdeck.db');
const LEGACY_DB_PATH = path.join(DATA_DIR, 'configdeck.db');

// 旧版使用 configdeck.db。首次升级时迁移到新文件名；先迁移 WAL / SHM，
// 最后移动主库，确保主库出现时附属文件已经就位。
if (!fs.existsSync(DB_PATH) && fs.existsSync(LEGACY_DB_PATH)) {
  for (const suffix of ['-wal', '-shm']) {
    const from = `${LEGACY_DB_PATH}${suffix}`;
    if (fs.existsSync(from) && !fs.existsSync(`${DB_PATH}${suffix}`)) {
      fs.renameSync(from, `${DB_PATH}${suffix}`);
    }
  }
  fs.renameSync(LEGACY_DB_PATH, DB_PATH);
  console.log('[db] 已将 configdeck.db 迁移为 subdeck.db');
}

export const db = new DatabaseSync(DB_PATH);

db.exec(`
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
   * D8 上游多 key（1.30.0）。默认密钥仍保存在 resources.ai_key；
   * 本表只保存额外密钥，避免复制/同步默认密钥。key_cipher 使用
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
`);

/*
 * ------------------------------------------------------------------
 * MCP schema（1.32.0）
 * ------------------------------------------------------------------
 * 用户已确认 MCP 数据可完全重来：只重建下表白名单，不迁移旧 MCP 配置 /
 * 旧 Token / 旧工具开关。非 MCP 表、审计与访问日志一条都不动。
 *
 * 迁移一次性：settings.mcp_schema_version = '2' 后不再执行破坏性重建；
 * 新装直接创建新结构，不 drop。
 */
export const MCP_SCHEMA_VERSION = '2';

export const MCP_TABLES = [
  'mcp_servers',
  'mcp_profiles',
  'mcp_profile_tools',
  'mcp_tool_prefs',
  'mcp_tokens',
  'mcp_aggregations',
  'mcp_aggregation_servers',
  'mcp_aggregation_tools',
  'mcp_tool_cache',
];

function createMcpSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS mcp_servers (
      id                INTEGER PRIMARY KEY AUTOINCREMENT,
      name              TEXT NOT NULL,
      slug              TEXT NOT NULL UNIQUE,
      transport         TEXT NOT NULL,
      config_cipher     TEXT NOT NULL,
      host              TEXT NOT NULL DEFAULT '',
      enabled           INTEGER NOT NULL DEFAULT 1,
      direct_enabled    INTEGER NOT NULL DEFAULT 0,
      builtin           INTEGER NOT NULL DEFAULT 0,
      locked            INTEGER NOT NULL DEFAULT 0,
      last_check_status TEXT NOT NULL DEFAULT '',
      last_check_at     TEXT,
      last_error        TEXT NOT NULL DEFAULT '',
      created_at        TEXT NOT NULL,
      updated_at        TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_mcp_servers_enabled ON mcp_servers(enabled);
    CREATE INDEX IF NOT EXISTS idx_mcp_servers_direct ON mcp_servers(direct_enabled);

    CREATE TABLE IF NOT EXISTS mcp_profiles (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      key         TEXT NOT NULL UNIQUE,
      name        TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      readonly    INTEGER NOT NULL DEFAULT 1,
      created_at  TEXT NOT NULL,
      updated_at  TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mcp_profile_tools (
      profile_key TEXT NOT NULL,
      tool_name   TEXT NOT NULL,
      enabled     INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY (profile_key, tool_name)
    );

    /* 资源层工具开关；内置为 server_id=0，分类开关保留 category:<id> 伪键。 */
    CREATE TABLE IF NOT EXISTS mcp_tool_prefs (
      server_id  INTEGER NOT NULL DEFAULT 0,
      tool_name  TEXT NOT NULL,
      enabled    INTEGER NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (server_id, tool_name)
    );

    CREATE TABLE IF NOT EXISTS mcp_tokens (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      name          TEXT NOT NULL,
      endpoint_type TEXT NOT NULL DEFAULT 'resource',
      endpoint_id   INTEGER NOT NULL DEFAULT 0,
      profile       TEXT NOT NULL DEFAULT 'readonly',
      token_hash    TEXT NOT NULL UNIQUE,
      token_prefix  TEXT NOT NULL,
      scopes        TEXT NOT NULL DEFAULT 'read',
      tool_scope    TEXT NOT NULL DEFAULT '[]',
      rate_limit    INTEGER NOT NULL DEFAULT 60,
      expires_at    TEXT,
      last_used_at  TEXT,
      enabled       INTEGER NOT NULL DEFAULT 1,
      revoked_at    TEXT,
      created_at    TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_mcp_tokens_hash ON mcp_tokens(token_hash);
    CREATE INDEX IF NOT EXISTS idx_mcp_tokens_endpoint
      ON mcp_tokens(endpoint_type, endpoint_id);

    CREATE TABLE IF NOT EXISTS mcp_aggregations (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      name        TEXT NOT NULL,
      slug        TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL DEFAULT '',
      enabled     INTEGER NOT NULL DEFAULT 1,
      created_at  TEXT NOT NULL,
      updated_at  TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mcp_aggregation_servers (
      id                INTEGER PRIMARY KEY AUTOINCREMENT,
      aggregation_id    INTEGER NOT NULL,
      name              TEXT NOT NULL,
      slug              TEXT NOT NULL,
      transport         TEXT NOT NULL,
      config_cipher     TEXT NOT NULL,
      host              TEXT NOT NULL DEFAULT '',
      enabled           INTEGER NOT NULL DEFAULT 1,
      last_check_status TEXT NOT NULL DEFAULT '',
      last_check_at     TEXT,
      last_error        TEXT NOT NULL DEFAULT '',
      created_at        TEXT NOT NULL,
      updated_at        TEXT NOT NULL,
      UNIQUE(aggregation_id, slug),
      FOREIGN KEY(aggregation_id) REFERENCES mcp_aggregations(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_mcp_agg_servers_agg
      ON mcp_aggregation_servers(aggregation_id);

    CREATE TABLE IF NOT EXISTS mcp_aggregation_tools (
      aggregation_id INTEGER NOT NULL,
      server_id      INTEGER NOT NULL,
      tool_name      TEXT NOT NULL,
      enabled        INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (aggregation_id, server_id, tool_name)
    );

    CREATE TABLE IF NOT EXISTS mcp_tool_cache (
      server_kind  TEXT NOT NULL,
      server_id    INTEGER NOT NULL,
      tools_json   TEXT NOT NULL DEFAULT '[]',
      tool_count   INTEGER NOT NULL DEFAULT 0,
      last_seen_at TEXT,
      last_error   TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (server_kind, server_id)
    );
  `);
}

function tableExists(name) {
  return Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name)
  );
}

function tableColumns(name) {
  return db.prepare(`PRAGMA table_info(${name})`).all().map((row) => row.name);
}

function migrateMcpSchema() {
  const marker = getSetting('mcp_schema_version', '');
  const legacy =
    tableExists('mcp_servers') &&
    (!tableColumns('mcp_servers').includes('slug') ||
      !tableColumns('mcp_tool_prefs').includes('server_id') ||
      !tableColumns('mcp_tokens').includes('endpoint_type'));
  if (marker === MCP_SCHEMA_VERSION && !legacy) return { rebuilt: false };
  if (!legacy) {
    setSetting('mcp_schema_version', MCP_SCHEMA_VERSION);
    return { rebuilt: false };
  }

  // 只 drop 9 张 MCP 表白名单；子表先删，避免外键顺序问题。
  const dropOrder = [
    'mcp_aggregation_tools',
    'mcp_aggregation_servers',
    'mcp_aggregations',
    'mcp_tool_cache',
    'mcp_tokens',
    'mcp_tool_prefs',
    'mcp_profile_tools',
    'mcp_profiles',
    'mcp_servers',
  ];
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const table of dropOrder) {
      if (tableExists(table)) db.exec(`DROP TABLE ${table}`);
    }
    createMcpSchema();
    setSetting('mcp_schema_version', MCP_SCHEMA_VERSION);
    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 事务可能已自动回滚 */
    }
    throw err;
  }
  console.info('[db] 已按 1.32.0 重建 MCP 表（旧 MCP 配置与 Token 不迁移）');
  return { rebuilt: true };
}

migrateMcpSchema();
createMcpSchema();

/* 聚合配置最初只有 Sub-Store 一种类型；新增 kind/config 时保持旧数据默认值。 */
function ensureColumn(table, column, definition) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!columns.some((item) => item.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

/* 订阅体检的脱敏底层错误码（1.25.0）；旧库幂等补列，历史行默认空串。 */
ensureColumn('subscription_checks', 'error_code', "TEXT NOT NULL DEFAULT ''");

ensureColumn('aggregates', 'kind', "TEXT NOT NULL DEFAULT 'substore'");
ensureColumn('aggregates', 'config', "TEXT NOT NULL DEFAULT '{}'");
/* 订阅卡片生成的单订阅链接复用聚合存储，但不在聚合配置列表中展示。 */
ensureColumn('aggregates', 'hidden', 'INTEGER NOT NULL DEFAULT 0');
/* 资源的第三方来源链接；只记录来源，导入内容仍保存在 content 中。 */
ensureColumn('resources', 'source_url', "TEXT NOT NULL DEFAULT ''");
/* 第三方来源的自动更新配置与最近同步状态。 */
ensureColumn('resources', 'source_auto_update', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('resources', 'source_interval', 'INTEGER NOT NULL DEFAULT 21600');
ensureColumn('resources', 'source_synced_at', 'TEXT');
ensureColumn('resources', 'source_checked_at', 'TEXT');
ensureColumn('resources', 'source_error', "TEXT NOT NULL DEFAULT ''");
/* 规则子类型（1.19.0）：proxy 代理规则 / replace 书源净化 / toc 书源目录。 */
ensureColumn('resources', 'rule_type', "TEXT NOT NULL DEFAULT 'proxy'");
/* 旧版单独的「代理规则」资源统一并入「规则」+ proxy。 */
db.exec("UPDATE resources SET kind = 'rules', rule_type = 'proxy' WHERE kind = 'mihomo_rules'");
/* AI 模型资源：单模型上游配置，密钥单独使用 AES-256-GCM 加密存储。 */
ensureColumn('resources', 'ai_protocol', "TEXT NOT NULL DEFAULT ''");
ensureColumn('resources', 'ai_base_url', "TEXT NOT NULL DEFAULT ''");
ensureColumn('resources', 'ai_model', "TEXT NOT NULL DEFAULT ''");
ensureColumn('resources', 'ai_auth', "TEXT NOT NULL DEFAULT ''");
ensureColumn('resources', 'ai_key', "TEXT NOT NULL DEFAULT ''");
ensureColumn('resources', 'ai_allow_private', 'INTEGER NOT NULL DEFAULT 0');
/* 每个 AI 模型资源的 thinking 注入策略：auto / always / never（1.12.0）。 */
ensureColumn('resources', 'ai_thinking_policy', "TEXT NOT NULL DEFAULT 'auto'");
/* 多端点配置（1.14.0）：JSON 数组 [{type,path,method}]；空数组按 ai_protocol 派生。 */
ensureColumn('resources', 'ai_endpoints', "TEXT NOT NULL DEFAULT '[]'");
/*
 * AI 模型计费（1.26.0）：单价单位「元 / 百万 tokens」，multiplier 为倍率。
 * 旧资源默认全 0 且 configured=0（未配置），不影响请求与统计；
 * 关闭计费时保留已填数字，但统计按未配置处理。
 */
ensureColumn('resources', 'ai_price_input', 'REAL NOT NULL DEFAULT 0');
ensureColumn('resources', 'ai_price_output', 'REAL NOT NULL DEFAULT 0');
ensureColumn('resources', 'ai_price_cache_write', 'REAL NOT NULL DEFAULT 0');
ensureColumn('resources', 'ai_price_cache_read', 'REAL NOT NULL DEFAULT 0');
/* 按请求计费（1.27.0）：单价单位「元 / 次」，与四项 token 单价并存。 */
ensureColumn('resources', 'ai_price_request', 'REAL NOT NULL DEFAULT 0');
ensureColumn('resources', 'ai_multiplier', 'REAL NOT NULL DEFAULT 1');
ensureColumn('resources', 'ai_pricing_configured', 'INTEGER NOT NULL DEFAULT 0');
/*
 * 三种计费方式（1.28.0）：usage / per_request / expression 互斥。
 * 旧行由 SQLite 默认值补成按量 + 空表达式，行为与 1.27 一致；只加列不重写。
 */
ensureColumn('resources', 'ai_billing_mode', "TEXT NOT NULL DEFAULT 'usage'");
ensureColumn('resources', 'ai_billing_expression', "TEXT NOT NULL DEFAULT ''");
/*
 * 按单位计费（1.33.0 P2）：unit 为空时按模型类型默认单位读取；
 * unit_size=0 表示未设置，读取时回落到该类型的推荐单位数量。
 */
ensureColumn('resources', 'ai_billing_unit', "TEXT NOT NULL DEFAULT ''");
ensureColumn('resources', 'ai_billing_unit_size', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('resources', 'ai_billing_unit_price', 'REAL NOT NULL DEFAULT 0');
/*
 * D8 预算与上游 key 策略（1.30.0）：ai_budget 存规范化 JSON，空串=未配置；
 * ai_key_strategy 只允许 rotate / first，旧行默认 rotate，行为与 1.29.1 一致。
 * 聚合预算存在 aggregates.config.budget，不新增列。
 */
ensureColumn('resources', 'ai_budget', "TEXT NOT NULL DEFAULT ''");
ensureColumn('resources', 'ai_key_strategy', "TEXT NOT NULL DEFAULT 'rotate'");
/*
 * 模型类型与能力（1.33.0）：四个增量列，全部带默认值，旧版本代码不读新列。
 * - ai_model_type：8 类任务类型，空串表示尚未回填，启动时按端点语义/模型名推断；
 * - ai_capabilities：JSON 数组，旧行默认 []，非法/未知值保留供管理端提示；
 * - ai_type_config：JSON 对象，只保存当前类型已定义的字段；
 * - ai_limits：JSON 对象，仅保存/回显/审计，不参与路由与限流。
 */
ensureColumn('resources', 'ai_model_type', "TEXT NOT NULL DEFAULT ''");
ensureColumn('resources', 'ai_capabilities', "TEXT NOT NULL DEFAULT '[]'");
ensureColumn('resources', 'ai_type_config', "TEXT NOT NULL DEFAULT '{}'");
ensureColumn('resources', 'ai_limits', "TEXT NOT NULL DEFAULT '{}'");

/*
 * 非对话计量（1.33.0 P2）：五个纯增量计数列，旧库补 0，旧汇总不变。
 * audio_seconds / video_seconds 允许小数（WAV/MP3 时长估算），其余为整数。
 */
ensureColumn('ai_usage_counters', 'characters', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('ai_usage_counters', 'audio_seconds', 'REAL NOT NULL DEFAULT 0');
ensureColumn('ai_usage_counters', 'images', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('ai_usage_counters', 'video_seconds', 'REAL NOT NULL DEFAULT 0');
ensureColumn('ai_usage_counters', 'estimated_requests', 'INTEGER NOT NULL DEFAULT 0');

/*
 * W2-D4 TVBox EPG / 台标模板（1.30.0）。只对 kind=tvbox_json 生效；
 * 空串表示未配置，公开输出保持 1.29.1 原样（逐字节一致）。
 */
ensureColumn('resources', 'tvbox_epg_template', "TEXT NOT NULL DEFAULT ''");
ensureColumn('resources', 'tvbox_logo_template', "TEXT NOT NULL DEFAULT ''");

/*
 * 访问日志的 AI 消耗指标列（1.13.0，参考 new-api 消费日志设计）。
 * 全部带默认值，老数据不动：历史行 model=''、tokens=0，展示层按空值渲染。
 * - model：映射后的生效模型（聚合下资源配置的 ai.model）；客户端原始请求的
 *   模型名不落列，见 detail.client_model（1.13.0 协议审查更正）；
 * - upstream_model：上游响应体里实际返回的模型名（与 model 不同时展示层追加显示）；
 * - input_tokens / output_tokens：上游 usage 报告的 token 数（流式 message_delta last-wins）；
 * - is_stream：本次请求是否流式（0/1）；
 * - first_byte_ms：首个上游数据帧到请求开始的毫秒数；非流式 = 收到完整响应体的时点。
 */
ensureColumn('access_logs', 'model', "TEXT NOT NULL DEFAULT ''");
ensureColumn('access_logs', 'upstream_model', "TEXT NOT NULL DEFAULT ''");
ensureColumn('access_logs', 'input_tokens', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('access_logs', 'output_tokens', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('access_logs', 'is_stream', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('access_logs', 'first_byte_ms', 'INTEGER NOT NULL DEFAULT 0');
db.exec(
  'CREATE INDEX IF NOT EXISTS idx_access_logs_kind_model ON access_logs(kind, model);'
);

/*
 * 1.14 之前的 AI 资源用 ai_protocol + 带路径的 base URL 表示上游，
 * ai_endpoints 为空数组。新的 new-api 风格把接口地址收敛为 origin，
 * 完整路径放进每条端点（例如 https://api.deepseek.com +
 * anthropic/v1/messages）。迁移只处理端点为空或损坏的旧资源，已经显式
 * 保存的端点保持原样；对旧数据是幂等的，重复执行不会再次变化。
 */
export function migrateAiEndpoints() {
  const rows = db
    .prepare(
      `SELECT id, ai_protocol, ai_endpoints, ai_base_url, ai_model_type
         FROM resources WHERE kind = 'ai_model'`
    )
    .all();
  const update = db.prepare(
    'UPDATE resources SET ai_endpoints = ?, ai_base_url = ? WHERE id = ?'
  );
  let migrated = 0;

  for (const row of rows) {
    const isTts = String(row.ai_model_type || '').trim() === 'tts';
    const rawEndpointsText = String(row.ai_endpoints || '');
    // TTS 由 migrateTtsResources 负责；未发布的单厂商 volc-tts/speaker 结构
    // 不能在这里被改写成默认对话端点，否则会丢失“需重新保存”的证据。
    if (isTts && (rawEndpointsText === '' || /volc-tts/i.test(rawEndpointsText))) {
      continue;
    }
    let endpoints = [];
    let derived = false;
    if (row.ai_endpoints) {
      try {
        const list = JSON.parse(row.ai_endpoints);
        if (Array.isArray(list)) {
          endpoints = list
            .map((item) => {
              if (!item || typeof item !== 'object') return null;
              const typeResult = normalizeAiEndpointType(item.type);
              if (typeResult.error) return null;
              const type = typeResult.value;
              const info = aiEndpointInfo(type);
              const path = String(item.path || info?.defaultPath || '').trim();
              if (!path) return null;
              const method = String(
                item.method || info?.defaultMethod || 'POST'
              ).toUpperCase();
              return {
                type,
                path,
                method: method === 'GET' ? 'GET' : 'POST',
              };
            })
            .filter(Boolean);
        }
      } catch {
        /* 损坏的端点配置按 protocol 重新派生 */
      }
    }
    if (!endpoints.length) {
      // TTS 端点缺失属于不可迁移结构，保留原值交给 migrateTtsResources 标记。
      if (isTts) continue;
      endpoints = defaultAiEndpoints(row.ai_protocol || 'anthropic');
      derived = true;
    }

    const baseUrl = String(row.ai_base_url || '').trim();
    let nextBaseUrl = baseUrl;
    // 只迁移旧资源（端点为空、按 protocol 派生）。已经显式保存的端点保持原样，
    // 这样新格式里手填的相对路径不会在每次重启时被改写。
    if (derived && baseUrl) {
      try {
        const parsed = new URL(baseUrl);
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
          endpoints = endpoints.map((endpoint) => ({
            ...endpoint,
            path:
              new URL(buildAiEndpointUrl(baseUrl, endpoint.path)).pathname || '/',
          }));
          nextBaseUrl = `${parsed.origin}${parsed.search || ''}`;
        }
      } catch {
        /* 地址无效时保留原值，保存时由接口校验提示 */
      }
    }

    const serialized = JSON.stringify(endpoints);
    if (serialized !== row.ai_endpoints || nextBaseUrl !== baseUrl) {
      update.run(serialized, nextBaseUrl, row.id);
      migrated += 1;
    }
  }

  if (migrated) {
    console.info(`[db] 已把 ${migrated} 个 AI 模型的端点配置迁移为显式路径`);
  }
}

migrateAiEndpoints();

/*
 * 1.33.0：旧 AI 资源没有模型类型。启动时对 kind=ai_model 且类型为空的行
 * 执行一次回填，顺序为端点语义 → 模型名关键词 → chat；重复启动幂等，
 * 不触碰 id / 名称 / 端点 / baseUrl / Key / 计费 / 预算 / 密钥策略。
 * JSON 损坏按 chat 处理，迁移失败不阻塞启动。
 */
export function migrateAiModelTypes() {
  let rows;
  try {
    rows = db
      .prepare(
        `SELECT id, ai_model_type, ai_endpoints, ai_model
           FROM resources WHERE kind = 'ai_model'`
      )
      .all();
  } catch (error) {
    console.warn('[db] AI 模型类型回填跳过：', error?.message || error);
    return;
  }
  const update = db.prepare('UPDATE resources SET ai_model_type = ? WHERE id = ?');
  let migrated = 0;
  for (const row of rows) {
    if (String(row.ai_model_type || '').trim()) continue;
    const modelType = inferAiModelType({
      endpoints: parseAiEndpointList(row.ai_endpoints),
      model: row.ai_model || '',
    });
    update.run(modelType, row.id);
    migrated += 1;
  }
  if (migrated) {
    console.info(`[db] 已为 ${migrated} 个 AI 模型回填默认类型`);
  }
}

migrateAiModelTypes();

/* ------------------------------------------------------------------ */
/* 1.34.0 TTS 资源一次性迁移（01-requirements §4）                     */
/* ------------------------------------------------------------------ */

const TTS_MIGRATION_PROVIDERS = new Set(AI_TTS_PROVIDERS);
const TTS_MIGRATION_LEGACY_KEYS = [
  'voices',
  'formats',
  'sampleRates',
  'strictVoices',
  'speaker',
];

/** 解析 TTS typeConfig 原文；返回是否可迁移的 JSON 对象。 */
function parseTtsTypeConfigRaw(value) {
  if (value === undefined || value === null || String(value).trim() === '') {
    return { ok: true, value: {} };
  }
  try {
    const parsed = JSON.parse(value);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, value: {} };
    }
    return { ok: true, value: parsed };
  } catch {
    return { ok: false, value: {} };
  }
}

/** 原始 ai_endpoints：判断 audio-speech 端点与未发布的 volc-tts 结构。 */
function ttsRawEndpointState(value) {
  if (!value) return { hasAudioSpeech: false, legacy: false };
  const text = String(value);
  const legacyByText = /volc-tts/i.test(text);
  let list;
  try {
    list = JSON.parse(text);
  } catch {
    return { hasAudioSpeech: false, legacy: legacyByText };
  }
  if (!Array.isArray(list)) return { hasAudioSpeech: false, legacy: legacyByText };
  let hasAudioSpeech = false;
  let legacy = false;
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const type = String(item.type || '').trim();
    const endpointPath = String(item.path || '').trim();
    if (!type || !endpointPath) continue;
    // 未发布的单厂商结构只认 volc-tts 端点类型；audio-speech +
    // /api/v3/tts/unidirectional 是 1.34.0 的正式 v3 端点。
    if (type.toLowerCase() === 'volc-tts') {
      legacy = true;
      continue;
    }
    const normalized = normalizeAiEndpointType(type);
    if (normalized.error) continue;
    if (
      aiEndpointSemantic({ type: normalized.value, path: endpointPath }) ===
      'audio-speech'
    ) {
      hasAudioSpeech = true;
    }
  }
  return { hasAudioSpeech, legacy };
}

/**
 * 迁移前备份 subdeck.db（VACUUM INTO 生成一致快照）与 secret.key。
 * 备份失败返回 null，调用方必须零写入中止迁移。
 */
function backupBeforeTtsMigration() {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = path.join(DATA_DIR, `subdeck.db.bak-tts-${stamp}`);
  let secretBackup = '';
  try {
    db.exec('PRAGMA wal_checkpoint(FULL)');
    db.prepare('VACUUM INTO ?').run(backupPath);
    const copy = new DatabaseSync(backupPath);
    let integrity = '';
    try {
      const row = copy.prepare('PRAGMA integrity_check').get();
      integrity = String(row?.integrity_check ?? Object.values(row || {})[0] ?? '');
    } finally {
      copy.close();
    }
    if (integrity.toLowerCase() !== 'ok') {
      throw new Error('备份完整性校验未通过');
    }
    fs.chmodSync(backupPath, 0o600);
    const secretPath = path.join(DATA_DIR, 'secret.key');
    if (fs.existsSync(secretPath)) {
      secretBackup = `${backupPath}.secret.key`;
      fs.copyFileSync(secretPath, secretBackup);
      fs.chmodSync(secretBackup, 0o600);
    }
    return { backupPath, secretBackup };
  } catch (error) {
    try {
      fs.rmSync(backupPath, { force: true });
      if (secretBackup) fs.rmSync(secretBackup, { force: true });
    } catch {
      /* 清理失败不影响中止结论 */
    }
    console.error(
      '[db] TTS 迁移前备份失败，已中止迁移（未写入任何数据）：',
      error?.message || error
    );
    return null;
  }
}

/**
 * 旧 TTS 资源一次性迁移：provider 回填 openai、voices[0]→defaultVoice、
 * 删除 voices/formats/sampleRates/strictVoices/speaker。幂等、非破坏性，
 * 只改 ai_type_config；不可迁移资源保留原值并计入 failed（请求时 502）。
 */
export function migrateTtsResources() {
  const counts = { total: 0, migrated: 0, skipped: 0, failed: 0 };
  let rows;
  try {
    rows = db
      .prepare(
        `SELECT id, ai_model_type, ai_endpoints, ai_type_config, ai_base_url, ai_key, ai_auth
           FROM resources WHERE kind = 'ai_model' AND ai_model_type = 'tts'`
      )
      .all();
  } catch (error) {
    console.warn('[db] TTS 资源迁移跳过：', error?.message || error);
    return counts;
  }
  counts.total = rows.length;
  const updates = [];

  for (const row of rows) {
    const parsed = parseTtsTypeConfigRaw(row.ai_type_config);
    if (!parsed.ok) {
      counts.failed += 1;
      continue;
    }
    const config = parsed.value;
    const rawProvider = config.provider;
    // C-3：只有缺失/null/空字符串才回填 openai；数字、对象、数组等非字符串
    // 和未知字符串保留原值并标记失败，等待用户在编辑器里重新选择。
    if (
      rawProvider !== undefined &&
      rawProvider !== null &&
      typeof rawProvider !== 'string'
    ) {
      counts.failed += 1;
      continue;
    }
    const provider = typeof rawProvider === 'string' ? rawProvider.trim().toLowerCase() : '';
    if (provider && !TTS_MIGRATION_PROVIDERS.has(provider)) {
      counts.failed += 1;
      continue;
    }
    if (!String(row.ai_base_url || '').trim()) {
      counts.failed += 1;
      continue;
    }
    if (normalizeAiAuthMode(row.ai_auth) !== 'none' && !row.ai_key) {
      counts.failed += 1;
      continue;
    }
    const endpoints = ttsRawEndpointState(row.ai_endpoints);
    if (!endpoints.hasAudioSpeech || endpoints.legacy) {
      counts.failed += 1;
      continue;
    }
    const legacySpeaker = typeof config.speaker === 'string'
      ? config.speaker.trim()
      : '';
    if (legacySpeaker) {
      counts.failed += 1;
      continue;
    }

    const next = { ...config };
    if (!provider) next.provider = 'openai';
    if (
      !String(next.defaultVoice ?? '').trim() &&
      Array.isArray(config.voices)
    ) {
      const first = config.voices.find(
        (item) => typeof item === 'string' && item.trim()
      );
      if (first) next.defaultVoice = first.trim();
    }
    for (const key of TTS_MIGRATION_LEGACY_KEYS) delete next[key];

    // 幂等：结构未变化时计入 skipped，不产生任何写入/备份。
    if (JSON.stringify(config) === JSON.stringify(next)) {
      counts.skipped += 1;
      continue;
    }
    updates.push({ id: row.id, raw: row.ai_type_config, value: next });
  }

  if (!updates.length) {
    if (counts.failed) {
      console.warn(
        `[db] TTS 资源迁移：migrated 0，skipped ${counts.skipped}，failed ${counts.failed}`
      );
    }
    return counts;
  }

  const backup = backupBeforeTtsMigration();
  if (!backup) {
    counts.failed += updates.length;
    counts.aborted = true;
    return counts;
  }

  /*
   * C-2：SELECT 与 UPDATE 之间可能被其他连接并发修改，用 CAS（比对读取时的
   * ai_type_config 原文）保证不覆盖他人写入；CAS 失配按 skipped 处理，下次
   * 启动会基于新值重新判断。备份失败仍在写入前中止，保证零写入。
   */
  const update = db.prepare(
    'UPDATE resources SET ai_type_config = ? WHERE id = ? AND ai_type_config IS ?'
  );
  try {
    db.exec('BEGIN IMMEDIATE');
    for (const item of updates) {
      const result = update.run(JSON.stringify(item.value), item.id, item.raw);
      if (Number(result.changes) === 1) counts.migrated += 1;
      else counts.skipped += 1;
    }
    db.exec('COMMIT');
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 事务已回滚 */
    }
    console.error('[db] TTS 资源迁移写入失败，已回滚：', error?.message || error);
    counts.migrated = 0;
    counts.failed += updates.length;
    counts.aborted = true;
    return counts;
  }
  console.info(
    `[db] TTS 资源迁移：migrated ${counts.migrated}，skipped ${counts.skipped}，failed ${counts.failed}`
  );
  return counts;
}

migrateTtsResources();

/*
 * 1.7.x 把影视仓聚合保存成 resources.kind='tvbox_aggregate'。
 * 1.8 起统一放进 aggregates（kind='tvbox'）。迁移时保留名称、访问密钥、
 * 发布状态与公开 slug，并把旧缓存复制到新表后再删除旧资源。
 */
function migrateLegacyTvboxAggregates() {
  const rows = db
    .prepare("SELECT * FROM resources WHERE kind = 'tvbox_aggregate' ORDER BY id")
    .all();
  if (!rows.length) return;

  const slugTaken = db.prepare('SELECT id FROM aggregates WHERE slug = ?');
  const insert = db.prepare(
    `INSERT INTO aggregates
      (slug, name, collection, rule_ids, rule_policies, options, access_token,
       enabled, revision, created_at, updated_at, kind, config)
     VALUES (?, ?, '', '[]', '{}', '{}', ?, ?, ?, ?, ?, 'tvbox', ?)`
  );
  const readCache = db.prepare('SELECT * FROM tvbox_cache WHERE resource_id = ?');
  const writeCache = db.prepare(
    `INSERT INTO aggregate_tvbox_cache
      (aggregate_id, content, cached_at, signature, last_error)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(aggregate_id) DO UPDATE SET
       content = excluded.content,
       cached_at = excluded.cached_at,
       signature = excluded.signature,
       last_error = excluded.last_error`
  );
  const removeResource = db.prepare('DELETE FROM resources WHERE id = ?');

  let migrated = 0;
  for (const row of rows) {
    let slug = String(row.slug || 'tvbox').trim() || 'tvbox';
    let candidate = slug;
    let index = 2;
    while (slugTaken.get(candidate)) {
      candidate = `${slug}-tvbox${index > 2 ? `-${index}` : ''}`;
      index += 1;
    }
    slug = candidate;

    const result = insert.run(
      slug,
      row.name,
      row.access_token || null,
      row.enabled ? 1 : 0,
      Number(row.revision) || 1,
      row.created_at,
      row.updated_at,
      row.content || '{}'
    );
    const cache = readCache.get(row.id);
    if (cache) {
      writeCache.run(
        result.lastInsertRowid,
        cache.content,
        cache.cached_at,
        cache.signature,
        cache.last_error || null
      );
    }
    removeResource.run(row.id);
    migrated += 1;
  }
  console.info(`[db] 已把 ${migrated} 个影视仓聚合资源迁移为聚合配置`);
}

migrateLegacyTvboxAggregates();

/*
 * 1.9.10/1.9.11 的订阅卡片链接按钮会自动创建「订阅名 · 订阅链接」聚合。
 * 这些记录现在改为隐藏的单订阅链接，不再出现在聚合配置列表里；保留原
 * slug 以确保已经分发出去的公开链接继续可用。
 */
function migrateAutoSubscriptionLinks() {
  const rows = db
    .prepare(
      `SELECT id, config FROM aggregates
        WHERE kind = 'substore' AND hidden = 0 AND name LIKE '% · 订阅链接'`
    )
    .all();
  const hide = db.prepare('UPDATE aggregates SET hidden = 1 WHERE id = ?');
  let migrated = 0;
  for (const row of rows) {
    let config;
    try {
      config = JSON.parse(row.config || '{}');
    } catch {
      continue;
    }
    const subscriptions = Array.isArray(config?.subscriptions) ? config.subscriptions : [];
    if (subscriptions.length !== 1) continue;
    hide.run(row.id);
    migrated += 1;
  }
  if (migrated) {
    console.info(`[db] 已将 ${migrated} 个自动订阅链接标记为隐藏聚合`);
  }
}

migrateAutoSubscriptionLinks();

export function getSetting(key, fallback = null) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

/* ------------------------------------------------------------------ */
/* 订阅启停状态                                                        */
/* ------------------------------------------------------------------ */

/** 返回 name -> enabled 映射；没有记录的订阅默认启用。 */
export function listSubscriptionStates() {
  const rows = db.prepare('SELECT name, enabled FROM subscription_states').all();
  return new Map(rows.map((row) => [row.name, Boolean(row.enabled)]));
}

export function isSubscriptionEnabled(name) {
  const row = db
    .prepare('SELECT enabled FROM subscription_states WHERE name = ?')
    .get(String(name));
  return row ? Boolean(row.enabled) : true;
}

export function setSubscriptionEnabled(name, enabled) {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO subscription_states (name, enabled, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(name) DO UPDATE SET
       enabled = excluded.enabled,
       updated_at = excluded.updated_at`
  ).run(String(name), enabled ? 1 : 0, now);
}

export function deleteSubscriptionState(name) {
  db.prepare('DELETE FROM subscription_states WHERE name = ?').run(String(name));
}

export function renameSubscriptionState(oldName, newName) {
  const from = String(oldName);
  const to = String(newName);
  if (!from || !to || from === to) return;
  const row = db
    .prepare('SELECT enabled FROM subscription_states WHERE name = ?')
    .get(from);
  if (!row) return;
  deleteSubscriptionState(to);
  db.prepare(
    'UPDATE subscription_states SET name = ?, updated_at = ? WHERE name = ?'
  ).run(to, new Date().toISOString(), from);
}

/* ------------------------------------------------------------------ */
/* 订阅独立链接访问密钥                                                */
/* ------------------------------------------------------------------ */

/** 返回解密后的访问密钥；未设置或无法解密时返回空串。 */
export function getSubscriptionAccessToken(name) {
  const row = db
    .prepare('SELECT secret_encrypted FROM subscription_access_tokens WHERE name = ?')
    .get(String(name));
  if (!row) return '';
  return decryptSecret(row.secret_encrypted) || '';
}

export function hasSubscriptionAccessToken(name) {
  return Boolean(
    db
      .prepare('SELECT 1 AS found FROM subscription_access_tokens WHERE name = ?')
      .get(String(name))
  );
}

export function setSubscriptionAccessToken(name, token) {
  const key = String(name);
  if (!token) {
    deleteSubscriptionAccessToken(key);
    return;
  }
  db.prepare(
    `INSERT INTO subscription_access_tokens (name, secret_encrypted, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(name) DO UPDATE SET
       secret_encrypted = excluded.secret_encrypted,
       updated_at = excluded.updated_at`
  ).run(key, encryptSecret(String(token)), new Date().toISOString());
}

export function deleteSubscriptionAccessToken(name) {
  db.prepare('DELETE FROM subscription_access_tokens WHERE name = ?').run(String(name));
}

export function renameSubscriptionAccessToken(oldName, newName) {
  const from = String(oldName);
  const to = String(newName);
  if (!from || !to || from === to) return;
  const row = db
    .prepare('SELECT secret_encrypted FROM subscription_access_tokens WHERE name = ?')
    .get(from);
  if (!row) return;
  deleteSubscriptionAccessToken(to);
  db.prepare(
    'UPDATE subscription_access_tokens SET name = ?, updated_at = ? WHERE name = ?'
  ).run(to, new Date().toISOString(), from);
}

export function setSetting(key, value) {
  db.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).run(key, String(value));
}

export function deleteSetting(key) {
  db.prepare('DELETE FROM settings WHERE key = ?').run(String(key));
}

/**
 * 解析 ai_endpoints 列。老数据或损坏的 JSON 都按旧 protocol 派生默认端点，
 * 保证升级后现有模型继续可用；写回时由 normalizeAiModelConfig 重新校验。
 */
function parseAiEndpointList(value) {
  if (!value) return [];
  try {
    const list = JSON.parse(value);
    if (!Array.isArray(list) || !list.length) return [];
    return list
      .map((item) => {
        if (!item || typeof item !== 'object') return null;
        const typeResult = normalizeAiEndpointType(item.type);
        if (typeResult.error) return null;
        const path = String(item.path ?? '').trim();
        if (!path) return null;
        return {
          type: typeResult.value,
          path,
          method: String(item.method || 'POST').toUpperCase(),
        };
      })
      .filter(Boolean);
  } catch {
    /* 损坏的端点配置回落到 protocol 派生 */
    return [];
  }
}

function parseAiEndpoints(value, protocol) {
  const endpoints = parseAiEndpointList(value);
  return endpoints.length ? endpoints : defaultAiEndpoints(protocol);
}

/** 读取 ai_capabilities：保留非法/未知字符串，供管理端提示与阻止保存。 */
function parseAiCapabilities(value) {
  if (!value) return [];
  try {
    const list = JSON.parse(value);
    if (!Array.isArray(list)) return [];
    const out = [];
    const seen = new Set();
    for (const item of list) {
      if (typeof item !== 'string') continue;
      const text = item.trim();
      if (!text || seen.has(text)) continue;
      seen.add(text);
      out.push(text);
    }
    return out;
  } catch {
    return [];
  }
}

function parseAiJsonObject(value) {
  if (!value) return {};
  try {
    const data = JSON.parse(value);
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  } catch {
    return {};
  }
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** 写入前归一模型类型；缺失时按 chat，保证旧调用不清空类型语义。 */
function serializeAiModelType(value) {
  return value ? normalizeAiModelType(value) : 'chat';
}

/*
 * 计费方式读取归一：非法/缺失一律按 usage（1.27 行为），
 * modeUnknown 只用于管理端提示，不参与计费。
 */
function normalizeBillingMode(value) {
  return value === 'per_request' || value === 'per_unit' || value === 'expression'
    ? value
    : 'usage';
}

/** 持久化计费单位：不兼容/缺失时回落到模型类型的默认单位。 */
function serializeAiBillingUnit(pricing, modelType) {
  const fallback = aiDefaultBillingUnit(modelType);
  const unit = normalizeAiBillingUnit(pricing?.unit, fallback);
  return aiBillingUnitCompatible(modelType, unit) ? unit : fallback;
}

/** 持久化单位数量：只接受正整数；0/缺失按该单位的推荐值保存。 */
function serializeAiBillingUnitSize(pricing, modelType, unit) {
  const size = Number(pricing?.unitSize);
  return Number.isSafeInteger(size) && size > 0
    ? size
    : aiDefaultBillingUnitSize(modelType, unit);
}

export function rowToResource(row) {
  if (!row) return null;
  // 未执行迁移的旧测试库/旧行也按新类型读取。
  const kind = row.kind === 'mihomo_rules' ? 'rules' : row.kind;
  const aiProtocol = row.ai_protocol || 'anthropic';
  const ai = row.kind === 'ai_model'
    ? (() => {
        const endpoints = parseAiEndpoints(row.ai_endpoints, aiProtocol);
        const storedType = String(row.ai_model_type || '').trim();
        // 类型为空时按端点语义 / 模型名兜底推断，不写库；迁移会在启动时回填。
        const modelType = storedType
          ? normalizeAiModelType(storedType)
          : inferAiModelType({ endpoints, model: row.ai_model || '' });
        const storedUnit = String(row.ai_billing_unit || '').trim();
        const defaultUnit = aiDefaultBillingUnit(modelType);
        const unit =
          aiBillingUnitCompatible(modelType, storedUnit) ? storedUnit : defaultUnit;
        const storedUnitSize = Number(row.ai_billing_unit_size);
        const unitSize =
          Number.isSafeInteger(storedUnitSize) && storedUnitSize > 0
            ? storedUnitSize
            : aiDefaultBillingUnitSize(modelType, unit);
        return {
          protocol: aiProtocol,
          endpoints,
          baseUrl: row.ai_base_url || '',
          model: row.ai_model || '',
          modelType,
          capabilities: parseAiCapabilities(row.ai_capabilities),
          typeConfig: parseAiJsonObject(row.ai_type_config),
          limits: parseAiJsonObject(row.ai_limits),
          // 旧库可能残留 x-api-key / bearer / 空值；读取视图统一归一为 auto，
          // 不要求回写数据库，none 保持不变。
          auth: normalizeAiAuthMode(row.ai_auth),
          allowPrivate: Boolean(row.ai_allow_private),
          thinkingPolicy: row.ai_thinking_policy || 'auto',
          hasKey: Boolean(row.ai_key),
          /* D8：预算配置与上游 key 策略只返回管理端；公开网关响应不包含。 */
          budget: parseAiBudget(row.ai_budget || ''),
          keyStrategy: row.ai_key_strategy === 'first' ? 'first' : 'rotate',
          /* 旧行没有列时按未配置读取；这里是唯一返回计费字段的位置，仅管理端使用。 */
          pricing: {
            mode: normalizeBillingMode(row.ai_billing_mode),
            expression: typeof row.ai_billing_expression === 'string'
              ? row.ai_billing_expression
              : '',
            ...(row.ai_billing_mode !== undefined &&
            row.ai_billing_mode !== null &&
            !['usage', 'per_request', 'per_unit', 'expression'].includes(row.ai_billing_mode)
              ? { modeUnknown: true }
              : {}),
            input: Number(row.ai_price_input) || 0,
            output: Number(row.ai_price_output) || 0,
            cacheWrite: Number(row.ai_price_cache_write) || 0,
            cacheRead: Number(row.ai_price_cache_read) || 0,
            request: Number(row.ai_price_request) || 0,
            multiplier: row.ai_multiplier === undefined || row.ai_multiplier === null
              ? 1
              : Number(row.ai_multiplier) || 0,
            /*
             * 旧 chat 资源的计费返回形状必须与 1.32.2 完全一致（9 键），
             * 避免旧客户端/测试对 deepEqual 敏感；非对话类型与按单位模式
             * 才带上单位字段。
             */
            ...(modelType !== 'chat' || normalizeBillingMode(row.ai_billing_mode) === 'per_unit'
              ? {
                  unit,
                  unitSize,
                  unitPrice: Number(row.ai_billing_unit_price) || 0,
                }
              : {}),
            configured: Boolean(row.ai_pricing_configured),
          },
        };
      })()
    : null;
  /*
   * 1.34.0：TTS 资源迁移状态只读计算——不可迁移（缺 provider/地址/Key、
   * 结构非法、未发布的 volc-tts/speaker、无 audio-speech 端点）时前端据此
   * 显示“需要重新保存”，公开请求返回 502 tts_resource_needs_resave。
   */
  if (ai && ai.modelType === 'tts') {
    const reasons = ttsResaveReasons(ai, {
      rawTypeConfig: row.ai_type_config,
      rawEndpoints: row.ai_endpoints,
    });
    ai.ttsResave = reasons.length
      ? { needed: true, reasons, message: AI_TTS_RESAVE_MESSAGE }
      : { needed: false, reasons: [], message: '' };
  }
  /* W2-D4：TVBox 资源的 EPG / 台标模板；其他类型不返回该字段。 */
  const tvbox = row.kind === 'tvbox_json'
    ? {
        epgTemplate: row.tvbox_epg_template || '',
        logoTemplate: row.tvbox_logo_template || '',
      }
    : null;
  return {
    id: Number(row.id),
    slug: row.slug,
    name: row.name,
    kind,
    ruleType: kind === 'rules' ? row.rule_type || 'proxy' : '',
    behavior: row.behavior,
    format: row.format,
    interval: Number(row.interval),
    description: row.description,
    content: row.content,
    sourceUrl: row.source_url || '',
    sourceAutoUpdate: row.source_auto_update === undefined ? true : Boolean(row.source_auto_update),
    sourceInterval: Number(row.source_interval) || 21600,
    sourceSyncedAt: row.source_synced_at || '',
    sourceCheckedAt: row.source_checked_at || '',
    sourceError: row.source_error || '',
    ai,
    tvbox,
    accessToken: row.access_token || '',
    enabled: Boolean(row.enabled),
    revision: Number(row.revision),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listResourceRows({ withContent = true } = {}) {
  const cols = withContent
    ? '*'
    : 'id, slug, name, kind, rule_type, behavior, format, interval, description, access_token, enabled, revision, source_url, source_auto_update, source_interval, source_synced_at, source_checked_at, source_error, ai_protocol, ai_endpoints, ai_base_url, ai_model, ai_model_type, ai_capabilities, ai_type_config, ai_limits, ai_auth, ai_key, ai_allow_private, ai_thinking_policy, ai_price_input, ai_price_output, ai_price_cache_write, ai_price_cache_read, ai_price_request, ai_multiplier, ai_pricing_configured, ai_billing_mode, ai_billing_expression, ai_billing_unit, ai_billing_unit_size, ai_billing_unit_price, ai_budget, ai_key_strategy, tvbox_epg_template, tvbox_logo_template, created_at, updated_at, length(content) AS content_length';
  return db.prepare(`SELECT ${cols} FROM resources ORDER BY updated_at DESC, id DESC`).all();
}

export function listResourcesByKind(kind) {
  return db
    .prepare('SELECT * FROM resources WHERE kind = ? ORDER BY id ASC')
    .all(String(kind))
    .map(rowToResource);
}

export function findResourceById(id) {
  return rowToResource(db.prepare('SELECT * FROM resources WHERE id = ?').get(Number(id)));
}

export function findResourceRowById(id) {
  return db.prepare('SELECT * FROM resources WHERE id = ?').get(Number(id));
}

export function findResourceBySlug(slug) {
  return rowToResource(db.prepare('SELECT * FROM resources WHERE slug = ?').get(String(slug)));
}

export function insertResource(resource) {
  const now = new Date().toISOString();
  const sourceUrl = resource.sourceUrl || '';
  const ai = resource.ai || {};
  const pricing = ai.pricing || {};
  const aiModelType = resource.kind === 'ai_model' ? serializeAiModelType(ai.modelType) : '';
  const billingUnit = serializeAiBillingUnit(pricing, aiModelType || 'chat');
  const billingUnitSize = serializeAiBillingUnitSize(pricing, aiModelType || 'chat', billingUnit);
  const result = db
    .prepare(
      `INSERT INTO resources
        (slug, name, kind, rule_type, behavior, format, interval, description, content, source_url,
         source_auto_update, source_interval, source_synced_at, source_checked_at, source_error,
         ai_protocol, ai_endpoints, ai_base_url, ai_model,
         ai_model_type, ai_capabilities, ai_type_config, ai_limits,
         ai_auth, ai_key, ai_allow_private,
         ai_thinking_policy, ai_price_input, ai_price_output, ai_price_cache_write,
         ai_price_cache_read, ai_price_request, ai_multiplier, ai_pricing_configured,
         ai_billing_mode, ai_billing_expression, ai_billing_unit, ai_billing_unit_size,
         ai_billing_unit_price, ai_budget, ai_key_strategy,
         access_token, enabled, revision, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
               ?, ?, ?, ?, '',
               ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
               ?, ?, ?, ?,
               ?, ?, ?, ?,
               ?, ?, ?, ?, ?, ?, ?,
               ?, ?, 1, ?, ?)`
    )
    .run(
      resource.slug,
      resource.name,
      resource.kind,
      resource.ruleType || '',
      resource.behavior,
      resource.format,
      resource.interval,
      resource.description,
      resource.content,
      sourceUrl,
      resource.sourceAutoUpdate === false ? 0 : 1,
      Number(resource.sourceInterval) || 21600,
      sourceUrl ? now : null,
      sourceUrl ? now : null,
      ai.protocol || '',
      JSON.stringify(Array.isArray(ai.endpoints) && ai.endpoints.length ? ai.endpoints : []),
      ai.baseUrl || '',
      ai.model || '',
      aiModelType,
      resource.kind === 'ai_model'
        ? JSON.stringify(Array.isArray(ai.capabilities) ? ai.capabilities : [])
        : '[]',
      resource.kind === 'ai_model'
        ? JSON.stringify(isPlainObject(ai.typeConfig) ? ai.typeConfig : {})
        : '{}',
      resource.kind === 'ai_model'
        ? JSON.stringify(isPlainObject(ai.limits) ? ai.limits : {})
        : '{}',
      resource.kind === 'ai_model' ? normalizeAiAuthMode(ai.auth) : ai.auth || '',
      resource.aiKeyCipher || '',
      ai.allowPrivate ? 1 : 0,
      ai.thinkingPolicy || 'auto',
      Number(pricing.input) || 0,
      Number(pricing.output) || 0,
      Number(pricing.cacheWrite) || 0,
      Number(pricing.cacheRead) || 0,
      Number(pricing.request) || 0,
      pricing.multiplier === undefined ? 1 : Number(pricing.multiplier) || 0,
      pricing.configured ? 1 : 0,
      normalizeBillingMode(pricing.mode),
      typeof pricing.expression === 'string' ? pricing.expression : '',
      billingUnit,
      billingUnitSize,
      Number(pricing.unitPrice) || 0,
      resource.kind === 'ai_model' ? serializeAiBudget(ai.budget) : '',
      ai.keyStrategy === 'first' ? 'first' : 'rotate',
      resource.accessToken || null,
      resource.enabled ? 1 : 0,
      now,
      now
    );
  return findResourceById(result.lastInsertRowid);
}

export function updateResource(id, resource, { resetSourceSync = false } = {}) {
  const now = new Date().toISOString();
  if (resetSourceSync) {
    db.prepare(
      `UPDATE resources SET source_synced_at = NULL, source_checked_at = NULL, source_error = ''
       WHERE id = ?`
    ).run(Number(id));
  }
  /*
   * AI 密钥列只在显式传入 aiKeyCipher 时改写。普通保存（例如切换启停）
   * 不会把已保存的密钥清空；需要清除时应传 null。
   */
  const ai = resource.ai || {};
  const pricing = ai.pricing || {};
  let aiKeyCipher = resource.aiKeyCipher;
  if (aiKeyCipher === undefined) {
    aiKeyCipher = db.prepare('SELECT ai_key FROM resources WHERE id = ?').get(Number(id))?.ai_key || '';
  }
  // D8 预算/策略同样只在 AI 资源提交了值或显式保留时写入；普通旧调用不丢配置。
  const existingAiBudget =
    ai.budget === undefined
      ? db.prepare('SELECT ai_budget FROM resources WHERE id = ?').get(Number(id))?.ai_budget || ''
      : serializeAiBudget(ai.budget);
  const existingKeyStrategy =
    ai.keyStrategy === undefined
      ? db.prepare('SELECT ai_key_strategy FROM resources WHERE id = ?').get(Number(id))?.ai_key_strategy || 'rotate'
      : ai.keyStrategy === 'first'
        ? 'first'
        : 'rotate';
  /*
   * 1.33.0 的四个类型字段同样只在提交了值或显式保留时写入；toggle/旧调用
   * 不携带 ai.modelType 时不能清空已有类型、能力、类型配置与通用限制。
   */
  const existingAiTypeColumns =
    ai.modelType === undefined ||
    ai.capabilities === undefined ||
    ai.typeConfig === undefined ||
    ai.limits === undefined
      ? db
          .prepare(
            'SELECT ai_model_type, ai_capabilities, ai_type_config, ai_limits FROM resources WHERE id = ?'
          )
          .get(Number(id)) || {}
      : {};
  const nextModelType =
    resource.kind === 'ai_model'
      ? ai.modelType === undefined
        ? serializeAiModelType(existingAiTypeColumns.ai_model_type)
        : serializeAiModelType(ai.modelType)
      : '';
  const nextCapabilities =
    resource.kind === 'ai_model'
      ? JSON.stringify(
          Array.isArray(ai.capabilities)
            ? ai.capabilities
            : parseAiCapabilities(existingAiTypeColumns.ai_capabilities)
        )
      : '[]';
  const nextTypeConfig =
    resource.kind === 'ai_model'
      ? JSON.stringify(
          ai.typeConfig === undefined
            ? parseAiJsonObject(existingAiTypeColumns.ai_type_config)
            : isPlainObject(ai.typeConfig)
              ? ai.typeConfig
              : {}
        )
      : '{}';
  const nextLimits =
    resource.kind === 'ai_model'
      ? JSON.stringify(
          ai.limits === undefined
            ? parseAiJsonObject(existingAiTypeColumns.ai_limits)
            : isPlainObject(ai.limits)
              ? ai.limits
              : {}
        )
      : '{}';
  const nextBillingUnit = serializeAiBillingUnit(pricing, nextModelType || 'chat');
  const nextBillingUnitSize = serializeAiBillingUnitSize(
    pricing,
    nextModelType || 'chat',
    nextBillingUnit
  );
  db.prepare(
    `UPDATE resources SET
      slug = ?, name = ?, kind = ?, rule_type = ?, behavior = ?, format = ?, interval = ?,
      description = ?, content = ?, source_url = ?, source_auto_update = ?, source_interval = ?,
      ai_protocol = ?, ai_endpoints = ?, ai_base_url = ?, ai_model = ?,
      ai_model_type = ?, ai_capabilities = ?, ai_type_config = ?, ai_limits = ?,
      ai_auth = ?, ai_key = ?,
      ai_allow_private = ?, ai_thinking_policy = ?,
      ai_price_input = ?, ai_price_output = ?, ai_price_cache_write = ?, ai_price_cache_read = ?,
      ai_price_request = ?, ai_multiplier = ?, ai_pricing_configured = ?,
      ai_billing_mode = ?, ai_billing_expression = ?, ai_billing_unit = ?,
      ai_billing_unit_size = ?, ai_billing_unit_price = ?, ai_budget = ?, ai_key_strategy = ?,
      access_token = ?, enabled = ?,
      revision = revision + 1, updated_at = ?
     WHERE id = ?`
  ).run(
    resource.slug,
    resource.name,
    resource.kind,
    resource.ruleType || '',
    resource.behavior,
    resource.format,
    resource.interval,
    resource.description,
    resource.content,
    resource.sourceUrl || '',
    resource.sourceAutoUpdate === false ? 0 : 1,
    Number(resource.sourceInterval) || 21600,
    ai.protocol || '',
    JSON.stringify(Array.isArray(ai.endpoints) && ai.endpoints.length ? ai.endpoints : []),
    ai.baseUrl || '',
    ai.model || '',
    nextModelType,
    nextCapabilities,
    nextTypeConfig,
    nextLimits,
    resource.kind === 'ai_model' ? normalizeAiAuthMode(ai.auth) : ai.auth || '',
    aiKeyCipher || '',
    ai.allowPrivate ? 1 : 0,
    ai.thinkingPolicy || 'auto',
    Number(pricing.input) || 0,
    Number(pricing.output) || 0,
    Number(pricing.cacheWrite) || 0,
    Number(pricing.cacheRead) || 0,
    Number(pricing.request) || 0,
    pricing.multiplier === undefined ? 1 : Number(pricing.multiplier) || 0,
    pricing.configured ? 1 : 0,
    normalizeBillingMode(pricing.mode),
    typeof pricing.expression === 'string' ? pricing.expression : '',
    nextBillingUnit,
    nextBillingUnitSize,
    Number(pricing.unitPrice) || 0,
    existingAiBudget,
    existingKeyStrategy,
    resource.accessToken || null,
    resource.enabled ? 1 : 0,
    now,
    Number(id)
  );
  return findResourceById(id);
}

export function deleteResource(id) {
  return db.prepare('DELETE FROM resources WHERE id = ?').run(Number(id)).changes > 0;
}

/** D8：只更新 AI 模型预算，不触碰内容、密钥或计费字段。 */
export function updateResourceAiBudget(id, budget) {
  const now = new Date().toISOString();
  const serialized = serializeAiBudget(budget);
  const result = db
    .prepare(
      `UPDATE resources SET ai_budget = ?, revision = revision + 1, updated_at = ? WHERE id = ?`
    )
    .run(serialized, now, Number(id));
  return result.changes > 0 ? findResourceById(id) : null;
}

/** D8：只更新上游 key 策略（rotate / first）。 */
export function updateResourceAiKeyStrategy(id, strategy) {
  const value = strategy === 'first' ? 'first' : 'rotate';
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE resources SET ai_key_strategy = ?, revision = revision + 1, updated_at = ? WHERE id = ?`
  ).run(value, now, Number(id));
  return findResourceById(id);
}

/** W2-D4：只更新 TVBox EPG / 台标模板，不触碰内容或其他字段。 */
export function updateResourceTvboxTemplates(id, { epgTemplate = '', logoTemplate = '' } = {}) {
  const now = new Date().toISOString();
  const result = db
    .prepare(
      `UPDATE resources SET tvbox_epg_template = ?, tvbox_logo_template = ?,
         revision = revision + 1, updated_at = ? WHERE id = ?`
    )
    .run(String(epgTemplate || ''), String(logoTemplate || ''), now, Number(id));
  return result.changes > 0 ? findResourceById(id) : null;
}

/* ------------------------------------------------------------------ */
/* 第三方来源自动更新                                                  */
/* ------------------------------------------------------------------ */

/** 列出到期的自动更新资源；只取同步所需的元信息，不加载内容。 */
export function listResourcesDueForSync({ now = Date.now(), limit = 5 } = {}) {
  const rows = db
    .prepare(
      `SELECT id, source_url, source_interval, source_checked_at, created_at
         FROM resources
        WHERE source_url <> '' AND source_auto_update = 1 AND enabled = 1`
    )
    .all();
  const due = [];
  for (const row of rows) {
    const interval = Math.max(300, Number(row.source_interval) || 21600);
    const checked = Date.parse(row.source_checked_at || row.created_at || '') || 0;
    if (now - checked >= interval * 1000) {
      due.push({ id: Number(row.id), lastCheckedAt: checked });
    }
  }
  due.sort((a, b) => a.lastCheckedAt - b.lastCheckedAt);
  return due.slice(0, Math.max(1, limit)).map((item) => item.id);
}

/**
 * 应用一次成功的来源同步。内容未变化时只刷新检查时间，不增加 revision，
 * 避免客户端和编辑器因为每次轮询都产生“已更新”。
 * 返回 { changed, skipped }；skipped 表示同步期间资源被手动修改或删除。
 */
export function applyResourceSync(id, expectedRevision, content) {
  const current = findResourceById(id);
  if (!current) return { changed: false, skipped: 'deleted' };
  if (current.revision !== expectedRevision) {
    return { changed: false, skipped: 'modified' };
  }

  const now = new Date().toISOString();
  if (current.content === content) {
    db.prepare(
      `UPDATE resources
          SET source_checked_at = ?, source_synced_at = ?, source_error = ''
        WHERE id = ?`
    ).run(now, now, Number(id));
    return { changed: false, skipped: '' };
  }

  const result = db
    .prepare(
      `UPDATE resources SET
        content = ?, source_checked_at = ?, source_synced_at = ?, source_error = '',
        revision = revision + 1, updated_at = ?
       WHERE id = ? AND revision = ?`
    )
    .run(content, now, now, now, Number(id), expectedRevision);
  if (!result.changes) return { changed: false, skipped: 'modified' };
  // W2-D4：定时/手动从来源拉取的新内容同样立即使直播频道缓存失效。
  if (current.kind === 'tvbox_json') {
    db.prepare('DELETE FROM tvbox_live_channels WHERE resource_id = ?').run(Number(id));
  }
  return { changed: true, skipped: '' };
}

export function markResourceSyncChecked(id) {
  const now = new Date().toISOString();
  db.prepare('UPDATE resources SET source_checked_at = ? WHERE id = ?').run(now, Number(id));
}

export function recordResourceSyncFailure(id, message, expectedRevision = null) {
  const now = new Date().toISOString();
  const sql =
    expectedRevision === null
      ? 'UPDATE resources SET source_checked_at = ?, source_error = ? WHERE id = ?'
      : 'UPDATE resources SET source_checked_at = ?, source_error = ? WHERE id = ? AND revision = ?';
  const params =
    expectedRevision === null
      ? [now, String(message || '同步失败').slice(0, 500), Number(id)]
      : [now, String(message || '同步失败').slice(0, 500), Number(id), expectedRevision];
  db.prepare(sql).run(...params);
}
