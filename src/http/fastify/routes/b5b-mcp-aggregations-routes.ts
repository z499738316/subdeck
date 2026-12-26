/* B5b MCP aggregations 路由（14 操作：聚合/成员/工具/Token/检查）。 */
import { API_SCHEMAS } from '../contracts/index.js';
import { SCHEMAS } from '../contracts/b5b-mcp-contracts.js';
import {
  EMPTY_BODY,
  EMPTY_QUERY,
  MEMBER_ROUTE_IDS,
  POSITIVE_ROUTE_ID,
  RATE_ACTION,
  RATE_READ,
  RATE_WRITE,
} from './b5b-mcp-route-utils.js';
import {
  handleCheckAggregation,
  handleCheckMember,
  handleCreate,
  handleCreateMember,
  handleCreateToken,
  handleDelete,
  handleDeleteMember,
  handleGet,
  handleList,
  handleListTokens,
  handleToolsGet,
  handleToolsUpdate,
  handleUpdate,
  handleUpdateMember,
  handleVersionDiff,
  handleVersionGet,
  handleVersionRestore,
  handleVersionsList,
} from './b5b-mcp-aggregations-handlers.js';

const S = SCHEMAS;
const VERSION_ROUTE_IDS = `${POSITIVE_ROUTE_ID}/versions/:versionId(^[1-9][0-9]{0,11}$)`;

/** handler 上下文与请求/reply 类型从实现函数推导，保证注册面与实现同源。 */
type HandlerContext = Parameters<typeof handleList>[0];
type HandlerRequest = Parameters<typeof handleList>[1];
type HandlerReply = Parameters<typeof handleList>[2];
type RouteHandler = (request: HandlerRequest, reply: HandlerReply) => unknown;

/** Fastify app seam（只声明本文件注册的方法）。 */
interface RouteApp {
  get(path: string, options: unknown, handler: RouteHandler): unknown;
  post(path: string, options: unknown, handler: RouteHandler): unknown;
  put(path: string, options: unknown, handler: RouteHandler): unknown;
  delete(path: string, options: unknown, handler: RouteHandler): unknown;
}

interface AggregationRoute {
  method: 'get' | 'post' | 'put' | 'delete';
  path: string;
  config?: Record<string, unknown>;
  schema: Record<string, unknown>;
  handler: (context: HandlerContext, request: HandlerRequest, reply: HandlerReply) => unknown;
}

const ROUTES: AggregationRoute[] = [
  {
    method: 'get',
    path: '/api/v1/mcp/aggregations',
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: RATE_READ,
    },
    schema: {
      querystring: API_SCHEMAS.MCP_LIST_QUERY,
      response: { 200: S.MCP_AGGREGATION_LIST_RESPONSE },
    },
    handler: handleList,
  },
  {
    method: 'post',
    path: '/api/v1/mcp/aggregations',
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: RATE_WRITE,
    },
    schema: {
      querystring: EMPTY_QUERY,
      body: API_SCHEMAS.MCP_AGGREGATION_CREATE,
      response: { 201: S.MCP_AGGREGATION_RESPONSE },
    },
    handler: handleCreate,
  },
  {
    method: 'get',
    path: `/api/v1/mcp/aggregations/${POSITIVE_ROUTE_ID}/tools`,
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: RATE_READ,
    },
    schema: {
      querystring: API_SCHEMAS.MCP_AGG_TOOLS_QUERY,
      params: API_SCHEMAS.MCP_POSITIVE_ID_PARAMS,
      response: { 200: S.MCP_AGGREGATION_TOOLS_RESPONSE },
    },
    handler: handleToolsGet,
  },
  {
    method: 'put',
    path: `/api/v1/mcp/aggregations/${POSITIVE_ROUTE_ID}/tools`,
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: RATE_WRITE,
    },
    schema: {
      querystring: EMPTY_QUERY,
      params: API_SCHEMAS.MCP_POSITIVE_ID_PARAMS,
      body: API_SCHEMAS.MCP_AGGREGATION_TOOLS_UPDATE,
      response: { 200: S.MCP_TOOLS_UPDATE_RESPONSE },
    },
    handler: handleToolsUpdate,
  },
  {
    method: 'get',
    path: `/api/v1/mcp/aggregations/${POSITIVE_ROUTE_ID}/tokens`,
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: RATE_READ,
    },
    schema: {
      querystring: API_SCHEMAS.MCP_LIST_QUERY,
      params: API_SCHEMAS.MCP_POSITIVE_ID_PARAMS,
      response: { 200: S.MCP_TOKEN_LIST_RESPONSE },
    },
    handler: handleListTokens,
  },
  {
    method: 'post',
    path: `/api/v1/mcp/aggregations/${POSITIVE_ROUTE_ID}/tokens`,
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: RATE_WRITE,
    },
    schema: {
      querystring: EMPTY_QUERY,
      params: API_SCHEMAS.MCP_POSITIVE_ID_PARAMS,
      body: API_SCHEMAS.MCP_TOKEN_CREATE,
      response: { 201: S.MCP_TOKEN_CREATE_RESPONSE },
    },
    handler: handleCreateToken,
  },
  {
    method: 'post',
    path: `/api/v1/mcp/aggregations/${POSITIVE_ROUTE_ID}/actions/check`,
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: RATE_ACTION,
    },
    schema: {
      querystring: EMPTY_QUERY,
      params: API_SCHEMAS.MCP_POSITIVE_ID_PARAMS,
      body: EMPTY_BODY,
      response: { 200: S.MCP_AGGREGATION_CHECK_RESPONSE },
    },
    handler: handleCheckAggregation,
  },
  {
    method: 'post',
    path: `/api/v1/mcp/aggregations/${POSITIVE_ROUTE_ID}/servers`,
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: RATE_WRITE,
    },
    schema: {
      querystring: EMPTY_QUERY,
      params: API_SCHEMAS.MCP_POSITIVE_ID_PARAMS,
      body: API_SCHEMAS.MCP_MEMBER_CREATE,
      response: { 201: S.MCP_MEMBER_RESPONSE },
    },
    handler: handleCreateMember,
  },
  {
    method: 'put',
    path: `/api/v1/mcp/aggregations/${MEMBER_ROUTE_IDS}`,
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: RATE_WRITE,
    },
    schema: {
      querystring: EMPTY_QUERY,
      params: API_SCHEMAS.MCP_MEMBER_PARAMS,
      body: API_SCHEMAS.MCP_MEMBER_UPDATE,
      response: { 200: S.MCP_MEMBER_RESPONSE },
    },
    handler: handleUpdateMember,
  },
  {
    method: 'delete',
    path: `/api/v1/mcp/aggregations/${MEMBER_ROUTE_IDS}`,
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: RATE_WRITE,
    },
    schema: { querystring: EMPTY_QUERY, params: API_SCHEMAS.MCP_MEMBER_PARAMS },
    handler: handleDeleteMember,
  },
  {
    method: 'post',
    path: `/api/v1/mcp/aggregations/${MEMBER_ROUTE_IDS}/actions/check`,
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: RATE_ACTION,
    },
    schema: {
      querystring: EMPTY_QUERY,
      params: API_SCHEMAS.MCP_MEMBER_PARAMS,
      body: EMPTY_BODY,
      response: { 200: S.MCP_MEMBER_CHECK_RESPONSE },
    },
    handler: handleCheckMember,
  },
  {
    method: 'get',
    path: `/api/v1/mcp/aggregations/${POSITIVE_ROUTE_ID}`,
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: RATE_READ,
    },
    schema: {
      querystring: EMPTY_QUERY,
      params: API_SCHEMAS.MCP_POSITIVE_ID_PARAMS,
      response: { 200: S.MCP_AGGREGATION_RESPONSE },
    },
    handler: handleGet,
  },
  {
    method: 'put',
    path: `/api/v1/mcp/aggregations/${POSITIVE_ROUTE_ID}`,
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: RATE_WRITE,
    },
    schema: {
      querystring: EMPTY_QUERY,
      params: API_SCHEMAS.MCP_POSITIVE_ID_PARAMS,
      body: API_SCHEMAS.MCP_AGGREGATION_UPDATE,
      response: { 200: S.MCP_AGGREGATION_RESPONSE },
    },
    handler: handleUpdate,
  },
  {
    method: 'delete',
    path: `/api/v1/mcp/aggregations/${POSITIVE_ROUTE_ID}`,
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: RATE_WRITE,
    },
    schema: {
      querystring: API_SCHEMAS.MCP_DELETE_AGG_QUERY,
      params: API_SCHEMAS.MCP_POSITIVE_ID_PARAMS,
    },
    handler: handleDelete,
  },
  {
    method: 'get',
    path: `/api/v1/mcp/aggregations/${POSITIVE_ROUTE_ID}/versions`,
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: RATE_READ,
    },
    schema: {
      querystring: API_SCHEMAS.AggregatePageQuery,
      params: API_SCHEMAS.MCP_POSITIVE_ID_PARAMS,
      response: { 200: API_SCHEMAS.AggregateVersionListResponse },
    },
    handler: handleVersionsList,
  },
  {
    method: 'get',
    path: `/api/v1/mcp/aggregations/${POSITIVE_ROUTE_ID}/versions/diff`,
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: RATE_READ,
    },
    schema: {
      querystring: API_SCHEMAS.AggregateDiffQuery,
      params: API_SCHEMAS.MCP_POSITIVE_ID_PARAMS,
      response: { 200: API_SCHEMAS.AggregateDiffResponse },
    },
    handler: handleVersionDiff,
  },
  {
    method: 'get',
    path: `/api/v1/mcp/aggregations/${VERSION_ROUTE_IDS}`,
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: RATE_READ,
    },
    schema: {
      querystring: EMPTY_QUERY,
      params: API_SCHEMAS.MCP_VERSION_PARAMS,
      response: { 200: API_SCHEMAS.AggregateVersionDetailResponse },
    },
    handler: handleVersionGet,
  },
  {
    method: 'post',
    path: `/api/v1/mcp/aggregations/${VERSION_ROUTE_IDS}/actions/restore`,
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: RATE_WRITE,
    },
    schema: {
      querystring: EMPTY_QUERY,
      params: API_SCHEMAS.MCP_VERSION_PARAMS,
      body: EMPTY_BODY,
      response: { 200: S.MCP_AGGREGATION_RESTORE_RESPONSE },
    },
    handler: handleVersionRestore,
  },
];

export function registerB5bMcpAggregationRoutes(app: RouteApp, context: HandlerContext) {
  for (const route of ROUTES) {
    const options = { schema: route.schema, ...(route.config ? { config: route.config } : {}) };
    app[route.method](route.path, options, (request, reply) =>
      route.handler(context, request, reply),
    );
  }
}
