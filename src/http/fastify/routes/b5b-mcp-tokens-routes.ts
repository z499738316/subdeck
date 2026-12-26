/* B5b MCP tools/profiles/tokens/preview 路由（10 操作）。 */
import { HttpError } from '../../../infra/errors.js';
import { paginationOf, readPagination } from '../../../modules/b3b/pagination.js';
import { API_SCHEMAS } from '../contracts/index.js';
import { SCHEMAS } from '../contracts/b5b-mcp-contracts.js';
import { denyPatRequest } from './pat-cookie-only.js';
import {
  EMPTY_BODY,
  EMPTY_QUERY,
  POSITIVE_ROUTE_ID,
  RATE_READ,
  RATE_WRITE,
  audit,
  paramsId,
  publicInfoFor,
  queryText,
  sendCreated,
  sendData,
  sendList,
  sendNoContent,
  textIncludes,
} from './b5b-mcp-route-utils.js';

const S = SCHEMAS;

/** 工具配置 seam：GET/PUT 会回填 server 快照（运行期原地赋值）。 */
interface ToolsConfigLike {
  server?: { name?: unknown } | null;
  tools: Array<{ enabled?: unknown }>;
  totalToolCount?: unknown;
  [key: string]: unknown;
}

interface ToolsPrefsResultLike {
  changed?: unknown;
  categories?: unknown;
  tools?: unknown;
  affectedTokens?: unknown;
  version?: unknown;
  listChangedSent?: unknown;
  config?: ToolsConfigLike;
  [key: string]: unknown;
}

/** Token 视图 seam：明文只在创建/轮换响应，审计只用前缀。 */
interface TokenViewLike {
  id: unknown;
  name: unknown;
  profile: unknown;
  tokenPrefix: unknown;
  prefix?: unknown;
  toolScope?: unknown;
  status?: unknown;
  endpointType?: unknown;
  endpointId?: unknown;
  [key: string]: unknown;
}

/** MCP 管理服务 seam（本文件只调用这些方法）。 */
interface McpAdminLike {
  builtinConfig: {
    getMcpToolConfigForClient(): ToolsConfigLike;
    updateMcpToolPrefs(body: Record<string, unknown>): ToolsPrefsResultLike;
    resetMcpToolPrefs(): ToolsPrefsResultLike;
    toolPreviewPayload(profile: unknown, toolScope?: unknown): Record<string, unknown>;
    builtinMcpServerItem(info: unknown): unknown;
  };
  builtin: { listProfiles(): Array<{ key?: unknown }> };
  tokens: {
    list(filter: { endpointType: string; endpointId: unknown }): unknown[];
    summaryFor(filter: { endpointType: string; endpointId: unknown }): unknown;
    create(
      body: Record<string, unknown>,
      options: {
        endpointType: string;
        endpointId: unknown;
        validateToolScope?: (toolScope: unknown) => unknown;
      },
    ): { item: TokenViewLike; plaintext?: unknown };
    get(id: unknown): TokenViewLike | null;
    revoke(id: unknown): TokenViewLike;
    rotate(id: unknown): { item: TokenViewLike; previousPrefix: unknown };
  };
}

interface RouteContext {
  b5b: {
    admin: McpAdminLike;
    gateway: {
      broadcastToolsChanged(kind: string, id: unknown): number;
      closeForToken(tokenId: unknown, reason: string): unknown;
    };
  };
  auditWriter?: { write(entry: Record<string, unknown>): unknown };
  getAuthService?: () => Promise<{ getAdminUsername?: () => unknown }>;
}

/** Fastify 请求 seam：本文件只读取这些成员（schema/guard 负责校验）。 */
interface RouteRequest {
  body?: Record<string, unknown>;
  query?: Record<string, unknown>;
  params: Record<string, string>;
  headers?: Record<string, unknown>;
  auth?: { kind?: unknown; permission?: unknown };
  id?: unknown;
  raw: {
    url?: string;
    headers?: Record<string, string | string[] | undefined>;
    socket?: { remoteAddress?: string; [key: symbol]: unknown };
    connection?: { remoteAddress?: string };
  };
}

/** Fastify reply seam。 */
interface RouteReply {
  header(name: string, value: string): RouteReply;
  type(value: string): RouteReply;
  code(status: number): RouteReply;
  send(payload?: unknown): unknown;
}

type RouteHandler = (request: RouteRequest, reply: RouteReply) => unknown;

interface RouteApp {
  get(path: string, options: unknown, handler: RouteHandler): unknown;
  post(path: string, options: unknown, handler: RouteHandler): unknown;
  put(path: string, options: unknown, handler: RouteHandler): unknown;
  delete(path: string, options: unknown, handler: RouteHandler): unknown;
}

interface TokenRoute {
  method: 'get' | 'post' | 'put' | 'delete';
  path: string;
  config?: Record<string, unknown>;
  schema: Record<string, unknown>;
  handler: (context: RouteContext, request: RouteRequest, reply: RouteReply) => unknown;
}

function slice(items: unknown[], query: unknown) {
  const { page, pageSize, offset } = readPagination(query || {});
  return {
    page: items.slice(offset, offset + pageSize),
    pagination: paginationOf({ page, pageSize, total: items.length }),
  };
}

export async function handleGetTools(
  context: RouteContext,
  request: RouteRequest,
  reply: RouteReply,
) {
  await denyPatRequest(context, request);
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

export async function handleUpdateTools(
  context: RouteContext,
  request: RouteRequest,
  reply: RouteReply,
) {
  await denyPatRequest(context, request);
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

export async function handleResetTools(
  context: RouteContext,
  request: RouteRequest,
  reply: RouteReply,
) {
  await denyPatRequest(context, request);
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

async function handleListProfiles(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const profiles = context.b5b.admin.builtin.listProfiles();
  const page = slice(profiles, request.query);
  return sendList(reply, page.page, page.pagination);
}

async function handleListTokens(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const admin = context.b5b.admin;
  const needle = queryText(request.query);
  const items = admin.tokens
    .list({ endpointType: 'resource', endpointId: 0 })
    .filter((item) => !needle || textIncludes((item as { name?: unknown }).name, needle));
  const page = slice(items, request.query);
  return sendList(reply, page.page, page.pagination, {
    summary: admin.tokens.summaryFor({ endpointType: 'resource', endpointId: 0 }),
    endpointType: 'resource',
    endpointId: 0,
    profiles: admin.builtin.listProfiles(),
  });
}

async function handleCreateToken(context: RouteContext, request: RouteRequest, reply: RouteReply) {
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

async function handleRevokeToken(context: RouteContext, request: RouteRequest, reply: RouteReply) {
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

function resolveProfile(context: RouteContext, requested: unknown, fallback: unknown) {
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

async function handleTokenTools(context: RouteContext, request: RouteRequest, reply: RouteReply) {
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

async function handleRotateToken(context: RouteContext, request: RouteRequest, reply: RouteReply) {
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

function handlePreview(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const profile = resolveProfile(context, request.query?.profile, 'readonly');
  return sendData(reply, context.b5b.admin.builtinConfig.toolPreviewPayload(profile));
}

const ROUTES: TokenRoute[] = [
  {
    method: 'get',
    path: '/api/v1/mcp/tools',
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: RATE_READ,
    },
    schema: { querystring: EMPTY_QUERY, response: { 200: S.MCP_BUILTIN_TOOLS_RESPONSE } },
    handler: handleGetTools,
  },
  {
    method: 'put',
    path: '/api/v1/mcp/tools',
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: RATE_WRITE,
    },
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
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: RATE_WRITE,
    },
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
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: RATE_READ,
    },
    schema: { querystring: API_SCHEMAS.MCP_LIST_QUERY, response: { 200: S.MCP_PROFILES_RESPONSE } },
    handler: handleListProfiles,
  },
  {
    method: 'get',
    path: '/api/v1/mcp/tokens',
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: RATE_READ,
    },
    schema: {
      querystring: API_SCHEMAS.MCP_LIST_QUERY,
      response: { 200: S.MCP_TOKEN_LIST_RESPONSE },
    },
    handler: handleListTokens,
  },
  {
    method: 'post',
    path: '/api/v1/mcp/tokens',
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: RATE_WRITE,
    },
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
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: RATE_WRITE,
    },
    schema: { querystring: EMPTY_QUERY, params: API_SCHEMAS.MCP_POSITIVE_ID_PARAMS },
    handler: handleRevokeToken,
  },
  {
    method: 'get',
    path: `/api/v1/mcp/tokens/${POSITIVE_ROUTE_ID}/tools`,
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: RATE_READ,
    },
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
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: RATE_WRITE,
    },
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
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: RATE_READ,
    },
    schema: {
      querystring: API_SCHEMAS.MCP_PREVIEW_QUERY,
      response: { 200: S.MCP_PREVIEW_RESPONSE },
    },
    handler: handlePreview,
  },
];

export function registerB5bMcpTokenRoutes(app: RouteApp, context: RouteContext) {
  for (const route of ROUTES) {
    const options = { schema: route.schema, ...(route.config ? { config: route.config } : {}) };
    app[route.method](route.path, options, (request, reply) =>
      route.handler(context, request, reply),
    );
  }
}
