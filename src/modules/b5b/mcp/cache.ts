/*
 * B5b MCP 工具缓存（注入 db/crypto/upstream/clock）：刷新统一走注入上游工厂，
 * 保留旧语义——ensure 失败返回旧缓存不抛错，过期后台刷新，缓存表是派生数据。
 * 服务工厂只组装 ctx，读写函数在模块顶层复用。
 */
import { HttpError } from '../../../infra/errors.js';
import type { McpCryptoService } from './crypto.js';
import { MCP_CACHE_BUDGET_MS, MCP_CACHE_TTL_MS } from './constants.js';
import { upstreamRowOf } from './config.js';
import type { McpUpstreamPort, McpUpstreamResult } from './config.js';
import type {
  McpAggregationServerRow,
  McpRepository,
  McpServerRow,
  McpToolCacheRow,
} from './repository.js';

/** 上游 tools/list 的单条工具（被动输入，字段由使用方既有守卫处理）。 */
export interface McpToolEntry {
  name: string;
  annotations?: { readOnlyHint?: unknown; [key: string]: unknown };
  [key: string]: unknown;
}

/** 工具缓存服务视图（派生数据；lastError 已脱敏）。 */
export interface McpToolCacheView {
  serverKind: string;
  serverId: number;
  tools: McpToolEntry[];
  toolCount: number;
  lastSeenAt: string;
  lastError: string;
}

/** 缓存服务上下文。 */
export interface ToolCacheContext {
  repo: McpRepository;
  crypto: McpCryptoService;
  upstream: McpUpstreamPort;
  clock: () => number;
}

function parseTools(row: McpToolCacheRow): McpToolEntry[];
function parseTools(row: McpToolCacheRow | null): McpToolEntry[] | null;
function parseTools(row: McpToolCacheRow | null): McpToolEntry[] | null {
  if (!row) return null;
  try {
    const parsed = JSON.parse(row.tools_json || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function getToolCache(
  ctx: ToolCacheContext,
  serverKind: unknown,
  serverId: unknown,
): McpToolCacheView | null {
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

function saveToolCache(
  ctx: ToolCacheContext,
  serverKind: unknown,
  serverId: unknown,
  {
    tools,
    error = '',
    truncated = false,
  }: { tools?: unknown; error?: string; truncated?: unknown } = {},
): McpToolCacheView | null {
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

function deleteToolCache(ctx: ToolCacheContext, serverKind: unknown, serverId: unknown) {
  ctx.repo.deleteToolCache(serverKind, serverId);
}

function isToolCacheStale(ctx: ToolCacheContext, cache: McpToolCacheView | null): boolean {
  if (!cache) return true;
  const seen = new Date(cache.lastSeenAt || 0).getTime();
  return !Number.isFinite(seen) || Number(ctx.clock()) - seen > MCP_CACHE_TTL_MS;
}

async function refreshRow(
  ctx: ToolCacheContext,
  row: McpServerRow | McpAggregationServerRow,
  serverKind: string,
  serverId: number,
  signal: AbortSignal | null | undefined = null,
): Promise<McpUpstreamResult> {
  if (signal?.aborted) throw new Error('aborted');
  const result = await ctx.upstream.fetchUpstreamTools(upstreamRowOf(ctx.crypto, row), {
    budgetMs: MCP_CACHE_BUDGET_MS,
    signal,
  });
  // 取消后迟到结果不写缓存。
  if (signal?.aborted) throw new Error('aborted');
  saveToolCache(ctx, serverKind, serverId, { tools: result.tools, truncated: result.truncated });
  return result;
}

async function refreshResourceTools(
  ctx: ToolCacheContext,
  id: unknown,
  options: { signal?: AbortSignal | null } = {},
): Promise<McpUpstreamResult> {
  const row = ctx.repo.getResourceRow(id);
  if (!row) throw new HttpError(404, 'MCP 服务器不存在', { code: 'not_found' });
  return refreshRow(ctx, row, 'resource', Number(id), options.signal);
}

async function refreshMemberTools(
  ctx: ToolCacheContext,
  aggregationId: unknown,
  serverId: unknown,
  options: { signal?: AbortSignal | null } = {},
): Promise<McpUpstreamResult> {
  const row = ctx.repo.getMemberRow(aggregationId, serverId);
  if (!row) throw new HttpError(404, '聚合内 MCP 不存在', { code: 'not_found' });
  return refreshRow(ctx, row, 'aggregation_server', Number(serverId), options.signal);
}

async function ensureResourceTools(
  ctx: ToolCacheContext,
  id: unknown,
  { force = false, signal = null }: { force?: unknown; signal?: AbortSignal | null } = {},
): Promise<McpToolCacheView | null> {
  const row = ctx.repo.getResourceRow(id);
  if (!row) throw new HttpError(404, 'MCP 服务器不存在', { code: 'not_found' });
  let cache = getToolCache(ctx, 'resource', Number(id));
  if (force || !cache) {
    try {
      await refreshResourceTools(ctx, id, { signal });
      cache = getToolCache(ctx, 'resource', Number(id));
    } catch {
      cache = cache || getToolCache(ctx, 'resource', Number(id));
    }
  } else if (isToolCacheStale(ctx, cache)) {
    refreshResourceTools(ctx, id, { signal }).catch((): null => null);
  }
  return cache;
}

async function ensureMemberTools(
  ctx: ToolCacheContext,
  aggregationId: unknown,
  serverId: unknown,
  { force = false, signal = null }: { force?: unknown; signal?: AbortSignal | null } = {},
): Promise<McpToolCacheView | null> {
  let cache = getToolCache(ctx, 'aggregation_server', Number(serverId));
  if (force || !cache) {
    try {
      await refreshMemberTools(ctx, aggregationId, serverId, { signal });
      cache = getToolCache(ctx, 'aggregation_server', Number(serverId));
    } catch {
      cache = cache || getToolCache(ctx, 'aggregation_server', Number(serverId));
    }
  } else if (isToolCacheStale(ctx, cache)) {
    refreshMemberTools(ctx, aggregationId, serverId, { signal }).catch((): null => null);
  }
  return cache;
}

export function createToolCacheService({
  repo,
  crypto,
  upstream,
  clock = Date.now,
}: {
  repo?: McpRepository;
  crypto?: McpCryptoService;
  upstream?: McpUpstreamPort;
  clock?: () => number;
} = {}) {
  if (!repo || !upstream || !crypto)
    throw new Error('createToolCacheService 需要 repo 与 upstream');
  const ctx: ToolCacheContext = { repo, crypto, upstream, clock };
  return {
    getToolCache: (serverKind: unknown, serverId: unknown) =>
      getToolCache(ctx, serverKind, serverId),
    saveToolCache: (
      serverKind: unknown,
      serverId: unknown,
      options?: { tools?: unknown; error?: string; truncated?: unknown },
    ) => saveToolCache(ctx, serverKind, serverId, options),
    deleteToolCache: (serverKind: unknown, serverId: unknown) =>
      deleteToolCache(ctx, serverKind, serverId),
    isToolCacheStale: (cache: McpToolCacheView | null) => isToolCacheStale(ctx, cache),
    refreshResourceTools: (id: unknown, options?: { signal?: AbortSignal | null }) =>
      refreshResourceTools(ctx, id, options),
    refreshMemberTools: (
      aggregationId: unknown,
      serverId: unknown,
      options?: { signal?: AbortSignal | null },
    ) => refreshMemberTools(ctx, aggregationId, serverId, options),
    ensureResourceTools: (
      id: unknown,
      options?: { force?: unknown; signal?: AbortSignal | null },
    ) => ensureResourceTools(ctx, id, options),
    ensureMemberTools: (
      aggregationId: unknown,
      serverId: unknown,
      options?: { force?: unknown; signal?: AbortSignal | null },
    ) => ensureMemberTools(ctx, aggregationId, serverId, options),
  };
}

/** 工具缓存服务类型（由工厂推断；跨文件 `import type` 使用）。 */
export type ToolCacheService = ReturnType<typeof createToolCacheService>;
