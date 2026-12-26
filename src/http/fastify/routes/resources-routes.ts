/* B3b resources 路由（列表/CRUD/导入/规则预览/同步/TVBox）；注册表在顶层。 */
import { assertIfMatch } from '../../../modules/b3b/etag.js';
import { writeDecl } from '../contracts/ai-workbench-write-decls.js';
import { API_SCHEMAS } from '../contracts/index.js';
import { SCHEMAS } from '../contracts/resources-contracts.js';
import { RESOURCES_AI_DECLS } from '../contracts/resources-routes-contracts.js';
import { RUNTIME_ID_PARAMS } from '../contracts/runtime-params.js';
import {
  adminUsername,
  conflictOrThrow,
  paramsId,
  sendCreated,
  sendData,
  sendList,
  sendNoContent,
  setEtag,
  writeAudit,
} from './resources-route-utils.js';
import { registerResourceAiRoutes } from './resources-ai-routes.js';
import { registerResourceTvboxRoutes } from './resources-tvbox-routes.js';
import { registerResourceVersionRoutes } from './resources-version-routes.js';

const EMPTY = API_SCHEMAS.EmptyQuery;
const EMPTY_BODY = API_SCHEMAS.EmptyBody;
const S = SCHEMAS;
const RATE_IMPORT = { max: 10, windowMs: 60_000, key: 'ip' };
const RATE_SYNC = { max: 10, windowMs: 60_000, key: 'ip' };

/** 资源视图 seam：本文件只读 id/name/kind/ruleType/revision。 */
interface ResourceViewLike {
  id: unknown;
  name: unknown;
  kind?: unknown;
  ruleType?: unknown;
  revision: unknown;
}

/** 写操作审计 seam（version/added/cleared 由服务层给出）。 */
interface ResourceAuditLike {
  version?: unknown;
  added?: unknown;
  cleared?: number;
}

interface ResourceMutationLike {
  resource: ResourceViewLike;
  warnings: unknown;
  audit: ResourceAuditLike;
  conflict?: unknown;
  currentRevision?: unknown;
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

/** 资源服务 seam（本文件只调用这些方法；子注册复用同一服务）。 */
interface ResourceServiceLike {
  create(body: Record<string, unknown>): ResourceMutationLike;
  get(id: number): { row: { revision: unknown }; view: ResourceViewLike };
  update(id: number, body: Record<string, unknown>, revision: number): ResourceMutationLike;
  remove(
    id: number,
    revision: number,
  ): {
    name: unknown;
    kind: unknown;
    contentBytes: unknown;
    conflict?: unknown;
    currentRevision?: unknown;
  };
  duplicate(id: number): { resource: ResourceViewLike; sourceId: unknown; version: unknown };
  import(body: Record<string, unknown>): Promise<{
    audit: Record<string, unknown>;
    preview: unknown;
  }>;
  sync(
    id: number,
    revision: number,
  ): Promise<{
    changed: unknown;
    resource?: { revision: unknown };
    version?: { version?: unknown };
    warnings: unknown;
    conflict?: unknown;
    currentRevision?: unknown;
  }>;
  list(query: Record<string, unknown>): {
    items: unknown[];
    pagination: unknown;
    meta?: unknown;
  };
  validation(query: Record<string, unknown>): {
    items: unknown[];
    pagination: unknown;
    summary: unknown;
  };
  rulesAudit(id: unknown): unknown;
  previewRuleFormat(query: Record<string, unknown>): unknown;
  availability(id: number, query: Record<string, unknown>): unknown;
  listVersions(
    id: number,
    pagination: unknown,
  ): {
    items: unknown[];
    page: number;
    pageSize: number;
    total: number;
    hasMore: unknown;
    currentVersionId: unknown;
    currentVersionNo: unknown;
    retention: unknown;
    note: unknown;
  };
  diffVersions(id: number, from: unknown, to: unknown): unknown;
  restoreVersion(
    id: number,
    versionId: number,
    revision: number,
  ): {
    resourceId: unknown;
    revision: unknown;
    version: { versionNo: unknown; restoredFromVersionNo: unknown };
    conflict?: unknown;
    currentRevision?: unknown;
  };
  updateTvboxTemplates(
    id: number,
    body: Record<string, unknown>,
    revision: number,
  ): {
    resource: ResourceViewLike;
    templates: { epgTemplate?: unknown; logoTemplate?: unknown };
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

interface ResourceRoute {
  method: 'get' | 'post' | 'put' | 'delete';
  path: string;
  config?: Record<string, unknown>;
  schema: Record<string, unknown>;
  handler: (context: RouteContext, request: RouteRequest, reply: RouteReply) => unknown;
}

async function handleCreate(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const result = context.b3b.resources.create(request.body || {});
  writeAudit(
    context,
    request,
    'resource.create',
    {
      targetType: 'resource',
      targetId: result.resource.id,
      targetName: result.resource.name,
      detail: {
        kind: result.resource.kind,
        ruleType: result.resource.ruleType,
        version: result.audit.version,
        keyAdded: Boolean(result.audit.added),
      },
    },
    await adminUsername(context),
  );
  return sendCreated(reply, request, `/api/v1/resources/${result.resource.id}`, {
    resource: result.resource,
    warnings: result.warnings,
  });
}

async function handleUpdate(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const service = context.b3b.resources;
  const current = service.get(paramsId(request));
  const revision = assertIfMatch(request, reply, current.row.revision);
  const result = conflictOrThrow(
    reply,
    service.update(paramsId(request), request.body || {}, revision),
  );
  setEtag(reply, result.resource.revision);
  writeAudit(
    context,
    request,
    'resource.update',
    {
      targetType: 'resource',
      targetId: result.resource.id,
      targetName: result.resource.name,
      detail: {
        kind: result.resource.kind,
        version: result.audit.version,
        keyAdded: Boolean(result.audit.added),
        keyCleared: Number(result.audit.cleared) || 0,
      },
    },
    await adminUsername(context),
  );
  // undefined 与 0 在 > 0 判定下同为 false，保持既有分支。
  if ((result.audit.cleared ?? 0) > 0) {
    writeAudit(
      context,
      request,
      'resource.ai_key_clear',
      {
        targetType: 'resource',
        targetId: result.resource.id,
        targetName: result.resource.name,
        detail: { count: result.audit.cleared },
      },
      await adminUsername(context),
    );
  }
  return sendData(reply, { resource: result.resource, warnings: result.warnings });
}

async function handleDelete(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const service = context.b3b.resources;
  const current = service.get(paramsId(request));
  const revision = assertIfMatch(request, reply, current.row.revision);
  const result = conflictOrThrow(reply, service.remove(paramsId(request), revision));
  writeAudit(
    context,
    request,
    'resource.delete',
    {
      targetType: 'resource',
      targetId: paramsId(request),
      targetName: result.name,
      detail: { kind: result.kind, contentBytes: result.contentBytes },
    },
    await adminUsername(context),
  );
  return sendNoContent(reply);
}

async function handleDuplicate(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const result = context.b3b.resources.duplicate(paramsId(request));
  writeAudit(
    context,
    request,
    'resource.duplicate',
    {
      targetType: 'resource',
      targetId: result.resource.id,
      targetName: result.resource.name,
      detail: { sourceId: result.sourceId, version: result.version },
    },
    await adminUsername(context),
  );
  return sendCreated(reply, request, `/api/v1/resources/${result.resource.id}`, {
    resource: result.resource,
    warnings: [],
  });
}

async function handleImport(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const result = await context.b3b.resources.import(request.body || {});
  writeAudit(
    context,
    request,
    'resource.import',
    { targetType: 'resource', targetName: '', detail: result.audit },
    await adminUsername(context),
  );
  return sendData(reply, result.preview);
}

async function handleSync(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const service = context.b3b.resources;
  const current = service.get(paramsId(request));
  const revision = assertIfMatch(request, reply, current.row.revision);
  const result = conflictOrThrow(reply, await service.sync(paramsId(request), revision));
  if (result.changed && result.resource) setEtag(reply, result.resource.revision);
  if (result.changed) {
    writeAudit(
      context,
      request,
      'resource.sync',
      {
        targetType: 'resource',
        targetId: paramsId(request),
        targetName: current.view.name,
        detail: { version: result.version?.version || null },
      },
      await adminUsername(context),
    );
  }
  return sendData(reply, {
    resource: result.resource,
    changed: result.changed,
    warnings: result.warnings,
  });
}

function handleList(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const result = context.b3b.resources.list(request.query || {});
  return sendList(reply, result.items, result.pagination, result.meta);
}

function handleValidation(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const result = context.b3b.resources.validation(request.query || {});
  reply.header('Cache-Control', 'no-store').type('application/json; charset=utf-8');
  return reply.send({
    data: result.items,
    pagination: result.pagination,
    meta: { summary: result.summary },
  });
}

// 批次 6（01 §4.1 #1）：规则审计（analyze_mihomo_rules 只读能力的源端点）。
function handleRulesAudit(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  reply.header('Cache-Control', 'no-store').type('application/json; charset=utf-8');
  return reply.send({
    data: context.b3b.resources.rulesAudit(request.query?.resourceId),
  });
}

function handleRuleFormat(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  return sendData(reply, context.b3b.resources.previewRuleFormat(request.query || {}));
}

function handleGet(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const result = context.b3b.resources.get(paramsId(request));
  setEtag(reply, result.row.revision);
  return sendData(reply, result.view);
}

function handleAvailability(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  return sendData(
    reply,
    context.b3b.resources.availability(paramsId(request), request.query || {}),
  );
}

const RESOURCE_ROUTES: ResourceRoute[] = [
  {
    config: {
      ai: RESOURCES_AI_DECLS.resourcesList.ai,
      aiReason: RESOURCES_AI_DECLS.resourcesList.aiReason,
    },
    method: 'get',
    path: '/api/v1/resources',
    schema: { querystring: S.ResourcesListQuery, response: { 200: S.ResourceListResponse } },
    handler: handleList,
  },
  {
    // 批次 5（AC-01 / 裁决 5）：登记为只读能力 validate_resource——声明与工具表同源。
    config: {
      ai: RESOURCES_AI_DECLS.resourcesValidation.ai,
      aiReason: RESOURCES_AI_DECLS.resourcesValidation.aiReason,
    },
    method: 'get',
    path: '/api/v1/resources/validation',
    schema: {
      querystring: S.ResourceValidationQuery,
      response: { 200: S.ResourceValidationResponse },
    },
    handler: handleValidation,
  },
  {
    // 批次 6（01 §4.1 #1）：登记为只读能力 analyze_mihomo_rules——声明与工具表同源。
    config: {
      ai: RESOURCES_AI_DECLS.resourcesRulesAudit.ai,
      aiReason: RESOURCES_AI_DECLS.resourcesRulesAudit.aiReason,
    },
    method: 'get',
    path: '/api/v1/resources/rules-audit',
    schema: {
      querystring: S.ResourceRulesAuditQuery,
      response: { 200: S.ResourceRulesAuditResponse },
    },
    handler: handleRulesAudit,
  },
  {
    config: {
      ai: writeDecl('resourcesCreate').ai,
      aiReason: writeDecl('resourcesCreate').aiReason,
    },
    method: 'post',
    path: '/api/v1/resources',
    schema: {
      querystring: EMPTY,
      body: S.ResourceCreate,
      response: { 201: S.ResourceMutationResponse },
    },
    handler: handleCreate,
  },
  {
    method: 'post',
    path: '/api/v1/resources/import',
    config: {
      ai: false,
      aiReason: '业务接口：是否开放给 AI 工作台另行评估',
      rateLimit: RATE_IMPORT,
    },
    schema: {
      querystring: EMPTY,
      body: S.ResourceImportRequest,
      response: { 200: S.ResourceImportResponse },
    },
    handler: handleImport,
  },
  {
    config: { ai: false, aiReason: '业务接口：是否开放给 AI 工作台另行评估' },
    method: 'get',
    path: '/api/v1/rule-formats/preview',
    schema: {
      querystring: S.ResourceRuleFormatQuery,
      response: { 200: S.RuleFormatPreviewResponse },
    },
    handler: handleRuleFormat,
  },
  {
    config: {
      ai: RESOURCES_AI_DECLS.resourcesGet.ai,
      aiReason: RESOURCES_AI_DECLS.resourcesGet.aiReason,
    },
    method: 'get',
    path: '/api/v1/resources/:id',
    schema: {
      querystring: EMPTY,
      params: RUNTIME_ID_PARAMS,
      response: { 200: S.ResourceDetailResponse },
    },
    handler: handleGet,
  },
  {
    config: {
      ai: writeDecl('resourcesUpdate').ai,
      aiReason: writeDecl('resourcesUpdate').aiReason,
    },
    method: 'put',
    path: '/api/v1/resources/:id',
    schema: {
      querystring: EMPTY,
      params: RUNTIME_ID_PARAMS,
      body: S.ResourceUpdate,
      response: { 200: S.ResourceMutationResponse },
    },
    handler: handleUpdate,
  },
  {
    config: {
      ai: writeDecl('resourcesDelete').ai,
      aiReason: writeDecl('resourcesDelete').aiReason,
    },
    method: 'delete',
    path: '/api/v1/resources/:id',
    schema: { querystring: EMPTY, params: RUNTIME_ID_PARAMS },
    handler: handleDelete,
  },
  {
    config: { ai: false, aiReason: '业务接口：是否开放给 AI 工作台另行评估' },
    method: 'post',
    path: '/api/v1/resources/:id/duplicate',
    schema: {
      querystring: EMPTY,
      params: RUNTIME_ID_PARAMS,
      body: EMPTY_BODY,
      response: { 201: S.ResourceMutationResponse },
    },
    handler: handleDuplicate,
  },
  {
    config: { ai: false, aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露' },
    method: 'get',
    path: '/api/v1/resources/:id/availability',
    schema: {
      querystring: S.ResourceAvailabilityQuery,
      params: RUNTIME_ID_PARAMS,
      response: { 200: S.ResourceAvailabilityResponse },
    },
    handler: handleAvailability,
  },
  {
    method: 'post',
    path: '/api/v1/resources/:id/actions/sync',
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: RATE_SYNC,
    },
    schema: {
      querystring: EMPTY,
      params: RUNTIME_ID_PARAMS,
      body: EMPTY_BODY,
      response: { 200: S.ResourceSyncResponse },
    },
    handler: handleSync,
  },
];

function registerRoute(app: RouteApp, context: RouteContext, route: ResourceRoute) {
  app[route.method](
    route.path,
    { ...(route.config ? { config: route.config } : {}), schema: route.schema },
    (request, reply) => route.handler(context, request, reply),
  );
}

export function registerResourcesRoutes(app: RouteApp, context: RouteContext) {
  for (const route of RESOURCE_ROUTES) registerRoute(app, context, route);
  registerResourceVersionRoutes(app, context);
  registerResourceTvboxRoutes(app, context);
  registerResourceAiRoutes(app, context);
}
