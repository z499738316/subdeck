import { api } from '@/lib/api';
import type { JsonObject } from '@/lib/api-types';
import type { McpEndpointRef } from './types';

export interface ToolChange {
  name: string;
  toolName?: string;
  serverId?: number;
  enabled: boolean;
}

/** 内置 subdeck 端点固定为 server id=0；只有它支持工具重置与 Token 工具预览。 */
export function isBuiltinEndpoint(endpoint: McpEndpointRef): boolean {
  return endpoint.type === 'server' && Number(endpoint.id) === 0;
}

export function endpointQueryKey(endpoint: McpEndpointRef): string[] {
  return [endpoint.type, String(endpoint.id)];
}

export function listEndpointTokens(endpoint: McpEndpointRef) {
  return endpoint.type === 'aggregation'
    ? api.mcpAggregationTokens(endpoint.id)
    : api.mcpServerTokens(endpoint.id);
}

export function createEndpointToken(endpoint: McpEndpointRef, input: JsonObject) {
  return endpoint.type === 'aggregation'
    ? api.createMcpAggregationToken(endpoint.id, input)
    : api.createMcpServerToken(endpoint.id, input);
}

export function listEndpointTools(endpoint: McpEndpointRef) {
  return endpoint.type === 'aggregation'
    ? api.mcpAggregationTools(endpoint.id)
    : api.mcpServerTools(endpoint.id);
}

export function saveEndpointTools(endpoint: McpEndpointRef, input: JsonObject) {
  return endpoint.type === 'aggregation'
    ? api.saveMcpAggregationTools(endpoint.id, input)
    : api.saveMcpServerTools(endpoint.id, input);
}

/** 只有内置端点有服务端“恢复默认”接口；外部/聚合恢复默认只回填草稿。 */
export function resetEndpointTools(endpoint: McpEndpointRef) {
  return isBuiltinEndpoint(endpoint) ? api.resetMcpTools() : Promise.resolve(null);
}

/** Token 轮换/撤销走全局端点（server/aggregation 共用）。 */
export function rotateEndpointToken(tokenId: number | string) {
  return api.rotateMcpToken(tokenId);
}

export function revokeEndpointToken(tokenId: number | string) {
  return api.revokeMcpToken(tokenId);
}

export function buildToolSavePayload(endpoint: McpEndpointRef, changes: ToolChange[]): JsonObject {
  if (endpoint.type === 'aggregation') {
    return {
      tools: changes.map((change) => ({
        serverId: change.serverId,
        toolName: change.toolName ?? change.name,
        enabled: change.enabled,
      })),
    };
  }
  const tools: Record<string, boolean> = {};
  for (const change of changes) tools[change.name] = change.enabled;
  return { tools };
}

export function buildExportParams(
  endpoint: McpEndpointRef,
  format: string,
  plaintext: boolean,
): JsonObject {
  const params: JsonObject = {
    target: endpoint.type === 'aggregation' ? 'aggregation' : 'resource',
    id: endpoint.id,
    format,
  };
  if (plaintext) {
    params.plaintext = 1;
    params.confirm = 1;
  }
  return params;
}

/** 导出文件名只含公开语义，不含 Token/地址。 */
export function exportFileName(endpoint: McpEndpointRef, format: string): string {
  const safeName = endpoint.name
    .trim()
    .replace(/[\\/:*?"<>|\s]+/g, '-')
    .slice(0, 48);
  return `${safeName || endpoint.type}-${format}.json`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** 后端 MCP 校验错误在 error.errorDetails（数组），这里按 field 收敛成表单错误。 */
export function extractMcpFieldErrors(error: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!isRecord(error)) return out;
  const data = (error as { data?: unknown }).data;
  if (!isRecord(data) || !isRecord(data.error)) return out;
  const details = data.error.errorDetails;
  if (!Array.isArray(details)) return out;
  for (const item of details) {
    if (!isRecord(item) || typeof item.field !== 'string') continue;
    if (typeof item.message === 'string' && !out[item.field]) out[item.field] = item.message;
  }
  // HttpError 的额外字段直接展开在 error 上（如 toolScope 校验的 code/field/tool）。
  if (typeof data.error.field === 'string' && typeof data.error.message === 'string') {
    if (!out[data.error.field]) out[data.error.field] = data.error.message;
  }
  return out;
}
