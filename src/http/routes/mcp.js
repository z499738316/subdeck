import { authRoute } from './route.js';

// MCP 管理路由 38 条；契约测试按 #10–#47 固定顺序。
// 顺序是外部契约的一部分：只能追加，不能重排。按 server/aggregation/工具三段拆分。

export function createMcpServerRoutes(handlers) {
  const {
    handleListMcpServers,
    handleCreateMcpServer,
    handleExportMcpConfig,
    handleMcpPublicUrl,
    handleGetMcpServerTools,
    handleUpdateMcpServerTools,
    handleListMcpServerTokens,
    handleCreateMcpServerToken,
    handleGetMcpServer,
    handleUpdateMcpServer,
    handleDeleteMcpServer,
    handleCheckMcpServer,
  } = handlers;
  return [
    authRoute('GET', '/api/mcp/servers', handleListMcpServers),
    authRoute('POST', '/api/mcp/servers', handleCreateMcpServer),
    authRoute('GET', '/api/mcp/export', handleExportMcpConfig),
    authRoute('GET', '/api/mcp/public-url', handleMcpPublicUrl),
    authRoute('GET', /^\/api\/mcp\/servers\/(\d+)\/tools$/, handleGetMcpServerTools),
    authRoute('PUT', /^\/api\/mcp\/servers\/(\d+)\/tools$/, handleUpdateMcpServerTools),
    authRoute('GET', /^\/api\/mcp\/servers\/(\d+)\/tokens$/, handleListMcpServerTokens),
    authRoute('POST', /^\/api\/mcp\/servers\/(\d+)\/tokens$/, handleCreateMcpServerToken),
    authRoute('GET', /^\/api\/mcp\/servers\/(\d+)$/, handleGetMcpServer),
    authRoute('PUT', /^\/api\/mcp\/servers\/(\d+)$/, handleUpdateMcpServer),
    authRoute('DELETE', /^\/api\/mcp\/servers\/(\d+)$/, handleDeleteMcpServer),
    authRoute('POST', /^\/api\/mcp\/servers\/(\d+)\/check$/, handleCheckMcpServer),
  ];
}

export function createMcpAggregationRoutes(handlers) {
  const {
    handleListMcpAggregations,
    handleCreateMcpAggregation,
    handleGetMcpAggregationTools,
    handleUpdateMcpAggregationTools,
    handleListMcpAggregationTokens,
    handleCreateMcpAggregationToken,
    handleCheckMcpAggregation,
    handleCreateAggregationServer,
    handleUpdateAggregationServer,
    handleDeleteAggregationServer,
    handleCheckAggregationServer,
    handleGetMcpAggregation,
    handleUpdateMcpAggregation,
    handleDeleteMcpAggregation,
  } = handlers;
  return [
    authRoute('GET', '/api/mcp/aggregations', handleListMcpAggregations),
    authRoute('POST', '/api/mcp/aggregations', handleCreateMcpAggregation),
    authRoute('GET', /^\/api\/mcp\/aggregations\/(\d+)\/tools$/, handleGetMcpAggregationTools),
    authRoute('PUT', /^\/api\/mcp\/aggregations\/(\d+)\/tools$/, handleUpdateMcpAggregationTools),
    authRoute('GET', /^\/api\/mcp\/aggregations\/(\d+)\/tokens$/, handleListMcpAggregationTokens),
    authRoute('POST', /^\/api\/mcp\/aggregations\/(\d+)\/tokens$/, handleCreateMcpAggregationToken),
    authRoute('POST', /^\/api\/mcp\/aggregations\/(\d+)\/check$/, handleCheckMcpAggregation),
    authRoute('POST', /^\/api\/mcp\/aggregations\/(\d+)\/servers$/, handleCreateAggregationServer),
    authRoute(
      'PUT',
      /^\/api\/mcp\/aggregations\/(\d+)\/servers\/(\d+)$/,
      handleUpdateAggregationServer,
    ),
    authRoute(
      'DELETE',
      /^\/api\/mcp\/aggregations\/(\d+)\/servers\/(\d+)$/,
      handleDeleteAggregationServer,
    ),
    authRoute(
      'POST',
      /^\/api\/mcp\/aggregations\/(\d+)\/servers\/(\d+)\/check$/,
      handleCheckAggregationServer,
    ),
    authRoute('GET', /^\/api\/mcp\/aggregations\/(\d+)$/, handleGetMcpAggregation),
    authRoute('PUT', /^\/api\/mcp\/aggregations\/(\d+)$/, handleUpdateMcpAggregation),
    authRoute('DELETE', /^\/api\/mcp\/aggregations\/(\d+)$/, handleDeleteMcpAggregation),
  ];
}

export function createMcpToolRoutes(handlers) {
  const {
    handleGetMcpTools,
    handleUpdateMcpTools,
    handleResetMcpTools,
    handleListMcpProfiles,
    handleListMcpTokens,
    handleCreateMcpToken,
    handleMcpPreview,
    handleMcpTokenTools,
    handleRotateMcpToken,
    handleRevokeMcpToken,
  } = handlers;
  return [
    authRoute('GET', '/api/mcp/tools', handleGetMcpTools),
    authRoute('PUT', '/api/mcp/tools', handleUpdateMcpTools),
    authRoute('POST', '/api/mcp/tools/reset', handleResetMcpTools),
    authRoute('GET', '/api/mcp/profiles', handleListMcpProfiles),
    authRoute('GET', '/api/mcp/tokens', handleListMcpTokens),
    authRoute('POST', '/api/mcp/tokens', handleCreateMcpToken),
    authRoute('GET', '/api/mcp/tokens/preview', handleMcpPreview),
    authRoute('GET', /^\/api\/mcp\/tokens\/(\d+)\/tools$/, handleMcpTokenTools),
    authRoute('POST', /^\/api\/mcp\/tokens\/(\d+)\/rotate$/, handleRotateMcpToken),
    authRoute('POST', /^\/api\/mcp\/tokens\/(\d+)\/revoke$/, handleRevokeMcpToken),
    authRoute('DELETE', /^\/api\/mcp\/tokens\/(\d+)$/, handleRevokeMcpToken),
    authRoute('GET', '/api/mcp/preview', handleMcpPreview),
  ];
}
