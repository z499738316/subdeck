/* B3b resources TVBox 模板路由（顶层 handler + 注册表）。 */
import { assertIfMatch } from '../../../modules/b3b/etag.js';
import { API_SCHEMAS } from '../contracts/index.js';
import { SCHEMAS } from '../contracts/resources-contracts.js';
import {
  adminUsername,
  conflictOrThrow,
  paramsId,
  sendData,
  setEtag,
  writeAudit,
} from './resources-route-utils.js';

const ID = { type: 'string', pattern: '^[1-9][0-9]{0,11}$' };
const ID_PARAMS = {
  type: 'object',
  additionalProperties: false,
  required: ['id'],
  properties: { id: ID },
};
const EMPTY = API_SCHEMAS.EmptyQuery;
const S = SCHEMAS;
const RATE_TVBOX_PREVIEW = { max: 10, windowMs: 60_000, key: 'ip' };

async function handleTvboxUpdate(context, request, reply) {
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

async function handleTvboxPreview(context, request, reply) {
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

const TVBOX_ROUTES = [
  {
    method: 'put',
    path: '/api/v1/resources/:id/tvbox-templates',
    schema: {
      querystring: EMPTY,
      params: ID_PARAMS,
      body: S.ResourceTvboxTemplates,
      response: { 200: S.ResourceTvboxUpdateResponse },
    },
    handler: handleTvboxUpdate,
  },
  {
    method: 'post',
    path: '/api/v1/resources/:id/tvbox-templates/preview',
    config: { rateLimit: RATE_TVBOX_PREVIEW },
    schema: {
      querystring: EMPTY,
      params: ID_PARAMS,
      body: S.ResourceTvboxTemplates,
      response: { 200: S.ResourceTvboxPreviewResponse },
    },
    handler: handleTvboxPreview,
  },
];

export function registerResourceTvboxRoutes(app, context) {
  for (const route of TVBOX_ROUTES) {
    app[route.method](
      route.path,
      { ...(route.config ? { config: route.config } : {}), schema: route.schema },
      (request, reply) => route.handler(context, request, reply),
    );
  }
}
