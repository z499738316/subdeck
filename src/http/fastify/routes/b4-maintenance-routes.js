import { ROUTES } from '../contracts/b4-maintenance-contracts.js';
import { adminUsername, sendCreated, sendData, sendNoContent, writeAudit } from './b3b-helpers.js';
import { registerContractRoutes } from './b4-route-utils.js';

/* 3.0-B4 维护窗口管理路由；全部 auth:true，写/动作 30/min。 */

const RATE_WRITE = { max: 30, windowMs: 60_000, key: 'ip' };

function idOf(request) {
  return Number(request.params.id);
}

function auditDetail(view) {
  return {
    title: view.title,
    scopeType: view.scopeType,
    scopeCount: view.scopeType === 'monitors' ? view.scopeMonitorIds.length : 0,
    startsAt: view.startsAt,
    endsAt: view.endsAt,
  };
}

async function handleList(context, request, reply) {
  const result = context.b4.maintenance.list();
  return reply
    .header('Cache-Control', 'no-store')
    .type('application/json; charset=utf-8')
    .code(200)
    .send({
      data: result.items,
      meta: { active: result.active, upcoming: result.upcoming, ended: result.ended },
    });
}

async function handleCreate(context, request, reply) {
  const result = context.b4.maintenance.create(request.body || {});
  writeAudit(
    context,
    request,
    'maintenance.create',
    {
      targetType: 'monitor',
      targetId: result.view.id,
      targetName: result.view.title,
      detail: auditDetail(result.view),
    },
    await adminUsername(context),
  );
  return sendCreated(
    reply,
    request,
    `/api/v1/monitor-maintenance-windows/${result.view.id}`,
    result.view,
  );
}

async function handleUpdate(context, request, reply) {
  const result = context.b4.maintenance.update(idOf(request), request.body || {});
  writeAudit(
    context,
    request,
    'maintenance.update',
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

async function handleEnd(context, request, reply) {
  const result = context.b4.maintenance.end(idOf(request), request.body?.confirmTitle);
  writeAudit(
    context,
    request,
    'maintenance.end',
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
  const window = context.b4.maintenance.remove(idOf(request), request.query.confirmTitle);
  writeAudit(
    context,
    request,
    'maintenance.delete',
    {
      targetType: 'monitor',
      targetId: window.id,
      targetName: window.title,
      detail: { scopeType: window.scopeType, endsAt: window.endsAt },
    },
    await adminUsername(context),
  );
  return sendNoContent(reply);
}

const MAINTENANCE_OPERATIONS = {
  maintenanceList: { handler: handleList },
  maintenanceCreate: { handler: handleCreate, config: { rateLimit: RATE_WRITE } },
  maintenanceUpdate: { handler: handleUpdate, config: { rateLimit: RATE_WRITE } },
  maintenanceEnd: { handler: handleEnd, config: { rateLimit: RATE_WRITE } },
  maintenanceDelete: { handler: handleDelete, config: { rateLimit: RATE_WRITE } },
};

function operationsFor(context) {
  return Object.fromEntries(
    Object.entries(MAINTENANCE_OPERATIONS).map(([key, value]) => [
      key,
      { ...value, handler: (request, reply) => value.handler(context, request, reply) },
    ]),
  );
}

export function registerB4MaintenanceRoutes(app, context) {
  registerContractRoutes(app, ROUTES, operationsFor(context));
}
