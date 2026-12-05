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
} from './b5b-mcp-aggregations-handlers.js';

const S = SCHEMAS;

const ROUTES = [
  {
    method: 'get',
    path: '/api/v1/mcp/aggregations',
    config: { rateLimit: RATE_READ },
    schema: {
      querystring: API_SCHEMAS.MCP_LIST_QUERY,
      response: { 200: S.MCP_AGGREGATION_LIST_RESPONSE },
    },
    handler: handleList,
  },
  {
    method: 'post',
    path: '/api/v1/mcp/aggregations',
    config: { rateLimit: RATE_WRITE },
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
    config: { rateLimit: RATE_READ },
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
    config: { rateLimit: RATE_WRITE },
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
    config: { rateLimit: RATE_READ },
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
    config: { rateLimit: RATE_WRITE },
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
    config: { rateLimit: RATE_ACTION },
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
    config: { rateLimit: RATE_WRITE },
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
    config: { rateLimit: RATE_WRITE },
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
    config: { rateLimit: RATE_WRITE },
    schema: { querystring: EMPTY_QUERY, params: API_SCHEMAS.MCP_MEMBER_PARAMS },
    handler: handleDeleteMember,
  },
  {
    method: 'post',
    path: `/api/v1/mcp/aggregations/${MEMBER_ROUTE_IDS}/actions/check`,
    config: { rateLimit: RATE_ACTION },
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
    config: { rateLimit: RATE_READ },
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
    config: { rateLimit: RATE_WRITE },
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
    config: { rateLimit: RATE_WRITE },
    schema: {
      querystring: API_SCHEMAS.MCP_DELETE_AGG_QUERY,
      params: API_SCHEMAS.MCP_POSITIVE_ID_PARAMS,
    },
    handler: handleDelete,
  },
];

export function registerB5bMcpAggregationRoutes(app, context) {
  for (const route of ROUTES) {
    const options = { schema: route.schema, ...(route.config ? { config: route.config } : {}) };
    app[route.method](route.path, options, (request, reply) =>
      route.handler(context, request, reply),
    );
  }
}
