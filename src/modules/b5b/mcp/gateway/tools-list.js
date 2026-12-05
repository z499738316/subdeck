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
import { pageTools, parseToolScope, toolScopeAllows } from './rpc.js';

function initializeResult(endpoint) {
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

function resourceToolPrefs(admin, serverId) {
  const map = new Map();
  for (const row of admin.repo.listResourceToolPrefs(serverId)) {
    map.set(row.tool_name, Boolean(row.enabled));
  }
  return map;
}

function upstreamToolDescriptor(tool) {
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

function paginate(tools, cursor) {
  const result = pageTools(tools, cursor);
  if (result.error) return { error: result.error };
  return {
    result: result.nextCursor
      ? { tools: result.page, nextCursor: result.nextCursor }
      : { tools: result.page },
  };
}

async function listBuiltinTools(admin, ctx) {
  const scope = parseToolScope(ctx.token);
  const tools = admin.builtin
    .getEffectiveTools({ profile: ctx.token.profile, toolScope: scope })
    .map((tool) => admin.builtin.builtinToolDescriptor(tool));
  return paginate(tools, ctx.params?.cursor);
}

async function listResourceTools(admin, ctx) {
  const cache = await admin.cache.ensureResourceTools(ctx.endpoint.id, {
    force: Boolean(ctx.forceRefresh),
  });
  const prefs = resourceToolPrefs(admin, ctx.endpoint.id);
  const scope = parseToolScope(ctx.token);
  const tools = [];
  for (const tool of cache?.tools || []) {
    if (!(prefs.get(tool.name) === true)) continue;
    if (!toolScopeAllows(scope, tool.name)) continue;
    tools.push(upstreamToolDescriptor(tool));
  }
  return paginate(tools, ctx.params?.cursor);
}

/** 有界并发 map：保持结果顺序，任意成员失败会拒绝整体（调用方按原语义处理）。 */
export async function mapWithConcurrency(items, limit, worker) {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) return [];
  const size = Math.max(1, Math.min(Number(limit) || 1, list.length));
  const results = new Array(list.length);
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

async function listAggregationTools(admin, ctx) {
  const aggregationId = ctx.endpoint.id;
  const members = admin.repo
    .listMemberRows(aggregationId)
    .filter((member) => Number(member.enabled) === 1)
    .sort((left, right) => String(left.slug).localeCompare(String(right.slug)));
  const prefs = new Map(
    admin.repo
      .listAggregationToolPrefs(aggregationId)
      .map((row) => [`${row.server_id}:${row.tool_name}`, Boolean(row.enabled)]),
  );
  const scope = parseToolScope(ctx.token);
  const groups = await mapWithConcurrency(
    members,
    MCP_AGGREGATION_TOOLS_CONCURRENCY,
    async (member) => {
      const cache = await admin.cache.ensureMemberTools(aggregationId, member.id, {
        force: Boolean(ctx.forceRefresh),
      });
      const descriptors = [];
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
  const tools = groups.flat();
  tools.sort((left, right) => left.name.localeCompare(right.name));
  return paginate(tools, ctx.params?.cursor);
}

export function createToolsList({ admin } = {}) {
  if (!admin) throw new Error('createToolsList 需要 admin');
  return {
    initializeResult,
    resourceToolPrefs: (serverId) => resourceToolPrefs(admin, serverId),
    listBuiltinTools: (ctx) => listBuiltinTools(admin, ctx),
    listResourceTools: (ctx) => listResourceTools(admin, ctx),
    listAggregationTools: (ctx) => listAggregationTools(admin, ctx),
    paginate,
  };
}
