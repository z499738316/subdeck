/* B3c 三域只读路由：订阅/书源/TVBox 概览、详情、预估、预览与单条复检。 */
import { API_SCHEMAS } from '../contracts/index.js';
import { adminUsername, sendData, sendList, writeAudit } from './b3b-helpers.js';

const EMPTY = API_SCHEMAS.EmptyQuery;
const SINGLE_LIMIT = { max: 10, windowMs: 60_000, key: 'ip' };
const PREVIEW_LIMIT = { max: 30, windowMs: 60_000, key: 'ip' };

function publicBase(context, request) {
  try {
    return context.services.settingsService.publicBase(request.raw).baseUrl || '';
  } catch {
    return '';
  }
}

async function handleSubscriptionOverview(context, request, reply) {
  const result = await context.b3c.subscription.overview(request.query || {});
  return sendList(reply, result.data, result.pagination, result.meta);
}

async function handleSubscriptionDetail(context, request, reply) {
  return sendData(reply, await context.b3c.subscription.detail(request.params.id));
}

async function handleBookSourceList(context, request, reply) {
  const result = context.b3c.bookSource.overview(request.query || {});
  return sendList(reply, result.data, result.pagination, result.meta);
}

async function handleBookSourceEstimate(context, request, reply) {
  return sendData(reply, context.b3c.bookSource.estimate(request.query || {}));
}

async function handleBookSourceAggregate(context, request, reply) {
  return sendData(reply, context.b3c.bookSource.aggregatePreview(request.query || {}));
}

async function handleBookSourceDetail(context, request, reply) {
  return sendData(reply, context.b3c.bookSource.detail(request.params.hash));
}

async function handleBookSourceSingle(context, request, reply) {
  const result = await context.b3c.bookSource.singleCheck(request.params.hash);
  writeAudit(
    context,
    request,
    'book_source.check_single',
    {
      targetType: 'book_source',
      targetName: result.check.name,
      detail: { result: result.check.status, probeLevel: result.check.probeLevel },
    },
    await adminUsername(context),
  );
  return sendData(reply, result);
}

async function handleTvboxSummary(context, request, reply) {
  return sendData(reply, context.b3c.tvbox.summary());
}

async function handleTvboxPreview(context, request, reply) {
  const body = request.body || {};
  const input =
    body.config !== undefined ? body.config : body.content !== undefined ? body.content : {};
  return sendData(reply, {
    preview: context.b3c.tvbox.preview(input, { publicBaseUrl: publicBase(context, request) }),
  });
}

const ROUTES = [
  {
    method: 'get',
    path: '/api/v1/subscription-checks/overview',
    schema: {
      querystring: API_SCHEMAS.SubscriptionOverviewQuery,
      response: { 200: API_SCHEMAS.SubscriptionOverviewResponse },
    },
    handler: handleSubscriptionOverview,
  },
  {
    method: 'get',
    path: '/api/v1/subscription-checks/:id',
    schema: {
      params: API_SCHEMAS.SubscriptionIdParams,
      querystring: EMPTY,
      response: { 200: API_SCHEMAS.SubscriptionDetailResponse },
    },
    handler: handleSubscriptionDetail,
  },
  {
    method: 'get',
    path: '/api/v1/book-source-checks',
    schema: {
      querystring: API_SCHEMAS.BookSourceListQuery,
      response: { 200: API_SCHEMAS.BookSourceListResponse },
    },
    handler: handleBookSourceList,
  },
  {
    method: 'get',
    path: '/api/v1/book-source-checks/estimate',
    schema: {
      querystring: API_SCHEMAS.BookSourceEstimateQuery,
      response: { 200: API_SCHEMAS.BookSourceEstimateResponse },
    },
    handler: handleBookSourceEstimate,
  },
  {
    method: 'get',
    path: '/api/v1/book-source-checks/aggregate-preview',
    schema: {
      querystring: API_SCHEMAS.BookSourceAggregateQuery,
      response: { 200: API_SCHEMAS.BookSourceAggregateResponse },
    },
    handler: handleBookSourceAggregate,
  },
  {
    method: 'get',
    path: '/api/v1/book-source-checks/:hash',
    schema: {
      params: API_SCHEMAS.BookSourceHashParams,
      querystring: EMPTY,
      response: { 200: API_SCHEMAS.BookSourceDetailResponse },
    },
    handler: handleBookSourceDetail,
  },
  {
    method: 'post',
    path: '/api/v1/book-source-checks/:hash/actions/check',
    config: { rateLimit: SINGLE_LIMIT },
    schema: {
      params: API_SCHEMAS.BookSourceHashParams,
      querystring: EMPTY,
      body: API_SCHEMAS.EmptyBody,
      response: { 200: API_SCHEMAS.BookSourceSingleResponse },
    },
    handler: handleBookSourceSingle,
  },
  {
    method: 'get',
    path: '/api/v1/tvbox-checks/summary',
    schema: { querystring: EMPTY, response: { 200: API_SCHEMAS.TvboxSummaryResponse } },
    handler: handleTvboxSummary,
  },
  {
    method: 'post',
    path: '/api/v1/tvbox/preview',
    config: { rateLimit: PREVIEW_LIMIT },
    schema: {
      querystring: EMPTY,
      body: API_SCHEMAS.TvboxPreviewRequest,
      response: { 200: API_SCHEMAS.TvboxPreviewResponse },
    },
    handler: handleTvboxPreview,
  },
];

export function registerB3cCheckViewRoutes(app, context) {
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
