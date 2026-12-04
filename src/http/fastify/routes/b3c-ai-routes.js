/* B3c AI 管理路由：用量只读、模型测试、模型拉取。 */
import { API_SCHEMAS } from '../contracts/index.js';
import { HttpError } from '../../../infra/errors.js';
import { sendData, sendList } from './b3b-helpers.js';

const EMPTY = API_SCHEMAS.EmptyQuery;
const USAGE_LIMIT = { max: 60, windowMs: 60_000, key: 'ip' };
const TEST_LIMIT = { max: 10, windowMs: 60_000, key: 'ip' };
const FETCH_LIMIT = { max: 30, windowMs: 60_000, key: 'ip' };

async function handleUsage(context, request, reply) {
  const result = context.b3c.ai.usageReport(request.query || {});
  return sendList(reply, result.items, result.pagination, result.meta);
}

async function handleTest(context, request, reply) {
  const body = request.body || {};
  if (body.resourceId === undefined && body.ai === undefined) {
    throw new HttpError(422, '请求参数校验未通过', {
      code: 'validation_failed',
      fieldErrors: [{ path: 'body', message: 'resourceId 与 ai 至少提供一个' }],
    });
  }
  return sendData(reply, await context.b3c.ai.testModel(body));
}

async function handleFetch(context, request, reply) {
  return sendData(reply, await context.b3c.ai.fetchModels(request.body || {}));
}

const ROUTES = [
  {
    method: 'get',
    path: '/api/v1/ai/usage',
    config: { rateLimit: USAGE_LIMIT },
    schema: {
      querystring: API_SCHEMAS.AiUsageQuery,
      response: { 200: API_SCHEMAS.AiUsageResponse },
    },
    handler: handleUsage,
  },
  {
    method: 'post',
    path: '/api/v1/ai/models/actions/test',
    config: { rateLimit: TEST_LIMIT },
    schema: {
      querystring: EMPTY,
      body: API_SCHEMAS.AiModelTestRequest,
      response: { 200: API_SCHEMAS.AiModelTestResponse },
    },
    handler: handleTest,
  },
  {
    method: 'post',
    path: '/api/v1/ai/models/actions/fetch',
    config: { rateLimit: FETCH_LIMIT },
    schema: {
      querystring: EMPTY,
      body: API_SCHEMAS.AiModelFetchRequest,
      response: { 200: API_SCHEMAS.AiModelFetchResponse },
    },
    handler: handleFetch,
  },
];

export function registerB3cAiRoutes(app, context) {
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
