import type {
  JsonObject,
  McpAggregationCheckResponse,
  McpAggregationListResponse,
  McpAggregationResponse,
  McpCheckResponse,
  McpServerListResponse,
  McpServerResponse,
  McpTestCallInput,
  McpTestCallResponse,
  McpTokenCreateResponse,
  McpTokenListResponse,
  McpToolsResponse,
} from '../api-types';
import { request, withQuery } from './client';

export const mcpApi = {
  mcpServers: (signal?: AbortSignal) =>
    request<McpServerListResponse>('/api/mcp/servers', { signal }),
  mcpServer: (id: number | string, signal?: AbortSignal) =>
    request<McpServerResponse>(`/api/mcp/servers/${id}`, { signal }),
  createMcpServer: (input: JsonObject) =>
    request<McpServerResponse>('/api/mcp/servers', { method: 'POST', body: input }),
  updateMcpServer: (id: number | string, input: JsonObject) =>
    request<McpServerResponse>(`/api/mcp/servers/${id}`, { method: 'PUT', body: input }),
  deleteMcpServer: (id: number | string) =>
    request<{ ok: boolean }>(`/api/mcp/servers/${id}`, { method: 'DELETE' }),
  checkMcpServer: (id: number | string) =>
    request<McpCheckResponse>(`/api/mcp/servers/${id}/check`, { method: 'POST' }),
  testCallMcpServer: (id: number | string, input: McpTestCallInput) =>
    request<McpTestCallResponse>(`/api/mcp/servers/${id}/test-call`, {
      method: 'POST',
      body: input,
    }),
  exportMcpConfig: (params: JsonObject = {}) =>
    request<JsonObject>(withQuery('/api/mcp/export', params)),
  mcpPublicUrl: () => request<JsonObject>('/api/mcp/public-url'),
  mcpTools: () => request<McpToolsResponse>('/api/mcp/tools'),
  updateMcpTools: (input: JsonObject) =>
    request<McpToolsResponse>('/api/mcp/tools', { method: 'PUT', body: input }),
  resetMcpTools: () => request<McpToolsResponse>('/api/mcp/tools/reset', { method: 'POST' }),
  mcpProfiles: () => request<{ profiles: McpTokenListResponse['profiles'] }>('/api/mcp/profiles'),
  mcpTokens: (params: JsonObject = {}) =>
    request<McpTokenListResponse>(withQuery('/api/mcp/tokens', params)),
  createMcpToken: (input: JsonObject) =>
    request<McpTokenCreateResponse>('/api/mcp/tokens', { method: 'POST', body: input }),
  rotateMcpToken: (id: number | string) =>
    request<McpTokenCreateResponse>(`/api/mcp/tokens/${id}/rotate`, {
      method: 'POST',
      body: { confirm: true },
    }),
  revokeMcpToken: (id: number | string) =>
    request<{ ok: boolean }>(`/api/mcp/tokens/${id}`, { method: 'DELETE' }),
  mcpTokenPreview: (profile: string) =>
    request<JsonObject>(withQuery('/api/mcp/tokens/preview', { profile })),
  mcpTokenTools: (id: number | string) => request<JsonObject>(`/api/mcp/tokens/${id}/tools`),
  mcpServerTools: (id: number | string) =>
    request<McpToolsResponse>(`/api/mcp/servers/${id}/tools`),
  saveMcpServerTools: (id: number | string, input: JsonObject) =>
    request<JsonObject>(`/api/mcp/servers/${id}/tools`, { method: 'PUT', body: input }),
  mcpServerTokens: (id: number | string) =>
    request<McpTokenListResponse>(`/api/mcp/servers/${id}/tokens`),
  createMcpServerToken: (id: number | string, input: JsonObject) =>
    request<McpTokenCreateResponse>(`/api/mcp/servers/${id}/tokens`, {
      method: 'POST',
      body: input,
    }),

  mcpAggregations: () => request<McpAggregationListResponse>('/api/mcp/aggregations'),
  mcpAggregation: (id: number | string) =>
    request<McpAggregationResponse>(`/api/mcp/aggregations/${id}`),
  createMcpAggregation: (input: JsonObject) =>
    request<McpAggregationResponse>('/api/mcp/aggregations', { method: 'POST', body: input }),
  updateMcpAggregation: (id: number | string, input: JsonObject) =>
    request<McpAggregationResponse>(`/api/mcp/aggregations/${id}`, { method: 'PUT', body: input }),
  deleteMcpAggregation: (id: number | string) =>
    request<{ ok: boolean }>(withQuery(`/api/mcp/aggregations/${id}`, { confirm: true }), {
      method: 'DELETE',
    }),
  mcpAggregationTools: (id: number | string) =>
    request<McpToolsResponse>(`/api/mcp/aggregations/${id}/tools`),
  saveMcpAggregationTools: (id: number | string, input: JsonObject) =>
    request<JsonObject>(`/api/mcp/aggregations/${id}/tools`, { method: 'PUT', body: input }),
  mcpAggregationTokens: (id: number | string) =>
    request<McpTokenListResponse>(`/api/mcp/aggregations/${id}/tokens`),
  createMcpAggregationToken: (id: number | string, input: JsonObject) =>
    request<McpTokenCreateResponse>(`/api/mcp/aggregations/${id}/tokens`, {
      method: 'POST',
      body: input,
    }),
  addMcpAggregationServer: (id: number | string, input: JsonObject) =>
    request<JsonObject>(`/api/mcp/aggregations/${id}/servers`, { method: 'POST', body: input }),
  updateMcpAggregationServer: (id: number | string, serverId: number | string, input: JsonObject) =>
    request<JsonObject>(`/api/mcp/aggregations/${id}/servers/${serverId}`, {
      method: 'PUT',
      body: input,
    }),
  removeMcpAggregationServer: (id: number | string, serverId: number | string) =>
    request<JsonObject>(`/api/mcp/aggregations/${id}/servers/${serverId}`, { method: 'DELETE' }),
  checkMcpAggregationServer: (id: number | string, serverId: number | string) =>
    request<McpCheckResponse>(`/api/mcp/aggregations/${id}/servers/${serverId}/check`, {
      method: 'POST',
    }),
  checkMcpAggregation: (id: number | string) =>
    request<McpAggregationCheckResponse>(`/api/mcp/aggregations/${id}/check`, { method: 'POST' }),
};
