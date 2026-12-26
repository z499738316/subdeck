/* B3b resources TVBox 模板路由（顶层 handler + 注册表）。 */
import { assertIfMatch } from '../../../modules/b3b/etag.js';
import { API_SCHEMAS } from '../contracts/index.js';
import { SCHEMAS } from '../contracts/resources-contracts.js';
import { RUNTIME_ID_PARAMS } from '../contracts/runtime-params.js';
import {
  adminUsername,
  conflictOrThrow,
  paramsId,
  sendData,
  setEtag,
  writeAudit,
} from './resources-route-utils.js';

const EMPTY = API_SCHEMAS.EmptyQuery;
const S = SCHEMAS;
const RATE_TVBOX_PREVIEW = { max: 10, windowMs: 60_000, key: 'ip' };

/** 资源视图 seam：本文件只读 id/name/revision。 */
interface ResourceViewLike {
  id: unknown;
  name: unknown;
  revision: unknown;
}

/** TVBox 模板 seam。 */
interface TvboxTemplatesLike {
  epgTemplate?: unknown;
  logoTemplate?: unknown;
}

/** 资源服务 seam（本文件只调用这些方法）。 */
interface ResourceServiceLike {
  get(id: number): { row: { revision: unknown }; view: { name: unknown } };
  updateTvboxTemplates(
    id: number,
    body: Record<string, unknown>,
    revision: number,
  ): {
    resource: ResourceViewLike;
    templates: TvboxTemplatesLike;
    conflict?: unknown;
    currentRevision?: unknown;
  };
  previewTvboxTemplates(
    id: number,
    body: Record<string, unknown>,
  ): Promise<{
    resourceName: unknown;
    source: unknown;
    channelCount: unknown;
    channels: unknown[];
  }>;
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

interface TvboxRoute {
  method: 'put' | 'post';
  path: string;
  config?: Record<string, unknown>;
  schema: Record<string, unknown>;
  handler: (context: RouteContext, request: RouteRequest, reply: RouteReply) => unknown;
}

async function handleTvboxUpdate(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const service = context.b3b.resources;
  const current = service.get(paramsId(request));
  const revision = assertIfMatch(request, reply, current.row.revision);
  const result = conflictOrThrow(
    reply,
    service.updateTvboxTemplates(paramsId(request), request.body || {}, revision),
  );
  setEtag(reply, result.resource.revision);
  writeAudit(
    context,
    request,
    'tvbox.template_update',
    {
      targetType: 'resource',
      targetId: result.resource.id,
      targetName: result.resource.name,
      detail: {
        epg: Boolean(result.templates.epgTemplate),
        logo: Boolean(result.templates.logoTemplate),
        epgLength: String(result.templates.epgTemplate || '').length,
        logoLength: String(result.templates.logoTemplate || '').length,
      },
    },
    await adminUsername(context),
  );
  return sendData(reply, { resource: result.resource });
}

async function handleTvboxPreview(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const result = await context.b3b.resources.previewTvboxTemplates(
    paramsId(request),
    request.body || {},
  );
  writeAudit(
    context,
    request,
    'tvbox.template_preview',
    {
      targetType: 'resource',
      targetId: paramsId(request),
      targetName: result.resourceName,
      detail: {
        source: result.source,
        channelCount: result.channelCount,
        previewCount: result.channels.length,
      },
    },
    await adminUsername(context),
  );
  return sendData(reply, result);
}

const TVBOX_ROUTES: TvboxRoute[] = [
  {
    config: { ai: false, aiReason: '业务接口：是否开放给 AI 工作台另行评估' },
    method: 'put',
    path: '/api/v1/resources/:id/tvbox-templates',
    schema: {
      querystring: EMPTY,
      params: RUNTIME_ID_PARAMS,
      body: S.ResourceTvboxTemplates,
      response: { 200: S.ResourceTvboxUpdateResponse },
    },
    handler: handleTvboxUpdate,
  },
  {
    method: 'post',
    path: '/api/v1/resources/:id/tvbox-templates/preview',
    config: {
      ai: false,
      aiReason: '业务接口：是否开放给 AI 工作台另行评估',
      rateLimit: RATE_TVBOX_PREVIEW,
    },
    schema: {
      querystring: EMPTY,
      params: RUNTIME_ID_PARAMS,
      body: S.ResourceTvboxTemplates,
      response: { 200: S.ResourceTvboxPreviewResponse },
    },
    handler: handleTvboxPreview,
  },
];

export function registerResourceTvboxRoutes(app: RouteApp, context: RouteContext) {
  for (const route of TVBOX_ROUTES) {
    app[route.method](
      route.path,
      { ...(route.config ? { config: route.config } : {}), schema: route.schema },
      (request, reply) => route.handler(context, request, reply),
    );
  }
}
