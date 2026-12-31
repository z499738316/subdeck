// 表级脱敏调度：逐行取新值、按 rowid 回写、汇总统计，并做密文/口令兜底。
import type { Database, SQLInputValue, SQLOutputValue } from 'node:sqlite';
import { TABLE_NAMES } from './constants.ts';
import { assertMatrixCoverage, clearValueForColumn, expectedColumnSet } from './column-policy.ts';
import { encryptWithKey, looksLikeV1Ciphertext } from './crypto.ts';
import { buildConsistency } from './consistency.ts';
import {
  maskAggregateTvboxCache,
  maskAggregateVersions,
  maskAggregates,
} from './mask-aggregates.ts';
import {
  maskAuditLog,
  maskAccessLog,
  maskNotificationChannel,
  maskNotificationDelivery,
  maskNotificationEventState,
} from './mask-notifications-logs.ts';
import {
  maskHost,
  maskHostInstallLink,
  maskHostSample,
  maskServiceHeartbeat,
  maskServiceMonitor,
} from './mask-monitor.ts';
import {
  maskMcpAggregation,
  maskMcpAggregationServer,
  maskMcpAggregationTool,
  maskMcpProfile,
  maskMcpProfileTool,
  maskMcpServer,
  maskMcpToken,
  maskMcpToolCache,
  maskMcpToolPref,
} from './mask-mcp.ts';
import {
  maskAiUpstreamKeys,
  maskAiUsageCounters,
  maskResourceVersions,
  maskResources,
  maskSettings,
} from './mask-settings-resources.ts';
import type { MaskOutput } from './mask-helpers.ts';
import {
  maskAggregateAccessKey,
  maskMcpAggregationVersion,
  maskPatToken,
} from './mask-credentials.ts';
import {
  maskAppMeta,
  maskAggregateExpiryNoticeState,
  maskAuthSession,
  maskHostAlertState,
  maskMcpAggregateExpiryNoticeState,
  maskMonitorMaintenanceNotifyState,
  maskResourceChangeNotifyState,
  maskSchemaMigration,
  maskServiceCertNoticeState,
} from './mask-bookkeeping.ts';
import {
  maskAiWorkbenchAgent,
  maskAiWorkbenchCapability,
  maskAiWorkbenchConversation,
  maskAiWorkbenchKnowledgeChunk,
  maskAiWorkbenchMessage,
  maskAiWorkbenchProposal,
  maskAiWorkbenchTrigger,
  maskAiWorkbenchOutput,
  maskAiTriggerDeliveryRecord,
  maskAiWorkbenchRun,
  maskAiWorkbenchRunEvent,
  maskAiWorkbenchExternalGrant,
} from './mask-ai-workbench.ts';
import { maskAiRequestSample } from './mask-ai-samples.ts';
import { maskHostPlugin, maskHostPluginConfig, maskHostPluginVersion } from './mask-plugins.ts';
import {
  maskMonitorMaintenanceWindow,
  maskStatusPageEvent,
  maskStatusPageEventUpdate,
} from './mask-status-events.ts';
import {
  maskSubscriptionNodeStats,
  maskSubscriptionNodeStatsState,
  maskSubscriptionSpeedtestResult,
} from './mask-subscription-stats.ts';
import {
  maskBookSourceCheck,
  maskBookSourceCheckRun,
  maskHolidayCache,
  maskHolidayFetchState,
  maskSubscriptionAccessToken,
  maskSubscriptionContentCache,
  maskSubscriptionCheck,
  maskSubscriptionState,
  maskTvboxCheck,
  maskTvboxCheckRun,
  maskTvboxLiveChannel,
} from './mask-subscriptions-checks.ts';

type SqlRow = Record<string, SQLOutputValue>;
type ColumnRow = { name: string; [key: string]: unknown };
type Masker = (row: Record<string, unknown>, ctx: MaskContext) => MaskOutput;

interface TableStats {
  rows: number;
  columns_masked: number;
  values_replaced: number;
  values_cleared: number;
  values_regenerated: number;
  notes: string[];
}

interface MaskContext {
  consistency: ReturnType<typeof buildConsistency>;
  classes: Record<string, number>;
  tables: Record<string, TableStats>;
  allowedClears: Record<string, number>;
  encrypt(plain: unknown): string;
  bumpClass(name: string, count?: number): void;
  note(table: string, message: unknown): void;
  allowedClear(columnKey: string): void;
  ensureTable(table: string): void;
  record(table: string, output: MaskOutput): void;
}

export const MASKERS: Record<string, Masker> = {
  ai_workbench_triggers: maskAiWorkbenchTrigger,
  ai_trigger_delivery_records: maskAiTriggerDeliveryRecord,
  ai_workbench_outputs: maskAiWorkbenchOutput,
  ai_workbench_external_mcp_grants: maskAiWorkbenchExternalGrant,
  settings: maskSettings,
  app_meta: maskAppMeta,
  auth_sessions: maskAuthSession,
  schema_migrations: maskSchemaMigration,
  resources: maskResources,
  resource_versions: maskResourceVersions,
  aggregates: maskAggregates,
  aggregate_versions: maskAggregateVersions,
  aggregate_access_keys: maskAggregateAccessKey,
  ai_upstream_keys: maskAiUpstreamKeys,
  ai_usage_counters: maskAiUsageCounters,
  aggregate_tvbox_cache: maskAggregateTvboxCache,
  subscription_content_cache: maskSubscriptionContentCache,
  subscription_states: maskSubscriptionState,
  subscription_access_tokens: maskSubscriptionAccessToken,
  subscription_checks: maskSubscriptionCheck,
  subscription_node_stats: maskSubscriptionNodeStats,
  subscription_node_stats_state: maskSubscriptionNodeStatsState,
  subscription_speedtest_results: maskSubscriptionSpeedtestResult,
  book_source_checks: maskBookSourceCheck,
  book_source_check_runs: maskBookSourceCheckRun,
  tvbox_checks: maskTvboxCheck,
  tvbox_check_runs: maskTvboxCheckRun,
  tvbox_live_channels: maskTvboxLiveChannel,
  notification_channels: maskNotificationChannel,
  notification_deliveries: maskNotificationDelivery,
  notification_event_state: maskNotificationEventState,
  holiday_cache: maskHolidayCache,
  holiday_fetch_state: maskHolidayFetchState,
  hosts: maskHost,
  host_samples: maskHostSample,
  host_install_links: maskHostInstallLink,
  host_alert_state: maskHostAlertState,
  service_monitors: maskServiceMonitor,
  service_heartbeats: maskServiceHeartbeat,
  service_cert_notice_state: maskServiceCertNoticeState,
  monitor_maintenance_windows: maskMonitorMaintenanceWindow,
  monitor_maintenance_notify_state: maskMonitorMaintenanceNotifyState,
  status_page_events: maskStatusPageEvent,
  status_page_event_updates: maskStatusPageEventUpdate,
  resource_change_notify_state: maskResourceChangeNotifyState,
  aggregate_expiry_notice_state: maskAggregateExpiryNoticeState,
  mcp_aggregate_expiry_notice_state: maskMcpAggregateExpiryNoticeState,
  pat_tokens: maskPatToken,
  ai_request_samples: maskAiRequestSample,
  host_plugins: maskHostPlugin,
  host_plugin_versions: maskHostPluginVersion,
  host_plugin_configs: maskHostPluginConfig,
  ai_workbench_capabilities: maskAiWorkbenchCapability,
  ai_workbench_agents: maskAiWorkbenchAgent,
  ai_workbench_conversations: maskAiWorkbenchConversation,
  ai_workbench_runs: maskAiWorkbenchRun,
  ai_workbench_messages: maskAiWorkbenchMessage,
  ai_workbench_run_events: maskAiWorkbenchRunEvent,
  ai_workbench_proposals: maskAiWorkbenchProposal,
  ai_workbench_knowledge_chunks: maskAiWorkbenchKnowledgeChunk,
  access_logs: maskAccessLog,
  audit_logs: maskAuditLog,
  mcp_servers: maskMcpServer,
  mcp_profiles: maskMcpProfile,
  mcp_profile_tools: maskMcpProfileTool,
  mcp_tool_prefs: maskMcpToolPref,
  mcp_tokens: maskMcpToken,
  mcp_aggregations: maskMcpAggregation,
  mcp_aggregation_servers: maskMcpAggregationServer,
  mcp_aggregation_tools: maskMcpAggregationTool,
  mcp_aggregation_versions: maskMcpAggregationVersion,
  mcp_tool_cache: maskMcpToolCache,
};

function newTableStats(): TableStats {
  return {
    rows: 0,
    columns_masked: 0,
    values_replaced: 0,
    values_cleared: 0,
    values_regenerated: 0,
    notes: [],
  };
}

export function createMaskContext({
  key,
  consistency,
}: {
  key: Buffer;
  consistency: ReturnType<typeof buildConsistency>;
}) {
  const classes: Record<string, number> = {};
  const tables: Record<string, TableStats> = {};
  const allowedClears: Record<string, number> = {};
  const stats = (table: string) => {
    if (!tables[table]) tables[table] = newTableStats();
    return tables[table];
  };
  return {
    consistency,
    classes,
    tables,
    allowedClears,
    encrypt: (plain: unknown) => encryptWithKey(key, plain),
    bumpClass(name: string, count = 1) {
      classes[name] = (classes[name] || 0) + count;
    },
    note(table: string, message: unknown) {
      stats(table).notes.push(String(message));
    },
    allowedClear(columnKey: string) {
      allowedClears[columnKey] = (allowedClears[columnKey] || 0) + 1;
    },
    ensureTable(table: string) {
      stats(table);
    },
    record(table: string, output: MaskOutput) {
      const entry = stats(table);
      const columns = Object.keys(output.actions);
      entry.columns_masked += columns.length;
      for (const column of columns) {
        const action = String(output.actions[column]);
        if (action === 'C') entry.values_cleared += 1;
        else {
          entry.values_replaced += 1;
          if (action.includes('R')) entry.values_regenerated += 1;
        }
      }
    },
  };
}

function quoteIdent(name: unknown): string {
  return `"${String(name).replace(/"/g, '""')}"`;
}

function tableColumnInfo(db: Database, table: string): ColumnRow[] {
  return db.prepare(`PRAGMA table_info(${quoteIdent(table)})`).all() as ColumnRow[];
}

function undeclaredColumns(db: Database, table: string) {
  const expected = expectedColumnSet(table);
  return tableColumnInfo(db, table)
    .filter((info) => !expected.has(info.name))
    .map((info) => ({ ...info, cleared: clearValueForColumn(info) }));
}

/** 未声明列不信任任何默认处理：一律清空并计数（B4 fail-closed）。 */
function clearUndeclared(
  row: SqlRow,
  out: MaskOutput,
  ctx: MaskContext,
  table: string,
  undeclared: ColumnRow[],
) {
  for (const info of undeclared) {
    const current = row[info.name];
    if (current === null || current === undefined) continue;
    out.set[info.name] = info.cleared;
    out.actions[info.name] = 'C';
    ctx.allowedClear(`${table}.${info.name}`);
    ctx.note(table, `未声明列 ${info.name} 已清空`);
    ctx.bumpClass('undeclared_column');
  }
}

function guardResidual(row: SqlRow, out: MaskOutput, ctx: MaskContext) {
  for (const [column, value] of Object.entries(row)) {
    if (column === '__rowid' || out.set[column] !== undefined) continue;
    if (typeof value !== 'string') continue;
    if (looksLikeV1Ciphertext(value)) {
      ctx.bumpClass('v1_ciphertext');
      out.set[column] = ctx.encrypt(`fixture-opaque-${column}`);
      out.actions[column] = 'E';
    } else if (value.startsWith('scrypt$')) {
      ctx.bumpClass('password_hash');
      out.set[column] = '';
      out.actions[column] = 'C';
    }
  }
}

function applyRow(db: Database, table: string, columns: Set<string>, row: SqlRow, out: MaskOutput) {
  const entries = Object.entries(out.set).filter(([column]) => columns.has(column));
  if (!entries.length) return;
  const assignments = entries.map(([column]) => `${quoteIdent(column)} = ?`).join(', ');
  // SQL 绑定值边界：值来自脱敏器输出，SQLite 自身负责拒绝不支持的类型。
  const values = entries.map(([, value]) => value) as SQLInputValue[];
  db.prepare(`UPDATE ${quoteIdent(table)} SET ${assignments} WHERE rowid = ?`).run(
    ...values,
    row.__rowid,
  );
}

export function maskDatabase({ db, key }: { db: Database; key: Buffer }) {
  assertMatrixCoverage();
  const consistency = buildConsistency(db);
  const ctx = createMaskContext({ key, consistency });
  db.exec('BEGIN');
  // 父键重映射（如 host_plugins.id 三表同映射）需要延后外键到 COMMIT 统一校验；
  // 约束本身不放宽，事务提交时仍全量校验（与迁移 runner 同一模式）。
  db.exec('PRAGMA defer_foreign_keys = ON');
  try {
    for (const table of TABLE_NAMES) {
      // 脱敏器注册表边界：与迁移全链等长的脱敏器均返回 newOutput() 形状（set/actions）。
      const masker = MASKERS[table];
      if (!masker) throw new Error(`missing masker for table ${table}`);
      ctx.ensureTable(table);
      const info = tableColumnInfo(db, table);
      const columns = new Set(info.map((row) => row.name));
      const undeclared = undeclaredColumns(db, table);
      if (undeclared.length) {
        ctx.note(table, `发现 ${undeclared.length} 个未声明列，按 fail-closed 清空`);
      }
      const rows = db.prepare(`SELECT rowid AS __rowid, * FROM ${quoteIdent(table)}`).all();
      for (const row of rows) {
        const out = masker(row, ctx);
        clearUndeclared(row, out, ctx, table, undeclared);
        guardResidual(row, out, ctx);
        ctx.record(table, out);
        applyRow(db, table, columns, row, out);
        ctx.tables[table].rows += 1;
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return { classes: ctx.classes, tables: ctx.tables, allowedClears: ctx.allowedClears };
}
