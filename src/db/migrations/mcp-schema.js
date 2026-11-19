import { MCP_SCHEMA_SQL } from '../../infra/schema/mcp.js';
import { db, dbLogger } from '../connection.js';
import { getSetting, setSetting } from '../settings-store.js';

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

export function createMcpSchema() {
  db.exec(MCP_SCHEMA_SQL);
}

function tableExists(name) {
  return Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name),
  );
}

function tableColumns(name) {
  return db
    .prepare(`PRAGMA table_info(${name})`)
    .all()
    .map((row) => row.name);
}

export function migrateMcpSchema() {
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
  dbLogger.info('已按 1.32.0 重建 MCP 表（旧 MCP 配置与 Token 不迁移）');
  return { rebuilt: true };
}

/* 聚合配置最初只有 Sub-Store 一种类型；新增 kind/config 时保持旧数据默认值。 */
export function ensureColumn(table, column, definition) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!columns.some((item) => item.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}
