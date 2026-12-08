/*
 * B3b subscriptions 路由（/api/v1/subscriptions，只挂根路径）。
 * 静态段 overview/preview 先注册，参数路由只接受不可变 ID。
 */
import { API_SCHEMAS } from '../contracts/index.js';
import { SCHEMAS } from '../contracts/subscriptions-contracts.js';
import { HttpError } from '../../../infra/errors.js';
import {
  adminUsername,
  sendCreated,
  sendData,
  sendNoContent,
  sendList,
  writeAudit,
} from './b3b-helpers.js';
import { denyPatBodyFields } from './pat-cookie-only.js';

const EMPTY = API_SCHEMAS.EmptyQuery;
const RATE_LINK = { max: 30, windowMs: 60_000, key: 'ip' };
// 订阅访问令牌创建/轮换/清空等同访问密钥写入，仅 Cookie 会话。
const PAT_TOKEN_FIELDS = ['accessToken', 'clearAccessToken'];

function auditName(subscription) {
  return String(subscription?.displayName || subscription?.id || '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ') // eslint-disable-line no-control-regex -- 审计剥离控制字符
    .slice(0, 100);
}

function baseUrlOf(context, request) {
  try {
    return context.services.settingsService.publicBase(request.raw).baseUrl || '';
  } catch {
    return '';
  }
}

async function handleOverview(context, request, reply) {
  return sendData(reply, await context.b3b.subscriptions.overview());
}

async function handleList(context, request, reply) {
  const result = await context.b3b.subscriptions.list(request.query || {});
  return sendList(reply, result.items, result.pagination);
}

async function handleCreate(context, request, reply) {
  await denyPatBodyFields(context, request, PAT_TOKEN_FIELDS);
  const result = await context.b3b.subscriptions.create(request.body || {});
  writeAudit(
    context,
    request,
    'subscription.create',
    {
      targetType: 'subscription',
      targetName: auditName(result.subscription),
      detail: {
        enabled: result.audit.enabled,
        source: result.audit.source,
        accessTokenChange: result.audit.accessTokenChange,
      },
    },
    await adminUsername(context),
  );
  return sendCreated(reply, request, `/api/v1/subscriptions/${result.subscription.id}`, {
    subscription: result.subscription,
  });
}

async function handlePreview(context, request, reply) {
  return sendData(reply, await context.b3b.subscriptions.preview(request.body || {}));
}

async function handleGet(context, request, reply) {
  // 静态段必须优先于 ID：GET /subscriptions/preview 应 405 Allow: POST，
  // 不能被 :id 动态路由吞掉（01 §7.2 路由边界）。
  if (request.params.id === 'preview') {
    reply.header('Allow', 'POST');
    throw new HttpError(405, '请求方法不被允许', { code: 'method_not_allowed' });
  }
  return sendData(reply, await context.b3b.subscriptions.get(request.params.id));
}

async function handleUpdate(context, request, reply) {
  await denyPatBodyFields(context, request, PAT_TOKEN_FIELDS);
  const result = await context.b3b.subscriptions.update(request.params.id, request.body || {});
  writeAudit(
    context,
    request,
    'subscription.update',
    {
      targetType: 'subscription',
      targetName: auditName(result.subscription),
      detail: {
        accessTokenChange: result.audit.accessTokenChange,
        accessTokenRequested: result.audit.accessTokenRequested,
        displayNameChanged: result.audit.displayNameChanged,
      },
    },
    await adminUsername(context),
  );
  return sendData(reply, { subscription: result.subscription });
}

async function handleDelete(context, request, reply) {
  const result = await context.b3b.subscriptions.remove(request.params.id);
  writeAudit(
    context,
    request,
    'subscription.delete',
    {
      targetType: 'subscription',
      targetName: auditName({ displayName: result.displayName, id: request.params.id }),
      detail: { clearedAggregates: result.clearedAggregates, hiddenLinks: result.hiddenIds.length },
    },
    await adminUsername(context),
  );
  return sendNoContent(reply);
}

async function handleSetEnabled(context, request, reply) {
  const result = await context.b3b.subscriptions.setEnabled(
    request.params.id,
    request.body.enabled,
  );
  writeAudit(
    context,
    request,
    result.audit.enabled ? 'subscription.enable' : 'subscription.disable',
    {
      targetType: 'subscription',
      targetName: auditName(result.subscription),
      detail: { enabled: result.audit.enabled },
    },
    await adminUsername(context),
  );
  return sendData(reply, { subscription: result.subscription });
}

async function handleCreateLink(context, request, reply) {
  const result = await context.b3b.subscriptions.createLink(
    request.params.id,
    request.body || {},
    baseUrlOf(context, request),
  );
  writeAudit(
    context,
    request,
    'subscription.link',
    {
      targetType: 'subscription',
      targetName: auditName({ id: request.params.id }),
      detail: result.audit,
    },
    await adminUsername(context),
  );
  const payload = {
    url: result.url,
    hasAccessToken: result.hasAccessToken,
    link: result.link,
    format: result.format,
  };
  return sendData(reply, payload);
}

const ID_PARAMS = SCHEMAS.SubscriptionIdParams;

const ROUTES = [
  {
    method: 'get',
    path: '/api/v1/subscriptions/overview',
    schema: { querystring: EMPTY, response: { 200: SCHEMAS.SubscriptionOverviewResponse } },
    handler: handleOverview,
  },
  {
    method: 'get',
    path: '/api/v1/subscriptions',
    schema: {
      querystring: SCHEMAS.SubscriptionListQuery,
      response: { 200: SCHEMAS.SubscriptionListResponse },
    },
    handler: handleList,
  },
  {
    method: 'post',
    path: '/api/v1/subscriptions',
    schema: {
      querystring: EMPTY,
      body: SCHEMAS.SubscriptionCreate,
      response: { 201: SCHEMAS.SubscriptionMutationResponse },
    },
    handler: handleCreate,
  },
  {
    method: 'post',
    path: '/api/v1/subscriptions/preview',
    config: { rateLimit: RATE_LINK },
    schema: {
      querystring: EMPTY,
      body: SCHEMAS.SubscriptionPreviewRequest,
      response: { 200: SCHEMAS.SubscriptionPreviewResponse },
    },
    handler: handlePreview,
  },
  {
    method: 'get',
    path: '/api/v1/subscriptions/:id',
    schema: {
      params: ID_PARAMS,
      querystring: EMPTY,
      response: { 200: SCHEMAS.SubscriptionDetailResponse },
    },
    handler: handleGet,
  },
  {
    method: 'put',
    path: '/api/v1/subscriptions/:id',
    schema: {
      params: ID_PARAMS,
      querystring: EMPTY,
      body: SCHEMAS.SubscriptionUpdate,
      response: { 200: SCHEMAS.SubscriptionMutationResponse },
    },
    handler: handleUpdate,
  },
  {
    method: 'delete',
    path: '/api/v1/subscriptions/:id',
    schema: { params: ID_PARAMS, querystring: EMPTY },
    handler: handleDelete,
  },
  {
    method: 'put',
    path: '/api/v1/subscriptions/:id/enabled',
    schema: {
      params: ID_PARAMS,
      querystring: EMPTY,
      body: SCHEMAS.SubscriptionEnabledUpdate,
      response: { 200: SCHEMAS.SubscriptionMutationResponse },
    },
    handler: handleSetEnabled,
  },
  {
    method: 'post',
    path: '/api/v1/subscriptions/:id/actions/create-link',
    config: { rateLimit: RATE_LINK },
    schema: {
      params: ID_PARAMS,
      querystring: EMPTY,
      body: SCHEMAS.SubscriptionLinkRequest,
      response: { 200: SCHEMAS.SubscriptionLinkResponse },
    },
    handler: handleCreateLink,
  },
];

export function registerSubscriptionsRoutes(app, context) {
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
