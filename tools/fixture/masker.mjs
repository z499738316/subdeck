// 表级脱敏调度：逐行取新值、按 rowid 回写、汇总统计，并做密文/口令兜底。
import { TABLE_NAMES } from './constants.mjs';
import { assertMatrixCoverage, clearValueForColumn, expectedColumnSet } from './column-policy.mjs';
import { encryptWithKey, looksLikeV1Ciphertext } from './crypto.mjs';
import { buildConsistency } from './consistency.mjs';
import {
  maskAggregateTvboxCache,
  maskAggregateVersions,
  maskAggregates,
} from './mask-aggregates.mjs';
import {
  maskAuditLog,
  maskAccessLog,
  maskNotificationChannel,
  maskNotificationDelivery,
  maskNotificationEventState,
} from './mask-notifications-logs.mjs';
import { maskFamilyService, maskFamilyServiceCheck } from './mask-family.mjs';
import {
  maskHost,
  maskHostInstallLink,
  maskHostSample,
  maskServiceHeartbeat,
  maskServiceMonitor,
} from './mask-monitor.mjs';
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
} from './mask-mcp.mjs';
import {
  maskAiUpstreamKeys,
  maskAiUsageCounters,
  maskResourceVersions,
  maskResources,
  maskSettings,
} from './mask-settings-resources.mjs';
import {
  maskBookSourceCheck,
  maskBookSourceCheckRun,
  maskHolidayCache,
  maskHolidayFetchState,
  maskSubscriptionAccessToken,
  maskSubscriptionContentCache,
  maskSubscriptionCheck,
  maskSubscriptionState,
  maskTvboxCache,
  maskTvboxCheck,
  maskTvboxCheckRun,
  maskTvboxLiveChannel,
} from './mask-subscriptions-checks.mjs';

export const MASKERS = {
  settings: maskSettings,
  resources: maskResources,
  resource_versions: maskResourceVersions,
  aggregates: maskAggregates,
  aggregate_versions: maskAggregateVersions,
  ai_upstream_keys: maskAiUpstreamKeys,
  ai_usage_counters: maskAiUsageCounters,
  tvbox_cache: maskTvboxCache,
  aggregate_tvbox_cache: maskAggregateTvboxCache,
  subscription_content_cache: maskSubscriptionContentCache,
  subscription_states: maskSubscriptionState,
  subscription_access_tokens: maskSubscriptionAccessToken,
  subscription_checks: maskSubscriptionCheck,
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
  family_services: maskFamilyService,
  family_service_checks: maskFamilyServiceCheck,
  hosts: maskHost,
  host_samples: maskHostSample,
  host_install_links: maskHostInstallLink,
  service_monitors: maskServiceMonitor,
  service_heartbeats: maskServiceHeartbeat,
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
  mcp_tool_cache: maskMcpToolCache,
};

function newTableStats() {
  return {
    rows: 0,
    columns_masked: 0,
    values_replaced: 0,
    values_cleared: 0,
    values_regenerated: 0,
    notes: [],
  };
}

export function createMaskContext({ key, consistency }) {
  const classes = {};
  const tables = {};
  const allowedClears = {};
  const stats = (table) => {
    if (!tables[table]) tables[table] = newTableStats();
    return tables[table];
  };
  return {
    consistency,
    classes,
    tables,
    allowedClears,
    encrypt: (plain) => encryptWithKey(key, plain),
    bumpClass(name, count = 1) {
      classes[name] = (classes[name] || 0) + count;
    },
    note(table, message) {
      stats(table).notes.push(String(message));
    },
    allowedClear(columnKey) {
      allowedClears[columnKey] = (allowedClears[columnKey] || 0) + 1;
    },
    ensureTable(table) {
      stats(table);
    },
    record(table, output) {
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

function quoteIdent(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

function tableColumnInfo(db, table) {
  return db.prepare(`PRAGMA table_info(${quoteIdent(table)})`).all();
}

function undeclaredColumns(db, table) {
  const expected = expectedColumnSet(table);
  return tableColumnInfo(db, table)
    .filter((info) => !expected.has(info.name))
    .map((info) => ({ ...info, cleared: clearValueForColumn(info) }));
}

/** 未声明列不信任任何默认处理：一律清空并计数（B4 fail-closed）。 */
function clearUndeclared(row, out, ctx, table, undeclared) {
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

function guardResidual(row, out, ctx) {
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

function applyRow(db, table, columns, row, out) {
  const entries = Object.entries(out.set).filter(([column]) => columns.has(column));
  if (!entries.length) return;
  const assignments = entries.map(([column]) => `${quoteIdent(column)} = ?`).join(', ');
  const values = entries.map(([, value]) => value);
  db.prepare(`UPDATE ${quoteIdent(table)} SET ${assignments} WHERE rowid = ?`).run(
    ...values,
    row.__rowid,
  );
}

export function maskDatabase({ db, key }) {
  assertMatrixCoverage();
  const consistency = buildConsistency(db);
  const ctx = createMaskContext({ key, consistency });
  db.exec('BEGIN');
  try {
    for (const table of TABLE_NAMES) {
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
