import { paginationOf, readPagination } from '../../../modules/b3b/pagination.js';
import { createOfflinePackageStream } from '../../../modules/monitor-hosts/offline-package.js';
import { ROUTES } from '../contracts/b4-hosts-routes-contracts.js';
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

/*
 * 3.0-B4 hosts 管理路由（只挂根 /api/v1）。
 * 全部 auth:true；写/动作/reveal/下载按 01 §5.6 限流；审计带 request_id。
 */

const RATE_WRITE = { max: 30, windowMs: 60_000, key: 'ip' };
const RATE_SCRIPT = { max: 20, windowMs: 60_000, key: 'ip' };
const RATE_OFFLINE = { max: 5, windowMs: 60_000, key: 'ip' };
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
    context.b4.hosts.findRow(Number(raw));
  };
}

function idOf(request) {
  return Number(request.params.id);
}

async function handleList(context, request, reply) {
  const { page, pageSize, offset } = readPagination(request.query);
  const result = context.b4.hosts.list({ page, pageSize, offset });
  return sendList(reply, result.items, paginationOf({ page, pageSize, total: result.total }), {
    summary: result.summary,
    agentLatestVersion: result.agentLatestVersion,
  });
}

async function handleCreate(context, request, reply) {
  const view = context.b4.hosts.create(request.body || {});
  writeAudit(
    context,
    request,
    'host.create',
    {
      targetType: 'host',
      targetId: view.id,
      targetName: view.name,
      detail: { group: view.group, expiresAt: view.expiresAt, tags: view.tags },
    },
    await adminUsername(context),
  );
  return sendCreated(reply, request, `/api/v1/hosts/${view.id}`, view);
}

async function handleGet(context, request, reply) {
  return sendData(reply, context.b4.hosts.get(idOf(request)));
}

async function handleUpdate(context, request, reply) {
  const result = context.b4.hosts.update(idOf(request), request.body || {});
  writeAudit(
    context,
    request,
    'host.update',
    {
      targetType: 'host',
      targetId: result.view.id,
      targetName: result.view.name,
      detail: {
        fields: result.fields,
        expiresAt: result.view.expiresAt,
        tags: result.view.tags,
      },
    },
    await adminUsername(context),
  );
  if (result.autoUpdateChanged) {
    writeAudit(
      context,
      request,
      'host.auto_update',
      {
        targetType: 'host',
        targetId: result.view.id,
        targetName: result.view.name,
        detail: { enabled: result.autoUpdate },
      },
      await adminUsername(context),
    );
  }
  return sendData(reply, result.view);
}

async function handleDelete(context, request, reply) {
  const row = context.b4.hosts.remove(idOf(request), request.query.confirmName);
  writeAudit(
    context,
    request,
    'host.delete',
    { targetType: 'host', targetId: row.id, targetName: row.name, detail: {} },
    await adminUsername(context),
  );
  return sendNoContent(reply);
}

async function handleRotate(context, request, reply) {
  const result = context.b4.hosts.rotate(idOf(request));
  writeAudit(
    context,
    request,
    'host.rotate_token',
    {
      targetType: 'host',
      targetId: result.row.id,
      targetName: result.row.name,
      detail: { lastRotatedAt: result.lastRotatedAt },
    },
    await adminUsername(context),
  );
  return sendData(reply, { lastRotatedAt: result.lastRotatedAt });
}

async function handleReveal(context, request, reply) {
  const result = context.b4.hosts.reveal(idOf(request));
  writeAudit(
    context,
    request,
    'host.reveal_token',
    { targetType: 'host', targetId: result.row.id, targetName: result.row.name, detail: {} },
    await adminUsername(context),
  );
  return sendData(reply, { token: result.token });
}

async function handleInstallCommand(context, request, reply) {
  const result = context.b4.hosts.installCommands(idOf(request), request.body?.base);
  writeAudit(
    context,
    request,
    'host.install_command',
    {
      targetType: 'host',
      targetId: result.row.id,
      targetName: result.row.name,
      detail: { version: result.commands.version },
    },
    await adminUsername(context),
  );
  return sendData(reply, result.commands);
}

async function handleInstallLink(context, request, reply) {
  const result = context.b4.hosts.installLink(idOf(request), request.body?.base);
  writeAudit(
    context,
    request,
    'host.install_link',
    {
      targetType: 'host',
      targetId: result.row.id,
      targetName: result.row.name,
      detail: { version: result.payload.version, ttlSeconds: result.ttlSeconds },
    },
    await adminUsername(context),
  );
  return sendData(reply, result.payload);
}

async function handleInstallScript(context, request, reply) {
  const base = request.headers['x-subdeck-base'];
  const result = context.b4.hosts.installScript(idOf(request), base);
  writeAudit(
    context,
    request,
    'host.install_script',
    {
      targetType: 'host',
      targetId: result.row.id,
      targetName: result.row.name,
      detail: { version: context.b4.agentVersion },
    },
    await adminUsername(context),
  );
  reply.code(200).headers({
    'Content-Type': 'text/x-shellscript; charset=utf-8',
    'Content-Disposition': `attachment; filename="${result.filename}"`,
    'Content-Length': String(Buffer.byteLength(result.content)),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  if (request.method === 'HEAD') return reply.send();
  return reply.send(Buffer.from(result.content, 'utf8'));
}

async function handleOfflinePackage(context, request, reply) {
  const base = request.headers['x-subdeck-base'];
  const headOnly = request.method === 'HEAD';
  const result = headOnly
    ? context.b4.hosts.offlinePackageHead(idOf(request), base)
    : await context.b4.hosts.offlinePackage(idOf(request), base);
  writeAudit(
    context,
    request,
    'host.offline_package',
    {
      targetType: 'host',
      targetId: result.row.id,
      targetName: result.row.name,
      detail: { version: context.b4.agentVersion },
    },
    await adminUsername(context),
  );
  reply.code(200).headers({
    'Content-Type': 'application/gzip',
    'Content-Disposition': `attachment; filename="${result.filename}"`,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  if (headOnly) return reply.send();
  const stream = createOfflinePackageStream(result.entries);
  stream.on('error', () => reply.raw.destroy());
  reply.raw.on('close', () => stream.destroy());
  return reply.send(stream);
}

async function handleMetrics(context, request, reply) {
  const payload = await context.b4.metrics.hostMetrics(idOf(request), request.query);
  return sendData(reply, payload);
}

const HOST_OPERATIONS = {
  hostsList: { handler: handleList },
  hostsCreate: { handler: handleCreate, config: { rateLimit: RATE_WRITE } },
  hostsGet: { handler: handleGet },
  hostsUpdate: { handler: handleUpdate, config: { rateLimit: RATE_WRITE } },
  hostsDelete: { handler: handleDelete, config: { rateLimit: RATE_WRITE } },
  hostsRotateToken: { handler: handleRotate, config: { rateLimit: RATE_WRITE } },
  hostsRevealToken: { handler: handleReveal, config: { rateLimit: RATE_WRITE } },
  hostsInstallCommand: { handler: handleInstallCommand, config: { rateLimit: RATE_WRITE } },
  hostsInstallLink: { handler: handleInstallLink, config: { rateLimit: RATE_WRITE } },
  hostsInstallScript: {
    handler: handleInstallScript,
    config: { rateLimit: RATE_SCRIPT },
    methods: ['GET', 'HEAD'],
  },
  hostsOfflinePackage: {
    handler: handleOfflinePackage,
    config: { rateLimit: RATE_OFFLINE },
    methods: ['GET', 'HEAD'],
  },
  hostsMetrics: {
    handler: handleMetrics,
    config: { rateLimit: RATE_METRICS },
    preValidation: metricsPreValidation,
  },
};

function operationsFor(context) {
  return Object.fromEntries(
    Object.entries(HOST_OPERATIONS).map(([key, value]) => [
      key,
      {
        ...value,
        ...(value.preValidation ? { preValidation: value.preValidation(context) } : {}),
        handler: (request, reply) => value.handler(context, request, reply),
      },
    ]),
  );
}

export function registerB4HostsRoutes(app, context) {
  registerContractRoutes(app, ROUTES, operationsFor(context));
}
