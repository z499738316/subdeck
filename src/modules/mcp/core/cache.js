/**
 * MCP 工具缓存与刷新/ensure（S6-3 自 src/mcp.js 原样移出，owner=src/mcp.js）。
 *
 * 刷新统一经 fetchUpstreamTools(upstreamRow(row))，不绕过 mcp-upstream 的
 * SSRF/协议防护；ensure* 失败返回旧缓存不抛错，过期后台刷新带 .catch。
 */
import { db } from '../../../db.js';
import { HttpError } from '../../../errors.js';
import { fetchUpstreamTools } from '../../../mcp-upstream.js';
import { MCP_CACHE_BUDGET_MS, MCP_CACHE_TTL_MS, upstreamRow } from './config.js';
import { getAggregationServerRow, getMcpResourceRow } from './rows.js';
import { nowIso } from './shared.js';

export function getToolCache(serverKind, serverId) {
  const row = db
    .prepare('SELECT * FROM mcp_tool_cache WHERE server_kind = ? AND server_id = ?')
    .get(serverKind, Number(serverId));
  if (!row) return null;
  let tools;
  try {
    const parsed = JSON.parse(row.tools_json || '[]');
    tools = Array.isArray(parsed) ? parsed : [];
  } catch {
    tools = [];
  }
  return {
    serverKind: row.server_kind,
    serverId: Number(row.server_id),
    tools,
    toolCount: Number(row.tool_count) || tools.length,
    lastSeenAt: row.last_seen_at || '',
    lastError: row.last_error || '',
  };
}

export function saveToolCache(serverKind, serverId, { tools, error = '', truncated = false } = {}) {
  const now = nowIso();
  const list = Array.isArray(tools) ? tools : [];
  db.prepare(
    `INSERT INTO mcp_tool_cache (server_kind, server_id, tools_json, tool_count, last_seen_at, last_error)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(server_kind, server_id) DO UPDATE SET
       tools_json = excluded.tools_json,
       tool_count = excluded.tool_count,
       last_seen_at = excluded.last_seen_at,
       last_error = excluded.last_error`,
  ).run(
    serverKind,
    Number(serverId),
    JSON.stringify(list),
    list.length,
    now,
    truncated ? 'tool_limit_exceeded' : error,
  );
  return getToolCache(serverKind, serverId);
}

export function deleteToolCache(serverKind, serverId) {
  db.prepare('DELETE FROM mcp_tool_cache WHERE server_kind = ? AND server_id = ?').run(
    serverKind,
    Number(serverId),
  );
}

export function isToolCacheStale(cache) {
  if (!cache) return true;
  const seen = new Date(cache.lastSeenAt || 0).getTime();
  return !Number.isFinite(seen) || Date.now() - seen > MCP_CACHE_TTL_MS;
}

async function refreshCacheFor(row, { kind, id, budgetMs = MCP_CACHE_BUDGET_MS }) {
  const result = await fetchUpstreamTools(upstreamRow(row), { budgetMs });
  saveToolCache(kind, id, { tools: result.tools, truncated: result.truncated });
  return result;
}

export async function refreshResourceTools(id, options = {}) {
  const row = getMcpResourceRow(id);
  if (!row) throw new HttpError(404, 'MCP 服务器不存在', { code: 'not_found' });
  return refreshCacheFor(row, { kind: 'resource', id: Number(id), ...options });
}

export async function refreshAggregationServerTools(aggregationId, serverId, options = {}) {
  const row = getAggregationServerRow(aggregationId, serverId);
  if (!row) throw new HttpError(404, '聚合内 MCP 不存在', { code: 'not_found' });
  return refreshCacheFor(row, {
    kind: 'aggregation_server',
    id: Number(serverId),
    ...options,
  });
}

export async function ensureResourceTools(id, { force = false } = {}) {
  const row = getMcpResourceRow(id);
  if (!row) throw new HttpError(404, 'MCP 服务器不存在', { code: 'not_found' });
  let cache = getToolCache('resource', Number(id));
  if (force || !cache) {
    try {
      await refreshResourceTools(id);
      cache = getToolCache('resource', Number(id));
    } catch {
      cache = cache || getToolCache('resource', Number(id));
    }
  } else if (isToolCacheStale(cache)) {
    // 返回旧缓存，后台刷新。
    refreshResourceTools(id).catch(() => null);
  }
  return cache;
}

export async function ensureAggregationServerTools(
  aggregationId,
  serverId,
  { force = false } = {},
) {
  let cache = getToolCache('aggregation_server', Number(serverId));
  if (force || !cache) {
    try {
      await refreshAggregationServerTools(aggregationId, serverId);
      cache = getToolCache('aggregation_server', Number(serverId));
    } catch {
      cache = cache || getToolCache('aggregation_server', Number(serverId));
    }
  } else if (isToolCacheStale(cache)) {
    refreshAggregationServerTools(aggregationId, serverId).catch(() => null);
  }
  return cache;
}
