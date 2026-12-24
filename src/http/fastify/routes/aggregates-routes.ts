/* B3b aggregates 路由注册：HTTP 编排在 aggregates-handlers。 */
import { SCHEMAS } from '../contracts/aggregates-contracts.js';
import {
  handleBudgetGet,
  handleBudgetUpdate,
  handleClearCache,
  handleCreate,
  handleDiff,
  handleGet,
  handleLink,
  handleList,
  handlePrepareLinks,
  handlePreview,
  handleProfileDownload,
  handleProfilePreview,
  handleRemove,
  handleRestore,
  handleSetEnabled,
  handleUpdate,
  handleVersionGet,
  handleVersions,
} from './aggregates-handlers.js';
import { registerKeyRoutes } from './aggregates-key-routes.js';
import { registerSpeedtestRoutes } from './aggregates-speedtest-routes.js';

const S = SCHEMAS;
const EMPTY_QUERY = S.AggregateEmptyQuery;
const EMPTY_BODY = S.AggregateEmptyBody;
const RATE_PREVIEW = { max: 30, windowMs: 60_000, key: 'ip' };
const RATE_LINK = { max: 30, windowMs: 60_000, key: 'ip' };
const RATE_PREPARE = { max: 10, windowMs: 60_000, key: 'ip' };

/** handler 上下文与请求/reply 类型从实现函数推导，保证注册面与实现同源。 */
type ListCtx = Parameters<typeof handleList>[0];
type KeyCtx = Parameters<typeof registerKeyRoutes>[1];
type HandlerContext = ListCtx['context'] & KeyCtx['context'];
type AggregateService = ListCtx['service'] & KeyCtx['service'];
type HandlerRequest = Parameters<typeof handleList>[1];
type HandlerReply = Parameters<typeof handleList>[2];
type RouteHandler = (request: HandlerRequest, reply: HandlerReply) => unknown;

interface RegisterContext extends HandlerContext {
  b3b: { aggregates: AggregateService };
}

/** Fastify app seam（只声明本文件注册的方法）。 */
interface RouteApp {
  get(path: string, options: unknown, handler: RouteHandler): unknown;
  post(path: string, options: unknown, handler: RouteHandler): unknown;
  put(path: string, options: unknown, handler: RouteHandler): unknown;
  patch(path: string, options: unknown, handler: RouteHandler): unknown;
  delete(path: string, options: unknown, handler: RouteHandler): unknown;
}

interface AggregatesCtx {
  context: HandlerContext;
  service: AggregateService;
}

function registerListRoutes(app: RouteApp, ctx: AggregatesCtx) {
  app.get(
    '/api/v1/aggregates',
    { schema: { querystring: S.AggregateListQuery, response: { 200: S.AggregateListResponse } } },
    (request, reply) => handleList(ctx, request, reply),
  );
  app.post(
    '/api/v1/aggregates',
    {
      schema: {
        querystring: EMPTY_QUERY,
        body: S.AggregateCreate,
        response: { 201: S.AggregateMutationResponse },
      },
    },
    (request, reply) => handleCreate(ctx, request, reply),
  );
  app.post(
    '/api/v1/aggregates/preview',
    {
      config: { rateLimit: RATE_PREVIEW },
      schema: {
        querystring: EMPTY_QUERY,
        body: S.AggregateCreate,
        response: { 200: S.AggregatePreviewResponse },
      },
    },
    (request, reply) => handlePreview(ctx, request, reply),
  );
}

function registerCrudRoutes(app: RouteApp, ctx: AggregatesCtx) {
  app.get(
    '/api/v1/aggregates/:id',
    {
      schema: {
        querystring: EMPTY_QUERY,
        params: S.AggregateIdParams,
        response: { 200: S.AggregateDetailResponse },
      },
    },
    (request, reply) => handleGet(ctx, request, reply),
  );
  app.put(
    '/api/v1/aggregates/:id',
    {
      schema: {
        querystring: EMPTY_QUERY,
        params: S.AggregateIdParams,
        body: S.AggregateUpdate,
        response: { 200: S.AggregateMutationResponse },
      },
    },
    (request, reply) => handleUpdate(ctx, request, reply),
  );
  app.delete(
    '/api/v1/aggregates/:id',
    { schema: { querystring: EMPTY_QUERY, params: S.AggregateIdParams } },
    (request, reply) => handleRemove(ctx, request, reply),
  );
}

function registerProfileRoutes(app: RouteApp, ctx: AggregatesCtx) {
  app.get(
    '/api/v1/aggregates/:id/profile/preview',
    {
      schema: {
        querystring: EMPTY_QUERY,
        params: S.AggregateIdParams,
        response: { 200: S.AggregateProfilePreviewResponse },
      },
    },
    (request, reply) => handleProfilePreview(ctx, request, reply),
  );
  app.get(
    '/api/v1/aggregates/:id/profile/download',
    {
      schema: {
        querystring: EMPTY_QUERY,
        params: S.AggregateIdParams,
        response: { 200: S.AggregateProfileDownloadResponse },
      },
    },
    (request, reply) => handleProfileDownload(ctx, request, reply),
  );
  app.post(
    '/api/v1/aggregates/:id/actions/prepare-links',
    {
      config: { rateLimit: RATE_PREPARE },
      schema: {
        querystring: EMPTY_QUERY,
        params: S.AggregateIdParams,
        body: EMPTY_BODY,
        response: { 200: S.AggregatePrepareLinksResponse },
      },
    },
    (request, reply) => handlePrepareLinks(ctx, request, reply),
  );
}

function registerVersionRoutes(app: RouteApp, ctx: AggregatesCtx) {
  app.get(
    '/api/v1/aggregates/:id/versions',
    {
      schema: {
        querystring: S.AggregatePageQuery,
        params: S.AggregateIdParams,
        response: { 200: S.AggregateVersionListResponse },
      },
    },
    (request, reply) => handleVersions(ctx, request, reply),
  );
  app.get(
    '/api/v1/aggregates/:id/versions/diff',
    {
      schema: {
        querystring: S.AggregateDiffQuery,
        params: S.AggregateIdParams,
        response: { 200: S.AggregateDiffResponse },
      },
    },
    (request, reply) => handleDiff(ctx, request, reply),
  );
  app.get(
    '/api/v1/aggregates/:id/versions/:versionId',
    {
      schema: {
        querystring: EMPTY_QUERY,
        params: S.AggregateVersionParams,
        response: { 200: S.AggregateVersionDetailResponse },
      },
    },
    (request, reply) => handleVersionGet(ctx, request, reply),
  );
  app.post(
    '/api/v1/aggregates/:id/versions/:versionId/actions/restore',
    {
      schema: {
        querystring: EMPTY_QUERY,
        params: S.AggregateVersionParams,
        body: EMPTY_BODY,
        response: { 200: S.AggregateRestoreResponse },
      },
    },
    (request, reply) => handleRestore(ctx, request, reply),
  );
}

function registerBudgetRoutes(app: RouteApp, ctx: AggregatesCtx) {
  app.get(
    '/api/v1/aggregates/:id/ai-budget',
    {
      schema: {
        querystring: EMPTY_QUERY,
        params: S.AggregateIdParams,
        response: { 200: S.AggregateBudgetResponse },
      },
    },
    (request, reply) => handleBudgetGet(ctx, request, reply),
  );
  app.put(
    '/api/v1/aggregates/:id/ai-budget',
    {
      schema: {
        querystring: EMPTY_QUERY,
        params: S.AggregateIdParams,
        body: S.AggregateBudgetUpdate,
        response: { 200: S.AggregateBudgetResponse },
      },
    },
    (request, reply) => handleBudgetUpdate(ctx, request, reply),
  );
  app.put(
    '/api/v1/aggregates/:id/enabled',
    {
      schema: {
        querystring: EMPTY_QUERY,
        params: S.AggregateIdParams,
        body: S.AggregateEnabledUpdate,
        response: { 200: S.AggregateStateResponse },
      },
    },
    (request, reply) => handleSetEnabled(ctx, request, reply),
  );
  app.delete(
    '/api/v1/aggregates/:id/content-cache',
    { schema: { querystring: EMPTY_QUERY, params: S.AggregateIdParams } },
    (request, reply) => handleClearCache(ctx, request, reply),
  );
}

function registerLinkRoutes(app: RouteApp, ctx: AggregatesCtx) {
  app.post(
    '/api/v1/aggregates/:id/links',
    {
      config: { rateLimit: RATE_LINK },
      schema: {
        querystring: EMPTY_QUERY,
        params: S.AggregateIdParams,
        body: S.AggregateLinkRequest,
        response: { 200: S.AggregateLinkResponse },
      },
    },
    (request, reply) => handleLink(ctx, request, reply),
  );
}

export function registerAggregatesRoutes(app: RouteApp, context: RegisterContext) {
  const ctx = { context, service: context.b3b.aggregates };
  registerListRoutes(app, ctx);
  registerCrudRoutes(app, ctx);
  registerProfileRoutes(app, ctx);
  registerVersionRoutes(app, ctx);
  registerBudgetRoutes(app, ctx);
  registerKeyRoutes(app, ctx);
  registerLinkRoutes(app, ctx);
  registerSpeedtestRoutes(app, ctx);
}
