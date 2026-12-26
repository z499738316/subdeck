/* B3b resources AI 路由：reveal / 上游密钥 / 单密钥测试（顶层 handler）。 */
import { API_SCHEMAS } from '../contracts/index.js';
import { SCHEMAS } from '../contracts/resources-contracts.js';
import { RUNTIME_ID_PARAMS, RUNTIME_KEY_PARAMS } from '../contracts/runtime-params.js';
import {
  adminUsername,
  paramsId,
  paramsKeyId,
  sendCreated,
  sendData,
  sendNoContent,
  writeAudit,
} from './resources-route-utils.js';

const EMPTY = API_SCHEMAS.EmptyQuery;
const EMPTY_BODY = API_SCHEMAS.EmptyBody;
const S = SCHEMAS;
const RATE_REVEAL = { max: 10, windowMs: 60_000, key: 'ip' };
const RATE_KEY_TEST = { max: 10, windowMs: 60_000, key: 'ip' };

/** 资源视图 seam：审计只读 id/name。 */
interface ResourceViewLike {
  id: unknown;
  name: unknown;
}

/** 上游密钥视图 seam。 */
interface UpstreamKeyLike {
  id: unknown;
  name: unknown;
  enabled: unknown;
}

/** 单密钥测试结果 seam。 */
interface KeyTestResultLike {
  key?: { name?: unknown } | null;
  ok: unknown;
  status: unknown;
  errorKind: unknown;
  durationMs: unknown;
}

/** 资源服务 seam（本文件只调用这些方法）。 */
interface ResourceServiceLike {
  get(id: number): { row: { revision: unknown }; view: ResourceViewLike };
  revealKey(id: number): unknown;
  listKeys(id: number): unknown;
  createKey(id: number, body: Record<string, unknown>): UpstreamKeyLike;
  orderKeys(id: number, ids: unknown): { count?: unknown };
  updateKey(id: number, keyId: number, body: Record<string, unknown>): UpstreamKeyLike;
  deleteKey(id: number, keyId: number): UpstreamKeyLike;
  testKey(id: number, keyId: number, body: Record<string, unknown>): Promise<KeyTestResultLike>;
}

interface RouteContext {
  b3b: { resources: ResourceServiceLike };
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

interface AiRoute {
  method: 'get' | 'post' | 'put' | 'delete';
  path: string;
  config?: Record<string, unknown>;
  schema: Record<string, unknown>;
  handler: (context: RouteContext, request: RouteRequest, reply: RouteReply) => unknown;
}

async function auditResource(
  context: RouteContext,
  request: RouteRequest,
  action: string,
  current: { view: ResourceViewLike },
  detail?: unknown,
) {
  writeAudit(
    context,
    request,
    action,
    {
      targetType: 'resource',
      targetId: current.view.id,
      targetName: current.view.name,
      detail,
    },
    await adminUsername(context),
  );
}

async function handleReveal(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const service = context.b3b.resources;
  const current = service.get(paramsId(request));
  let result: unknown;
  try {
    result = service.revealKey(paramsId(request));
  } catch (err) {
    await auditResource(context, request, 'ai.key_reveal', current);
    throw err;
  }
  await auditResource(context, request, 'ai.key_reveal', current);
  return sendData(reply, result);
}

function handleListKeys(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  return sendData(reply, context.b3b.resources.listKeys(paramsId(request)));
}

async function handleCreateKey(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const service = context.b3b.resources;
  const key = service.createKey(paramsId(request), request.body || {});
  const current = service.get(paramsId(request));
  await auditResource(context, request, 'resource.ai_upstream_key_create', current, {
    keyName: key.name,
    enabled: key.enabled,
  });
  return sendCreated(
    reply,
    request,
    `/api/v1/resources/${paramsId(request)}/ai-upstream-keys/${key.id}`,
    { key },
  );
}

async function handleOrderKeys(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const service = context.b3b.resources;
  const result = service.orderKeys(paramsId(request), request.body?.ids);
  const current = service.get(paramsId(request));
  await auditResource(context, request, 'resource.ai_upstream_keys_reorder', current, {
    count: result.count || 0,
  });
  return sendData(reply, result);
}

async function handleUpdateKey(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const service = context.b3b.resources;
  const key = service.updateKey(paramsId(request), paramsKeyId(request), request.body || {});
  const current = service.get(paramsId(request));
  await auditResource(context, request, 'resource.ai_upstream_key_update', current, {
    keyId: key.id,
    keyName: key.name,
    enabled: key.enabled,
    keyChanged: request.body?.key !== undefined,
  });
  return sendData(reply, { key });
}

async function handleDeleteKey(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const service = context.b3b.resources;
  const key = service.deleteKey(paramsId(request), paramsKeyId(request));
  const current = service.get(paramsId(request));
  await auditResource(context, request, 'resource.ai_upstream_key_delete', current, {
    keyId: key.id,
    keyName: key.name,
  });
  return sendNoContent(reply);
}

async function handleTestKey(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const service = context.b3b.resources;
  const current = service.get(paramsId(request));
  const result = await service.testKey(paramsId(request), paramsKeyId(request), request.body || {});
  await auditResource(context, request, 'resource.ai_upstream_key_test', current, {
    keyId: paramsKeyId(request),
    keyName: result.key?.name || '',
    ok: result.ok,
    status: result.status,
    errorKind: result.errorKind,
    durationMs: result.durationMs,
  });
  return sendData(reply, result);
}

const AI_ROUTES: AiRoute[] = [
  {
    method: 'post',
    path: '/api/v1/resources/:id/secrets/ai-key/reveal',
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: RATE_REVEAL,
    },
    schema: {
      querystring: EMPTY,
      params: RUNTIME_ID_PARAMS,
      body: EMPTY_BODY,
      response: { 200: S.ResourceAiKeyRevealResponse },
    },
    handler: handleReveal,
  },
  {
    config: { ai: false, aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露' },
    method: 'get',
    path: '/api/v1/resources/:id/ai-upstream-keys',
    schema: {
      querystring: EMPTY,
      params: RUNTIME_ID_PARAMS,
      response: { 200: S.ResourceUpstreamKeyListResponse },
    },
    handler: handleListKeys,
  },
  {
    config: { ai: false, aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露' },
    method: 'post',
    path: '/api/v1/resources/:id/ai-upstream-keys',
    schema: {
      querystring: EMPTY,
      params: RUNTIME_ID_PARAMS,
      body: S.ResourceUpstreamKeyCreate,
      response: { 201: S.ResourceUpstreamKeyResponse },
    },
    handler: handleCreateKey,
  },
  {
    config: { ai: false, aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露' },
    method: 'put',
    path: '/api/v1/resources/:id/ai-upstream-keys/order',
    schema: {
      querystring: EMPTY,
      params: RUNTIME_ID_PARAMS,
      body: S.ResourceUpstreamKeyOrder,
      response: { 200: S.ResourceUpstreamKeyListResponse },
    },
    handler: handleOrderKeys,
  },
  {
    config: { ai: false, aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露' },
    method: 'put',
    path: '/api/v1/resources/:id/ai-upstream-keys/:keyId',
    schema: {
      querystring: EMPTY,
      params: RUNTIME_KEY_PARAMS,
      body: S.ResourceUpstreamKeyUpdate,
      response: { 200: S.ResourceUpstreamKeyResponse },
    },
    handler: handleUpdateKey,
  },
  {
    config: { ai: false, aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露' },
    method: 'delete',
    path: '/api/v1/resources/:id/ai-upstream-keys/:keyId',
    schema: { querystring: EMPTY, params: RUNTIME_KEY_PARAMS },
    handler: handleDeleteKey,
  },
  {
    method: 'post',
    path: '/api/v1/resources/:id/ai-upstream-keys/:keyId/actions/test',
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: RATE_KEY_TEST,
    },
    schema: {
      querystring: EMPTY,
      params: RUNTIME_KEY_PARAMS,
      body: S.ResourceUpstreamKeyTest,
      response: { 200: S.ResourceUpstreamKeyTestResponse },
    },
    handler: handleTestKey,
  },
];

export function registerResourceAiRoutes(app: RouteApp, context: RouteContext) {
  for (const route of AI_ROUTES) {
    app[route.method](
      route.path,
      { ...(route.config ? { config: route.config } : {}), schema: route.schema },
      (request, reply) => route.handler(context, request, reply),
    );
  }
}
