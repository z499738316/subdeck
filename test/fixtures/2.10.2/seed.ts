/*
 * 2.10.2 合成夹具种子（B2-AC-06）。
 *
 * - 结构来自冻结的 schema.sql（41 张业务表），不在测试运行期读 legacy src/db.js；
 * - 所有值使用 example.test / TEST-NET / 哨兵，不含真实 slug/token/域名/内网 IP；
 * - 夹具 key 由调用方测试随机生成 32 字节（0600），密文在种子内用该 key 生成；
 * - 每张复制表至少一行；派生表放少量行证明可重置；family_* 放行证明跳过。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Database } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const FIXTURE_DIR = path.dirname(fileURLToPath(import.meta.url));
export const FIXTURE_SCHEMA_PATH = path.join(FIXTURE_DIR, 'schema.sql');
const NOW = '2026-01-02T03:04:05.000Z';
const EARLIER = '2026-01-01T00:00:00.000Z';

type FixtureSqlValue = null | number | bigint | string;
type FixtureRow = Record<string, FixtureSqlValue>;

export function makeTempDir(prefix: string = 'subdeck-b2-fixture-'): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function removeDir(dirPath?: string): void {
  if (dirPath) fs.rmSync(dirPath, { recursive: true, force: true });
}

export function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

export function sha256Text(text: string): string {
  return crypto.createHash('sha256').update(String(text)).digest('hex');
}

/** AES-256-GCM v1 格式；与 src/infra/crypto.js 的格式一致，只用于夹具。 */
export function encryptForFixture(key: Buffer, plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1.${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

export function writeFixtureKey(dirPath: string): { key: Buffer; keyPath: string } {
  const keyPath = path.join(dirPath, 'secret.key');
  const key = crypto.randomBytes(32);
  fs.writeFileSync(keyPath, key, { mode: 0o600, flag: 'wx' });
  fs.chmodSync(keyPath, 0o600);
  return { key, keyPath };
}

function quote(name: string): string {
  return `"${String(name).replace(/"/g, '""')}"`;
}

function insertRow(db: Database, table: string, row: FixtureRow): void {
  const columns = Object.keys(row);
  const sql = `INSERT INTO ${quote(table)} (${columns.map(quote).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`;
  db.prepare(sql).run(...columns.map((column) => row[column]));
}

function baseRow(id: number, extra: FixtureRow = {}): FixtureRow {
  return { id, created_at: EARLIER, updated_at: NOW, ...extra };
}

function createdRow(id: number, extra: FixtureRow = {}): FixtureRow {
  return { id, created_at: EARLIER, ...extra };
}

function resourceRows() {
  return [
    baseRow(1, {
      slug: 'fixture-rules',
      name: 'Fixture Rules',
      kind: 'rules',
      content: 'DOMAIN,example.test,PROXY',
      access_token: 'fix-res',
      enabled: 1,
      revision: 2,
      source_url: 'https://source.example.test/rules',
      source_auto_update: 1,
      source_interval: 21600,
      source_synced_at: NOW,
      source_checked_at: NOW,
      source_error: '',
      rule_type: 'proxy',
      ai_models: '[]',
      ai_endpoints: '[]',
      ai_capabilities: '[]',
      ai_type_config: '{}',
      ai_limits: '{}',
    }),
    baseRow(2, {
      slug: 'fixture-ai',
      name: 'Fixture AI',
      kind: 'ai',
      content: '',
      enabled: 1,
      revision: 1,
      rule_type: 'proxy',
      ai_protocol: 'openai',
      ai_base_url: 'https://api.example.test/v1',
      ai_model: 'fixture-model',
      ai_auth: 'bearer',
      ai_key: 'fixture-legacy-key',
      ai_endpoints: '[{"type":"chat","path":"/v1/chat/completions","method":"POST"}]',
      ai_capabilities: '["chat"]',
      ai_type_config: '{"chat":{"path":"/v1/chat/completions"}}',
      ai_limits: '{"maxTokens":1024}',
      ai_models: '[{"model":"fixture-model","enabled":true,"type":"chat"}]',
      ai_budget: '{"limitCny":100}',
      ai_pricing_configured: 1,
      ai_price_input: 1.5,
      ai_price_output: 2.5,
    }),
  ];
}

function aggregateRows() {
  return [
    baseRow(1, {
      slug: 'fixture-aggregate',
      name: 'Fixture Aggregate',
      collection: '',
      rule_ids: '[1]',
      rule_policies: '{}',
      options: '{}',
      access_token: 'fix-agg',
      enabled: 1,
      revision: 1,
      cached_content: '{"legacy":true}',
      cached_at: NOW,
      expires_at: null,
      kind: 'rules',
      config: '{"ruleType":"proxy"}',
      hidden: 0,
    }),
    baseRow(2, {
      slug: 'fixture-ai-aggregate',
      name: 'Fixture AI Aggregate',
      collection: '',
      rule_ids: '[]',
      rule_policies: '{}',
      options: '{}',
      access_token: null,
      enabled: 1,
      revision: 1,
      cached_content: null,
      cached_at: null,
      expires_at: '2027-01-01T00:00:00.000Z',
      kind: 'ai',
      config: '{"budget":{"limitCny":50}}',
      hidden: 0,
    }),
  ];
}

function seedResourcesAndAggregates(db: Database): void {
  for (const row of resourceRows()) insertRow(db, 'resources', row);
  for (const row of aggregateRows()) insertRow(db, 'aggregates', row);
}

function seedVersionHistories(db: Database, key: Buffer): void {
  insertRow(
    db,
    'resource_versions',
    createdRow(1, {
      resource_id: 1,
      version_no: 1,
      actor: 'admin',
      source: 'manual',
      content_bytes: 24,
      content_hash: sha256Text('fixture-rules-v1'),
      summary: '{"fields":2}',
      restored_from_version_no: null,
      payload_version: 1,
      ai_flags: null,
      payload_encrypted: encryptForFixture(key, '{"content":"fixture-rules-v1"}'),
    }),
  );
  insertRow(
    db,
    'resource_versions',
    createdRow(2, {
      resource_id: 2,
      version_no: 1,
      actor: 'admin',
      source: 'manual',
      content_bytes: 32,
      content_hash: sha256Text('fixture-ai-v1'),
      summary: '{"fields":4}',
      restored_from_version_no: null,
      payload_version: 1,
      ai_flags: '{"model":true}',
      payload_encrypted: encryptForFixture(key, '{"content":"fixture-ai-v1"}'),
    }),
  );
  insertRow(
    db,
    'aggregate_versions',
    createdRow(1, {
      aggregate_id: 1,
      version_no: 1,
      actor: 'admin',
      source: 'manual',
      content_bytes: 9,
      content_hash: sha256Text('fixture-aggregate-v1'),
      summary: '{}',
      config_json: '{"expiresAt":null}',
      restored_from_version_no: null,
    }),
  );
}

function seedAiUpstreamAndUsage(db: Database, key: Buffer): void {
  insertRow(
    db,
    'ai_upstream_keys',
    createdRow(1, {
      resource_id: 2,
      name: 'Fixture Key',
      key_cipher: encryptForFixture(key, 'fixture-upstream-key-sentinel'),
      key_prefix: 'fixt',
      enabled: 1,
      weight: 10,
      sort: 1,
      last_used_at: NOW,
      cooldown_until: null,
      failure_count: 0,
      last_error_code: '',
    }),
  );
  insertRow(db, 'ai_usage_counters', {
    scope_type: 'global',
    scope_id: 0,
    period_type: 'day',
    period_key: '2026-01-01',
    tokens_in: 10,
    tokens_out: 20,
    requests: 1,
    billable_requests: 1,
    cost: 0.5,
    cost_unknown: 0,
    characters: 0,
    audio_seconds: 0,
    images: 0,
    video_seconds: 0,
    estimated_requests: 0,
    soft_alert_at: null,
    hard_alert_at: null,
    updated_at: NOW,
  });
}

function seedSubscriptionsAndNotifications(db: Database, key: Buffer): void {
  insertRow(db, 'subscription_states', { name: 'Fixture Sub', enabled: 1, updated_at: NOW });
  insertRow(db, 'subscription_access_tokens', {
    name: 'Fixture Sub',
    secret_encrypted: encryptForFixture(key, 'fixture-subscription-token'),
    updated_at: NOW,
  });
  insertRow(
    db,
    'notification_channels',
    baseRow(1, {
      name: 'Fixture Channel',
      type: 'webhook',
      enabled: 1,
      events: '["source_sync_failed"]',
      allow_private: 0,
      config_encrypted: encryptForFixture(key, '{"url":"https://hooks.example.test/fixture"}'),
      last_test_at: null,
    }),
  );
  insertRow(db, 'notification_event_state', {
    event_type: 'source_sync_failed',
    event_key: 'fixture-event',
    object_name: 'Fixture Sub',
    last_dispatched_at: NOW,
  });
}

function seedHosts(db: Database, key: Buffer): void {
  const hostToken = 'fixture-host-token-sentinel';
  insertRow(
    db,
    'hosts',
    baseRow(1, {
      name: 'Fixture Host',
      name_key: 'fixture-host',
      group_name: 'default',
      token_cipher: encryptForFixture(key, hostToken),
      token_hash: sha256Text(hostToken),
      token_hint: 'inel',
      expires_at: null,
      tags: '["test"]',
      last_seen_at: NOW,
      last_seen_ms: 1760000000000,
      last_ts: 1760000000,
      last_sample_json: '{"cpu_cores":2,"virt":"kvm"}',
      last_agent_version: '2.10.2',
      last_rotated_at: null,
      auto_update: 1,
      last_upgrade_status: 'success',
      last_upgrade_from: '2.9.2',
      last_upgrade_to: '2.10.2',
      last_upgrade_error: '',
      last_upgrade_at: NOW,
    }),
  );
}

function seedServiceMonitors(db: Database, key: Buffer): void {
  insertRow(
    db,
    'service_monitors',
    baseRow(1, {
      name: 'Fixture Monitor',
      name_key: 'fixture-monitor',
      type: 'http',
      group_name: 'default',
      target_cipher: encryptForFixture(key, 'https://status.example.test/health'),
      target_summary_cipher: encryptForFixture(key, 'status.example.test'),
      method: 'GET',
      expected_status: 200,
      interval_seconds: 60,
      timeout_seconds: 10,
      retries: 0,
      notify_enabled: 1,
      enabled: 1,
      status: 'up',
      last_checked_at: NOW,
      last_up_at: NOW,
      last_down_at: null,
      last_response_ms: 12,
      last_error_type: '',
      last_http_status: 200,
      cert_expires_at: null,
      last_redirects: 0,
      last_attempts: 1,
      last_notified_status: '',
      last_notified_at: null,
      last_notify_result: '',
      last_notify_detail: '',
      target_version: 1,
    }),
  );
}

function seedMcpCatalog(db: Database, key: Buffer): void {
  insertRow(
    db,
    'mcp_servers',
    baseRow(1, {
      name: 'Fixture MCP',
      slug: 'fixture-mcp',
      transport: 'stdio',
      config_cipher: encryptForFixture(key, '{"command":"fixture"}'),
      host: '',
      enabled: 1,
      direct_enabled: 0,
      builtin: 0,
      locked: 0,
      last_check_status: 'ok',
      last_check_at: NOW,
      last_error: '',
      last_error_code: '',
    }),
  );
  insertRow(
    db,
    'mcp_profiles',
    baseRow(1, {
      key: 'readonly',
      name: 'Read Only',
      description: '',
      readonly: 1,
    }),
  );
  insertRow(db, 'mcp_profile_tools', {
    profile_key: 'readonly',
    tool_name: 'fixture_tool',
    enabled: 1,
  });
  insertRow(db, 'mcp_tool_prefs', {
    server_id: 0,
    tool_name: 'fixture_tool',
    enabled: 1,
    updated_at: NOW,
  });
}

function seedMcpTokensAndAggregations(db: Database, key: Buffer): void {
  insertRow(db, 'mcp_tokens', {
    id: 1,
    name: 'Fixture Token',
    endpoint_type: 'resource',
    endpoint_id: 0,
    profile: 'readonly',
    token_hash: sha256Text('fixture-mcp-token-sentinel'),
    token_prefix: 'fixt',
    scopes: 'read',
    tool_scope: '["fixture_tool"]',
    rate_limit: 60,
    expires_at: null,
    last_used_at: null,
    enabled: 1,
    revoked_at: null,
    created_at: EARLIER,
  });
  insertRow(
    db,
    'mcp_aggregations',
    baseRow(1, {
      name: 'Fixture MCP Aggregation',
      slug: 'fixture-mcp-aggregation',
      description: '',
      enabled: 1,
      expires_at: null,
    }),
  );
  insertRow(
    db,
    'mcp_aggregation_servers',
    baseRow(1, {
      aggregation_id: 1,
      name: 'Fixture Member',
      slug: 'fixture-member',
      transport: 'stdio',
      config_cipher: encryptForFixture(key, '{"command":"fixture-member"}'),
      host: '',
      enabled: 1,
      last_check_status: '',
      last_check_at: null,
      last_error: '',
      last_error_code: '',
    }),
  );
  insertRow(db, 'mcp_aggregation_tools', {
    aggregation_id: 1,
    server_id: 1,
    tool_name: 'fixture_tool',
    enabled: 1,
  });
}

function seedSettings(db: Database, key: Buffer): void {
  const rows = [
    ['publish_conversion_v1', '1'],
    ['subscription_content_cache_clear_v1', '1'],
    ['ai_base_url_merge_v1', '1'],
    ['mcp_schema_version', '2'],
    ['admin_username', 'admin'],
    ['admin_password', 'scrypt$0011223344556677$aabbccdd'],
    ['ai_api_key', encryptForFixture(key, 'fixture-ai-api-key-sentinel')],
    ['monitor_status_page_token_cipher', encryptForFixture(key, 'fixture-status-page-token')],
    ['legacy_unknown_setting', 'fixture-sentinel-value'],
    ['theme', 'dark'],
  ];
  for (const [settingKey, value] of rows) {
    insertRow(db, 'settings', { key: settingKey, value });
  }
}

function seedAudit(db: Database): void {
  insertRow(db, 'audit_logs', {
    id: 1,
    created_at: EARLIER,
    action: 'auth.login',
    target_type: 'session',
    target_id: null,
    target_name: 'admin',
    detail: '{"result":"ok"}',
    username: 'admin',
    ip: '192.0.2.10',
    user_agent: 'fixture-agent',
  });
  insertRow(db, 'audit_logs', {
    id: 2,
    created_at: NOW,
    action: 'settings.update',
    target_type: 'settings',
    target_id: null,
    target_name: 'theme',
    detail: '{"fields":["theme"]}',
    username: 'admin',
    ip: '192.0.2.10',
    user_agent: 'fixture-agent',
  });
}

function seedCacheRows(db: Database): void {
  insertRow(db, 'tvbox_cache', {
    resource_id: 1,
    content: '{"sites":[]}',
    cached_at: NOW,
    signature: 'fixture-signature',
    last_error: null,
  });
  insertRow(db, 'aggregate_tvbox_cache', {
    aggregate_id: 1,
    content: '{"sites":[1]}',
    cached_at: NOW,
    signature: 'fixture-signature',
    last_error: null,
  });
  insertRow(db, 'subscription_content_cache', {
    aggregate_id: 1,
    format_id: 'mihomo',
    signature: 'fixture-signature',
    content: 'proxies: []',
    cached_at: NOW,
    last_error: null,
    last_failed_at: null,
  });
}

function seedSubscriptionCheck(db: Database): void {
  insertRow(db, 'subscription_checks', {
    id: 1,
    subscription_name: 'Fixture Sub',
    display_name: 'Fixture Sub',
    trigger: 'manual',
    status: 'ok',
    http_status: 200,
    ttfb_ms: 12,
    error_kind: '',
    error_code: '',
    host: 'sub.example.test',
    content_type: 'text/yaml',
    upload: null,
    download: null,
    total: null,
    expire: null,
    userinfo_present: 1,
    no_flow: 0,
    config_signature: 'fixture-signature',
    checked_at: NOW,
    created_at: NOW,
  });
}

function seedBookSourceChecks(db: Database): void {
  insertRow(db, 'book_source_checks', {
    id: 1,
    run_id: 'fixture-run',
    source_hash: sha256Text('fixture-book-source'),
    source_name: 'Fixture Book',
    source_group: 'fixture',
    host: 'book.example.test',
    l2_host: '',
    status: 'pass',
    reason_code: '',
    stage: '',
    probe_level: 'site',
    http_status_l1: 200,
    http_status_l2: 0,
    attempts_l1: 1,
    attempts_l2: 0,
    redirects: 0,
    elapsed_ms: 5,
    body_bytes: 100,
    truncated: 0,
    trigger: 'manual',
    checked_at: NOW,
    created_at: NOW,
  });
  insertRow(db, 'book_source_check_runs', {
    run_id: 'fixture-run',
    trigger: 'manual',
    scope_mode: 'all',
    scope_resource_ids: '[]',
    scope_names: '[]',
    started_at: NOW,
    finished_at: NOW,
    total: 1,
    checked: 1,
    passed: 1,
    created_at: NOW,
  });
}

function seedTvboxChecks(db: Database): void {
  insertRow(db, 'tvbox_checks', {
    id: 1,
    run_id: 'fixture-tvbox-run',
    resource_id: 1,
    resource_name: 'Fixture Rules',
    target_hash: sha256Text('fixture-tvbox-target'),
    target_type: 'site',
    target_name: 'fixture',
    host: 'tv.example.test',
    status: 'pass',
    reason_code: '',
    http_status: 200,
    redirects: 0,
    elapsed_ms: 5,
    body_bytes: 50,
    attempts: 1,
    channel_count: 0,
    group_count: 0,
    bad_line_count: 0,
    parse_status: '',
    trigger: 'manual',
    checked_at: NOW,
    created_at: NOW,
  });
  insertRow(db, 'tvbox_check_runs', {
    run_id: 'fixture-tvbox-run',
    trigger: 'manual',
    scope_mode: 'all',
    scope_resource_ids: '[]',
    scope_names: '[]',
    started_at: NOW,
    finished_at: NOW,
    total: 1,
    checked: 1,
    passed: 1,
    sample_channels: 0,
    created_at: NOW,
  });
  insertRow(db, 'tvbox_live_channels', {
    id: 1,
    resource_id: 1,
    target_hash: sha256Text('fixture-tvbox-target'),
    run_id: 'fixture-tvbox-run',
    channel_index: 0,
    channel_name: 'Fixture Channel',
    group_name: 'fixture',
    tvg_id: '',
    host: 'live.example.test',
    reachable: 'ok',
    checked_at: NOW,
    created_at: NOW,
  });
}

function seedSamplesAndHeartbeats(db: Database): void {
  insertRow(db, 'host_samples', {
    id: 1,
    host_id: 1,
    sampled_at: NOW,
    received_ms: 1760000000000,
    ts: 1760000000,
    cpu_pct: 12.5,
    mem_total_bytes: 1024,
    mem_used_bytes: 512,
    disk_total_bytes: 2048,
    disk_used_bytes: 1024,
    net_rx_total_bytes: 100,
    net_tx_total_bytes: 200,
    load1: 0.1,
    load5: 0.2,
    load15: 0.3,
    uptime_seconds: 1000,
    ip: '192.0.2.20',
  });
  insertRow(db, 'host_install_links', {
    id_hash: sha256Text('fixture-install-link'),
    host_id: 1,
    token_hash: sha256Text('fixture-host-token-sentinel'),
    base_url: 'https://deck.example.test/i/fixture',
    created_ms: 1760000000000,
    expires_ms: 1760001800000,
    used_ms: null,
  });
  insertRow(db, 'service_heartbeats', {
    id: 1,
    monitor_id: 1,
    status: 'up',
    checked_at: NOW,
    response_ms: 12,
    attempts: 1,
    error_type: '',
    http_status: 200,
    cert_expires_at: null,
    redirects: 0,
  });
}

function seedAccessLogs(db: Database): void {
  insertRow(db, 'access_logs', {
    id: 1,
    created_at: NOW,
    kind: 'aggregate',
    target_type: 'aggregate',
    target_id: 1,
    target_name: 'Fixture Aggregate',
    slug: 'fixture-aggregate',
    variant: 'rules',
    method: 'GET',
    path: '/rules/proxy/fixture-aggregate.list',
    status: 200,
    bytes: 128,
    duration_ms: 3,
    ip: '192.0.2.30',
    user_agent: 'fixture-client',
    detail: '{}',
    model: '',
    upstream_model: '',
    input_tokens: 0,
    output_tokens: 0,
    is_stream: 0,
    first_byte_ms: 0,
  });
}

function seedCachesAndDeliveries(db: Database): void {
  insertRow(db, 'mcp_tool_cache', {
    server_kind: 'server',
    server_id: 1,
    tools_json: '[{"name":"fixture_tool"}]',
    tool_count: 1,
    last_seen_at: NOW,
    last_error: '',
  });
  insertRow(db, 'holiday_cache', {
    year: 2026,
    source: 'fixture',
    source_years: '[2026]',
    holidays_json: '[]',
    workdays_json: '[]',
    fetched_at: NOW,
    checked_at: NOW,
    entries: 0,
    payload_bytes: 2,
    papers_json: '[]',
    status: 'fresh',
    warnings_json: '[]',
  });
  insertRow(db, 'holiday_fetch_state', {
    source: 'fixture',
    year: 2026,
    last_attempt_at: NOW,
    last_success_at: NOW,
    last_error_at: null,
    last_error_code: '',
    last_error_host: '',
    last_http_status: 200,
    next_retry_at: null,
    consecutive_failures: 0,
  });
  insertRow(db, 'notification_deliveries', {
    id: 1,
    created_at: NOW,
    event_type: 'source_sync_failed',
    object_name: 'Fixture Sub',
    channel_id: 1,
    channel_name: 'Fixture Channel',
    result: 'success',
    reason: '',
    attempts: 1,
    duration_ms: 5,
  });
}

function seedFamily(db: Database, key: Buffer): void {
  insertRow(
    db,
    'family_services',
    baseRow(1, {
      name: 'Fixture Family',
      group_name: 'fixture',
      url_cipher: encryptForFixture(key, 'https://family.example.test'),
      url_host: 'family.example.test',
      allow_private: 0,
      enabled: 1,
      interval_seconds: 300,
    }),
  );
  insertRow(db, 'family_service_checks', {
    id: 1,
    service_id: 1,
    status: 'up',
    http_status: 200,
    elapsed_ms: 5,
    error_code: '',
    checked_at: NOW,
  });
}

/**
 * 创建 41 表 2.10.2 夹具：默认在 mkdtemp 临时目录；也可传入 dir 复用。
 * 返回 { dir, dbPath, keyPath, key, createdAt }。
 */
export function createFixture({ dir }: { dir?: string } = {}) {
  const targetDir = dir ?? makeTempDir();
  fs.chmodSync(targetDir, 0o700);
  const { key, keyPath } = writeFixtureKey(targetDir);
  const dbPath = path.join(targetDir, 'subdeck.db');
  const schema = fs.readFileSync(FIXTURE_SCHEMA_PATH, 'utf8');
  const db = new Database(dbPath);
  try {
    db.exec('PRAGMA journal_mode = DELETE');
    db.exec(schema);
    seedResourcesAndAggregates(db);
    seedVersionHistories(db, key);
    seedAiUpstreamAndUsage(db, key);
    seedSubscriptionsAndNotifications(db, key);
    seedHosts(db, key);
    seedServiceMonitors(db, key);
    seedMcpCatalog(db, key);
    seedMcpTokensAndAggregations(db, key);
    seedSettings(db, key);
    seedAudit(db);
    seedCacheRows(db);
    seedSubscriptionCheck(db);
    seedBookSourceChecks(db);
    seedTvboxChecks(db);
    seedSamplesAndHeartbeats(db);
    seedAccessLogs(db);
    seedCachesAndDeliveries(db);
    seedFamily(db, key);
  } finally {
    db.close();
  }
  return { dir: targetDir, dbPath, keyPath, key, createdAt: NOW };
}

export function openFixture(
  dbPath: string,
  { readOnly = true }: { readOnly?: boolean } = {},
): Database {
  return readOnly ? new Database(dbPath, { readOnly: true }) : new Database(dbPath);
}

export function listTables(db: Database): string[] {
  return (
    db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all() as Array<{ name: string }>
  ).map((row) => row.name);
}

export function tableCounts(db: Database): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const table of listTables(db)) {
    const row = db.prepare(`SELECT COUNT(*) AS count FROM "${table}"`).get();
    if (row === undefined) throw new Error('COUNT 查询无返回行');
    counts[table] = Number(row.count);
  }
  return counts;
}
