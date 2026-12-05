/*
 * B5b MCP DB 行访问（注入 3.0 db 连接）：参数绑定、静态 SQL，不触碰旧 db 单例。
 * 查询组按实体拆成顶层工厂，createMcpRepository 只做组装；SQL 与绑定保持逐字一致。
 */
function slugQueries(one) {
  return {
    resourceSlugExists: (slug, excludeId = null) =>
      Boolean(one('SELECT id FROM mcp_servers WHERE slug = ? AND id <> ?', slug, excludeId ?? -1)),
    aggregationSlugExists: (slug, excludeId = null) =>
      Boolean(
        one('SELECT id FROM mcp_aggregations WHERE slug = ? AND id <> ?', slug, excludeId ?? -1),
      ),
    memberSlugExists: (aggregationId, slug, excludeId = null) =>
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

function resourceQueries(one, all) {
  return {
    listResourceRows: () => all('SELECT * FROM mcp_servers ORDER BY id ASC'),
    getResourceRow: (id) => {
      const numeric = Number(id);
      return Number.isInteger(numeric) && numeric > 0
        ? one('SELECT * FROM mcp_servers WHERE id = ?', numeric)
        : null;
    },
    getResourceBySlug: (slug) =>
      one('SELECT * FROM mcp_servers WHERE slug = ?', String(slug || '')),
  };
}

function aggregationQueries(one, all) {
  return {
    listAggregationRows: () => all('SELECT * FROM mcp_aggregations ORDER BY id ASC'),
    getAggregationRow: (id) => {
      const numeric = Number(id);
      return Number.isInteger(numeric) && numeric > 0
        ? one('SELECT * FROM mcp_aggregations WHERE id = ?', numeric)
        : null;
    },
    getAggregationBySlug: (slug) =>
      one('SELECT * FROM mcp_aggregations WHERE slug = ?', String(slug || '')),
  };
}

function memberQueries(one, all) {
  return {
    listMemberRows: (aggregationId) =>
      all(
        'SELECT * FROM mcp_aggregation_servers WHERE aggregation_id = ? ORDER BY id ASC',
        Number(aggregationId),
      ),
    getMemberRow: (aggregationId, serverId) =>
      one(
        'SELECT * FROM mcp_aggregation_servers WHERE aggregation_id = ? AND id = ?',
        Number(aggregationId),
        Number(serverId),
      ),
    getMemberBySlug: (aggregationId, slug) =>
      one(
        'SELECT * FROM mcp_aggregation_servers WHERE aggregation_id = ? AND slug = ?',
        Number(aggregationId),
        String(slug || ''),
      ),
  };
}

function cacheQueries(db, one) {
  return {
    getToolCache: (serverKind, serverId) =>
      one(
        'SELECT * FROM mcp_tool_cache WHERE server_kind = ? AND server_id = ?',
        String(serverKind),
        Number(serverId),
      ),
    deleteToolCache: (serverKind, serverId) =>
      db
        .prepare('DELETE FROM mcp_tool_cache WHERE server_kind = ? AND server_id = ?')
        .run(String(serverKind), Number(serverId)),
  };
}

function prefQueries(db, all) {
  return {
    deleteMemberToolPrefs: (aggregationId, serverId) =>
      db
        .prepare('DELETE FROM mcp_aggregation_tools WHERE aggregation_id = ? AND server_id = ?')
        .run(Number(aggregationId), Number(serverId)),
    deleteResourceToolPrefs: (serverId) =>
      db.prepare('DELETE FROM mcp_tool_prefs WHERE server_id = ?').run(Number(serverId)),
    listResourceToolPrefs: (serverId) =>
      all('SELECT tool_name, enabled FROM mcp_tool_prefs WHERE server_id = ?', Number(serverId)),
    listAggregationToolPrefs: (aggregationId) =>
      all(
        'SELECT server_id, tool_name, enabled FROM mcp_aggregation_tools WHERE aggregation_id = ?',
        Number(aggregationId),
      ),
  };
}

function settingQueries(db, one) {
  return {
    listSettingsValue: (key) => one('SELECT value FROM settings WHERE key = ?', String(key)),
    upsertSetting: (key, value) =>
      db
        .prepare(
          `INSERT INTO settings (key, value) VALUES (?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        )
        .run(String(key), String(value)),
  };
}

export function createMcpRepository(db) {
  if (!db || typeof db.prepare !== 'function') throw new Error('createMcpRepository 需要 db');

  const one = (sql, ...params) => db.prepare(sql).get(...params) || null;
  const all = (sql, ...params) => db.prepare(sql).all(...params);

  return {
    db,
    ...slugQueries(one),
    ...resourceQueries(one, all),
    ...aggregationQueries(one, all),
    ...memberQueries(one, all),
    ...cacheQueries(db, one),
    ...prefQueries(db, all),
    ...settingQueries(db, one),
    transaction(fn) {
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
