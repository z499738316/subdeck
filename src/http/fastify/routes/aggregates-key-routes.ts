/* B3b 聚合访问密钥路由注册（列表/创建与单项操作分组，控制函数规模）。 */
import { SCHEMAS } from '../contracts/aggregates-contracts.js';
import {
  handleKeyCreate,
  handleKeyDelete,
  handleKeyLink,
  handleKeyRotate,
  handleKeySetEnabled,
  handleKeyUpdate,
  handleKeysList,
} from './aggregates-key-handlers.js';

const S = SCHEMAS;
const EMPTY_QUERY = S.AggregateEmptyQuery;
const RATE_LINK = { max: 30, windowMs: 60_000, key: 'ip' };

/** handler 上下文类型从实现函数推导，保证注册面与实现同源。 */
type KeyCtx = Parameters<typeof handleKeysList>[0];
type HandlerRequest = Parameters<typeof handleKeysList>[1];
type HandlerReply = Parameters<typeof handleKeysList>[2];
type RouteHandler = (request: HandlerRequest, reply: HandlerReply) => unknown;

/** Fastify app seam（只声明本文件注册的方法）。 */
interface RouteApp {
  get(path: string, options: unknown, handler: RouteHandler): unknown;
  post(path: string, options: unknown, handler: RouteHandler): unknown;
  patch(path: string, options: unknown, handler: RouteHandler): unknown;
  delete(path: string, options: unknown, handler: RouteHandler): unknown;
}

function registerKeyListRoutes(app: RouteApp, ctx: KeyCtx) {
  app.get(
    '/api/v1/aggregates/:id/keys',
    {
      config: { ai: false, aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露' },
      schema: {
        querystring: EMPTY_QUERY,
        params: S.AggregateIdParams,
        response: { 200: S.AggregateKeysResponse },
      },
    },
    (request, reply) => handleKeysList(ctx, request, reply),
  );
  app.post(
    '/api/v1/aggregates/:id/keys',
    {
      config: { ai: false, aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露' },
      schema: {
        querystring: EMPTY_QUERY,
        params: S.AggregateIdParams,
        body: S.AggregateKeyCreate,
        response: { 201: S.AggregateKeySecretResponse },
      },
    },
    (request, reply) => handleKeyCreate(ctx, request, reply),
  );
}

function registerKeyItemRoutes(app: RouteApp, ctx: KeyCtx) {
  app.patch(
    '/api/v1/aggregates/:id/keys/:keyId',
    {
      config: { ai: false, aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露' },
      schema: {
        querystring: EMPTY_QUERY,
        params: S.AggregateKeyParams,
        body: S.AggregateKeyUpdate,
        response: { 200: S.AggregateKeyUpdateResponse },
      },
    },
    (request, reply) => handleKeyUpdate(ctx, request, reply),
  );
  app.patch(
    '/api/v1/aggregates/:id/keys/:keyId/enabled',
    {
      config: { ai: false, aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露' },
      schema: {
        querystring: EMPTY_QUERY,
        params: S.AggregateKeyParams,
        body: S.AggregateKeyEnabledUpdate,
        response: { 200: S.AggregateKeyUpdateResponse },
      },
    },
    (request, reply) => handleKeySetEnabled(ctx, request, reply),
  );
  app.post(
    '/api/v1/aggregates/:id/keys/:keyId/rotate',
    {
      config: { ai: false, aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露' },
      schema: {
        querystring: EMPTY_QUERY,
        params: S.AggregateKeyParams,
        body: S.AggregateKeyRotate,
        response: { 200: S.AggregateKeySecretResponse },
      },
    },
    (request, reply) => handleKeyRotate(ctx, request, reply),
  );
}

function registerKeyRemoveRoutes(app: RouteApp, ctx: KeyCtx) {
  app.delete(
    '/api/v1/aggregates/:id/keys/:keyId',
    {
      config: { ai: false, aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露' },
      schema: {
        querystring: EMPTY_QUERY,
        params: S.AggregateKeyParams,
      },
    },
    (request, reply) => handleKeyDelete(ctx, request, reply),
  );
  app.post(
    '/api/v1/aggregates/:id/keys/:keyId/link',
    {
      config: {
        ai: false,
        aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
        rateLimit: RATE_LINK,
      },
      schema: {
        querystring: EMPTY_QUERY,
        params: S.AggregateKeyParams,
        body: S.AggregateLinkRequest,
        response: { 200: S.AggregateKeyLinkResponse },
      },
    },
    (request, reply) => handleKeyLink(ctx, request, reply),
  );
}

export function registerKeyRoutes(app: RouteApp, ctx: KeyCtx) {
  registerKeyListRoutes(app, ctx);
  registerKeyItemRoutes(app, ctx);
  registerKeyRemoveRoutes(app, ctx);
}
