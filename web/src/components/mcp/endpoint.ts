import { api } from '@/lib/api';
import { ApiError } from '@/lib/errors';
import type { JsonObject } from '@/lib/types';
import type { McpEndpointRef } from './types';
import type { ToolsConfigData } from './tools-model';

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

export function listEndpointTokens(endpoint: McpEndpointRef, params: JsonObject = {}) {
  return endpoint.type === 'aggregation'
    ? api.mcpAggregationTokens(endpoint.id, params)
    : api.mcpServerTokens(endpoint.id, params);
}

export function createEndpointToken(endpoint: McpEndpointRef, input: JsonObject) {
  return endpoint.type === 'aggregation'
    ? api.createMcpAggregationToken(endpoint.id, input)
    : api.createMcpServerToken(endpoint.id, input);
}

/** 工具响应统一去掉 `{data}` 包裹；内置项走同一端点，字段集合更宽。 */
export async function listEndpointTools(endpoint: McpEndpointRef): Promise<ToolsConfigData> {
  const response =
    endpoint.type === 'aggregation'
      ? await api.mcpAggregationTools(endpoint.id)
      : await api.mcpServerTools(endpoint.id);
  return response.data;
}

export function saveEndpointTools(endpoint: McpEndpointRef, input: JsonObject) {
  return endpoint.type === 'aggregation'
    ? api.saveMcpAggregationTools(endpoint.id, input)
    : api.saveMcpServerTools(endpoint.id, input);
}

/** 只有内置端点有服务端“恢复默认”接口；外部/聚合恢复默认走按端点保存工具开关。 */
export function resetEndpointTools(endpoint: McpEndpointRef) {
  if (!isBuiltinEndpoint(endpoint)) {
    return Promise.reject(new Error('仅内置 MCP 端点支持立即恢复默认'));
  }
  return api.resetMcpTools();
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

/**
 * 契约 `fieldErrors[{ path, message }]` → 表单字段错误。
 * path 形如 `body.name`、`body.env[0].key`；只取顶层字段名并按首次出现收敛。
 */
export function mcpFieldErrors(error: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!(error instanceof ApiError)) return out;
  for (const item of error.fieldErrors) {
    const path = String(item.path ?? '').replace(/^body\./, '');
    const top = path.split(/[.[]/)[0];
    if (!top || out[top]) continue;
    if (item.message) out[top] = item.message;
  }
  return out;
}
