/* MCP 表结构 DDL：由 src/db.js 在启动时幂等执行。 */
export const MCP_SCHEMA_SQL = `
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
      last_error_code   TEXT NOT NULL DEFAULT '',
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
      expires_at  TEXT,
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
      last_error_code   TEXT NOT NULL DEFAULT '',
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
  `;
