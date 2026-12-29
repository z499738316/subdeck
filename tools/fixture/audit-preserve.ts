// C1 P1：preserve-columns 的值级审计。只输出表/列/键名/长度/计数，不输出值。
// 规则：数字/布尔/null/空串/严格哨兵/显式安全枚举/固定数字与日期/允许 host 与路径/
// 受控 JSON 结构；自由文本（英文/拼音词、真实 URL/IP/UA/邮箱、短 token）一律违规。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Database } from 'node:sqlite';
import { PRESERVE_COLUMNS } from './preserve-columns.ts';
import { SAFE_ENUM_VALUES } from './json-sanitize.ts';
import { isStrictSentinel } from './sentinel.ts';
import type { AuditViolation } from './audit-json.ts';
import { isKnownJsonKey, isSafePreservedValue } from './audit-whitelist.ts';

// 9c 的 preserve-columns 仍为 JS；这里按表名索引，形状由测试静态对齐。
const PRESERVE_COLUMNS_BY_TABLE: Record<string, { columns?: string[] }> = PRESERVE_COLUMNS;

const ISO_DATE_TIME_RE =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
const HTTP_DATE_RE =
  /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} GMT$/;
const ETAG_RE = /^(?:W\/)?"[\x21\x23-\x7e]{1,128}"$/;
const ACTION_RE = /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+$/;
const DECIMAL_RE = /^-?\d+(?:\.\d+)?$/;

const MCP_PROFILE_KEYS = new Set(['readonly', 'builder', 'full', 'admin']);
// settings.key 只允许 src 中固定读取/写入的产品键；动态用户键按违规计数。
const SETTINGS_KEYS = new Set([
  'admin_username',
  'ai_api_key',
  'ai_base_url_merge_v1',
  'ai_base_url',
  'ai_budget_enforcement',
  'ai_holiday_last_manual_refresh_at',
  'ai_holiday_overrides',
  'ai_holiday_refresh_hours',
  'ai_holiday_remote_enabled',
  'ai_model',
  'ai_sampling_enabled',
  'ai_sampling_max_per_hour',
  'ai_sampling_ratio_percent',
  'ai_sampling_retention_hours',
  'ai_proxy_timeout_confirmed',
  'ai_thinking_min_max_tokens',
  'ai_thinking_mode',
  'ai_thinking_override',
  'book_source_check_auto',
  'book_source_check_interval_hours',
  'client_labels',
  'family_probe_enabled',
  'family_status_page_enabled',
  'family_status_page_slug',
  'family_status_page_token_cipher',
  'icp_number',
  'log_retention_days',
  'mcp_builtin_enabled',
  'mcp_schema_version',
  'mcp_tools_version',
  'monitor_status_page_slug',
  'monitor_status_page_token_cipher',
  'monitor_status_page_token_hint',
  'monitor_status_page_token_required',
  'notification_dedupe_minutes',
  'password_hash',
  'police_number',
  'public_base_url',
  'publish_conversion_v1',
  'subscription_content_cache_clear_v1',
  'subscription_check_all_started_at',
  'subscription_check_auto',
  'subscription_check_auto_last_at',
  'subscription_check_expire_days',
  'subscription_check_flow_threshold',
  'speedtest_target',
  'subscription_check_interval_hours',
  'version_retention_count',
  'version_retention_days',
  'web_search_endpoint',
  'web_search_provider',
]);
const MCP_PROFILE_NAMES = new Set(['只读', '构建', '完整', '管理']);
const MCP_PROFILE_DESCRIPTIONS = new Set([
  '只能读取本地数据，不发起外部网络请求。',
  '读取数据，并允许抓取网页、搜索、探测与实测。',
  '全部非写工具（P0 与构建档相同，写操作仍走网页确认）。',
  'P0 与完整档相同；不会获得 propose_* 或任何写工具。',
]);
const EXPRESSION_IDENTIFIERS = new Set([
  'p',
  'c',
  'cr',
  'cc',
  'len',
  'chars',
  'audioSeconds',
  'images',
  'videoSeconds',
  'units',
  'requests',
  'hour',
  'minute',
  'weekday',
  'month',
  'day',
  'date',
  'holiday',
  'workday',
  'tier',
  'fixed',
  'max',
  'min',
  'abs',
  'ceil',
  'floor',
  'true',
  'false',
  'null',
]);
const EXPRESSION_CHARS_RE = /^[A-Za-z0-9_.+\-*/%(),\s]+$/;

// 受控 JSON 结构：解析后逐值校验；键名视为结构，不参与值判定。
const JSON_COLUMNS = new Set([
  'summary',
  'ai_flags',
  'rule_ids',
  'scope_resource_ids',
  'scope_monitor_ids',
  'ai_capabilities',
  'events',
  'source_years',
  'holidays_json',
  'workdays_json',
  'papers_json',
  'warnings_json',
]);

// 采集器版本串形状（hosts.last_agent_version，来源=发布元数据版本）。
const AGENT_VERSION_RE = /^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/;

// schema_migrations 簿记核对：迁移目录清单（版本/文件名/SHA-256），单一事实来源。
const MIGRATIONS_DIR = path.join(
  path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url)))),
  'src',
  'platform',
  'migrations',
  'sql',
);
let MIGRATION_BOOK: Set<string> | null = null;
function migrationBook(): Set<string> {
  if (MIGRATION_BOOK) return MIGRATION_BOOK;
  const book = new Set<string>();
  try {
    for (const entry of fs.readdirSync(MIGRATIONS_DIR, { withFileTypes: true })) {
      if (!entry.isFile() || !/^\d{3,}_[a-z0-9_]+\.sql$/.test(entry.name)) continue;
      const bytes = fs.readFileSync(path.join(MIGRATIONS_DIR, entry.name));
      const checksum = crypto.createHash('sha256').update(bytes).digest('hex');
      const version = entry.name.split('_')[0];
      // runner 写入口径：version=NNN、name=去版本前缀的迁移名（MIGRATION_FILE_PATTERN
      // 的捕获组 2）、checksum=文件原始字节 SHA-256。
      const name = entry.name.replace(/^\d+_/, '').replace(/\.sql$/, '');
      book.add(version);
      book.add(name);
      book.add(checksum);
    }
  } catch {
    // 迁移目录不可读时为空集：所有值按违规处理（fail-closed）。
  }
  MIGRATION_BOOK = book;
  return book;
}

// 迁移 CHECK 或 src 常量来源的封闭枚举（表.列 作用域）。
const STATUS_PAGE_SCOPE_TYPES = new Set(['all', 'monitors', 'group']);
const STATUS_PAGE_STATUSES = new Set(['investigating', 'identified', 'monitoring', 'resolved']);
const SPEEDTEST_FAILURES = new Set([
  '',
  'blocked',
  'timeout',
  'refused',
  'reset',
  'dns',
  'tls',
  'proxy',
  'auth',
  'target',
  'invalid',
  'aborted',
  'other',
]);
const AI_SAMPLE_ENDPOINT_TYPES = new Set([
  '',
  'messages',
  'chat',
  'responses',
  'embeddings',
  'rerank',
  'tts',
  'asr',
  'image',
  'video',
  'moderation',
]);
const AI_SAMPLE_STOP_REASONS = new Set([
  '',
  'end_turn',
  'max_tokens',
  'stop_sequence',
  'tool_use',
  'stop',
  'length',
  'content_filter',
  'other',
]);
const AI_SAMPLE_ERROR_CATEGORIES = new Set([
  'none',
  'stream_mid_error',
  'upstream_rate_limited',
  'upstream_rejected',
  'upstream_auth_address',
  'upstream_unavailable',
  'gateway_internal',
  'client_abort',
]);
const AI_SAMPLE_ABORT_STAGES = new Set([
  '',
  'pre_upstream',
  'awaiting_upstream_headers',
  'upstream_responded',
  'streaming',
  'writing_response',
  'unknown',
]);
const PLUGIN_SOURCE_KINDS = new Set(['git', 'upload']);
const PLUGIN_SOURCE_REF_KINDS = new Set(['branch', 'tag', 'commit', 'default']);
const PROPOSAL_TARGET_TYPES = new Set([
  'aggregate',
  'ai_capability',
  'ai_proposal',
  'maintenance_window',
  'monitor',
  'resource',
  'status_event',
  'subscription',
]);
const NODE_STATS_FAILURES = new Set([
  'parse_failed',
  'too_large',
  'timeout',
  'internal_error',
  'aborted',
]);
const EXPIRY_NOTICE_KINDS = new Set(['expiring', 'expired']);
// 监控固定原因码（src/modules/monitor-services/assertions.ts FAILURE_REASON_LABELS）与状态枚举。
const MONITOR_FAILURE_REASONS = new Set([
  '',
  'keyword_missing',
  'keyword_present',
  'json_invalid',
  'json_path_missing',
  'json_value_mismatch',
  'header_missing',
  'header_value_mismatch',
  'body_too_large',
  'body_undecodable',
]);
const MONITOR_STATUSES = new Set(['pending', 'up', 'down', 'paused']);
const EXACT_VALUES = new Map<string, Set<string>>([
  ['aggregates.kind', new Set(['profile', 'substore'])],
  ['service_monitors.last_failure_reason', MONITOR_FAILURE_REASONS],
  ['service_monitors.status', MONITOR_STATUSES],
  ['service_heartbeats.status', MONITOR_STATUSES],
  // 以下枚举值来源：迁移 CHECK（004/006/011/015/016/017/018）或 src 代码常量。
  ['monitor_maintenance_windows.scope_type', STATUS_PAGE_SCOPE_TYPES],
  ['status_page_events.scope_type', STATUS_PAGE_SCOPE_TYPES],
  ['status_page_events.status', STATUS_PAGE_STATUSES],
  ['status_page_event_updates.status', STATUS_PAGE_STATUSES],
  ['pat_tokens.permission', new Set(['readonly', 'readwrite'])],
  ['subscription_node_stats.format', new Set(['mihomo', 'singbox'])],
  ['subscription_node_stats_state.format', new Set(['mihomo', 'singbox'])],
  ['subscription_node_stats_state.last_failure', NODE_STATS_FAILURES],
  ['subscription_speedtest_results.layer', new Set(['tcp', 'tunnel'])],
  ['subscription_speedtest_results.failure', SPEEDTEST_FAILURES],
  ['ai_request_samples.endpoint_type', AI_SAMPLE_ENDPOINT_TYPES],
  ['ai_request_samples.response_type', new Set(['', 'json', 'sse', 'binary'])],
  ['ai_request_samples.usage_source', new Set(['', 'upstream', 'estimated'])],
  ['ai_request_samples.stop_reason', AI_SAMPLE_STOP_REASONS],
  ['ai_request_samples.error_category', AI_SAMPLE_ERROR_CATEGORIES],
  ['ai_request_samples.abort_stage', AI_SAMPLE_ABORT_STAGES],
  ['host_alert_state.metric', new Set(['cpu', 'memory', 'disk', 'load'])],
  ['aggregate_expiry_notice_state.kind', EXPIRY_NOTICE_KINDS],
  ['mcp_aggregate_expiry_notice_state.kind', EXPIRY_NOTICE_KINDS],
  ['host_plugins.type', new Set(['connector', 'ai-adapter', 'utility'])],
  ['host_plugins.source_kind', PLUGIN_SOURCE_KINDS],
  ['host_plugins.source_ref_kind', PLUGIN_SOURCE_REF_KINDS],
  ['host_plugins.config_reload', new Set(['restart', 'live'])],
  ['host_plugins.last_status', new Set(['stopped', 'running', 'error'])],
  ['host_plugin_versions.source_kind', PLUGIN_SOURCE_KINDS],
  ['host_plugin_versions.source_ref_kind', PLUGIN_SOURCE_REF_KINDS],
  // D10：能力表 source 保留枚举随 Phase 2 批 1 同步为 route / tool。
  ['ai_workbench_capabilities.source', new Set(['route', 'tool'])],
  ['ai_workbench_outputs.type', new Set(['widget', 'report', 'postmortem'])],
  ['ai_workbench_conversations.status', new Set(['active', 'archived'])],
  ['ai_workbench_runs.source', new Set(['conversation', 'trigger'])],
  ['ai_workbench_runs.agent_reason', new Set(['auto', 'specified'])],
  [
    'ai_workbench_runs.status',
    new Set(['running', 'completed', 'failed', 'aborted', 'budget_exceeded']),
  ],
  ['ai_workbench_messages.role', new Set(['user', 'assistant', 'clarification', 'system_note'])],
  [
    'ai_workbench_run_events.type',
    new Set([
      'run.started',
      'run.round',
      'tool.call.started',
      'tool.call.finished',
      'message.delta',
      'clarification',
      'run.status',
      'run.done',
      'proposal.created',
    ]),
  ],
  [
    'ai_workbench_proposals.kind',
    new Set(['create', 'update', 'delete', 'toggle', 'merge', 'batch', 'config']),
  ],
  ['ai_workbench_proposals.target_type', PROPOSAL_TARGET_TYPES],
  [
    'ai_workbench_proposals.status',
    new Set([
      'pending',
      'awaiting_approval',
      'executing',
      'completed',
      'failed',
      'rejected',
      'cancelled',
    ]),
  ],
  ['ai_usage_counters.scope_type', new Set(['aggregate', 'model'])],
  ['mcp_profiles.key', MCP_PROFILE_KEYS],
  ['mcp_profile_tools.profile_key', MCP_PROFILE_KEYS],
  ['mcp_profiles.name', MCP_PROFILE_NAMES],
  ['mcp_profiles.description', MCP_PROFILE_DESCRIPTIONS],
  ['mcp_tokens.endpoint_type', new Set(['resource', 'aggregation'])],
  ['mcp_tokens.scopes', new Set(['read', 'write', 'admin'])],
  ['holiday_cache.source', new Set(['holiday-cn'])],
  ['holiday_fetch_state.source', new Set(['holiday-cn'])],
  ['holiday_cache.status', new Set(['fresh', 'stale', 'error'])],
  ['mcp_tool_cache.server_kind', new Set(['server', 'aggregation'])],
  ['resources.ai_key_strategy', new Set(['rotate', 'first'])],
  ['settings.key', SETTINGS_KEYS],
  [
    'subscription_content_cache.format_id',
    new Set([
      'json',
      'stash',
      'mihomo',
      'surfboard',
      'surge',
      'surgemac',
      'loon',
      'egern',
      'shadowrocket',
      'quantumultx',
      'singbox',
      'v2ray',
      'uri',
      'default',
    ]),
  ],
]);

type ValueAuditor = { table: string; column: string; add(key: string): void };

function idOf(table: string, column: string): string {
  return `${table}.${column}`;
}

function isAllowedString(table: string, column: string, value: string): boolean {
  if (!value) return true;
  if (isStrictSentinel(value)) return true;
  if (SAFE_ENUM_VALUES.has(value.toLowerCase())) return true;
  if (value.length <= 64 && (DECIMAL_RE.test(value) || ISO_DATE_TIME_RE.test(value))) return true;
  const exact = EXACT_VALUES.get(idOf(table, column));
  if (exact?.has(value.toLowerCase()) || exact?.has(value)) return true;
  if (column === 'etag' && ETAG_RE.test(value)) return true;
  if (column === 'last_modified' && HTTP_DATE_RE.test(value)) return true;
  if (column === 'action' && ACTION_RE.test(value)) return true;
  // 采集器版本串：严格 semver 形状（host_plugins 等任意版本串不在此列，仍按违规）。
  if (column === 'last_agent_version' && AGENT_VERSION_RE.test(value)) return true;
  if (column === 'ai_billing_expression' && expressionSafe(value)) return true;
  // schema_migrations 簿记：version/name/checksum 逐值与迁移目录核对（更严的动态校验）。
  if (table === 'schema_migrations' && migrationBook().has(value)) return true;
  return isSafePreservedValue(value);
}

function expressionSafe(value: string): boolean {
  if (value.length > 2000) return false;
  if (!EXPRESSION_CHARS_RE.test(value)) return false;
  const identifiers = value.match(/[A-Za-z_][A-Za-z0-9_]*/g) || [];
  return identifiers.every((name) => EXPRESSION_IDENTIFIERS.has(name));
}

function inspectJsonLeaves(value: unknown, key: string, auditor: ValueAuditor): void {
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return;
  if (typeof value === 'string') {
    if (isAllowedString(auditor.table, auditor.column, value)) return;
    if (isKnownJsonKey(value)) return;
    auditor.add(key);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) inspectJsonLeaves(item, key, auditor);
    return;
  }
  if (value && typeof value === 'object') {
    for (const [childKey, child] of Object.entries(value)) {
      inspectJsonLeaves(child, childKey, auditor);
    }
  }
}

function inspectString(table: string, column: string, value: string, auditor: ValueAuditor): void {
  if (JSON_COLUMNS.has(column)) {
    let parsed;
    try {
      parsed = JSON.parse(value);
    } catch {
      auditor.add('');
      return;
    }
    inspectJsonLeaves(parsed, column, auditor);
    return;
  }
  if (isAllowedString(table, column, value)) return;
  auditor.add('');
}

function auditColumn(
  db: Database,
  table: string,
  column: string,
): { checked: number; violations: AuditViolation[] } {
  const statement = db.prepare(
    `SELECT "${column.replace(/"/g, '""')}" AS value FROM "${table.replace(/"/g, '""')}"`,
  );
  let checked = 0;
  const violations: AuditViolation[] = [];
  for (const row of statement.iterate()) {
    const value = row.value;
    if (value === null || value === undefined) continue;
    if (typeof value === 'number' || typeof value === 'bigint' || typeof value === 'boolean') {
      checked += 1;
      continue;
    }
    if (Buffer.isBuffer(value)) {
      checked += 1;
      if (value.length) violations.push({ table, column, key: '', length: value.length });
      continue;
    }
    const text = String(value);
    if (!text) continue;
    checked += 1;
    const auditor: ValueAuditor = {
      table,
      column,
      add(key: string) {
        violations.push({ table, column, key, length: text.length });
      },
    };
    inspectString(table, column, text, auditor);
  }
  return { checked, violations };
}

export function auditPreservedColumns(db: Database): {
  values_checked: number;
  violations: AuditViolation[];
} {
  const result: { values_checked: number; violations: AuditViolation[] } = {
    values_checked: 0,
    violations: [],
  };
  for (const [table, definition] of Object.entries(PRESERVE_COLUMNS_BY_TABLE)) {
    for (const column of definition.columns || []) {
      const audit = auditColumn(db, table, column);
      result.values_checked += audit.checked;
      result.violations.push(...audit.violations);
    }
  }
  return result;
}
