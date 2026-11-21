import { pageTools, parseToolScope, toolScopeAllows } from './rpc.js';

let external;

export function createToolsList(dependencies) {
  external = dependencies;
  return {
    initializeResult,
    resourceToolPrefs,
    listBuiltinTools,
    listResourceTools,
    listAggregationTools,
  };
}

function initializeResult(endpoint) {
  const { MCP_PROTOCOL_VERSION, MCP_SERVER_VERSION } = external.mcpServer;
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

function resourceToolPrefs(serverId) {
  const map = new Map();
  for (const row of external.db
    .prepare('SELECT tool_name, enabled FROM mcp_tool_prefs WHERE server_id = ?')
    .all(Number(serverId))) {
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

async function listBuiltinTools(ctx) {
  const scope = parseToolScope(ctx.token);
  const { builtinToolDescriptor, getEffectiveTools } = external.mcpServer;
  const tools = getEffectiveTools({ profile: ctx.token.profile, toolScope: scope }).map(
    builtinToolDescriptor,
  );
  return paginate(tools, ctx.params?.cursor);
}

async function listResourceTools(ctx) {
  const row = ctx.endpoint.row;
  const cache = await external.mcp.ensureResourceTools(ctx.endpoint.id, {
    force: Boolean(ctx.forceRefresh),
  });
  const prefs = resourceToolPrefs(ctx.endpoint.id);
  const scope = parseToolScope(ctx.token);
  const tools = [];
  for (const tool of cache?.tools || []) {
    if (!(prefs.get(tool.name) === true)) continue;
    if (!toolScopeAllows(scope, tool.name)) continue;
    tools.push(upstreamToolDescriptor(tool));
  }
  void row;
  return paginate(tools, ctx.params?.cursor);
}

async function listAggregationTools(ctx) {
  const aggregationId = ctx.endpoint.id;
  const members = external.db
    .prepare(
      'SELECT * FROM mcp_aggregation_servers WHERE aggregation_id = ? AND enabled = 1 ORDER BY slug ASC',
    )
    .all(aggregationId);
  const prefRows = external.db
    .prepare(
      'SELECT server_id, tool_name, enabled FROM mcp_aggregation_tools WHERE aggregation_id = ?',
    )
    .all(aggregationId);
  const prefs = new Map(
    prefRows.map((row) => [`${row.server_id}:${row.tool_name}`, Boolean(row.enabled)]),
  );
  const scope = parseToolScope(ctx.token);
  const tools = [];
  await Promise.all(
    members.map(async (member) => {
      const cache = await external.mcp.ensureAggregationServerTools(aggregationId, member.id, {
        force: Boolean(ctx.forceRefresh),
      });
      for (const tool of cache?.tools || []) {
        const key = `${member.id}:${tool.name}`;
        if (!(prefs.get(key) === true)) continue;
        const name = `${member.slug}__${tool.name}`;
        if (!toolScopeAllows(scope, name)) continue;
        const descriptor = upstreamToolDescriptor(tool);
        descriptor.name = name;
        descriptor.title = `${member.slug}__${descriptor.title}`;
        tools.push(descriptor);
      }
    }),
  );
  tools.sort((left, right) => left.name.localeCompare(right.name));
  return paginate(tools, ctx.params?.cursor);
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
