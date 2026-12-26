/*
 * B3b subscriptions 路由（/api/v1/subscriptions，只挂根路径）。
 * 静态段 overview/preview 先注册，参数路由只接受不可变 ID。
 */
import { API_SCHEMAS } from '../contracts/index.js';
import { writeDecl } from '../contracts/ai-workbench-write-decls.js';
import { SCHEMAS } from '../contracts/subscriptions-contracts.js';
import { SUBSCRIPTIONS_AI_DECLS } from '../contracts/subscriptions-routes-contracts.js';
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

/** 订阅视图 seam：审计只读 displayName/id。 */
interface SubscriptionViewLike {
  id?: unknown;
  displayName?: unknown;
  [key: string]: unknown;
}

interface SubscriptionAuditLike {
  enabled?: unknown;
  source?: unknown;
  accessTokenChange?: unknown;
  accessTokenRequested?: unknown;
  displayNameChanged?: unknown;
  localOnly?: unknown;
}

/** 订阅服务 seam（本文件只调用这些方法）。 */
interface SubscriptionServiceLike {
  overview(): Promise<unknown>;
  list(query: Record<string, unknown>): Promise<{ items: unknown[]; pagination: unknown }>;
  create(body: Record<string, unknown>): Promise<{
    subscription: SubscriptionViewLike;
    audit: SubscriptionAuditLike;
  }>;
  preview(body: Record<string, unknown>): Promise<unknown>;
  get(id: unknown): Promise<unknown>;
  update(
    id: unknown,
    body: Record<string, unknown>,
  ): Promise<{ subscription: SubscriptionViewLike; audit: SubscriptionAuditLike }>;
  remove(id: unknown): Promise<{
    displayName?: unknown;
    clearedAggregates?: unknown;
    hiddenIds: unknown[];
    profilesUpdated?: unknown;
    engineSyncPending?: unknown;
  }>;
  setEnabled(
    id: unknown,
    enabled: unknown,
  ): Promise<{
    subscription: SubscriptionViewLike;
    audit: SubscriptionAuditLike;
    warnings?: string[];
  }>;
  createLink(
    id: unknown,
    body: Record<string, unknown>,
    baseUrl: unknown,
  ): Promise<{
    url: unknown;
    hasAccessToken: unknown;
    link: unknown;
    format: unknown;
    audit: Record<string, unknown>;
  }>;
}

interface SettingsServiceLike {
  publicBase(raw: unknown): { baseUrl?: unknown };
}

interface RouteContext {
  b3b: { subscriptions: SubscriptionServiceLike };
  services: { settingsService: SettingsServiceLike };
  auditWriter?: { write(entry: Record<string, unknown>): unknown };
  getAuthService?: () => Promise<{ getAdminUsername?: () => unknown }>;
}

/** Fastify 请求 seam：本文件只读取这些成员（schema/guard 负责校验）。 */
interface RouteRequest {
  body: Record<string, unknown>;
  query?: Record<string, unknown>;
  params: Record<string, string>;
  headers?: Record<string, unknown>;
  auth?: { kind?: unknown; permission?: unknown };
  id?: unknown;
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

interface RouteApp {
  get(path: string, options: unknown, handler: RouteHandler): unknown;
  post(path: string, options: unknown, handler: RouteHandler): unknown;
  put(path: string, options: unknown, handler: RouteHandler): unknown;
  delete(path: string, options: unknown, handler: RouteHandler): unknown;
}

interface SubscriptionRoute {
  method: 'get' | 'post' | 'put' | 'delete';
  path: string;
  config?: Record<string, unknown>;
  schema: Record<string, unknown>;
  handler: (context: RouteContext, request: RouteRequest, reply: RouteReply) => unknown;
}

function auditName(subscription: SubscriptionViewLike | null | undefined) {
  return String(subscription?.displayName || subscription?.id || '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ') // eslint-disable-line no-control-regex -- 审计剥离控制字符
    .slice(0, 100);
}

function baseUrlOf(context: RouteContext, request: RouteRequest) {
  try {
    return context.services.settingsService.publicBase(request.raw).baseUrl || '';
  } catch {
    return '';
  }
}

async function handleOverview(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  return sendData(reply, await context.b3b.subscriptions.overview());
}

async function handleList(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const result = await context.b3b.subscriptions.list(request.query || {});
  return sendList(reply, result.items, result.pagination);
}

async function handleCreate(context: RouteContext, request: RouteRequest, reply: RouteReply) {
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

async function handlePreview(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  return sendData(reply, await context.b3b.subscriptions.preview(request.body || {}));
}

async function handleGet(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  // 静态段必须优先于 ID：GET /subscriptions/preview 应 405 Allow: POST，
  // 不能被 :id 动态路由吞掉（01 §7.2 路由边界）。
  if (request.params.id === 'preview') {
    reply.header('Allow', 'POST');
    throw new HttpError(405, '请求方法不被允许', { code: 'method_not_allowed' });
  }
  return sendData(reply, await context.b3b.subscriptions.get(request.params.id));
}

async function handleUpdate(context: RouteContext, request: RouteRequest, reply: RouteReply) {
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

async function handleDelete(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const result = await context.b3b.subscriptions.remove(request.params.id);
  if (result.engineSyncPending) reply.header('X-SubDeck-Engine-Sync', 'pending');
  writeAudit(
    context,
    request,
    'subscription.delete',
    {
      targetType: 'subscription',
      targetName: auditName({ displayName: result.displayName, id: request.params.id }),
      detail: {
        clearedAggregates: result.clearedAggregates,
        hiddenLinks: result.hiddenIds.length,
        profilesUpdated: result.profilesUpdated ?? 0,
        engineSync: result.engineSyncPending ? 'pending' : 'synced',
      },
    },
    await adminUsername(context),
  );
  return sendNoContent(reply);
}

async function handleSetEnabled(context: RouteContext, request: RouteRequest, reply: RouteReply) {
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
      detail: {
        enabled: result.audit.enabled,
        ...(result.audit.localOnly ? { localOnly: true } : {}),
      },
    },
    await adminUsername(context),
  );
  return sendData(reply, {
    subscription: result.subscription,
    ...(Array.isArray(result.warnings) && result.warnings.length
      ? { warnings: result.warnings }
      : {}),
  });
}

async function handleCreateLink(context: RouteContext, request: RouteRequest, reply: RouteReply) {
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

const ROUTES: SubscriptionRoute[] = [
  {
    config: {
      ai: SUBSCRIPTIONS_AI_DECLS.subscriptionsOverview.ai,
      aiReason: SUBSCRIPTIONS_AI_DECLS.subscriptionsOverview.aiReason,
    },
    method: 'get',
    path: '/api/v1/subscriptions/overview',
    schema: { querystring: EMPTY, response: { 200: SCHEMAS.SubscriptionOverviewResponse } },
    handler: handleOverview,
  },
  {
    config: { ai: false, aiReason: '业务接口：是否开放给 AI 工作台另行评估' },
    method: 'get',
    path: '/api/v1/subscriptions',
    schema: {
      querystring: SCHEMAS.SubscriptionListQuery,
      response: { 200: SCHEMAS.SubscriptionListResponse },
    },
    handler: handleList,
  },
  {
    config: { ai: false, aiReason: '业务接口：是否开放给 AI 工作台另行评估' },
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
    config: {
      ai: false,
      aiReason: '业务接口：是否开放给 AI 工作台另行评估',
      rateLimit: RATE_LINK,
    },
    schema: {
      querystring: EMPTY,
      body: SCHEMAS.SubscriptionPreviewRequest,
      response: { 200: SCHEMAS.SubscriptionPreviewResponse },
    },
    handler: handlePreview,
  },
  {
    config: {
      ai: SUBSCRIPTIONS_AI_DECLS.subscriptionsGet.ai,
      aiReason: SUBSCRIPTIONS_AI_DECLS.subscriptionsGet.aiReason,
    },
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
    config: {
      ai: writeDecl('subscriptionsUpdate').ai,
      aiReason: writeDecl('subscriptionsUpdate').aiReason,
    },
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
    config: {
      ai: writeDecl('subscriptionsDelete').ai,
      aiReason: writeDecl('subscriptionsDelete').aiReason,
    },
    method: 'delete',
    path: '/api/v1/subscriptions/:id',
    schema: { params: ID_PARAMS, querystring: EMPTY },
    handler: handleDelete,
  },
  {
    config: {
      ai: writeDecl('subscriptionsSetEnabled').ai,
      aiReason: writeDecl('subscriptionsSetEnabled').aiReason,
    },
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
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: RATE_LINK,
    },
    schema: {
      params: ID_PARAMS,
      querystring: EMPTY,
      body: SCHEMAS.SubscriptionLinkRequest,
      response: { 200: SCHEMAS.SubscriptionLinkResponse },
    },
    handler: handleCreateLink,
  },
];

export function registerSubscriptionsRoutes(app: RouteApp, context: RouteContext) {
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
