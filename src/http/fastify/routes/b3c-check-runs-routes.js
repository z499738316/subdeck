/* B3c check-runs 路由：创建/列表/详情/取消/CSV 导出。 */
import { API_SCHEMAS } from '../contracts/index.js';
import { HttpError } from '../../../infra/errors.js';
import { adminUsername, locationFor, sendData, sendList, writeAudit } from './b3b-helpers.js';

const EMPTY = API_SCHEMAS.EmptyQuery;
const CREATE_LIMIT = { max: 30, windowMs: 60_000, key: 'ip' };
const CANCEL_LIMIT = { max: 60, windowMs: 60_000, key: 'ip' };
const EXPORT_LIMIT = { max: 30, windowMs: 60_000, key: 'ip' };

const SCOPE_KEYS = {
  subscription: new Set(['mode', 'subscriptionIds']),
  'book-source': new Set(['mode', 'resourceIds']),
  tvbox: new Set(['mode', 'resourceIds', 'sampleChannels']),
};

function invalid(path, message) {
  return new HttpError(422, '请求参数校验未通过', {
    code: 'validation_failed',
    fieldErrors: [{ path, message }],
  });
}

function assertScopeShape(type, scope) {
  const allowed = SCOPE_KEYS[type];
  for (const key of Object.keys(scope)) {
    if (!allowed.has(key)) throw invalid(`body.scope.${key}`, '不支持的字段');
  }
  const mode = scope.mode === 'selected' ? 'selected' : 'all';
  const ids = type === 'subscription' ? scope.subscriptionIds : scope.resourceIds;
  if (mode === 'selected') {
    if (!Array.isArray(ids) || !ids.length) {
      throw invalid('body.scope.mode', 'selected 必须提供非空 ID 数组');
    }
  } else if (Array.isArray(ids) && ids.length) {
    throw invalid(
      type === 'subscription' ? 'body.scope.subscriptionIds' : 'body.scope.resourceIds',
      'mode=all 不得携带 ID',
    );
  }
  if (type !== 'tvbox' && scope.sampleChannels !== undefined) {
    throw invalid('body.scope.sampleChannels', '只有 TVBox 支持 sampleChannels');
  }
}

async function handleCreate(context, request, reply) {
  const body = request.body || {};
  const scope = body.scope && typeof body.scope === 'object' ? body.scope : { mode: 'all' };
  assertScopeShape(body.type, scope);
  const result = await context.b3c.checkRuns.create({ type: body.type, scope });
  const view = result.view;
  writeAudit(
    context,
    request,
    'check_run.create',
    {
      targetType: 'check_run',
      targetName: view.id,
      detail: {
        type: view.type,
        total: view.progress.total,
        scopeMode: view.scope.mode,
        runId: view.id,
        ...(result.truncatedResources ? { truncatedResources: result.truncatedResources } : {}),
        ...(result.truncatedTargets ? { truncatedTargets: result.truncatedTargets } : {}),
      },
    },
    await adminUsername(context),
  );
  reply.header('Location', locationFor(request, `/api/v1/check-runs/${view.id}`));
  return sendData(reply, view, 202);
}

async function handleList(context, request, reply) {
  const result = context.b3c.checkRuns.list(request.query || {});
  return sendList(reply, result.data, result.pagination);
}

async function handleGet(context, request, reply) {
  return sendData(reply, context.b3c.checkRuns.get(request.params.id));
}

async function handleCancel(context, request, reply) {
  const result = context.b3c.checkRuns.cancel(request.params.id);
  if (result.firstTime) {
    writeAudit(
      context,
      request,
      'check_run.cancel',
      {
        targetType: 'check_run',
        targetName: result.view.id,
        detail: { type: result.type, runId: result.view.id },
      },
      await adminUsername(context),
    );
  }
  return sendData(reply, result.view);
}

async function handleExport(context, request, reply) {
  const result = context.b3c.checkRuns.exportRun(request.params.id, request.query || {});
  writeAudit(
    context,
    request,
    'book_source.export',
    {
      targetType: 'book_source',
      targetName: request.params.id,
      detail: {
        runId: request.params.id,
        rows: result.rows,
        truncated: result.truncated,
      },
    },
    await adminUsername(context),
  );
  reply
    .header('Content-Type', 'text/csv; charset=utf-8')
    .header('Content-Disposition', result.disposition)
    .header('Cache-Control', 'no-store')
    .header('X-Content-Type-Options', 'nosniff')
    .header('X-Export-Rows', String(result.rows));
  if (result.truncated) reply.header('X-Export-Truncated', 'true');
  return reply.code(200).send(result.csv);
}

const ROUTES = [
  {
    method: 'post',
    path: '/api/v1/check-runs',
    config: { rateLimit: CREATE_LIMIT },
    schema: {
      querystring: EMPTY,
      body: API_SCHEMAS.CheckRunCreateRequest,
      response: { 202: API_SCHEMAS.CheckRunResponse },
    },
    handler: handleCreate,
  },
  {
    method: 'get',
    path: '/api/v1/check-runs',
    schema: {
      querystring: API_SCHEMAS.CheckRunQuery,
      response: { 200: API_SCHEMAS.CheckRunListResponse },
    },
    handler: handleList,
  },
  {
    method: 'get',
    path: '/api/v1/check-runs/:id',
    schema: {
      params: API_SCHEMAS.CheckRunIdParams,
      querystring: EMPTY,
      response: { 200: API_SCHEMAS.CheckRunResponse },
    },
    handler: handleGet,
  },
  {
    method: 'post',
    path: '/api/v1/check-runs/:id/actions/cancel',
    config: { rateLimit: CANCEL_LIMIT },
    schema: {
      params: API_SCHEMAS.CheckRunIdParams,
      querystring: EMPTY,
      body: API_SCHEMAS.EmptyBody,
      response: { 200: API_SCHEMAS.CheckRunResponse },
    },
    handler: handleCancel,
  },
  {
    method: 'get',
    path: '/api/v1/check-runs/:id/export',
    config: { rateLimit: EXPORT_LIMIT },
    schema: {
      params: API_SCHEMAS.CheckRunIdParams,
      querystring: API_SCHEMAS.CheckRunExportQuery,
      response: { 200: API_SCHEMAS.CsvExport },
    },
    handler: handleExport,
  },
];

export function registerB3cCheckRunRoutes(app, context) {
  for (const route of ROUTES) {
    app[route.method](
      route.path,
      {
        ...(route.config ? { config: route.config } : {}),
        schema: route.schema,
      },
      (request, reply) => route.handler(context, request, reply),
    );
  }
}
