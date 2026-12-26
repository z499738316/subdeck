/* B3b notifications 路由：/api/v1/notification-channels 与 notification-deliveries。 */
import { API_SCHEMAS } from '../contracts/index.js';
import { SCHEMAS } from '../contracts/notifications-contracts.js';
import {
  adminUsername,
  sendCreated,
  sendData,
  sendList,
  sendNoContent,
  writeAudit,
} from './b3b-helpers.js';

const S = SCHEMAS;
const EMPTY_BODY = API_SCHEMAS.EmptyBody;
const TEST_RATE_LIMIT = { max: 10, windowMs: 60_000, key: 'ip' };
const ID_PARAMS = S.NotificationIdParams;

/** 渠道视图 seam：响应只允许既有视图字段（不含配置秘密）。 */
interface ChannelViewLike {
  id: unknown;
  name: unknown;
  [key: string]: unknown;
}

interface ChannelAuditLike {
  type?: unknown;
  enabled?: unknown;
  events?: unknown[];
  hasSecret?: unknown;
  configAvailable?: unknown;
}

interface ChannelMutationLike {
  channel: ChannelViewLike;
  audit?: ChannelAuditLike;
}

interface NotificationTestResultLike {
  ok: unknown;
  kind: unknown;
  status: unknown;
  message: unknown;
  errorKind: unknown;
  durationMs: unknown;
  deliveryId: unknown;
  channelName?: unknown;
}

/** 通知服务 seam（本文件只调用这些方法）。 */
interface NotificationsServiceLike {
  listChannels(): unknown;
  createChannel(body: Record<string, unknown>): ChannelMutationLike;
  updateChannel(id: number, body: Record<string, unknown>): ChannelMutationLike;
  deleteChannel(id: number): { channel?: ChannelViewLike | null; audit?: ChannelAuditLike };
  setChannelEnabled(id: number, enabled: unknown): { channel: ChannelViewLike };
  testSaved(id: number): Promise<NotificationTestResultLike>;
  testDraft(body: Record<string, unknown>): Promise<NotificationTestResultLike>;
  listDeliveries(query: Record<string, unknown>): {
    items: unknown[];
    pagination: unknown;
    retentionDays: unknown;
  };
}

interface RouteContext {
  b3b: { notifications: NotificationsServiceLike };
  auditWriter?: { write(entry: Record<string, unknown>): unknown };
  getAuthService?: () => Promise<{ getAdminUsername?: () => unknown }>;
}

/** Fastify 请求 seam：本文件只读取这些成员（schema/guard 负责校验）。 */
interface RouteRequest {
  body?: Record<string, unknown>;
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

interface NotificationRoute {
  method: 'get' | 'post' | 'put' | 'delete';
  path: string;
  config?: Record<string, unknown>;
  schema: Record<string, unknown>;
  handler: (context: RouteContext, request: RouteRequest, reply: RouteReply) => unknown;
}

function paramsId(request: RouteRequest) {
  return Number(request.params.id);
}

function safeName(value: unknown, fallback = '') {
  const text = String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ') // eslint-disable-line no-control-regex -- 审计剥离 C0/DEL
    .trim()
    .slice(0, 100);
  return text || fallback;
}

async function handleList(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  return sendData(reply, context.b3b.notifications.listChannels());
}

async function handleCreate(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const result = context.b3b.notifications.createChannel(request.body || {});
  writeAudit(
    context,
    request,
    'notification.create',
    {
      targetType: 'notification_channel',
      targetId: result.channel.id,
      targetName: safeName(result.channel.name),
      detail: {
        type: result.audit?.type || '',
        enabled: Boolean(result.audit?.enabled),
        events: result.audit?.events?.length || 0,
        hasSecret: Boolean(result.audit?.hasSecret),
      },
    },
    await adminUsername(context),
  );
  return sendCreated(reply, request, `/api/v1/notification-channels/${result.channel.id}`, {
    channel: result.channel,
  });
}

async function handleUpdate(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const result = context.b3b.notifications.updateChannel(paramsId(request), request.body || {});
  writeAudit(
    context,
    request,
    'notification.update',
    {
      targetType: 'notification_channel',
      targetId: result.channel.id,
      targetName: safeName(result.channel.name),
      detail: {
        type: result.audit?.type || '',
        enabled: Boolean(result.audit?.enabled),
        events: result.audit?.events?.length || 0,
        configAvailable: Boolean(result.audit?.configAvailable),
        hasSecret: Boolean(result.audit?.hasSecret),
      },
    },
    await adminUsername(context),
  );
  return sendData(reply, { channel: result.channel });
}

async function handleDelete(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const result = context.b3b.notifications.deleteChannel(paramsId(request));
  writeAudit(
    context,
    request,
    'notification.delete',
    {
      targetType: 'notification_channel',
      targetId: result.channel?.id ?? paramsId(request),
      targetName: safeName(result.channel?.name, String(paramsId(request))),
      detail: { type: result.audit?.type || '' },
    },
    await adminUsername(context),
  );
  return sendNoContent(reply);
}

async function handleSetEnabled(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const body = request.body || {};
  const result = context.b3b.notifications.setChannelEnabled(paramsId(request), body.enabled);
  writeAudit(
    context,
    request,
    body.enabled ? 'notification.enable' : 'notification.disable',
    {
      targetType: 'notification_channel',
      targetId: result.channel.id,
      targetName: safeName(result.channel.name),
      detail: { enabled: Boolean(body.enabled) },
    },
    await adminUsername(context),
  );
  return sendData(reply, { channel: result.channel });
}

async function handleTestSaved(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const result = await context.b3b.notifications.testSaved(paramsId(request));
  writeAudit(
    context,
    request,
    'notification.test',
    {
      targetType: 'notification_channel',
      targetId: paramsId(request),
      targetName: safeName(result.channelName, String(paramsId(request))),
      detail: { ok: Boolean(result.ok), errorKind: result.errorKind || '' },
    },
    await adminUsername(context),
  );
  return sendData(reply, {
    ok: result.ok,
    kind: result.kind,
    status: result.status,
    message: result.message,
    errorKind: result.errorKind,
    durationMs: result.durationMs,
    deliveryId: result.deliveryId,
  });
}

async function handleTestDraft(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const body = request.body || {};
  const result = await context.b3b.notifications.testDraft(body);
  const id = body.id === undefined || body.id === null || body.id === '' ? null : Number(body.id);
  writeAudit(
    context,
    request,
    'notification.test',
    {
      targetType: 'notification_channel',
      targetId: id,
      targetName: safeName(body.name, '未保存渠道'),
      detail: { ok: Boolean(result.ok), errorKind: result.errorKind || '', unsaved: !id },
    },
    await adminUsername(context),
  );
  return sendData(reply, {
    ok: result.ok,
    kind: result.kind,
    status: result.status,
    message: result.message,
    errorKind: result.errorKind,
    durationMs: result.durationMs,
    deliveryId: result.deliveryId,
  });
}

async function handleDeliveries(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const result = context.b3b.notifications.listDeliveries(request.query || {});
  return sendList(reply, result.items, result.pagination, {
    retentionDays: result.retentionDays,
  });
}

const ROUTES: NotificationRoute[] = [
  {
    config: { ai: false, aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露' },
    method: 'get',
    path: '/api/v1/notification-channels',
    schema: {
      querystring: S.NotificationEmptyQuery,
      response: { 200: S.NotificationChannelListResponse },
    },
    handler: handleList,
  },
  {
    config: { ai: false, aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露' },
    method: 'post',
    path: '/api/v1/notification-channels',
    schema: {
      querystring: S.NotificationEmptyQuery,
      body: S.NotificationChannelCreate,
      response: { 201: S.NotificationChannelMutationResponse },
    },
    handler: handleCreate,
  },
  {
    method: 'post',
    path: '/api/v1/notification-channels/actions/test',
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: TEST_RATE_LIMIT,
    },
    schema: {
      querystring: S.NotificationEmptyQuery,
      body: S.NotificationChannelDraft,
      response: { 200: S.NotificationTestResponse },
    },
    handler: handleTestDraft,
  },
  {
    config: { ai: false, aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露' },
    method: 'put',
    path: '/api/v1/notification-channels/:id',
    schema: {
      querystring: S.NotificationEmptyQuery,
      params: ID_PARAMS,
      body: S.NotificationChannelUpdate,
      response: { 200: S.NotificationChannelMutationResponse },
    },
    handler: handleUpdate,
  },
  {
    config: { ai: false, aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露' },
    method: 'delete',
    path: '/api/v1/notification-channels/:id',
    schema: { querystring: S.NotificationEmptyQuery, params: ID_PARAMS },
    handler: handleDelete,
  },
  {
    config: { ai: false, aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露' },
    method: 'put',
    path: '/api/v1/notification-channels/:id/enabled',
    schema: {
      querystring: S.NotificationEmptyQuery,
      params: ID_PARAMS,
      body: S.NotificationChannelEnabled,
      response: { 200: S.NotificationChannelMutationResponse },
    },
    handler: handleSetEnabled,
  },
  {
    method: 'post',
    path: '/api/v1/notification-channels/:id/actions/test',
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: TEST_RATE_LIMIT,
    },
    schema: {
      querystring: S.NotificationEmptyQuery,
      params: ID_PARAMS,
      body: EMPTY_BODY,
      response: { 200: S.NotificationTestResponse },
    },
    handler: handleTestSaved,
  },
  {
    config: { ai: false, aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露' },
    method: 'get',
    path: '/api/v1/notification-deliveries',
    schema: {
      querystring: S.NotificationDeliveryQuery,
      response: { 200: S.NotificationDeliveryListResponse },
    },
    handler: handleDeliveries,
  },
];

function registerRoute(app: RouteApp, context: RouteContext, route: NotificationRoute) {
  app[route.method](
    route.path,
    { ...(route.config ? { config: route.config } : {}), schema: route.schema },
    (request, reply) => route.handler(context, request, reply),
  );
}

export function registerNotificationsRoutes(app: RouteApp, context: RouteContext) {
  for (const route of ROUTES) registerRoute(app, context, route);
}
