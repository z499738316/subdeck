import type {
  AggregateDiffResponse,
  AggregateVersionDetailResponse,
  AggregateVersionListResponse,
  MCP_AGGREGATION_CHECK_RESPONSE,
  MCP_AGGREGATION_LIST_RESPONSE,
  MCP_AGGREGATION_RESPONSE,
  MCP_AGGREGATION_RESTORE_RESPONSE,
  MCP_AGGREGATION_TOOLS_RESPONSE,
  MCP_AGGREGATION_TOOLS_UPDATE,
  MCP_AGGREGATION_UPDATE,
  MCP_EMPTY_BODY,
  MCP_EXPORT_RESPONSE,
  MCP_MEMBER_CHECK_RESPONSE,
  MCP_MEMBER_CREATE,
  MCP_MEMBER_RESPONSE,
  MCP_MEMBER_UPDATE,
  MCP_RESOURCE_TOOLS_RESPONSE,
  MCP_RESOURCE_TOOLS_UPDATE,
  MCP_SERVER_CHECK_RESPONSE,
  MCP_SERVER_CREATE,
  MCP_SERVER_LIST_RESPONSE,
  MCP_SERVER_RESPONSE,
  MCP_SERVER_UPDATE,
  MCP_TEST_CALL_BODY,
  MCP_TEST_CALL_RESPONSE,
  MCP_TOKEN_CREATE,
  MCP_TOKEN_CREATE_RESPONSE,
  MCP_TOKEN_LIST_RESPONSE,
  MCP_TOKEN_ROTATE_RESPONSE,
  MCP_TOKEN_TOOLS_RESPONSE,
  MCP_TOOLS_RESET_RESPONSE,
  MCP_TOOLS_UPDATE_RESPONSE,
} from '../contracts/generated';
import { request } from './client';

type Body = Record<string, unknown>;
type Id = number | string;

function paging(params: Record<string, unknown> = {}) {
  return {
    page: params.page as number | undefined,
    pageSize: (params.pageSize as number | undefined) ?? 50,
    q: params.q as string | undefined,
  };
}

/** MCP 管理：列表 data=外部项 / meta.builtin=内置项；Token 明文只在创建/轮换响应出现一次。 */
export const mcpApi = {
  mcpServers: (params: Record<string, unknown> = {}, signal?: AbortSignal) =>
    request<MCP_SERVER_LIST_RESPONSE>('mcpServersList', {
      query: paging(params),
      signal,
    }),
  createMcpServer: (input: MCP_SERVER_CREATE) =>
    request<MCP_SERVER_RESPONSE>('mcpServersCreate', { method: 'POST', body: input }),
  updateMcpServer: (id: Id, input: MCP_SERVER_UPDATE) =>
    request<MCP_SERVER_RESPONSE>('mcpServersUpdate', {
      method: 'PUT',
      params: { id },
      body: input,
    }),
  deleteMcpServer: (id: Id) =>
    request<void>('mcpServersDelete', { method: 'DELETE', params: { id } }),
  checkMcpServer: (id: Id) =>
    request<MCP_SERVER_CHECK_RESPONSE>('mcpServersCheck', {
      method: 'POST',
      params: { id },
      body: {},
    }),
  testCallMcpServer: (id: Id, input: MCP_TEST_CALL_BODY) =>
    request<MCP_TEST_CALL_RESPONSE>('mcpServersTestCall', {
      method: 'POST',
      params: { id },
      body: input,
    }),
  exportMcpConfig: (params: Record<string, unknown> = {}) =>
    request<MCP_EXPORT_RESPONSE>('mcpExport', {
      query: {
        target: params.target as string | undefined,
        id: params.id as number | undefined,
        format: params.format as string | undefined,
        plaintext: params.plaintext as boolean | undefined,
        confirm: params.confirm as boolean | undefined,
      },
    }),
  resetMcpTools: () =>
    request<MCP_TOOLS_RESET_RESPONSE>('mcpToolsReset', { method: 'POST', body: {} }),
  mcpServerTools: (id: Id, refresh = false) =>
    request<MCP_RESOURCE_TOOLS_RESPONSE>('mcpServersToolsGet', {
      params: { id },
      query: { refresh },
    }),
  saveMcpServerTools: (id: Id, input: MCP_RESOURCE_TOOLS_UPDATE) =>
    request<MCP_TOOLS_UPDATE_RESPONSE>('mcpServersToolsUpdate', {
      method: 'PUT',
      params: { id },
      body: input,
    }),
  mcpServerTokens: (id: Id, params: Record<string, unknown> = {}) =>
    request<MCP_TOKEN_LIST_RESPONSE>('mcpServersTokensList', {
      params: { id },
      query: paging(params),
    }),
  createMcpServerToken: (id: Id, input: MCP_TOKEN_CREATE) =>
    request<MCP_TOKEN_CREATE_RESPONSE>('mcpServersTokensCreate', {
      method: 'POST',
      params: { id },
      body: input,
    }),
  mcpAggregations: (params: Record<string, unknown> = {}, signal?: AbortSignal) =>
    request<MCP_AGGREGATION_LIST_RESPONSE>('mcpAggregationsList', {
      query: paging(params),
      signal,
    }),
  mcpAggregation: (id: Id, signal?: AbortSignal) =>
    request<MCP_AGGREGATION_RESPONSE>('mcpAggregationsGet', { params: { id }, signal }),
  mcpAggregationVersions: (id: Id, params: Record<string, unknown> = {}) =>
    request<AggregateVersionListResponse>('mcpAggregationsVersionsList', {
      params: { id },
      query: {
        page: params.page as number | undefined,
        pageSize: params.pageSize as number | undefined,
      },
    }),
  mcpAggregationVersion: (id: Id, versionId: Id) =>
    request<AggregateVersionDetailResponse>('mcpAggregationsVersionGet', {
      params: { id, versionId },
    }),
  mcpAggregationVersionDiff: (id: Id, from?: number, to?: number) =>
    request<AggregateDiffResponse>('mcpAggregationsVersionDiff', {
      params: { id },
      query: { from, to },
    }),
  restoreMcpAggregationVersion: (id: Id, versionId: Id, revision?: number | null) =>
    request<MCP_AGGREGATION_RESTORE_RESPONSE>('mcpAggregationsVersionRestore', {
      method: 'POST',
      params: { id, versionId },
      body: {},
      ifMatch:
        typeof revision === 'number' && Number.isFinite(revision) && revision >= 1
          ? `"rev-${Math.trunc(revision)}"`
          : undefined,
    }),
  createMcpAggregation: (input: Body) =>
    request<MCP_AGGREGATION_RESPONSE>('mcpAggregationsCreate', { method: 'POST', body: input }),
  updateMcpAggregation: (id: Id, input: MCP_AGGREGATION_UPDATE) =>
    request<MCP_AGGREGATION_RESPONSE>('mcpAggregationsUpdate', {
      method: 'PUT',
      params: { id },
      body: input,
    }),
  deleteMcpAggregation: (id: Id, confirm = true) =>
    request<void>('mcpAggregationsDelete', {
      method: 'DELETE',
      params: { id },
      query: { confirm },
    }),
  mcpAggregationTools: (id: Id, refresh = false) =>
    request<MCP_AGGREGATION_TOOLS_RESPONSE>('mcpAggregationsToolsGet', {
      params: { id },
      query: { refresh },
    }),
  saveMcpAggregationTools: (id: Id, input: MCP_AGGREGATION_TOOLS_UPDATE) =>
    request<MCP_TOOLS_UPDATE_RESPONSE>('mcpAggregationsToolsUpdate', {
      method: 'PUT',
      params: { id },
      body: input,
    }),
  mcpAggregationTokens: (id: Id, params: Record<string, unknown> = {}) =>
    request<MCP_TOKEN_LIST_RESPONSE>('mcpAggregationsTokensList', {
      params: { id },
      query: paging(params),
    }),
  createMcpAggregationToken: (id: Id, input: MCP_TOKEN_CREATE) =>
    request<MCP_TOKEN_CREATE_RESPONSE>('mcpAggregationsTokensCreate', {
      method: 'POST',
      params: { id },
      body: input,
    }),
  addMcpAggregationServer: (id: Id, input: MCP_MEMBER_CREATE) =>
    request<MCP_MEMBER_RESPONSE>('mcpAggregationsMembersCreate', {
      method: 'POST',
      params: { id },
      body: input,
    }),
  updateMcpAggregationServer: (id: Id, serverId: Id, input: MCP_MEMBER_UPDATE) =>
    request<MCP_MEMBER_RESPONSE>('mcpAggregationsMembersUpdate', {
      method: 'PUT',
      params: { id, sid: serverId },
      body: input,
    }),
  removeMcpAggregationServer: (id: Id, serverId: Id) =>
    request<void>('mcpAggregationsMembersDelete', {
      method: 'DELETE',
      params: { id, sid: serverId },
    }),
  checkMcpAggregationServer: (id: Id, serverId: Id) =>
    request<MCP_MEMBER_CHECK_RESPONSE>('mcpAggregationsMembersCheck', {
      method: 'POST',
      params: { id, sid: serverId },
      body: {} satisfies MCP_EMPTY_BODY,
    }),
  checkMcpAggregation: (id: Id) =>
    request<MCP_AGGREGATION_CHECK_RESPONSE>('mcpAggregationsCheck', {
      method: 'POST',
      params: { id },
      body: {},
    }),
  rotateMcpToken: (id: Id) =>
    request<MCP_TOKEN_ROTATE_RESPONSE>('mcpTokensRotate', {
      method: 'POST',
      params: { id },
      body: {},
    }),
  revokeMcpToken: (id: Id) =>
    request<void>('mcpTokensRevoke', { method: 'DELETE', params: { id } }),
  mcpTokenTools: (id: Id, profile?: string) =>
    request<MCP_TOKEN_TOOLS_RESPONSE>('mcpTokensTools', {
      params: { id },
      query: { profile },
    }),
};
