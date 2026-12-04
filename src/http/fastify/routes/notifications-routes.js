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

function paramsId(request) {
  return Number(request.params.id);
}

function safeName(value, fallback = '') {
  const text = String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ') // eslint-disable-line no-control-regex -- 审计剥离 C0/DEL
    .trim()
    .slice(0, 100);
  return text || fallback;
}

async function handleList(context, request, reply) {
  return sendData(reply, context.b3b.notifications.listChannels());
}

async function handleCreate(context, request, reply) {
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

async function handleUpdate(context, request, reply) {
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

async function handleDelete(context, request, reply) {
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

async function handleSetEnabled(context, request, reply) {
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

async function handleTestSaved(context, request, reply) {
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

async function handleTestDraft(context, request, reply) {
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

async function handleDeliveries(context, request, reply) {
  const result = context.b3b.notifications.listDeliveries(request.query || {});
  return sendList(reply, result.items, result.pagination, {
    retentionDays: result.retentionDays,
  });
}

const ROUTES = [
  {
    method: 'get',
    path: '/api/v1/notification-channels',
    schema: {
      querystring: S.NotificationEmptyQuery,
      response: { 200: S.NotificationChannelListResponse },
    },
    handler: handleList,
  },
  {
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
    config: { rateLimit: TEST_RATE_LIMIT },
    schema: {
      querystring: S.NotificationEmptyQuery,
      body: S.NotificationChannelDraft,
      response: { 200: S.NotificationTestResponse },
    },
    handler: handleTestDraft,
  },
  {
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
    method: 'delete',
    path: '/api/v1/notification-channels/:id',
    schema: { querystring: S.NotificationEmptyQuery, params: ID_PARAMS },
    handler: handleDelete,
  },
  {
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
    config: { rateLimit: TEST_RATE_LIMIT },
    schema: {
      querystring: S.NotificationEmptyQuery,
      params: ID_PARAMS,
      body: EMPTY_BODY,
      response: { 200: S.NotificationTestResponse },
    },
    handler: handleTestSaved,
  },
  {
    method: 'get',
    path: '/api/v1/notification-deliveries',
    schema: {
      querystring: S.NotificationDeliveryQuery,
      response: { 200: S.NotificationDeliveryListResponse },
    },
    handler: handleDeliveries,
  },
];

function registerRoute(app, context, route) {
  app[route.method](
    route.path,
    { ...(route.config ? { config: route.config } : {}), schema: route.schema },
    (request, reply) => route.handler(context, request, reply),
  );
}

export function registerNotificationsRoutes(app, context) {
  for (const route of ROUTES) registerRoute(app, context, route);
}
