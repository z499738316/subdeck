/* B5b MCP tools/profiles/tokens/preview 路由（10 操作）。 */
import { HttpError } from '../../../infra/errors.js';
import { paginationOf, readPagination } from '../../../modules/b3b/pagination.js';
import { API_SCHEMAS } from '../contracts/index.js';
import { SCHEMAS } from '../contracts/b5b-mcp-contracts.js';
import {
  EMPTY_BODY,
  EMPTY_QUERY,
  POSITIVE_ROUTE_ID,
  RATE_READ,
  RATE_WRITE,
  audit,
  paramsId,
  publicInfoFor,
  sendCreated,
  sendData,
  sendList,
  sendNoContent,
} from './b5b-mcp-route-utils.js';

const S = SCHEMAS;

function slice(items, query) {
  const { page, pageSize, offset } = readPagination(query || {});
  return {
    page: items.slice(offset, offset + pageSize),
    pagination: paginationOf({ page, pageSize, total: items.length }),
  };
}

async function handleGetTools(context, request, reply) {
  const info = publicInfoFor(context, request);
  const admin = context.b5b.admin;
  const config = admin.builtinConfig.getMcpToolConfigForClient();
  return sendData(reply, {
    ...config,
    ...info,
    server: admin.builtinConfig.builtinMcpServerItem(info),
    toolCount: config.totalToolCount,
    enabledCount: config.tools.filter((tool) => tool.enabled).length,
    cachedAt: '',
    lastError: '',
  });
}

async function handleUpdateTools(context, request, reply) {
  const admin = context.b5b.admin;
  const result = admin.builtinConfig.updateMcpToolPrefs(request.body || {});
  result.listChangedSent = context.b5b.gateway.broadcastToolsChanged('resource', 0) > 0;
  await audit(context, request, 'mcp.tools_update', {
    targetType: 'mcp',
    targetId: 0,
    targetName: 'subdeck',
    detail: {
      changed: result.changed,
      categories: result.categories,
      tools: result.tools,
      affectedTokens: result.affectedTokens,
      version: result.version,
      listChangedSent: result.listChangedSent,
    },
  });
  return sendData(reply, result);
}

async function handleResetTools(context, request, reply) {
  const admin = context.b5b.admin;
  const result = admin.builtinConfig.resetMcpToolPrefs();
  result.listChangedSent = context.b5b.gateway.broadcastToolsChanged('resource', 0) > 0;
  result.config = admin.builtinConfig.getMcpToolConfigForClient();
  await audit(context, request, 'mcp.tools_update', {
    targetType: 'mcp',
    targetId: 0,
    targetName: 'subdeck',
    detail: { reset: true, version: result.version, listChangedSent: result.listChangedSent },
  });
  return sendData(reply, result);
}

async function handleListProfiles(context, request, reply) {
  const profiles = context.b5b.admin.builtin.listProfiles();
  const page = slice(profiles, request.query);
  return sendList(reply, page.page, page.pagination);
}

async function handleListTokens(context, request, reply) {
  const admin = context.b5b.admin;
  const items = admin.tokens.list({ endpointType: 'resource', endpointId: 0 });
  const page = slice(items, request.query);
  return sendList(reply, page.page, page.pagination, {
    summary: admin.tokens.summaryFor({ endpointType: 'resource', endpointId: 0 }),
    endpointType: 'resource',
    endpointId: 0,
    profiles: admin.builtin.listProfiles(),
  });
}

async function handleCreateToken(context, request, reply) {
  const admin = context.b5b.admin;
  const result = admin.tokens.create(request.body || {}, {
    endpointType: 'resource',
    endpointId: 0,
  });
  await audit(context, request, 'mcp.token_create', {
    targetType: 'mcp_token',
    targetId: result.item.id,
    targetName: result.item.name,
    detail: {
      endpointType: 'resource',
      endpointId: 0,
      profile: result.item.profile,
      prefix: result.item.tokenPrefix,
      expiresAt: result.item.expiresAt,
      rateLimit: result.item.rateLimit,
    },
  });
  return sendCreated(reply, request, `/api/v1/mcp/tokens/${result.item.id}`, result);
}

async function handleRevokeToken(context, request, reply) {
  const id = paramsId(request);
  const admin = context.b5b.admin;
  const item = admin.tokens.revoke(id);
  context.b5b.gateway.closeForToken(item.id, 'token_revoked');
  await audit(context, request, 'mcp.token_revoke', {
    targetType: 'mcp_token',
    targetId: item.id,
    targetName: item.name,
    detail: {
      prefix: item.tokenPrefix,
      status: item.status,
      endpointType: item.endpointType,
      endpointId: item.endpointId,
    },
  });
  return sendNoContent(reply);
}

function resolveProfile(context, requested, fallback) {
  const profile = requested || fallback;
  const keys = new Set(context.b5b.admin.builtin.listProfiles().map((item) => item.key));
  if (!keys.has(String(profile || ''))) {
    throw new HttpError(400, '未知 Profile', {
      code: 'invalid_profile',
      fieldErrors: [{ path: 'query.profile', message: '未知 Profile' }],
    });
  }
  return profile;
}

async function handleTokenTools(context, request, reply) {
  const id = paramsId(request);
  const admin = context.b5b.admin;
  const token = admin.tokens.get(id);
  if (!token) throw new HttpError(404, 'Token 不存在', { code: 'token_not_found' });
  const profile = resolveProfile(context, request.query?.profile, token.profile);
  const payload = admin.builtinConfig.toolPreviewPayload(profile, token.toolScope);
  return sendData(reply, {
    ...payload,
    token: {
      id: token.id,
      name: token.name,
      tokenPrefix: token.tokenPrefix,
      prefix: token.prefix,
      endpointType: token.endpointType,
      endpointId: token.endpointId,
    },
  });
}

async function handleRotateToken(context, request, reply) {
  const id = paramsId(request);
  const admin = context.b5b.admin;
  const result = admin.tokens.rotate(id);
  context.b5b.gateway.closeForToken(id, 'token_rotated');
  await audit(context, request, 'mcp.token_rotate', {
    targetType: 'mcp_token',
    targetId: result.item.id,
    targetName: result.item.name,
    detail: {
      oldPrefix: result.previousPrefix,
      prefix: result.item.tokenPrefix,
      endpointType: result.item.endpointType,
      endpointId: result.item.endpointId,
    },
  });
  return sendData(reply, result);
}

function handlePreview(context, request, reply) {
  const profile = resolveProfile(context, request.query?.profile, 'readonly');
  return sendData(reply, context.b5b.admin.builtinConfig.toolPreviewPayload(profile));
}

const ROUTES = [
  {
    method: 'get',
    path: '/api/v1/mcp/tools',
    config: { rateLimit: RATE_READ },
    schema: { querystring: EMPTY_QUERY, response: { 200: S.MCP_BUILTIN_TOOLS_RESPONSE } },
    handler: handleGetTools,
  },
  {
    method: 'put',
    path: '/api/v1/mcp/tools',
    config: { rateLimit: RATE_WRITE },
    schema: {
      querystring: EMPTY_QUERY,
      body: API_SCHEMAS.MCP_BUILTIN_TOOLS_UPDATE,
      response: { 200: S.MCP_TOOLS_UPDATE_RESPONSE },
    },
    handler: handleUpdateTools,
  },
  {
    method: 'post',
    path: '/api/v1/mcp/tools/actions/reset',
    config: { rateLimit: RATE_WRITE },
    schema: {
      querystring: EMPTY_QUERY,
      body: EMPTY_BODY,
      response: { 200: S.MCP_TOOLS_RESET_RESPONSE },
    },
    handler: handleResetTools,
  },
  {
    method: 'get',
    path: '/api/v1/mcp/profiles',
    config: { rateLimit: RATE_READ },
    schema: { querystring: API_SCHEMAS.MCP_LIST_QUERY, response: { 200: S.MCP_PROFILES_RESPONSE } },
    handler: handleListProfiles,
  },
  {
    method: 'get',
    path: '/api/v1/mcp/tokens',
    config: { rateLimit: RATE_READ },
    schema: {
      querystring: API_SCHEMAS.MCP_LIST_QUERY,
      response: { 200: S.MCP_TOKEN_LIST_RESPONSE },
    },
    handler: handleListTokens,
  },
  {
    method: 'post',
    path: '/api/v1/mcp/tokens',
    config: { rateLimit: RATE_WRITE },
    schema: {
      querystring: EMPTY_QUERY,
      body: API_SCHEMAS.MCP_TOKEN_CREATE,
      response: { 201: S.MCP_TOKEN_CREATE_RESPONSE },
    },
    handler: handleCreateToken,
  },
  {
    method: 'delete',
    path: `/api/v1/mcp/tokens/${POSITIVE_ROUTE_ID}`,
    config: { rateLimit: RATE_WRITE },
    schema: { querystring: EMPTY_QUERY, params: API_SCHEMAS.MCP_POSITIVE_ID_PARAMS },
    handler: handleRevokeToken,
  },
  {
    method: 'get',
    path: `/api/v1/mcp/tokens/${POSITIVE_ROUTE_ID}/tools`,
    config: { rateLimit: RATE_READ },
    schema: {
      querystring: API_SCHEMAS.MCP_TOKEN_TOOLS_QUERY,
      params: API_SCHEMAS.MCP_POSITIVE_ID_PARAMS,
      response: { 200: S.MCP_TOKEN_TOOLS_RESPONSE },
    },
    handler: handleTokenTools,
  },
  {
    method: 'post',
    path: `/api/v1/mcp/tokens/${POSITIVE_ROUTE_ID}/actions/rotate`,
    config: { rateLimit: RATE_WRITE },
    schema: {
      querystring: EMPTY_QUERY,
      params: API_SCHEMAS.MCP_POSITIVE_ID_PARAMS,
      body: EMPTY_BODY,
      response: { 200: S.MCP_TOKEN_ROTATE_RESPONSE },
    },
    handler: handleRotateToken,
  },
  {
    method: 'get',
    path: '/api/v1/mcp/preview',
    config: { rateLimit: RATE_READ },
    schema: {
      querystring: API_SCHEMAS.MCP_PREVIEW_QUERY,
      response: { 200: S.MCP_PREVIEW_RESPONSE },
    },
    handler: handlePreview,
  },
];

export function registerB5bMcpTokenRoutes(app, context) {
  for (const route of ROUTES) {
    const options = { schema: route.schema, ...(route.config ? { config: route.config } : {}) };
    app[route.method](route.path, options, (request, reply) =>
      route.handler(context, request, reply),
    );
  }
}
