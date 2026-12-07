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

function registerKeyListRoutes(app, ctx) {
  app.get(
    '/api/v1/aggregates/:id/keys',
    {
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

function registerKeyItemRoutes(app, ctx) {
  app.patch(
    '/api/v1/aggregates/:id/keys/:keyId',
    {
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

function registerKeyRemoveRoutes(app, ctx) {
  app.delete(
    '/api/v1/aggregates/:id/keys/:keyId',
    {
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
      config: { rateLimit: RATE_LINK },
      schema: {
        querystring: EMPTY_QUERY,
        params: S.AggregateKeyParams,
        body: S.AggregateKeyEmptyBody,
        response: { 200: S.AggregateKeyLinkResponse },
      },
    },
    (request, reply) => handleKeyLink(ctx, request, reply),
  );
}

export function registerKeyRoutes(app, ctx) {
  registerKeyListRoutes(app, ctx);
  registerKeyItemRoutes(app, ctx);
  registerKeyRemoveRoutes(app, ctx);
}
