// 合成夹具的后半部分表：体检、通知、家庭服务、日志与 MCP。
import type { Database } from 'node:sqlite';
import { encryptWithKey } from '../../tools/fixture/crypto.mjs';
import { insert } from './fixture-synthetic-insert.ts';

interface SyntheticTokens {
  hiddenToken?: string;
  resourceSlug?: string;
  subscription?: string;
  runId?: string;
  tvRunId?: string;
  targetHash?: string;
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
  const now = '2026-11-01T00:00:00.000Z';
  insertSubscriptionChecks(db, prodKey, now);
  insertBookChecks(db, tokens, now);
  insertTvboxChecks(db, tokens, now);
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

function insertHolidayAndFamily(db: Database, prodKey: Buffer, now: string): void {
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
  insert(db, 'family_services', {
    name: '真实家庭服务',
    group_name: '真实分组',
    url_cipher: encryptWithKey(prodKey, 'https://real-family.example.com:8443/status'),
    url_host: 'real-family.example.com:8443',
    created_at: now,
    updated_at: now,
  });
  insert(db, 'family_service_checks', {
    service_id: 1,
    status: 'ok',
    checked_at: now,
  });
}

function insertNotificationsFamily(db: Database, prodKey: Buffer): void {
  const now = '2026-11-01T00:00:00.000Z';
  insertNotificationRows(db, prodKey, now);
  insertHolidayAndFamily(db, prodKey, now);
}

function insertLogs(db: Database): void {
  const now = '2026-11-01T00:00:00.000Z';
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
  const now = '2026-11-01T00:00:00.000Z';
  const { stdioConfig, httpConfig } = buildMcpConfigs();
  insertMcpServersAndProfiles(db, prodKey, now, stdioConfig);
  insertMcpToken(db, now);
  insertMcpAggregations(db, prodKey, now, httpConfig);
}

export function populateSyntheticRest(
  db: Database,
  prodKey: Buffer,
  tokens: SyntheticTokens,
): void {
  insertChecks(db, prodKey, tokens);
  insertNotificationsFamily(db, prodKey);
  insertLogs(db);
  insertMcp(db, prodKey);
}
