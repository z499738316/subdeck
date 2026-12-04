/* B3b resources 路由（列表/CRUD/导入/规则预览/同步/TVBox）；注册表在顶层。 */
import { assertIfMatch } from '../../../modules/b3b/etag.js';
import { API_SCHEMAS } from '../contracts/index.js';
import { SCHEMAS } from '../contracts/resources-contracts.js';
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

const ID = { type: 'string', pattern: '^[1-9][0-9]{0,11}$' };
const ID_PARAMS = {
  type: 'object',
  additionalProperties: false,
  required: ['id'],
  properties: { id: ID },
};
const EMPTY = API_SCHEMAS.EmptyQuery;
const EMPTY_BODY = API_SCHEMAS.EmptyBody;
const S = SCHEMAS;
const RATE_IMPORT = { max: 10, windowMs: 60_000, key: 'ip' };
const RATE_SYNC = { max: 10, windowMs: 60_000, key: 'ip' };

async function handleCreate(context, request, reply) {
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

async function handleUpdate(context, request, reply) {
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
  if (result.audit.cleared > 0) {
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

async function handleDelete(context, request, reply) {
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

async function handleDuplicate(context, request, reply) {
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

async function handleImport(context, request, reply) {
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

async function handleSync(context, request, reply) {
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

function handleList(context, request, reply) {
  const result = context.b3b.resources.list(request.query || {});
  return sendList(reply, result.items, result.pagination);
}

function handleValidation(context, request, reply) {
  const result = context.b3b.resources.validation(request.query || {});
  reply.header('Cache-Control', 'no-store').type('application/json; charset=utf-8');
  return reply.send({
    data: result.items,
    pagination: result.pagination,
    meta: { summary: result.summary },
  });
}

function handleRuleFormat(context, request, reply) {
  return sendData(reply, context.b3b.resources.previewRuleFormat(request.query || {}));
}

function handleGet(context, request, reply) {
  const result = context.b3b.resources.get(paramsId(request));
  setEtag(reply, result.row.revision);
  return sendData(reply, result.view);
}

function handleAvailability(context, request, reply) {
  return sendData(
    reply,
    context.b3b.resources.availability(paramsId(request), request.query || {}),
  );
}

const RESOURCE_ROUTES = [
  {
    method: 'get',
    path: '/api/v1/resources',
    schema: { querystring: S.ResourcesListQuery, response: { 200: S.ResourceListResponse } },
    handler: handleList,
  },
  {
    method: 'get',
    path: '/api/v1/resources/validation',
    schema: {
      querystring: S.ResourceValidationQuery,
      response: { 200: S.ResourceValidationResponse },
    },
    handler: handleValidation,
  },
  {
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
    config: { rateLimit: RATE_IMPORT },
    schema: {
      querystring: EMPTY,
      body: S.ResourceImportRequest,
      response: { 200: S.ResourceImportResponse },
    },
    handler: handleImport,
  },
  {
    method: 'get',
    path: '/api/v1/rule-formats/preview',
    schema: {
      querystring: S.ResourceRuleFormatQuery,
      response: { 200: S.RuleFormatPreviewResponse },
    },
    handler: handleRuleFormat,
  },
  {
    method: 'get',
    path: '/api/v1/resources/:id',
    schema: { querystring: EMPTY, params: ID_PARAMS, response: { 200: S.ResourceDetailResponse } },
    handler: handleGet,
  },
  {
    method: 'put',
    path: '/api/v1/resources/:id',
    schema: {
      querystring: EMPTY,
      params: ID_PARAMS,
      body: S.ResourceUpdate,
      response: { 200: S.ResourceMutationResponse },
    },
    handler: handleUpdate,
  },
  {
    method: 'delete',
    path: '/api/v1/resources/:id',
    schema: { querystring: EMPTY, params: ID_PARAMS },
    handler: handleDelete,
  },
  {
    method: 'post',
    path: '/api/v1/resources/:id/duplicate',
    schema: {
      querystring: EMPTY,
      params: ID_PARAMS,
      body: EMPTY_BODY,
      response: { 201: S.ResourceMutationResponse },
    },
    handler: handleDuplicate,
  },
  {
    method: 'get',
    path: '/api/v1/resources/:id/availability',
    schema: {
      querystring: S.ResourceAvailabilityQuery,
      params: ID_PARAMS,
      response: { 200: S.ResourceAvailabilityResponse },
    },
    handler: handleAvailability,
  },
  {
    method: 'post',
    path: '/api/v1/resources/:id/actions/sync',
    config: { rateLimit: RATE_SYNC },
    schema: {
      querystring: EMPTY,
      params: ID_PARAMS,
      body: EMPTY_BODY,
      response: { 200: S.ResourceSyncResponse },
    },
    handler: handleSync,
  },
];

function registerRoute(app, context, route) {
  app[route.method](
    route.path,
    { ...(route.config ? { config: route.config } : {}), schema: route.schema },
    (request, reply) => route.handler(context, request, reply),
  );
}

export function registerResourcesRoutes(app, context) {
  for (const route of RESOURCE_ROUTES) registerRoute(app, context, route);
  registerResourceVersionRoutes(app, context);
  registerResourceTvboxRoutes(app, context);
  registerResourceAiRoutes(app, context);
}
