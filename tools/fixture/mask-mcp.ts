// MCP 相关 9 张表的脱敏。
import { sha256Hex } from './crypto.ts';
import { mapHash, mapName, mapSecret, mapSlug, sanitizeHost } from './deterministic.ts';
import type { MaskHelperContext, MaskOutput } from './mask-helpers.ts';
import { mapNameColumn, newOutput, parseJson, setColumn } from './mask-helpers.ts';
import { isStrictSentinel } from './sentinel.ts';

interface SyntheticMcpConfig {
  fixture: boolean;
  command: string;
  args: string[];
  url: string;
  env: { key: string; value: string }[];
  headers: { key: string; value: string }[];
  allowPrivate: boolean;
  cwd: string;
  timeout: number;
}

interface McpConsistency {
  mapKnownName(value: unknown, seed?: string): string;
  mapKnownSlug(value: unknown, seed?: string): string;
  mcpToolName(value: unknown): string;
  mcpMemberSlug(aggregationId: unknown, slug: unknown): string;
  mcpMemberName(name: unknown): string;
}

interface McpMaskContext extends MaskHelperContext {
  consistency: McpConsistency;
  note(table: string, message: string): void;
  allowedClear(name: string): void;
}

const TOOL_PASSTHROUGH = new Set(['name', 'originalName']);

// R6：只保留严格哨兵形状，含 fixture 子串的普通工具名同样要映射。
// 工具名由原始名自身派生（而非 profile/server seed），同组多工具不会映射成同一哨兵。
function mapToolName(value: unknown, consistency: McpConsistency): string {
  const text = String(value ?? '');
  if (!text || isStrictSentinel(text)) return text;
  if (consistency) return consistency.mcpToolName(text);
  return mapSlug(`mcp-tool-name:${text}`, 'tool');
}

function syntheticMcpConfig(transport: unknown): SyntheticMcpConfig {
  const base: SyntheticMcpConfig = {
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

function encryptConfig(
  row: Record<string, unknown>,
  out: MaskOutput,
  ctx: McpMaskContext,
  column: string,
): void {
  const cipher = String(row[column] ?? '');
  if (!cipher) return;
  ctx.bumpClass('v1_ciphertext');
  const config = JSON.stringify(syntheticMcpConfig(row.transport));
  setColumn(row, out, column, ctx.encrypt(config), 'E');
}

function maskMcpHost(
  row: Record<string, unknown>,
  out: MaskOutput,
  ctx: McpMaskContext,
  seed: string,
): void {
  const host = String(row.host ?? '');
  if (!host) return;
  ctx.bumpClass('host');
  setColumn(row, out, 'host', sanitizeHost(host, seed), 'M');
}

function clearLastError(
  row: Record<string, unknown>,
  out: MaskOutput,
  ctx: McpMaskContext,
  table: string,
): void {
  if (!row.last_error) return;
  setColumn(row, out, 'last_error', '', 'C');
  ctx.allowedClear(`${table}.last_error`);
}

export function maskMcpServer(row: Record<string, unknown>, ctx: McpMaskContext): MaskOutput {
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

export function maskMcpProfile(): MaskOutput {
  return newOutput();
}

export function maskMcpProfileTool(row: Record<string, unknown>, ctx: McpMaskContext): MaskOutput {
  const out = newOutput();
  setColumn(row, out, 'tool_name', mapToolName(row.tool_name, ctx.consistency), 'M');
  return out;
}

export function maskMcpToolPref(row: Record<string, unknown>, ctx: McpMaskContext): MaskOutput {
  const out = newOutput();
  setColumn(row, out, 'tool_name', mapToolName(row.tool_name, ctx.consistency), 'M');
  return out;
}

function mapToolScope(raw: unknown, row: Record<string, unknown>, ctx: McpMaskContext): string {
  const names = parseJson(raw);
  if (!Array.isArray(names)) {
    ctx.note('mcp_tokens', 'tool_scope 解析失败，已清空并计数');
    ctx.allowedClear('mcp_tokens.tool_scope');
    return '[]';
  }
  return JSON.stringify(
    (names as unknown[]).map((name: unknown, index: number) => {
      const text = String(name ?? '');
      const sep = text.indexOf('__');
      if (sep <= 0) return mapToolName(text, ctx.consistency);
      const prefix = text.slice(0, sep);
      const rest = text.slice(sep + 2);
      const mapped =
        row.endpoint_type === 'aggregation'
          ? ctx.consistency.mcpMemberSlug(row.endpoint_id, prefix) ||
            mapSlug(`tool-scope:${row.id}:${index}`, 'mcp')
          : mapToolName(prefix, ctx.consistency);
      return `${mapped}__${mapToolName(rest, ctx.consistency)}`;
    }),
  );
}

export function maskMcpToken(row: Record<string, unknown>, ctx: McpMaskContext): MaskOutput {
  const out = newOutput();
  mapNameColumn(row, out, 'name', `mcp-token-name:${row.id}`, ctx);
  const hash = sha256Hex(`fixture-token-${row.id}`);
  setColumn(row, out, 'token_hash', hash, 'R');
  setColumn(row, out, 'token_prefix', `sdk_${hash.slice(0, 8)}`, 'R');
  if (row.tool_scope)
    setColumn(row, out, 'tool_scope', mapToolScope(row.tool_scope, row, ctx), 'M');
  return out;
}

export function maskMcpAggregation(row: Record<string, unknown>, ctx: McpMaskContext): MaskOutput {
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

export function maskMcpAggregationServer(
  row: Record<string, unknown>,
  ctx: McpMaskContext,
): MaskOutput {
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

export function maskMcpAggregationTool(
  row: Record<string, unknown>,
  ctx: McpMaskContext,
): MaskOutput {
  const out = newOutput();
  setColumn(row, out, 'tool_name', mapToolName(row.tool_name, ctx.consistency), 'M');
  return out;
}

function sanitizeTool(
  tool: unknown,
  index: number,
  seed: string,
  consistency: McpConsistency,
): Record<string, unknown> | null {
  if (!tool || typeof tool !== 'object' || Array.isArray(tool)) return null;
  // tools_json 外部 JSON 边界：运行期已确认对象且非数组，按已知工具形状读取键。
  const record = tool as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of TOOL_PASSTHROUGH) {
    if (typeof record[key] === 'string') {
      out[key] = mapToolName(record[key], consistency);
    }
  }
  if (
    record.annotations &&
    typeof record.annotations === 'object' &&
    !Array.isArray(record.annotations)
  ) {
    out.annotations = Object.fromEntries(
      Object.entries(record.annotations as Record<string, unknown>).filter(
        ([, value]) => typeof value === 'boolean',
      ),
    );
  }
  out.title = `Fixture-${mapHash(`${seed}:title:${index}`, 8)}`;
  out.description = mapSecret(`${seed}:description:${index}`, 'tool-description');
  out.inputSchema = { type: 'object', properties: {} };
  return out;
}

export function maskMcpToolCache(row: Record<string, unknown>, ctx: McpMaskContext): MaskOutput {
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
    const tools = (parsed as unknown[])
      .map((tool: unknown, index: number) =>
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
