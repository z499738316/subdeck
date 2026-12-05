/*
 * B5b MCP 工具缓存（注入 db/crypto/upstream/clock）：刷新统一走注入上游工厂，
 * 保留旧语义——ensure 失败返回旧缓存不抛错，过期后台刷新，缓存表是派生数据。
 * 服务工厂只组装 ctx，读写函数在模块顶层复用。
 */
import { HttpError } from '../../../infra/errors.js';
import { MCP_CACHE_BUDGET_MS, MCP_CACHE_TTL_MS } from './constants.js';
import { upstreamRowOf } from './config.js';

function parseTools(row) {
  if (!row) return null;
  try {
    const parsed = JSON.parse(row.tools_json || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function getToolCache(ctx, serverKind, serverId) {
  const row = ctx.repo.getToolCache(serverKind, serverId);
  if (!row) return null;
  const tools = parseTools(row);
  return {
    serverKind: row.server_kind,
    serverId: Number(row.server_id),
    tools,
    toolCount: Number(row.tool_count) || tools.length,
    lastSeenAt: row.last_seen_at || '',
    lastError: row.last_error || '',
  };
}

function saveToolCache(ctx, serverKind, serverId, { tools, error = '', truncated = false } = {}) {
  const list = Array.isArray(tools) ? tools : [];
  const now = new Date(Number(ctx.clock())).toISOString();
  ctx.repo.db
    .prepare(
      `INSERT INTO mcp_tool_cache (server_kind, server_id, tools_json, tool_count, last_seen_at, last_error)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(server_kind, server_id) DO UPDATE SET
         tools_json = excluded.tools_json,
         tool_count = excluded.tool_count,
         last_seen_at = excluded.last_seen_at,
         last_error = excluded.last_error`,
    )
    .run(
      String(serverKind),
      Number(serverId),
      JSON.stringify(list),
      list.length,
      now,
      truncated ? 'tool_limit_exceeded' : error,
    );
  return getToolCache(ctx, serverKind, serverId);
}

function deleteToolCache(ctx, serverKind, serverId) {
  ctx.repo.deleteToolCache(serverKind, serverId);
}

function isToolCacheStale(ctx, cache) {
  if (!cache) return true;
  const seen = new Date(cache.lastSeenAt || 0).getTime();
  return !Number.isFinite(seen) || Number(ctx.clock()) - seen > MCP_CACHE_TTL_MS;
}

async function refreshRow(ctx, row, serverKind, serverId) {
  const result = await ctx.upstream.fetchUpstreamTools(upstreamRowOf(ctx.crypto, row), {
    budgetMs: MCP_CACHE_BUDGET_MS,
  });
  saveToolCache(ctx, serverKind, serverId, { tools: result.tools, truncated: result.truncated });
  return result;
}

async function refreshResourceTools(ctx, id) {
  const row = ctx.repo.getResourceRow(id);
  if (!row) throw new HttpError(404, 'MCP 服务器不存在', { code: 'not_found' });
  return refreshRow(ctx, row, 'resource', Number(id));
}

async function refreshMemberTools(ctx, aggregationId, serverId) {
  const row = ctx.repo.getMemberRow(aggregationId, serverId);
  if (!row) throw new HttpError(404, '聚合内 MCP 不存在', { code: 'not_found' });
  return refreshRow(ctx, row, 'aggregation_server', Number(serverId));
}

async function ensureResourceTools(ctx, id, { force = false } = {}) {
  const row = ctx.repo.getResourceRow(id);
  if (!row) throw new HttpError(404, 'MCP 服务器不存在', { code: 'not_found' });
  let cache = getToolCache(ctx, 'resource', Number(id));
  if (force || !cache) {
    try {
      await refreshResourceTools(ctx, id);
      cache = getToolCache(ctx, 'resource', Number(id));
    } catch {
      cache = cache || getToolCache(ctx, 'resource', Number(id));
    }
  } else if (isToolCacheStale(ctx, cache)) {
    refreshResourceTools(ctx, id).catch(() => null);
  }
  return cache;
}

async function ensureMemberTools(ctx, aggregationId, serverId, { force = false } = {}) {
  let cache = getToolCache(ctx, 'aggregation_server', Number(serverId));
  if (force || !cache) {
    try {
      await refreshMemberTools(ctx, aggregationId, serverId);
      cache = getToolCache(ctx, 'aggregation_server', Number(serverId));
    } catch {
      cache = cache || getToolCache(ctx, 'aggregation_server', Number(serverId));
    }
  } else if (isToolCacheStale(ctx, cache)) {
    refreshMemberTools(ctx, aggregationId, serverId).catch(() => null);
  }
  return cache;
}

export function createToolCacheService({ repo, crypto, upstream, clock = Date.now } = {}) {
  if (!repo || !upstream) throw new Error('createToolCacheService 需要 repo 与 upstream');
  const ctx = { repo, crypto, upstream, clock };
  return {
    getToolCache: (serverKind, serverId) => getToolCache(ctx, serverKind, serverId),
    saveToolCache: (serverKind, serverId, options) =>
      saveToolCache(ctx, serverKind, serverId, options),
    deleteToolCache: (serverKind, serverId) => deleteToolCache(ctx, serverKind, serverId),
    isToolCacheStale: (cache) => isToolCacheStale(ctx, cache),
    refreshResourceTools: (id) => refreshResourceTools(ctx, id),
    refreshMemberTools: (aggregationId, serverId) =>
      refreshMemberTools(ctx, aggregationId, serverId),
    ensureResourceTools: (id, options) => ensureResourceTools(ctx, id, options),
    ensureMemberTools: (aggregationId, serverId, options) =>
      ensureMemberTools(ctx, aggregationId, serverId, options),
  };
}
