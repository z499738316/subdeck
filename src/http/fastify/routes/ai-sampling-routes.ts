/*
 * AI 请求采样管理路由（4.11.0）：配置、列表、详情、清空。
 * 全部 Cookie-only：路由级策略在 src/modules/auth/pat/policy.js，
 * handler 级再兜底拒绝任一 PAT（含读写），匿名仍由全局鉴权 401。
 */
import { API_SCHEMAS } from '../contracts/index.js';
import { HttpError } from '../../../infra/errors.js';
import { denyPatRequest } from './pat-cookie-only.js';
import { adminUsername, sendData, writeAudit } from './b3b-helpers.js';

const EMPTY = API_SCHEMAS.EmptyQuery;

/** AI 采样服务 seam（由组合根注入；本文件只调用这些方法）。 */
interface SamplingServiceLike {
  readConfig(): unknown;
  updateConfig(body: Record<string, unknown>): {
    enabled: unknown;
    ratioPercent: unknown;
    maxPerHour: unknown;
    retentionHours: unknown;
  };
  list(query: Record<string, unknown>): {
    items: unknown[];
    pagination: unknown;
    meta: unknown;
  };
  get(id: string): unknown;
  clear(): unknown;
}

interface RouteContext {
  services?: { b5a?: { sampling?: SamplingServiceLike } };
  auditWriter?: { write(entry: Record<string, unknown>): unknown };
  getAuthService?: () => Promise<{ getAdminUsername?: () => unknown }>;
}

/** Fastify 请求 seam：本文件只读取这些成员（schema/guard 负责校验）。 */
interface RouteRequest {
  body?: Record<string, unknown>;
  query?: Record<string, unknown>;
  params: Record<string, string>;
  headers?: Record<string, unknown>;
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

/** 采样路由条目：method 收敛为实际注册的三个字面量。 */
interface SamplingRoute {
  method: 'get' | 'put' | 'post';
  path: string;
  config?: Record<string, unknown>;
  schema: Record<string, unknown>;
  handler: (context: RouteContext, request: RouteRequest, reply: RouteReply) => unknown;
}

/** Fastify app seam（只声明本文件通过动态 method 使用的方法）。 */
interface RouteApp {
  get(path: string, options: unknown, handler: RouteHandler): unknown;
  put(path: string, options: unknown, handler: RouteHandler): unknown;
  post(path: string, options: unknown, handler: RouteHandler): unknown;
}

function notFound() {
  return new HttpError(404, '采样记录不存在', { code: 'not_found' });
}

function samplingOf(context: RouteContext) {
  const service = context.services?.b5a?.sampling;
  if (!service) throw new HttpError(503, '采样服务暂不可用', { code: 'unavailable' });
  return service;
}

async function handleConfigGet(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  await denyPatRequest(context, request);
  return sendData(reply, samplingOf(context).readConfig());
}

async function handleConfigUpdate(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  await denyPatRequest(context, request);
  const saved = samplingOf(context).updateConfig(request.body || {});
  writeAudit(
    context,
    request,
    'ai_sampling.update',
    {
      targetType: 'ai',
      targetName: 'AI 采样',
      detail: {
        enabled: saved.enabled,
        ratioPercent: saved.ratioPercent,
        maxPerHour: saved.maxPerHour,
        retentionHours: saved.retentionHours,
      },
    },
    await adminUsername(context),
  );
  return sendData(reply, saved);
}

async function handleSampleList(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  await denyPatRequest(context, request);
  const result = samplingOf(context).list(request.query || {});
  return reply.header('Cache-Control', 'no-store').type('application/json; charset=utf-8').send({
    data: result.items,
    pagination: result.pagination,
    meta: result.meta,
  });
}

async function handleSampleGet(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  await denyPatRequest(context, request);
  const sample = samplingOf(context).get(request.params.id);
  if (!sample) throw notFound();
  return sendData(reply, sample);
}

async function handleClear(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  await denyPatRequest(context, request);
  const deleted = samplingOf(context).clear();
  writeAudit(
    context,
    request,
    'ai_sampling.clear',
    { targetType: 'ai', targetName: 'AI 采样', detail: { deleted } },
    await adminUsername(context),
  );
  return sendData(reply, { deleted });
}

const ROUTES: SamplingRoute[] = [
  {
    config: { ai: false, aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露' },
    method: 'get',
    path: '/api/v1/ai/sampling/config',
    schema: {
      querystring: EMPTY,
      response: { 200: API_SCHEMAS.AiSamplingConfigResponse },
    },
    handler: handleConfigGet,
  },
  {
    config: { ai: false, aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露' },
    method: 'put',
    path: '/api/v1/ai/sampling/config',
    schema: {
      querystring: EMPTY,
      body: API_SCHEMAS.AiSamplingConfigUpdate,
      response: { 200: API_SCHEMAS.AiSamplingConfigResponse },
    },
    handler: handleConfigUpdate,
  },
  {
    config: { ai: false, aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露' },
    method: 'get',
    path: '/api/v1/ai/sampling/samples',
    schema: {
      querystring: API_SCHEMAS.AiSamplingListQuery,
      response: { 200: API_SCHEMAS.AiSamplingListResponse },
    },
    handler: handleSampleList,
  },
  {
    config: { ai: false, aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露' },
    method: 'get',
    path: '/api/v1/ai/sampling/samples/:id',
    schema: {
      params: API_SCHEMAS.AiSamplingSampleIdParams,
      querystring: EMPTY,
      response: { 200: API_SCHEMAS.AiSamplingSampleResponse },
    },
    handler: handleSampleGet,
  },
  {
    config: { ai: false, aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露' },
    method: 'post',
    path: '/api/v1/ai/sampling/clear',
    schema: {
      querystring: EMPTY,
      body: API_SCHEMAS.EmptyBody,
      response: { 200: API_SCHEMAS.AiSamplingClearResponse },
    },
    handler: handleClear,
  },
];

export function registerAiSamplingRoutes(app: RouteApp, context: RouteContext) {
  for (const route of ROUTES) {
    app[route.method](
      route.path,
      { ...(route.config ? { config: route.config } : {}), schema: route.schema },
      (request, reply) => route.handler(context, request, reply),
    );
  }
}
