/* B5b MCP servers/export/public-url 路由（13 操作，只挂根 /api/v1）。 */
import { HttpError } from '../../../infra/errors.js';
import { API_SCHEMAS } from '../contracts/index.js';
import { SCHEMAS } from '../contracts/b5b-mcp-contracts.js';
import {
  EMPTY_BODY,
  EMPTY_QUERY,
  RATE_ACTION,
  RATE_EXPORT,
  RATE_READ,
  RATE_WRITE,
  SERVER_ROUTE_ID,
} from './b5b-mcp-route-utils.js';
import {
  assertBuiltinBody,
  handleCheckServer,
  handleCreateServer,
  handleCreateServerToken,
  handleDeleteServer,
  handleExport,
  handleGetServer,
  handleGetServerTools,
  handleListServers,
  handleListServerTokens,
  handlePublicUrl,
  handleTestCall,
  handleUpdateServer,
  handleUpdateServerTools,
} from './b5b-mcp-servers-handlers.js';

const S = SCHEMAS;

/** handler 上下文与请求/reply 类型从实现函数推导，保证注册面与实现同源。 */
type HandlerContext = Parameters<typeof handleListServers>[0];
type HandlerRequest = Parameters<typeof handleListServers>[1];
type HandlerReply = Parameters<typeof handleListServers>[2];
type RouteHandler = (request: HandlerRequest, reply: HandlerReply) => unknown;

/** Fastify app seam（只声明本文件注册的方法）。 */
interface RouteApp {
  get(path: string, options: unknown, handler: RouteHandler): unknown;
  post(path: string, options: unknown, handler: RouteHandler): unknown;
  put(path: string, options: unknown, handler: RouteHandler): unknown;
  delete(path: string, options: unknown, handler: RouteHandler): unknown;
}

interface ServerRoute {
  method: 'get' | 'post' | 'put' | 'delete';
  path: string;
  config?: Record<string, unknown>;
  schema: Record<string, unknown>;
  preValidation?: (request: HandlerRequest) => unknown;
  requestOptions?: Record<string, unknown>;
  handler: (context: HandlerContext, request: HandlerRequest, reply: HandlerReply) => unknown;
}

const ROUTES: ServerRoute[] = [
  {
    method: 'get',
    path: '/api/v1/mcp/servers',
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: RATE_READ,
    },
    schema: {
      querystring: API_SCHEMAS.MCP_LIST_QUERY,
      response: { 200: S.MCP_SERVER_LIST_RESPONSE },
    },
    handler: handleListServers,
  },
  {
    method: 'post',
    path: '/api/v1/mcp/servers',
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: RATE_WRITE,
    },
    schema: {
      querystring: EMPTY_QUERY,
      body: API_SCHEMAS.MCP_SERVER_CREATE,
      response: { 201: S.MCP_SERVER_RESPONSE },
    },
    handler: handleCreateServer,
  },
  {
    method: 'get',
    path: '/api/v1/mcp/export',
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: RATE_EXPORT,
    },
    schema: { querystring: API_SCHEMAS.MCP_EXPORT_QUERY, response: { 200: S.MCP_EXPORT_RESPONSE } },
    handler: handleExport,
  },
  {
    method: 'get',
    path: '/api/v1/mcp/public-url',
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: RATE_READ,
    },
    schema: { querystring: EMPTY_QUERY, response: { 200: S.MCP_PUBLIC_URL_RESPONSE } },
    handler: handlePublicUrl,
  },
  {
    method: 'get',
    path: `/api/v1/mcp/servers/${SERVER_ROUTE_ID}/tools`,
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: RATE_READ,
    },
    schema: {
      querystring: EMPTY_QUERY,
      params: API_SCHEMAS.MCP_SERVER_ID_PARAMS,
      response: { 200: S.MCP_SERVER_TOOLS_RESPONSE },
    },
    handler: handleGetServerTools,
  },
  {
    method: 'put',
    path: `/api/v1/mcp/servers/${SERVER_ROUTE_ID}/tools`,
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: RATE_WRITE,
    },
    schema: {
      querystring: EMPTY_QUERY,
      params: API_SCHEMAS.MCP_SERVER_ID_PARAMS,
      body: API_SCHEMAS.MCP_RESOURCE_TOOLS_UPDATE,
      response: { 200: S.MCP_TOOLS_UPDATE_RESPONSE },
    },
    handler: handleUpdateServerTools,
  },
  {
    method: 'get',
    path: `/api/v1/mcp/servers/${SERVER_ROUTE_ID}/tokens`,
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: RATE_READ,
    },
    schema: {
      querystring: API_SCHEMAS.MCP_LIST_QUERY,
      params: API_SCHEMAS.MCP_SERVER_ID_PARAMS,
      response: { 200: S.MCP_TOKEN_LIST_RESPONSE },
    },
    handler: handleListServerTokens,
  },
  {
    method: 'post',
    path: `/api/v1/mcp/servers/${SERVER_ROUTE_ID}/tokens`,
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: RATE_WRITE,
    },
    schema: {
      querystring: EMPTY_QUERY,
      params: API_SCHEMAS.MCP_SERVER_ID_PARAMS,
      body: API_SCHEMAS.MCP_TOKEN_CREATE,
      response: { 201: S.MCP_TOKEN_CREATE_RESPONSE },
    },
    handler: handleCreateServerToken,
  },
  {
    method: 'get',
    path: `/api/v1/mcp/servers/${SERVER_ROUTE_ID}`,
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: RATE_READ,
    },
    schema: {
      querystring: EMPTY_QUERY,
      params: API_SCHEMAS.MCP_SERVER_ID_PARAMS,
      response: { 200: S.MCP_SERVER_RESPONSE },
    },
    handler: handleGetServer,
  },
  {
    method: 'put',
    path: `/api/v1/mcp/servers/${SERVER_ROUTE_ID}`,
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: RATE_WRITE,
    },
    schema: {
      querystring: EMPTY_QUERY,
      params: API_SCHEMAS.MCP_SERVER_ID_PARAMS,
      body: API_SCHEMAS.MCP_SERVER_UPDATE,
      response: { 200: S.MCP_SERVER_RESPONSE },
    },
    preValidation: assertBuiltinBody,
    handler: handleUpdateServer,
  },
  {
    method: 'delete',
    path: `/api/v1/mcp/servers/${SERVER_ROUTE_ID}`,
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: RATE_WRITE,
    },
    schema: { querystring: EMPTY_QUERY, params: API_SCHEMAS.MCP_SERVER_ID_PARAMS },
    handler: handleDeleteServer,
  },
  {
    method: 'post',
    path: `/api/v1/mcp/servers/${SERVER_ROUTE_ID}/actions/check`,
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: RATE_ACTION,
    },
    schema: {
      querystring: EMPTY_QUERY,
      params: API_SCHEMAS.MCP_SERVER_ID_PARAMS,
      body: EMPTY_BODY,
      response: { 200: S.MCP_SERVER_CHECK_RESPONSE },
    },
    handler: handleCheckServer,
  },
  {
    method: 'post',
    path: `/api/v1/mcp/servers/${SERVER_ROUTE_ID}/actions/test-call`,
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: RATE_ACTION,
      bodyLimit: 256 * 1024,
    },
    schema: {
      querystring: EMPTY_QUERY,
      params: API_SCHEMAS.MCP_SERVER_ID_PARAMS,
      body: API_SCHEMAS.MCP_TEST_CALL_BODY,
      response: { 200: S.MCP_TEST_CALL_RESPONSE },
    },
    requestOptions: { bodyLimit: 256 * 1024 },
    preValidation: async (request) => {
      if (String(request.params.id) === '0') {
        throw new HttpError(400, '内置端点不支持试调用', { code: 'builtin_not_supported' });
      }
    },
    handler: handleTestCall,
  },
];

export function registerB5bMcpServerRoutes(app: RouteApp, context: HandlerContext) {
  for (const route of ROUTES) {
    const options = {
      schema: route.schema,
      ...(route.config ? { config: route.config } : {}),
      ...(route.preValidation ? { preValidation: route.preValidation } : {}),
      ...(route.requestOptions || {}),
    };
    app[route.method](route.path, options, (request, reply) =>
      route.handler(context, request, reply),
    );
  }
}
