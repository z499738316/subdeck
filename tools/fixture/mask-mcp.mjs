// MCP 相关 9 张表的脱敏。
import { sha256Hex } from './crypto.mjs';
import { mapHash, mapName, mapSecret, mapSlug, sanitizeHost } from './deterministic.mjs';
import { mapNameColumn, newOutput, parseJson, setColumn } from './mask-helpers.mjs';
import { isStrictSentinel } from './sentinel.mjs';

const TOOL_PASSTHROUGH = new Set(['name', 'originalName']);

// R6：只保留严格哨兵形状，含 fixture 子串的普通工具名同样要映射。
function mapToolName(value, seed, consistency) {
  const text = String(value ?? '');
  if (!text || isStrictSentinel(text)) return text;
  if (consistency) return consistency.mcpToolName(text, seed);
  return mapSlug(seed, 'tool');
}

function syntheticMcpConfig(transport) {
  const base = {
    fixture: true,
    command: '',
    args: [],
    url: '',
    env: [],
    headers: [],
    allowPrivate: false,
    cwd: '',
    timeout: 30,
  };
  if (transport === 'stdio') {
    return {
      ...base,
      command: 'fixture-command',
      args: ['--fixture'],
      env: [{ key: 'FIXTURE_TOKEN', value: 'fixture-env-value' }],
      cwd: '/fixture',
    };
  }
  const url = transport === 'ws' ? 'wss://mcp.example.test/ws' : 'https://mcp.example.test/mcp';
  return {
    ...base,
    url,
    headers: [{ key: 'Authorization', value: 'fixture-header-value' }],
  };
}

function encryptConfig(row, out, ctx, column) {
  const cipher = String(row[column] ?? '');
  if (!cipher) return;
  ctx.bumpClass('v1_ciphertext');
  const config = JSON.stringify(syntheticMcpConfig(row.transport));
  setColumn(row, out, column, ctx.encrypt(config), 'E');
}

function maskMcpHost(row, out, ctx, seed) {
  const host = String(row.host ?? '');
  if (!host) return;
  ctx.bumpClass('host');
  setColumn(row, out, 'host', sanitizeHost(host, seed), 'M');
}

function clearLastError(row, out, ctx, table) {
  if (!row.last_error) return;
  setColumn(row, out, 'last_error', '', 'C');
  ctx.allowedClear(`${table}.last_error`);
}

export function maskMcpServer(row, ctx) {
  const out = newOutput();
  mapNameColumn(row, out, 'name', `mcp-server-name:${row.id}`, ctx);
  setColumn(
    row,
    out,
    'slug',
    ctx.consistency.mapKnownSlug(row.slug, `mcp-server-slug:${row.id}`),
    'M',
  );
  encryptConfig(row, out, ctx, 'config_cipher');
  maskMcpHost(row, out, ctx, `mcp-server-host:${row.id}`);
  clearLastError(row, out, ctx, 'mcp_servers');
  return out;
}

export function maskMcpProfile() {
  return newOutput();
}

export function maskMcpProfileTool(row, ctx) {
  const out = newOutput();
  setColumn(
    row,
    out,
    'tool_name',
    mapToolName(row.tool_name, `mcp-profile-tool:${row.profile_key}`, ctx.consistency),
    'M',
  );
  return out;
}

export function maskMcpToolPref(row, ctx) {
  const out = newOutput();
  setColumn(
    row,
    out,
    'tool_name',
    mapToolName(row.tool_name, `mcp-tool-pref:${row.server_id}`, ctx.consistency),
    'M',
  );
  return out;
}

function mapToolScope(raw, row, ctx) {
  const names = parseJson(raw);
  if (!Array.isArray(names)) {
    ctx.note('mcp_tokens', 'tool_scope 解析失败，已清空并计数');
    ctx.allowedClear('mcp_tokens.tool_scope');
    return '[]';
  }
  return JSON.stringify(
    names.map((name, index) => {
      const text = String(name ?? '');
      const sep = text.indexOf('__');
      if (sep <= 0) return mapToolName(text, `tool-scope:${row.id}:${index}`);
      const prefix = text.slice(0, sep);
      const rest = text.slice(sep + 2);
      const mapped =
        row.endpoint_type === 'aggregation'
          ? ctx.consistency.mcpMemberSlug(row.endpoint_id, prefix) ||
            mapSlug(`tool-scope:${row.id}:${index}`, 'mcp')
          : mapToolName(prefix, `tool-scope:${row.id}:${index}:prefix`, ctx.consistency);
      return `${mapped}__${mapToolName(
        rest,
        `tool-scope:${row.id}:${index}:rest`,
        ctx.consistency,
      )}`;
    }),
  );
}

export function maskMcpToken(row, ctx) {
  const out = newOutput();
  mapNameColumn(row, out, 'name', `mcp-token-name:${row.id}`, ctx);
  const hash = sha256Hex(`fixture-token-${row.id}`);
  setColumn(row, out, 'token_hash', hash, 'R');
  setColumn(row, out, 'token_prefix', `sdk_${hash.slice(0, 8)}`, 'R');
  if (row.tool_scope)
    setColumn(row, out, 'tool_scope', mapToolScope(row.tool_scope, row, ctx), 'M');
  return out;
}

export function maskMcpAggregation(row, ctx) {
  const out = newOutput();
  mapNameColumn(row, out, 'name', `mcp-agg-name:${row.id}`, ctx);
  mapNameColumn(row, out, 'description', `mcp-agg-desc:${row.id}`, ctx);
  setColumn(
    row,
    out,
    'slug',
    ctx.consistency.mapKnownSlug(row.slug, `mcp-agg-slug:${row.id}`),
    'M',
  );
  return out;
}

export function maskMcpAggregationServer(row, ctx) {
  const out = newOutput();
  const name =
    ctx.consistency.mcpMemberName(row.name) ||
    mapName(`mcp-member-name:${row.id}`, String(row.name ?? '').length);
  setColumn(row, out, 'name', name, 'M');
  const slug =
    ctx.consistency.mcpMemberSlug(row.aggregation_id, row.slug) ||
    mapSlug(`mcp-member-slug:${row.id}`, 'mcp');
  setColumn(row, out, 'slug', slug, 'M');
  encryptConfig(row, out, ctx, 'config_cipher');
  maskMcpHost(row, out, ctx, `mcp-member-host:${row.id}`);
  clearLastError(row, out, ctx, 'mcp_aggregation_servers');
  return out;
}

export function maskMcpAggregationTool(row, ctx) {
  const out = newOutput();
  setColumn(
    row,
    out,
    'tool_name',
    mapToolName(
      row.tool_name,
      `mcp-agg-tool:${row.aggregation_id}:${row.server_id}`,
      ctx.consistency,
    ),
    'M',
  );
  return out;
}

function sanitizeTool(tool, index, seed, consistency) {
  if (!tool || typeof tool !== 'object' || Array.isArray(tool)) return null;
  const out = {};
  for (const key of TOOL_PASSTHROUGH) {
    if (typeof tool[key] === 'string') {
      out[key] = mapToolName(tool[key], `${seed}:${key}:${index}`, consistency);
    }
  }
  if (
    tool.annotations &&
    typeof tool.annotations === 'object' &&
    !Array.isArray(tool.annotations)
  ) {
    out.annotations = Object.fromEntries(
      Object.entries(tool.annotations).filter(([, value]) => typeof value === 'boolean'),
    );
  }
  out.title = `Fixture-${mapHash(`${seed}:title:${index}`, 8)}`;
  out.description = mapSecret(`${seed}:description:${index}`, 'tool-description');
  out.inputSchema = { type: 'object', properties: {} };
  return out;
}

export function maskMcpToolCache(row, ctx) {
  const out = newOutput();
  const raw = String(row.tools_json ?? '');
  const parsed = parseJson(raw);
  if (!Array.isArray(parsed)) {
    setColumn(row, out, 'tools_json', '[]', 'C');
    setColumn(row, out, 'tool_count', 0, 'C');
    ctx.note('mcp_tool_cache', 'tools_json 解析失败，已清空');
    ctx.allowedClear('mcp_tool_cache.tools_json');
    ctx.allowedClear('mcp_tool_cache.tool_count');
  } else {
    const tools = parsed
      .map((tool, index) =>
        sanitizeTool(
          tool,
          index,
          `mcp-tool-cache:${row.server_kind}:${row.server_id}`,
          ctx.consistency,
        ),
      )
      .filter(Boolean);
    setColumn(row, out, 'tools_json', JSON.stringify(tools), 'M/S');
    setColumn(row, out, 'tool_count', tools.length, 'R');
  }
  clearLastError(row, out, ctx, 'mcp_tool_cache');
  return out;
}
