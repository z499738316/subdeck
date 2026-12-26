/* B3c 三域只读路由：订阅/书源/TVBox 概览、详情、预估、预览与单条复检。 */
import { API_SCHEMAS } from '../contracts/index.js';
import { adminUsername, sendData, sendList, writeAudit } from './b3b-helpers.js';

const EMPTY = API_SCHEMAS.EmptyQuery;
const SINGLE_LIMIT = { max: 10, windowMs: 60_000, key: 'ip' };
const PREVIEW_LIMIT = { max: 30, windowMs: 60_000, key: 'ip' };

/** 书源单条复检结果 seam：审计只读 check.name/status/probeLevel。 */
interface SingleCheckResultLike {
  check: { name: unknown; status: unknown; probeLevel: unknown };
  [key: string]: unknown;
}

/** 三域检查服务 seam（本文件只调用这些方法）。 */
interface CheckViewServiceLike {
  b3c: {
    subscription: {
      overview(query?: Record<string, unknown>): Promise<{
        data: unknown[];
        pagination: unknown;
        meta?: unknown;
      }>;
      detail(id: unknown): Promise<unknown>;
    };
    bookSource: {
      overview(query?: Record<string, unknown>): {
        data: unknown[];
        pagination: unknown;
        meta?: unknown;
      };
      estimate(query?: Record<string, unknown>): unknown;
      aggregatePreview(query?: Record<string, unknown>): unknown;
      detail(hash: unknown): unknown;
      singleCheck(hash: unknown): Promise<SingleCheckResultLike>;
    };
    tvbox: {
      summary(): unknown;
      preview(input: unknown, options: { publicBaseUrl: string }): unknown;
    };
  };
  services: { settingsService: { publicBase(raw: RouteRequest['raw']): { baseUrl?: string } } };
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

interface RouteConfig {
  rateLimit?: { max: number; windowMs: number; key: string };
  ai?: boolean;
  aiReason?: string;
}

interface CheckViewRoute {
  method: 'get' | 'post';
  path: string;
  config?: RouteConfig;
  schema: Record<string, unknown>;
  handler: (context: CheckViewServiceLike, request: RouteRequest, reply: RouteReply) => unknown;
}

/** Fastify app seam（只声明本文件通过动态 method 使用的方法）。 */
interface RouteApp {
  get(path: string, options: unknown, handler: RouteHandler): unknown;
  post(path: string, options: unknown, handler: RouteHandler): unknown;
}

function publicBase(context: CheckViewServiceLike, request: RouteRequest) {
  try {
    return context.services.settingsService.publicBase(request.raw).baseUrl || '';
  } catch {
    return '';
  }
}

async function handleSubscriptionOverview(
  context: CheckViewServiceLike,
  request: RouteRequest,
  reply: RouteReply,
) {
  const result = await context.b3c.subscription.overview(request.query || {});
  return sendList(reply, result.data, result.pagination, result.meta);
}

async function handleSubscriptionDetail(
  context: CheckViewServiceLike,
  request: RouteRequest,
  reply: RouteReply,
) {
  return sendData(reply, await context.b3c.subscription.detail(request.params.id));
}

async function handleBookSourceList(
  context: CheckViewServiceLike,
  request: RouteRequest,
  reply: RouteReply,
) {
  const result = context.b3c.bookSource.overview(request.query || {});
  return sendList(reply, result.data, result.pagination, result.meta);
}

async function handleBookSourceEstimate(
  context: CheckViewServiceLike,
  request: RouteRequest,
  reply: RouteReply,
) {
  return sendData(reply, context.b3c.bookSource.estimate(request.query || {}));
}

async function handleBookSourceAggregate(
  context: CheckViewServiceLike,
  request: RouteRequest,
  reply: RouteReply,
) {
  return sendData(reply, context.b3c.bookSource.aggregatePreview(request.query || {}));
}

async function handleBookSourceDetail(
  context: CheckViewServiceLike,
  request: RouteRequest,
  reply: RouteReply,
) {
  return sendData(reply, context.b3c.bookSource.detail(request.params.hash));
}

async function handleBookSourceSingle(
  context: CheckViewServiceLike,
  request: RouteRequest,
  reply: RouteReply,
) {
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

async function handleTvboxSummary(
  context: CheckViewServiceLike,
  request: RouteRequest,
  reply: RouteReply,
) {
  return sendData(reply, context.b3c.tvbox.summary());
}

async function handleTvboxPreview(
  context: CheckViewServiceLike,
  request: RouteRequest,
  reply: RouteReply,
) {
  const body = request.body || {};
  const input =
    body.config !== undefined ? body.config : body.content !== undefined ? body.content : {};
  return sendData(reply, {
    preview: context.b3c.tvbox.preview(input, { publicBaseUrl: publicBase(context, request) }),
  });
}

const ROUTES: CheckViewRoute[] = [
  {
    config: { ai: false, aiReason: '业务接口：是否开放给 AI 工作台另行评估' },
    method: 'get',
    path: '/api/v1/subscription-checks/overview',
    schema: {
      querystring: API_SCHEMAS.SubscriptionOverviewQuery,
      response: { 200: API_SCHEMAS.SubscriptionOverviewResponse },
    },
    handler: handleSubscriptionOverview,
  },
  {
    config: { ai: false, aiReason: '业务接口：是否开放给 AI 工作台另行评估' },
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
    config: { ai: false, aiReason: '业务接口：是否开放给 AI 工作台另行评估' },
    method: 'get',
    path: '/api/v1/book-source-checks',
    schema: {
      querystring: API_SCHEMAS.BookSourceListQuery,
      response: { 200: API_SCHEMAS.BookSourceListResponse },
    },
    handler: handleBookSourceList,
  },
  {
    config: { ai: false, aiReason: '业务接口：是否开放给 AI 工作台另行评估' },
    method: 'get',
    path: '/api/v1/book-source-checks/estimate',
    schema: {
      querystring: API_SCHEMAS.BookSourceEstimateQuery,
      response: { 200: API_SCHEMAS.BookSourceEstimateResponse },
    },
    handler: handleBookSourceEstimate,
  },
  {
    config: { ai: false, aiReason: '业务接口：是否开放给 AI 工作台另行评估' },
    method: 'get',
    path: '/api/v1/book-source-checks/aggregate-preview',
    schema: {
      querystring: API_SCHEMAS.BookSourceAggregateQuery,
      response: { 200: API_SCHEMAS.BookSourceAggregateResponse },
    },
    handler: handleBookSourceAggregate,
  },
  {
    config: { ai: false, aiReason: '业务接口：是否开放给 AI 工作台另行评估' },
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
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: SINGLE_LIMIT,
    },
    schema: {
      params: API_SCHEMAS.BookSourceHashParams,
      querystring: EMPTY,
      body: API_SCHEMAS.EmptyBody,
      response: { 200: API_SCHEMAS.BookSourceSingleResponse },
    },
    handler: handleBookSourceSingle,
  },
  {
    config: { ai: false, aiReason: '业务接口：是否开放给 AI 工作台另行评估' },
    method: 'get',
    path: '/api/v1/tvbox-checks/summary',
    schema: { querystring: EMPTY, response: { 200: API_SCHEMAS.TvboxSummaryResponse } },
    handler: handleTvboxSummary,
  },
  {
    method: 'post',
    path: '/api/v1/tvbox/preview',
    config: {
      ai: false,
      aiReason: '业务接口：是否开放给 AI 工作台另行评估',
      rateLimit: PREVIEW_LIMIT,
    },
    schema: {
      querystring: EMPTY,
      body: API_SCHEMAS.TvboxPreviewRequest,
      response: { 200: API_SCHEMAS.TvboxPreviewResponse },
    },
    handler: handleTvboxPreview,
  },
];

export function registerB3cCheckViewRoutes(app: RouteApp, context: CheckViewServiceLike) {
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
