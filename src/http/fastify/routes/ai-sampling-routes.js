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

function notFound() {
  return new HttpError(404, '采样记录不存在', { code: 'not_found' });
}

function samplingOf(context) {
  const service = context.services?.b5a?.sampling;
  if (!service) throw new HttpError(503, '采样服务暂不可用', { code: 'unavailable' });
  return service;
}

async function handleConfigGet(context, request, reply) {
  await denyPatRequest(context, request);
  return sendData(reply, samplingOf(context).readConfig());
}

async function handleConfigUpdate(context, request, reply) {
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

async function handleSampleList(context, request, reply) {
  await denyPatRequest(context, request);
  const result = samplingOf(context).list(request.query || {});
  return reply.header('Cache-Control', 'no-store').type('application/json; charset=utf-8').send({
    data: result.items,
    pagination: result.pagination,
    meta: result.meta,
  });
}

async function handleSampleGet(context, request, reply) {
  await denyPatRequest(context, request);
  const sample = samplingOf(context).get(request.params.id);
  if (!sample) throw notFound();
  return sendData(reply, sample);
}

async function handleClear(context, request, reply) {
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

const ROUTES = [
  {
    method: 'get',
    path: '/api/v1/ai/sampling/config',
    schema: {
      querystring: EMPTY,
      response: { 200: API_SCHEMAS.AiSamplingConfigResponse },
    },
    handler: handleConfigGet,
  },
  {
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
    method: 'get',
    path: '/api/v1/ai/sampling/samples',
    schema: {
      querystring: API_SCHEMAS.AiSamplingListQuery,
      response: { 200: API_SCHEMAS.AiSamplingListResponse },
    },
    handler: handleSampleList,
  },
  {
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

export function registerAiSamplingRoutes(app, context) {
  for (const route of ROUTES) {
    app[route.method](route.path, { schema: route.schema }, (request, reply) =>
      route.handler(context, request, reply),
    );
  }
}
