/*
 * B5b MCP 网关 tools/list：内置/资源/聚合三种端点；分页与工具过滤口径冻结。
 * 依赖注入 admin 服务（cache/builtin/repo）与纯 rpc 规则。
 * 服务工厂只组装 admin，列表/分页函数在模块顶层复用。
 */
import {
  MCP_AGGREGATION_TOOLS_CONCURRENCY,
  MCP_PROTOCOL_VERSION,
  MCP_SERVER_VERSION,
} from '../constants.js';
import { pageTools, parseToolScope, rpcError, toolScopeAllows } from './rpc.js';
import type { AdminService } from '../admin-service.js';
import type { McpToolEntry } from '../cache.js';
import type { GatewayRequestContext } from './handler.js';
import type { McpEndpoint } from './paths.js';
import type { RpcErrorPayload } from './rpc.js';

/** 上游工具描述（tools/list 输出；name 为最终暴露名）。 */
export interface McpToolDescriptor {
  name: string;
  title: unknown;
  description: unknown;
  inputSchema: unknown;
  annotations: unknown;
}

/** 分页结果：`{ error }` 或 `{ result: { tools, nextCursor? } }`。 */
export interface PaginateResult {
  error?: RpcErrorPayload;
  result?: { tools: unknown[]; nextCursor?: string };
}

/** tools/list 服务（messages 注入）。 */
export interface ToolsListService {
  initializeResult(endpoint: McpEndpoint): unknown;
  resourceToolPrefs(serverId: unknown): Map<string, boolean>;
  listBuiltinTools(ctx: GatewayRequestContext): Promise<PaginateResult>;
  listResourceTools(ctx: GatewayRequestContext): Promise<PaginateResult>;
  listAggregationTools(ctx: GatewayRequestContext): Promise<PaginateResult>;
  paginate(tools: unknown[], cursor: unknown): PaginateResult;
}

function initializeResult(endpoint: McpEndpoint) {
  const name = endpoint.builtin
    ? 'subdeck'
    : endpoint.type === 'aggregation'
      ? `subdeck-g-${endpoint.slug}`
      : `subdeck-s-${endpoint.slug}`;
  return {
    protocolVersion: MCP_PROTOCOL_VERSION,
    capabilities: { tools: { listChanged: true } },
    serverInfo: { name, version: MCP_SERVER_VERSION },
  };
}

function resourceToolPrefs(admin: AdminService, serverId: unknown) {
  const map = new Map<string, boolean>();
  for (const row of admin.repo.listResourceToolPrefs(serverId)) {
    map.set(row.tool_name, Boolean(row.enabled));
  }
  return map;
}

function upstreamToolDescriptor(tool: McpToolEntry): McpToolDescriptor {
  return {
    name: tool.name,
    title: tool.title || tool.name,
    description: tool.description || '',
    inputSchema:
      tool.inputSchema && typeof tool.inputSchema === 'object'
        ? tool.inputSchema
        : { type: 'object', properties: {} },
    annotations: tool.annotations && typeof tool.annotations === 'object' ? tool.annotations : {},
  };
}

function paginate(tools: unknown[], cursor: unknown): PaginateResult {
  const result = pageTools(tools, cursor);
  if (result.error) return { error: result.error };
  return {
    result: result.nextCursor
      ? { tools: result.page, nextCursor: result.nextCursor }
      : { tools: result.page },
  };
}

async function listBuiltinTools(admin: AdminService, ctx: GatewayRequestContext) {
  const scope = parseToolScope(ctx.token);
  const tools = admin.builtin
    .getEffectiveTools({ profile: ctx.token.profile, toolScope: scope })
    .map((tool) => admin.builtin.builtinToolDescriptor(tool));
  return paginate(tools, ctx.params?.cursor);
}

async function listResourceTools(
  admin: AdminService,
  ctx: GatewayRequestContext,
): Promise<PaginateResult> {
  const cache = await admin.cache.ensureResourceTools(ctx.endpoint.id, {
    force: Boolean(ctx.forceRefresh),
    signal: ctx.signal || null,
  });
  if (ctx.signal?.aborted) {
    return { error: rpcError(-32000, 'Request cancelled', 'cancelled') };
  }
  const prefs = resourceToolPrefs(admin, ctx.endpoint.id);
  const scope = parseToolScope(ctx.token);
  const tools: McpToolDescriptor[] = [];
  for (const tool of cache?.tools || []) {
    if (!(prefs.get(tool.name) === true)) continue;
    if (!toolScopeAllows(scope, tool.name)) continue;
    tools.push(upstreamToolDescriptor(tool));
  }
  return paginate(tools, ctx.params?.cursor);
}

/** 有界并发 map：保持结果顺序，任意成员失败会拒绝整体（调用方按原语义处理）。 */
export async function mapWithConcurrency<T, R>(
  items: T[],
  limit: unknown,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) return [];
  const size = Math.max(1, Math.min(Number(limit) || 1, list.length));
  const results: R[] = new Array(list.length);
  let next = 0;
  async function run() {
    while (next < list.length) {
      const index = next;
      next += 1;
      results[index] = await worker(list[index], index);
    }
  }
  await Promise.all(Array.from({ length: size }, run));
  return results;
}

async function listAggregationTools(
  admin: AdminService,
  ctx: GatewayRequestContext,
): Promise<PaginateResult> {
  const aggregationId = ctx.endpoint.id;
  const members = admin.repo
    .listMemberRows(aggregationId)
    .filter((member) => Number(member.enabled) === 1)
    .sort((left, right) => String(left.slug).localeCompare(String(right.slug)));
  const prefs: Map<string, boolean> = new Map(
    admin.repo
      .listAggregationToolPrefs(aggregationId)
      .map((row): [string, boolean] => [`${row.server_id}:${row.tool_name}`, Boolean(row.enabled)]),
  );
  const scope = parseToolScope(ctx.token);
  const groups = await mapWithConcurrency(
    members,
    MCP_AGGREGATION_TOOLS_CONCURRENCY,
    async (member) => {
      const cache = await admin.cache.ensureMemberTools(aggregationId, member.id, {
        force: Boolean(ctx.forceRefresh),
        signal: ctx.signal || null,
      });
      if (ctx.signal?.aborted) throw new Error('aborted');
      const descriptors: McpToolDescriptor[] = [];
      for (const tool of cache?.tools || []) {
        const key = `${member.id}:${tool.name}`;
        if (!(prefs.get(key) === true)) continue;
        const name = `${member.slug}__${tool.name}`;
        if (!toolScopeAllows(scope, name)) continue;
        const descriptor = upstreamToolDescriptor(tool);
        descriptor.name = name;
        descriptor.title = `${member.slug}__${descriptor.title}`;
        descriptors.push(descriptor);
      }
      return descriptors;
    },
  );
  if (ctx.signal?.aborted) {
    return { error: rpcError(-32000, 'Request cancelled', 'cancelled') };
  }
  const tools = groups.flat();
  tools.sort((left, right) => left.name.localeCompare(right.name));
  return paginate(tools, ctx.params?.cursor);
}

export function createToolsList({ admin }: { admin?: AdminService } = {}) {
  if (!admin) throw new Error('createToolsList 需要 admin');
  return {
    initializeResult,
    resourceToolPrefs: (serverId: unknown) => resourceToolPrefs(admin, serverId),
    listBuiltinTools: (ctx: GatewayRequestContext) => listBuiltinTools(admin, ctx),
    listResourceTools: (ctx: GatewayRequestContext) => listResourceTools(admin, ctx),
    listAggregationTools: (ctx: GatewayRequestContext) => listAggregationTools(admin, ctx),
    paginate,
  };
}
