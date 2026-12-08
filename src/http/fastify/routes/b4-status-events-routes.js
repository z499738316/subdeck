import { paginationOf, readPagination } from '../../../modules/b3b/pagination.js';
import { ROUTES } from '../contracts/b4-status-events-contracts.js';
import {
  adminUsername,
  sendCreated,
  sendData,
  sendNoContent,
  sendList,
  writeAudit,
} from './b3b-helpers.js';
import { registerContractRoutes } from './b4-route-utils.js';

/* 3.0-B4 状态页事件管理路由；全部 auth:true，写/动作 30/min。 */

const RATE_WRITE = { max: 30, windowMs: 60_000, key: 'ip' };

function idOf(request) {
  return Number(request.params.id);
}

function auditDetail(view) {
  return {
    title: view.title,
    status: view.status,
    scopeType: view.scopeType,
    scopeCount: view.scopeType === 'monitors' ? view.scopeMonitorIds.length : 0,
    updateCount: view.updateCount,
  };
}

async function handleList(context, request, reply) {
  const { page, pageSize, offset } = readPagination(request.query);
  const result = context.b4.statusEvents.list({ pageSize, offset });
  return sendList(reply, result.items, paginationOf({ page, pageSize, total: result.total }), {
    active: result.active,
    resolved: result.resolved,
  });
}

async function handleGet(context, request, reply) {
  return sendData(reply, context.b4.statusEvents.get(idOf(request)).view);
}

async function handleCreate(context, request, reply) {
  const result = context.b4.statusEvents.create(request.body || {});
  writeAudit(
    context,
    request,
    'status_event.create',
    {
      targetType: 'monitor',
      targetId: result.view.id,
      targetName: result.view.title,
      detail: auditDetail(result.view),
    },
    await adminUsername(context),
  );
  return sendCreated(reply, request, `/api/v1/status-page-events/${result.view.id}`, result.view);
}

async function handleUpdate(context, request, reply) {
  const result = context.b4.statusEvents.update(idOf(request), request.body || {});
  writeAudit(
    context,
    request,
    'status_event.update',
    {
      targetType: 'monitor',
      targetId: result.view.id,
      targetName: result.view.title,
      detail: auditDetail(result.view),
    },
    await adminUsername(context),
  );
  return sendData(reply, result.view);
}

async function handleProgress(context, request, reply) {
  const result = context.b4.statusEvents.progress(idOf(request), request.body || {});
  writeAudit(
    context,
    request,
    'status_event.progress',
    {
      targetType: 'monitor',
      targetId: result.view.id,
      targetName: result.view.title,
      detail: auditDetail(result.view),
    },
    await adminUsername(context),
  );
  return sendData(reply, result.view);
}

async function handleDelete(context, request, reply) {
  const event = context.b4.statusEvents.remove(idOf(request), request.query.confirmTitle);
  writeAudit(
    context,
    request,
    'status_event.delete',
    {
      targetType: 'monitor',
      targetId: event.id,
      targetName: event.title,
      detail: { status: event.status, scopeType: event.scopeType },
    },
    await adminUsername(context),
  );
  return sendNoContent(reply);
}

const STATUS_EVENT_OPERATIONS = {
  statusEventsList: { handler: handleList },
  statusEventsCreate: { handler: handleCreate, config: { rateLimit: RATE_WRITE } },
  statusEventsGet: { handler: handleGet },
  statusEventsUpdate: { handler: handleUpdate, config: { rateLimit: RATE_WRITE } },
  statusEventsProgress: { handler: handleProgress, config: { rateLimit: RATE_WRITE } },
  statusEventsDelete: { handler: handleDelete, config: { rateLimit: RATE_WRITE } },
};

function operationsFor(context) {
  return Object.fromEntries(
    Object.entries(STATUS_EVENT_OPERATIONS).map(([key, value]) => [
      key,
      { ...value, handler: (request, reply) => value.handler(context, request, reply) },
    ]),
  );
}

export function registerB4StatusEventRoutes(app, context) {
  registerContractRoutes(app, ROUTES, operationsFor(context));
}
