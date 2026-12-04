/* B3b resources 版本路由：列表 / diff / restore（顶层 handler + 注册表）。 */
import { assertIfMatch, preconditionFailed } from '../../../modules/b3b/etag.js';
import { readPagination } from '../../../modules/b3b/pagination.js';
import { API_SCHEMAS } from '../contracts/index.js';
import { SCHEMAS } from '../contracts/resources-contracts.js';
import { adminUsername, paramsId, sendData, setEtag, writeAudit } from './resources-route-utils.js';

const ID = { type: 'string', pattern: '^[1-9][0-9]{0,11}$' };
const ID_PARAMS = {
  type: 'object',
  additionalProperties: false,
  required: ['id'],
  properties: { id: ID },
};
const VERSION_PARAMS = {
  type: 'object',
  additionalProperties: false,
  required: ['id', 'versionId'],
  properties: { id: ID, versionId: ID },
};
const EMPTY = API_SCHEMAS.EmptyQuery;
const EMPTY_BODY = API_SCHEMAS.EmptyBody;
const S = SCHEMAS;

function handleVersions(context, request, reply) {
  const result = context.b3b.resources.listVersions(
    paramsId(request),
    readPagination(request.query || {}),
  );
  reply.header('Cache-Control', 'no-store').type('application/json; charset=utf-8');
  return reply.send({
    data: result.items,
    pagination: {
      page: result.page,
      pageSize: result.pageSize,
      total: result.total,
      totalPages: result.total === 0 ? 1 : Math.ceil(result.total / result.pageSize),
      hasMore: result.hasMore,
    },
    meta: {
      currentVersionId: result.currentVersionId,
      currentVersionNo: result.currentVersionNo,
      retention: result.retention,
      note: result.note,
    },
  });
}

function handleDiff(context, request, reply) {
  const query = request.query || {};
  return sendData(
    reply,
    context.b3b.resources.diffVersions(paramsId(request), query.from, query.to),
  );
}

async function handleRestore(context, request, reply) {
  const service = context.b3b.resources;
  const current = service.get(paramsId(request));
  const revision = assertIfMatch(request, reply, current.row.revision);
  let result;
  try {
    result = service.restoreVersion(paramsId(request), Number(request.params.versionId), revision);
  } catch (err) {
    if (err?.extra?.code === 'revision_conflict') {
      const latest = service.get(paramsId(request));
      throw preconditionFailed(reply, latest.row.revision);
    }
    throw err;
  }
  setEtag(reply, result.revision);
  writeAudit(
    context,
    request,
    'resource.restore',
    {
      targetType: 'resource',
      targetId: result.resourceId,
      targetName: current.view.name,
      detail: {
        version: result.version.versionNo,
        source: result.version.restoredFromVersionNo,
      },
    },
    await adminUsername(context),
  );
  return sendData(reply, result);
}

const VERSION_ROUTES = [
  {
    method: 'get',
    path: '/api/v1/resources/:id/versions',
    schema: {
      querystring: S.ResourceVersionsQuery,
      params: ID_PARAMS,
      response: { 200: S.ResourceVersionListResponse },
    },
    handler: handleVersions,
  },
  {
    method: 'get',
    path: '/api/v1/resources/:id/versions/diff',
    schema: {
      querystring: S.ResourceVersionDiffQuery,
      params: ID_PARAMS,
      response: { 200: S.ResourceVersionDiffResponse },
    },
    handler: handleDiff,
  },
  {
    method: 'post',
    path: '/api/v1/resources/:id/versions/:versionId/actions/restore',
    schema: {
      querystring: EMPTY,
      params: VERSION_PARAMS,
      body: EMPTY_BODY,
      response: { 200: S.ResourceRestoreResponse },
    },
    handler: handleRestore,
  },
];

export function registerResourceVersionRoutes(app, context) {
  for (const route of VERSION_ROUTES) {
    app[route.method](route.path, { schema: route.schema }, (request, reply) =>
      route.handler(context, request, reply),
    );
  }
}
