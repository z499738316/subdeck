/*
 * B5b MCP DB 行访问（注入 3.0 db 连接）：参数绑定、静态 SQL，不触碰旧 db 单例。
 * 查询组按实体拆成顶层工厂，createMcpRepository 只做组装；SQL 与绑定保持逐字一致。
 */
import type { PlatformDatabase, SqlRow } from '../../../types/db.js';

/** SQL 绑定值（与 SQLInputValue 同形的本地窄化，避免顶层再引入 node 内置）。 */
type SqlParam = string | number | bigint | null;

/** mcp_servers 行（SQL 行 → 本地行接口，只在查询边界断言；列与 SQL 一一对应）。 */
export interface McpServerRow extends SqlRow {
  id: number;
  name: string;
  slug: string;
  transport: string;
  config_cipher: string | null;
  host: string | null;
  enabled: number;
  direct_enabled: number;
  builtin: number;
  locked: number;
  last_check_status: string | null;
  last_check_at: string | null;
  last_error: string | null;
  last_error_code: string | null;
  created_at: string;
  updated_at: string;
}

/** mcp_aggregations 行。 */
export interface McpAggregationRow extends SqlRow {
  id: number;
  name: string;
  slug: string;
  description: string | null;
  enabled: number;
  expires_at: string | null;
  revision: number;
  created_at: string;
  updated_at: string;
}

/** mcp_aggregation_servers 行（聚合内成员 MCP）。 */
export interface McpAggregationServerRow extends SqlRow {
  id: number;
  aggregation_id: number;
  name: string;
  slug: string;
  transport: string;
  config_cipher: string | null;
  host: string | null;
  enabled: number;
  last_check_status: string | null;
  last_check_at: string | null;
  last_error: string | null;
  last_error_code: string | null;
  created_at: string;
  updated_at: string;
}

/** mcp_tokens 行；token_hash/token_prefix 只读，绝不导出明文。 */
export interface McpTokenRow extends SqlRow {
  id: number;
  name: string;
  endpoint_type: string;
  endpoint_id: number;
  profile: string;
  token_hash: string;
  token_prefix: string;
  scopes: string | null;
  tool_scope: string | null;
  rate_limit: number;
  expires_at: string | null;
  revoked_at: string | null;
  last_used_at: string | null;
  enabled: number;
  created_at: string;
}

/** mcp_tool_cache 行（派生数据，可整体重建）。 */
export interface McpToolCacheRow extends SqlRow {
  server_kind: string;
  server_id: number;
  tools_json: string | null;
  tool_count: number;
  last_seen_at: string | null;
  last_error: string | null;
}

/** mcp_tool_prefs 行（资源/内置工具开关）。 */
export interface McpToolPrefRow extends SqlRow {
  server_id: number;
  tool_name: string;
  enabled: number;
}

/** mcp_tool_prefs 带版本列投影（外部 MCP 状态指纹用，只读）。 */
export interface McpToolPrefVersionRow extends SqlRow {
  tool_name: string;
  enabled: number;
  updated_at: string;
}

/** mcp_aggregation_tools 行（聚合成员工具开关）。 */
export interface McpAggregationToolRow extends SqlRow {
  aggregation_id: number;
  server_id: number;
  tool_name: string;
  enabled: number;
}

/** mcp_profiles 行。 */
export interface McpProfileRow extends SqlRow {
  id: number;
  key: string;
  name: string;
  description: string;
  readonly: number;
}

/** mcp_tokens 状态列的只读投影（tokenCounts 统计用）。 */
export interface McpTokenStatusRow extends SqlRow {
  revoked_at: string | null;
  enabled: number;
  expires_at: string | null;
}

/** 批量撤销 Token 时只读取 id。 */
export interface McpTokenIdRow extends SqlRow {
  id: number;
}

/** 内置 Token 摘要只读投影（不含 token_hash）。 */
export interface McpBuiltinTokenRow extends SqlRow {
  id: number;
  name: string;
  endpoint_type: string;
  endpoint_id: number;
  token_prefix: string;
  profile: string;
  revoked_at: string | null;
  enabled: number;
  expires_at: string | null;
}

/** mcp_tool_prefs 单列投影。 */
export interface McpToolNameRow extends SqlRow {
  tool_name: string;
}

/** audit_logs 聚合投影：工具名与最近使用时间。 */
export interface McpToolUseRow extends SqlRow {
  tool: string | null;
  usedAt: string | null;
}

/** mcp_tokens profile 列投影（内置 Token 影响面统计）。 */
export interface McpTokenProfileRow extends SqlRow {
  profile: string;
}

/** 设置读取的单列投影。 */
export interface SettingValueRow extends SqlRow {
  value: string | null;
}

/** 静态 SQL 单行查询：行形状由调用边界声明（`as T` 仅此一处 seam）。 */
type OneQuery = <T extends SqlRow = SqlRow>(sql: string, ...params: SqlParam[]) => T | null;
/** 静态 SQL 多行查询。 */
type AllQuery = <T extends SqlRow = SqlRow>(sql: string, ...params: SqlParam[]) => T[];

function slugQueries(one: OneQuery) {
  return {
    resourceSlugExists: (slug: string, excludeId: number | null = null) =>
      Boolean(one('SELECT id FROM mcp_servers WHERE slug = ? AND id <> ?', slug, excludeId ?? -1)),
    aggregationSlugExists: (slug: string, excludeId: number | null = null) =>
      Boolean(
        one('SELECT id FROM mcp_aggregations WHERE slug = ? AND id <> ?', slug, excludeId ?? -1),
      ),
    memberSlugExists: (aggregationId: unknown, slug: string, excludeId: number | null = null) =>
      Boolean(
        one(
          'SELECT id FROM mcp_aggregation_servers WHERE aggregation_id = ? AND slug = ? AND id <> ?',
          Number(aggregationId),
          slug,
          excludeId ?? -1,
        ),
      ),
  };
}

function resourceQueries(one: OneQuery, all: AllQuery) {
  return {
    listResourceRows: () => all<McpServerRow>('SELECT * FROM mcp_servers ORDER BY id ASC'),
    getResourceRow: (id: unknown) => {
      const numeric = Number(id);
      return Number.isInteger(numeric) && numeric > 0
        ? one<McpServerRow>('SELECT * FROM mcp_servers WHERE id = ?', numeric)
        : null;
    },
    getResourceBySlug: (slug: unknown) =>
      one<McpServerRow>('SELECT * FROM mcp_servers WHERE slug = ?', String(slug || '')),
  };
}

function aggregationQueries(one: OneQuery, all: AllQuery) {
  return {
    listAggregationRows: () =>
      all<McpAggregationRow>('SELECT * FROM mcp_aggregations ORDER BY id ASC'),
    getAggregationRow: (id: unknown) => {
      const numeric = Number(id);
      return Number.isInteger(numeric) && numeric > 0
        ? one<McpAggregationRow>('SELECT * FROM mcp_aggregations WHERE id = ?', numeric)
        : null;
    },
    getAggregationBySlug: (slug: unknown) =>
      one<McpAggregationRow>('SELECT * FROM mcp_aggregations WHERE slug = ?', String(slug || '')),
  };
}

function memberQueries(one: OneQuery, all: AllQuery) {
  return {
    listMemberRows: (aggregationId: unknown) =>
      all<McpAggregationServerRow>(
        'SELECT * FROM mcp_aggregation_servers WHERE aggregation_id = ? ORDER BY id ASC',
        Number(aggregationId),
      ),
    getMemberRow: (aggregationId: unknown, serverId: unknown) =>
      one<McpAggregationServerRow>(
        'SELECT * FROM mcp_aggregation_servers WHERE aggregation_id = ? AND id = ?',
        Number(aggregationId),
        Number(serverId),
      ),
    getMemberBySlug: (aggregationId: unknown, slug: unknown) =>
      one<McpAggregationServerRow>(
        'SELECT * FROM mcp_aggregation_servers WHERE aggregation_id = ? AND slug = ?',
        Number(aggregationId),
        String(slug || ''),
      ),
  };
}

function cacheQueries(db: PlatformDatabase, one: OneQuery) {
  return {
    getToolCache: (serverKind: unknown, serverId: unknown) =>
      one<McpToolCacheRow>(
        'SELECT * FROM mcp_tool_cache WHERE server_kind = ? AND server_id = ?',
        String(serverKind),
        Number(serverId),
      ),
    deleteToolCache: (serverKind: unknown, serverId: unknown) =>
      db
        .prepare('DELETE FROM mcp_tool_cache WHERE server_kind = ? AND server_id = ?')
        .run(String(serverKind), Number(serverId)),
  };
}

function prefQueries(db: PlatformDatabase, all: AllQuery) {
  return {
    deleteMemberToolPrefs: (aggregationId: unknown, serverId: unknown) =>
      db
        .prepare('DELETE FROM mcp_aggregation_tools WHERE aggregation_id = ? AND server_id = ?')
        .run(Number(aggregationId), Number(serverId)),
    deleteResourceToolPrefs: (serverId: unknown) =>
      db.prepare('DELETE FROM mcp_tool_prefs WHERE server_id = ?').run(Number(serverId)),
    listResourceToolPrefs: (serverId: unknown) =>
      all<McpToolPrefRow>(
        'SELECT tool_name, enabled FROM mcp_tool_prefs WHERE server_id = ?',
        Number(serverId),
      ),
    /** 外部 MCP 状态指纹只读投影：enabled + updated_at（不写库、不触碰其它列）。 */
    listResourceToolPrefVersions: (serverId: unknown) =>
      all<McpToolPrefVersionRow>(
        'SELECT tool_name, enabled, updated_at FROM mcp_tool_prefs WHERE server_id = ?',
        Number(serverId),
      ),
    listAggregationToolPrefs: (aggregationId: unknown) =>
      all<McpAggregationToolRow>(
        'SELECT server_id, tool_name, enabled FROM mcp_aggregation_tools WHERE aggregation_id = ?',
        Number(aggregationId),
      ),
  };
}

function settingQueries(db: PlatformDatabase, one: OneQuery) {
  return {
    listSettingsValue: (key: unknown) =>
      one<SettingValueRow>('SELECT value FROM settings WHERE key = ?', String(key)),
    upsertSetting: (key: unknown, value: unknown) =>
      db
        .prepare(
          `INSERT INTO settings (key, value) VALUES (?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        )
        .run(String(key), String(value)),
  };
}

export function createMcpRepository(db: PlatformDatabase) {
  if (!db || typeof db.prepare !== 'function') throw new Error('createMcpRepository 需要 db');

  const one = <T extends SqlRow = SqlRow>(sql: string, ...params: SqlParam[]): T | null =>
    (db.prepare(sql).get(...params) as T | undefined) || null;
  const all = <T extends SqlRow = SqlRow>(sql: string, ...params: SqlParam[]): T[] =>
    db.prepare(sql).all(...params) as T[];

  return {
    db,
    ...slugQueries(one),
    ...resourceQueries(one, all),
    ...aggregationQueries(one, all),
    ...memberQueries(one, all),
    ...cacheQueries(db, one),
    ...prefQueries(db, all),
    ...settingQueries(db, one),
    transaction<T>(fn: () => T): T {
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = fn();
        db.exec('COMMIT');
        return result;
      } catch (err) {
        try {
          db.exec('ROLLBACK');
        } catch {
          /* ignore */
        }
        throw err;
      }
    },
  };
}

/** 仓库对象类型（由工厂推断；跨文件 `import type` 使用）。 */
export type McpRepository = ReturnType<typeof createMcpRepository>;
