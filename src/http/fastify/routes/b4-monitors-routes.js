import { paginationOf, readPagination } from '../../../modules/b3b/pagination.js';
import { ROUTES } from '../contracts/b4-monitors-contracts.js';
import { isPositiveIdLiteral } from '../contracts/runtime-params.js';
import {
  adminUsername,
  sendCreated,
  sendData,
  sendList,
  sendNoContent,
  writeAudit,
} from './b3b-helpers.js';
import { registerContractRoutes } from './b4-route-utils.js';

/* 3.0-B4 monitors 管理路由；全部 auth:true，写/动作/reveal 30/min，metrics 60/min。 */

const RATE_WRITE = { max: 30, windowMs: 60_000, key: 'ip' };
const RATE_METRICS = { max: 60, windowMs: 60_000, key: 'ip' };

/*
 * 06-decision-01：metrics 先实体存在性（404）再 query 校验（422）。
 * Fastify 的 AJV 校验在 preValidation 之后执行，因此这里提前查实体；
 * 非法 id 不查实体，交给 params schema 返回 422（不改变既有接受集合）。
 */
function metricsPreValidation(context) {
  return async (request) => {
    const raw = request.params?.id;
    if (!isPositiveIdLiteral(raw)) return;
    context.b4.monitors.requireRow(Number(raw));
  };
}

function idOf(request) {
  return Number(request.params.id);
}

async function handleList(context, request, reply) {
  const { page, pageSize, offset } = readPagination(request.query);
  const result = context.b4.monitors.list({ page, pageSize, offset });
  return sendList(reply, result.items, paginationOf({ page, pageSize, total: result.total }), {
    summary: result.summary,
    pingSupported: result.pingSupported,
    notifyMissing: result.notifyMissing,
    statusPage: result.statusPage,
  });
}

async function handleCreate(context, request, reply) {
  const result = await context.b4.monitors.create(request.body || {});
  writeAudit(
    context,
    request,
    'monitor.create',
    {
      targetType: 'monitor',
      targetId: result.view.id,
      targetName: result.view.name,
      detail: {
        type: result.view.type,
        intervalSeconds: result.view.intervalSeconds,
        timeoutSeconds: result.view.timeoutSeconds,
        retries: result.view.retries,
        enabled: result.view.enabled,
      },
    },
    await adminUsername(context),
  );
  return sendCreated(reply, request, `/api/v1/monitors/${result.view.id}`, result.view);
}

async function handleGet(context, request, reply) {
  const result = context.b4.monitors.get(idOf(request));
  return sendData(reply, {
    ...result.view,
    chart: result.chart,
    lastNotification: result.lastNotification,
  });
}

async function handleUpdate(context, request, reply) {
  const result = await context.b4.monitors.update(idOf(request), request.body || {});
  writeAudit(
    context,
    request,
    'monitor.update',
    {
      targetType: 'monitor',
      targetId: result.view.id,
      targetName: result.view.name,
      detail: { fields: result.fields },
    },
    await adminUsername(context),
  );
  return sendData(reply, result.view);
}

async function handleDelete(context, request, reply) {
  const row = context.b4.monitors.remove(idOf(request), request.query.confirmName);
  writeAudit(
    context,
    request,
    'monitor.delete',
    { targetType: 'monitor', targetId: row.id, targetName: row.name, detail: { type: row.type } },
    await adminUsername(context),
  );
  return sendNoContent(reply);
}

async function handleEnabled(context, request, reply) {
  const result = context.b4.monitors.setEnabled(idOf(request), request.body.enabled);
  if (result.changed) {
    writeAudit(
      context,
      request,
      'monitor.enabled',
      {
        targetType: 'monitor',
        targetId: result.view.id,
        targetName: result.view.name,
        detail: { enabled: request.body.enabled },
      },
      await adminUsername(context),
    );
  }
  return sendData(reply, result.view);
}

async function handleRevealTarget(context, request, reply) {
  const result = context.b4.monitors.revealTarget(idOf(request));
  writeAudit(
    context,
    request,
    'monitor.reveal_target',
    {
      targetType: 'monitor',
      targetId: result.row.id,
      targetName: result.row.name,
      detail: { type: result.row.type },
    },
    await adminUsername(context),
  );
  return sendData(reply, { target: result.target });
}

async function handleMetrics(context, request, reply) {
  const payload = await context.b4.metrics.monitorMetrics(idOf(request), request.query);
  return sendData(reply, payload);
}

const MONITOR_OPERATIONS = {
  monitorsList: { handler: handleList },
  monitorsCreate: { handler: handleCreate, config: { rateLimit: RATE_WRITE } },
  monitorsGet: { handler: handleGet },
  monitorsUpdate: { handler: handleUpdate, config: { rateLimit: RATE_WRITE } },
  monitorsDelete: { handler: handleDelete, config: { rateLimit: RATE_WRITE } },
  monitorsEnabled: { handler: handleEnabled, config: { rateLimit: RATE_WRITE } },
  monitorsRevealTarget: { handler: handleRevealTarget, config: { rateLimit: RATE_WRITE } },
  monitorsMetrics: {
    handler: handleMetrics,
    config: { rateLimit: RATE_METRICS },
    preValidation: metricsPreValidation,
  },
};

function operationsFor(context) {
  return Object.fromEntries(
    Object.entries(MONITOR_OPERATIONS).map(([key, value]) => [
      key,
      {
        ...value,
        ...(value.preValidation ? { preValidation: value.preValidation(context) } : {}),
        handler: (request, reply) => value.handler(context, request, reply),
      },
    ]),
  );
}

export function registerB4MonitorsRoutes(app, context) {
  registerContractRoutes(app, ROUTES, operationsFor(context));
}
