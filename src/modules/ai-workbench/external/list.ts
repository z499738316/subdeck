/*
 * 外部 MCP 工具列表（GET /api/v1/ai-workbench/external-tools，Phase 4 批 7 / F9，§4.9）：
 * - 零外呼、零解密、零写库（只报告 granted=false，不删行）；
 * - servers 按 serverId 升序最多 100 个（truncatedServers）；items 限定在本次返回的 servers 内；
 * - items 按 (serverId, toolName) 升序分页（limit 1–100 默认 50，不透明 cursor）；
 * - 字段严格：{serverId,toolName,workbenchName,title,description,granted,available,unavailableReason}；
 * - unavailableReason 优先级：agent_disabled > server_disabled > transport_unsupported >
 *   tool_disabled > destructive > readonly_missing > schema_invalid > name_invalid > name_conflict。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import type { ExternalMcpPort } from '../../../shared/external-mcp/port.js';
import {
  EXTERNAL_LIST_LIMIT_MAX,
  EXTERNAL_SERVER_NAME_MAX,
  EXTERNAL_SERVERS_MAX,
} from '../../../shared/external-mcp/constants.js';
import { cleanExternalName } from '../../../shared/external-mcp/text.js';
import { listGrantRows, type ExternalGrantRow } from './grants-store.js';
import { evaluateServerTools, type EvaluatedExternalTool } from './evaluate.js';
import type {
  ExternalServiceResult,
  ExternalToolItemView,
  ExternalToolsListData,
  ExternalToolsListInput,
} from './types.js';

interface AgentRow {
  id: number;
  name: string;
  enabled: number;
}

export interface ExternalListDeps {
  db: PlatformDatabase;
  port: ExternalMcpPort;
  reservedNames: ReadonlySet<string>;
}

export function encodeCursor(serverId: number, toolName: string): string {
  return Buffer.from(JSON.stringify({ s: serverId, t: toolName }), 'utf8').toString('base64url');
}

export function decodeCursor(cursor: string): { serverId: number; toolName: string } | null {
  if (typeof cursor !== 'string' || cursor.length === 0 || cursor.length > 1024) return null;
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    const serverId = record.s;
    const toolName = record.t;
    if (typeof serverId !== 'number' || !Number.isInteger(serverId) || serverId <= 0) return null;
    if (typeof toolName !== 'string' || toolName.length === 0 || toolName.length > 512) return null;
    return { serverId, toolName };
  } catch {
    return null;
  }
}

function compareItems(
  left: { serverId: number; toolName: string },
  right: { serverId: number; toolName: string },
): number {
  if (left.serverId !== right.serverId) return left.serverId - right.serverId;
  return left.toolName < right.toolName ? -1 : left.toolName > right.toolName ? 1 : 0;
}

function afterCursor(
  item: { serverId: number; toolName: string },
  cursor: { serverId: number; toolName: string },
): boolean {
  return compareItems(item, cursor) > 0;
}

function grantMatches(grant: ExternalGrantRow | undefined, tool: EvaluatedExternalTool): boolean {
  if (!grant) return false;
  if (!tool.available || tool.workbenchName === null) return false;
  return (
    grant.tool_fingerprint === tool.toolFingerprint &&
    grant.state_fingerprint === tool.stateFingerprint
  );
}

function itemOf(
  tool: EvaluatedExternalTool,
  grant: ExternalGrantRow | undefined,
  agentEnabled: boolean,
): ExternalToolItemView {
  const matched = agentEnabled && grantMatches(grant, tool);
  const unavailableReason = !agentEnabled ? 'agent_disabled' : tool.available ? null : tool.reason;
  return {
    serverId: tool.serverId,
    toolName: tool.toolName,
    workbenchName: tool.workbenchName,
    title: tool.title,
    description: tool.description,
    granted: matched,
    available: tool.available,
    unavailableReason,
  };
}

interface CollectedItem {
  view: ExternalToolItemView;
  serverId: number;
  toolName: string;
}

function collectItems(input: {
  deps: ExternalListDeps;
  agentEnabled: boolean;
  servers: ReturnType<ExternalMcpPort['listServers']>;
  grants: ExternalGrantRow[];
}): CollectedItem[] {
  const { deps, agentEnabled, servers, grants } = input;
  const grantMap = new Map(
    grants.map((grant): [string, ExternalGrantRow] => [
      `${Number(grant.server_id)}\u0000${grant.tool_name}`,
      grant,
    ]),
  );
  const items: CollectedItem[] = [];
  for (const server of servers) {
    const tools = deps.port.listTools(server.serverId);
    const evaluated = evaluateServerTools(server, tools, { reservedNames: deps.reservedNames });
    for (const tool of evaluated) {
      const grant = grantMap.get(`${tool.serverId}\u0000${tool.toolName}`);
      items.push({
        view: itemOf(tool, grant, agentEnabled),
        serverId: tool.serverId,
        toolName: tool.toolName,
      });
    }
  }
  items.sort((left, right) => compareItems(left, right));
  return items;
}

function parseLimit(limit: unknown): number {
  if (limit === undefined) return 50;
  if (typeof limit !== 'number' || !Number.isInteger(limit)) return -1;
  if (limit < 1 || limit > EXTERNAL_LIST_LIMIT_MAX) return -1;
  return limit;
}

function validationFailed<T>(message: string): ExternalServiceResult<T> {
  return { ok: false, status: 422, code: 'validation_failed', message };
}

export function listExternalTools(
  deps: ExternalListDeps,
  input: ExternalToolsListInput,
): ExternalServiceResult<ExternalToolsListData> {
  const limit = parseLimit(input.limit);
  if (limit < 0) return validationFailed('分页参数不合法');
  let cursor: { serverId: number; toolName: string } | null = null;
  if (input.cursor !== undefined) {
    cursor = decodeCursor(input.cursor);
    if (cursor === null) return validationFailed('分页游标不合法');
  }
  const agent = deps.db
    .prepare('SELECT id, name, enabled FROM ai_workbench_agents WHERE id = ?')
    .get(input.agentId) as AgentRow | undefined;
  if (!agent) return { ok: false, status: 404, code: 'not_found', message: '角色不存在' };
  if (input.serverId !== undefined && deps.port.getServer(input.serverId) === null) {
    return { ok: false, status: 404, code: 'not_found', message: 'MCP 服务器不存在' };
  }
  const allServers = deps.port.listServers(input.serverId);
  const truncatedServers = input.serverId === undefined && allServers.length > EXTERNAL_SERVERS_MAX;
  const servers = allServers.slice(0, EXTERNAL_SERVERS_MAX);
  const grants = listGrantRows(deps.db, input.agentId);
  const agentEnabled = Number(agent.enabled) === 1;
  const collected = collectItems({ deps, agentEnabled, servers, grants });
  const filtered = cursor
    ? collected.filter((item) =>
        afterCursor(item, cursor as { serverId: number; toolName: string }),
      )
    : collected;
  const page = filtered.slice(0, limit);
  const hasMore = filtered.length > limit;
  const last = page[page.length - 1];
  return {
    ok: true,
    data: {
      agent: { id: Number(agent.id), name: String(agent.name), enabled: agentEnabled },
      servers: servers.map((server) => ({
        serverId: server.serverId,
        name: cleanExternalName(server.name, EXTERNAL_SERVER_NAME_MAX, `服务器 ${server.serverId}`),
        transport: server.transport,
        enabled: server.enabled,
        cacheState: server.cacheState,
      })),
      items: page.map((item) => item.view),
      nextCursor: hasMore && last ? encodeCursor(last.serverId, last.toolName) : null,
      truncatedServers,
    },
  };
}
