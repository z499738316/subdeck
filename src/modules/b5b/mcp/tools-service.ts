/*
 * B5b 资源/聚合工具开关（注入 db/cache/clock）：三种现有输入形态保持不变，
 * 未知工具 400 unknown_tool（details.tool），空变更 400 invalid_params；
 * 新发现工具默认关闭，聚合最终工具名为 `<成员slug>__<工具名>`。
 * 服务工厂只组装 ctx，读写流程在模块顶层复用。
 */
import { HttpError } from '../../../infra/errors.js';
import type { McpToolEntry, ToolCacheService } from './cache.js';
import type { McpCryptoService } from './crypto.js';
import type { McpAggregationServerRow, McpRepository } from './repository.js';
import { serializeAggregation, serializeMember, serializeServerView } from './serialize.js';
import {
  buildMcpAggregationSnapshot,
  recordMcpAggregationVersion,
} from './aggregation-version-store.js';
import { mcpAggregationSnapshotHash } from './aggregation-version-snapshot.js';

/** 工具开关请求体（三种现有形态：tools 数组 / prefs 对象 / tools 对象）。 */
export interface ToolPrefsInput {
  tools?: unknown;
  prefs?: unknown;
}

/** 工具服务上下文。 */
export interface ToolsContext {
  repo: McpRepository;
  cache: ToolCacheService;
  crypto: McpCryptoService;
  clock: () => number;
}

/** 工具配置视图（资源或聚合）。 */
export interface ResourceToolsConfig {
  server: object;
  tools: object[];
  toolCount: number;
  enabledCount: number;
  cachedAt: string;
  lastError: string;
  notice: string;
}

function unknownTool(name: unknown, serverId?: unknown) {
  return new HttpError(400, `未知工具：${name}`, {
    code: 'unknown_tool',
    details: { tool: String(name) },
    ...(serverId === undefined
      ? {}
      : { fieldErrors: [{ path: 'body.tools', message: '未知工具' }] }),
  });
}

function emptyChanges() {
  return new HttpError(400, '没有可更新的工具', { code: 'invalid_params' });
}

function collectResourceChanges(input: ToolPrefsInput, known: Map<string, McpToolEntry>) {
  const changes = new Map<string, boolean>();
  const add = (name: unknown, enabled: unknown) => {
    const key = String(name || '');
    if (!known.has(key)) throw unknownTool(key);
    changes.set(key, Boolean(enabled));
  };
  if (Array.isArray(input.tools)) {
    for (const item of input.tools) add(item?.name ?? item?.toolName, item?.enabled);
  } else if (input.prefs && typeof input.prefs === 'object') {
    for (const [name, enabled] of Object.entries(input.prefs)) add(name, enabled);
  } else if (input.tools && typeof input.tools === 'object') {
    for (const [name, enabled] of Object.entries(input.tools)) add(name, enabled);
  }
  if (!changes.size) throw emptyChanges();
  return changes;
}

async function getResourceToolsConfig(
  ctx: ToolsContext,
  id: unknown,
  { refresh = false, signal = null }: { refresh?: unknown; signal?: AbortSignal | null } = {},
): Promise<ResourceToolsConfig> {
  const row = ctx.repo.getResourceRow(id);
  if (!row) throw new HttpError(404, 'MCP 服务器不存在', { code: 'not_found' });
  const toolCache = await ctx.cache.ensureResourceTools(id, { force: refresh, signal });
  if (signal?.aborted) throw new HttpError(503, '请求已取消', { code: 'cancelled' });
  const prefs = new Map<string, boolean>(
    ctx.repo
      .listResourceToolPrefs(id)
      .map((item): [string, boolean] => [item.tool_name, Boolean(item.enabled)]),
  );
  const tools = (toolCache?.tools || []).map((tool) => ({
    name: tool.name,
    originalName: tool.originalName || tool.name,
    title: tool.title || tool.name,
    description: tool.description || '',
    inputSchema: tool.inputSchema || { type: 'object', properties: {} },
    annotations: tool.annotations || {},
    enabled: prefs.has(tool.name) ? prefs.get(tool.name) : false,
    defaultEnabled: false,
    available: Boolean(row.enabled),
    unavailableReason: row.enabled ? '' : '资源停用',
    firstSeen: true,
  }));
  return {
    server: serializeServerView({ repo: ctx.repo, crypto: ctx.crypto, clock: ctx.clock }, row),
    tools,
    toolCount: tools.length,
    enabledCount: tools.filter((tool) => tool.enabled).length,
    cachedAt: toolCache?.lastSeenAt || '',
    lastError: toolCache?.lastError || '',
    notice: '外部 MCP 无法识别读写风险，新发现工具默认关闭；请确认用途后开启。',
  };
}

function saveResourceToolPrefs(ctx: ToolsContext, id: unknown, input: ToolPrefsInput = {}) {
  const row = ctx.repo.getResourceRow(id);
  if (!row) throw new HttpError(404, 'MCP 服务器不存在', { code: 'not_found' });
  const toolCache = ctx.cache.getToolCache('resource', Number(id));
  const known = new Map<string, McpToolEntry>(
    (toolCache?.tools || []).map((tool): [string, McpToolEntry] => [tool.name, tool]),
  );
  const changes = collectResourceChanges(input, known);
  const timestamp = new Date(Number(ctx.clock())).toISOString();
  const upsert = ctx.repo.db.prepare(
    `INSERT INTO mcp_tool_prefs (server_id, tool_name, enabled, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(server_id, tool_name) DO UPDATE SET
       enabled = excluded.enabled, updated_at = excluded.updated_at`,
  );
  for (const [name, enabled] of changes) {
    upsert.run(Number(id), name, enabled ? 1 : 0, timestamp);
  }
  return { changed: changes.size, tools: [...changes.keys()], serverId: Number(id) };
}

function aggregationPrefMap(ctx: ToolsContext, id: unknown) {
  return new Map<string, boolean>(
    ctx.repo
      .listAggregationToolPrefs(id)
      .map((row): [string, boolean] => [`${row.server_id}:${row.tool_name}`, Boolean(row.enabled)]),
  );
}

function buildAggregationToolRows(
  ctx: ToolsContext,
  id: unknown,
  members: McpAggregationServerRow[],
  prefMap: Map<string, boolean>,
) {
  const out = [];
  for (const member of members) {
    const toolCache = ctx.cache.getToolCache('aggregation_server', member.id);
    for (const tool of toolCache?.tools || []) {
      const name = `${member.slug}__${tool.name}`;
      const key = `${member.id}:${tool.name}`;
      out.push({
        serverId: Number(member.id),
        serverName: member.name,
        serverSlug: member.slug,
        memberEnabled: Boolean(member.enabled),
        name,
        finalName: name,
        originalName: tool.originalName || tool.name,
        toolName: tool.name,
        title: tool.title || tool.name,
        description: tool.description || '',
        inputSchema: tool.inputSchema || { type: 'object', properties: {} },
        annotations: tool.annotations || {},
        enabled: prefMap.has(key) ? prefMap.get(key) : false,
        defaultEnabled: false,
        available: Boolean(member.enabled),
        unavailableReason: member.enabled ? '' : '成员停用',
      });
    }
  }
  out.sort((left, right) => left.name.localeCompare(right.name));
  return out;
}

async function getAggregationToolsConfig(
  ctx: ToolsContext,
  id: unknown,
  { refresh = false, signal = null }: { refresh?: unknown; signal?: AbortSignal | null } = {},
) {
  const aggregation = ctx.repo.getAggregationRow(id);
  if (!aggregation) throw new HttpError(404, '聚合不存在', { code: 'not_found' });
  const members = ctx.repo.listMemberRows(id);
  if (refresh) {
    for (const member of members) {
      await ctx.cache.ensureMemberTools(id, member.id, { force: true, signal });
      if (signal?.aborted) throw new HttpError(503, '请求已取消', { code: 'cancelled' });
    }
  }
  const tools = buildAggregationToolRows(ctx, id, members, aggregationPrefMap(ctx, id));
  return {
    aggregation: serializeAggregation(
      { repo: ctx.repo, crypto: ctx.crypto, clock: ctx.clock },
      aggregation,
    ),
    tools,
    toolCount: tools.length,
    enabledCount: tools.filter((tool) => tool.enabled).length,
    notice: '成员工具默认关闭；最终工具名固定为 <成员slug>__<工具名>。',
  };
}

function collectAggregationChanges(
  members: McpAggregationServerRow[],
  known: Map<string, McpToolEntry>,
  input: ToolPrefsInput,
) {
  const changes = new Map<string, boolean>();
  const memberBySlug = new Map<string, McpAggregationServerRow>(
    members.map((row): [string, McpAggregationServerRow] => [row.slug, row]),
  );
  const add = (serverId: unknown, toolName: unknown, enabled: unknown) => {
    const key = `${Number(serverId)}:${String(toolName || '')}`;
    if (!known.has(key)) throw unknownTool(toolName, Number(serverId));
    changes.set(key, Boolean(enabled));
  };
  if (Array.isArray(input.tools)) {
    for (const item of input.tools) {
      if (item?.serverId === undefined) {
        const finalName = String(item?.name || item?.finalName || '');
        const index = finalName.indexOf('__');
        const member = index > 0 ? memberBySlug.get(finalName.slice(0, index)) : null;
        if (!member) throw unknownTool(finalName);
        add(member.id, finalName.slice(index + 2), item.enabled);
      } else {
        add(item.serverId, item.toolName ?? item.name, item.enabled);
      }
    }
  } else if (input.tools && typeof input.tools === 'object') {
    for (const [key, enabled] of Object.entries(input.tools)) {
      if (key.includes(':')) {
        const [serverId, toolName] = key.split(/:(.*)/s);
        add(serverId, toolName, enabled);
      } else {
        const index = key.indexOf('__');
        const member = index > 0 ? memberBySlug.get(key.slice(0, index)) : null;
        if (!member) throw unknownTool(key);
        add(member.id, key.slice(index + 2), enabled);
      }
    }
  }
  if (!changes.size) throw emptyChanges();
  return changes;
}

function recordToolSnapshotChange(
  ctx: ToolsContext,
  id: unknown,
  before: ReturnType<typeof buildMcpAggregationSnapshot>,
): string {
  const now = new Date(Number(ctx.clock())).toISOString();
  const after = buildMcpAggregationSnapshot(ctx.repo, id);
  const changed =
    !before || !after || mcpAggregationSnapshotHash(before) !== mcpAggregationSnapshotHash(after);
  if (!changed) return now;
  ctx.repo.db
    .prepare('UPDATE mcp_aggregations SET revision = revision + 1, updated_at = ? WHERE id = ?')
    .run(now, Number(id));
  recordMcpAggregationVersion({ repo: ctx.repo, clock: ctx.clock }, id, {
    previousSnapshot: before,
  });
  return now;
}

function saveAggregationToolPrefs(ctx: ToolsContext, id: unknown, input: ToolPrefsInput = {}) {
  const aggregation = ctx.repo.getAggregationRow(id);
  if (!aggregation) throw new HttpError(404, '聚合不存在', { code: 'not_found' });
  const members = ctx.repo.listMemberRows(id);
  const known = new Map<string, McpToolEntry>();
  for (const member of members) {
    const toolCache = ctx.cache.getToolCache('aggregation_server', member.id);
    for (const tool of toolCache?.tools || []) {
      known.set(`${member.id}:${tool.name}`, tool);
      known.set(`${member.slug}__${tool.name}`, tool);
    }
  }
  const changes = collectAggregationChanges(members, known, input);
  const upsert = ctx.repo.db.prepare(
    `INSERT INTO mcp_aggregation_tools (aggregation_id, server_id, tool_name, enabled)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(aggregation_id, server_id, tool_name) DO UPDATE SET enabled = excluded.enabled`,
  );
  const before = buildMcpAggregationSnapshot(ctx.repo, id);
  let updatedAt = '';
  ctx.repo.transaction(() => {
    for (const [key, enabled] of changes) {
      const [serverId, toolName] = key.split(/:(.*)/s);
      upsert.run(Number(id), Number(serverId), toolName, enabled ? 1 : 0);
    }
    updatedAt = recordToolSnapshotChange(ctx, id, before);
  });
  return { changed: changes.size, aggregationId: Number(id), updatedAt };
}

export function createToolsService({
  repo,
  cache,
  crypto,
  clock = Date.now,
}: {
  repo?: McpRepository;
  cache?: ToolCacheService;
  crypto?: McpCryptoService;
  clock?: () => number;
} = {}) {
  if (!repo || !cache || !crypto) throw new Error('createToolsService 需要 repo 与 cache');
  const ctx: ToolsContext = { repo, cache, crypto, clock };
  return {
    getResourceToolsConfig: (id: unknown, options?: { refresh?: unknown }) =>
      getResourceToolsConfig(ctx, id, options),
    saveResourceToolPrefs: (id: unknown, input?: ToolPrefsInput) =>
      saveResourceToolPrefs(ctx, id, input),
    getAggregationToolsConfig: (id: unknown, options?: { refresh?: unknown }) =>
      getAggregationToolsConfig(ctx, id, options),
    saveAggregationToolPrefs: (id: unknown, input?: ToolPrefsInput) =>
      saveAggregationToolPrefs(ctx, id, input),
    serializeMember: (row: McpAggregationServerRow) =>
      serializeMember({ repo: ctx.repo, crypto: ctx.crypto, clock: ctx.clock }, row),
  };
}

/** 工具服务类型（由工厂推断；跨文件 `import type` 使用）。 */
export type ToolsService = ReturnType<typeof createToolsService>;
