import { paginationOf, readPagination } from '../../../modules/b3b/pagination.js';
import { writeDecl } from '../contracts/ai-workbench-write-decls.js';
import type { AiCapabilityDeclaration } from '../../../modules/ai-workbench/rules.js';
import { MONITORS_AI_DECLS, ROUTES } from '../contracts/b4-monitors-contracts.js';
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

interface RateLimit {
  max: number;
  windowMs: number;
  key: string;
}

/** 监控行/视图 seam：审计与详情只读既有字段。 */
interface MonitorViewLike {
  id: unknown;
  name: unknown;
  type: unknown;
  intervalSeconds: unknown;
  timeoutSeconds: unknown;
  retries: unknown;
  enabled: unknown;
  [key: string]: unknown;
}

interface MonitorServiceLike {
  list(input: { page: number; pageSize: number; offset: number }): Promise<{
    items: unknown[];
    total: unknown;
    summary: unknown;
    pingSupported: unknown;
    notifyMissing: unknown;
    statusPage: unknown;
  }>;
  create(body: Record<string, unknown>): Promise<{ view: MonitorViewLike }>;
  get(id: number): { view: MonitorViewLike; chart: unknown; lastNotification: unknown };
  update(
    id: number,
    body: Record<string, unknown>,
  ): Promise<{
    view: MonitorViewLike;
    fields: unknown;
  }>;
  remove(id: number, confirmName: unknown): MonitorViewLike;
  setEnabled(id: number, enabled: unknown): { changed: unknown; view: MonitorViewLike };
  revealTarget(id: number): { row: MonitorViewLike; target: unknown };
  requireRow(id: number): unknown;
}

/** Fastify 请求 seam：本文件只读取这些成员（schema/guard 负责校验）。 */
interface RouteRequest {
  body: Record<string, unknown>;
  query: Record<string, unknown>;
  params: Record<string, string>;
  headers?: Record<string, unknown>;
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

interface RouteContext {
  b4: {
    monitors: MonitorServiceLike;
    metrics: { monitorMetrics(id: number, query: unknown): Promise<unknown> };
  };
  auditWriter?: { write(entry: Record<string, unknown>): unknown };
  getAuthService?: () => Promise<{ getAdminUsername?: () => unknown }>;
}

interface MonitorOperation {
  handler: (context: RouteContext, request: RouteRequest, reply: RouteReply) => unknown;
  config?: { rateLimit?: RateLimit; ai?: boolean | AiCapabilityDeclaration; aiReason?: string };
  preValidation?: (context: RouteContext) => (request: RouteRequest) => Promise<unknown>;
}

/** Fastify app seam（只声明 route 注册）。 */
interface RouteApp {
  route(options: Record<string, unknown>): unknown;
}

/*
 * 06-decision-01：metrics 先实体存在性（404）再 query 校验（422）。
 * Fastify 的 AJV 校验在 preValidation 之后执行，因此这里提前查实体；
 * 非法 id 不查实体，交给 params schema 返回 422（不改变既有接受集合）。
 */
function metricsPreValidation(context: RouteContext) {
  return async (request: RouteRequest) => {
    const raw = request.params?.id;
    if (!isPositiveIdLiteral(raw)) return;
    context.b4.monitors.requireRow(Number(raw));
  };
}

function idOf(request: RouteRequest) {
  return Number(request.params.id);
}

async function handleList(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const { page, pageSize, offset } = readPagination(request.query);
  const result = await context.b4.monitors.list({ page, pageSize, offset });
  return sendList(reply, result.items, paginationOf({ page, pageSize, total: result.total }), {
    summary: result.summary,
    pingSupported: result.pingSupported,
    notifyMissing: result.notifyMissing,
    statusPage: result.statusPage,
  });
}

async function handleCreate(context: RouteContext, request: RouteRequest, reply: RouteReply) {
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

async function handleGet(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const result = context.b4.monitors.get(idOf(request));
  return sendData(reply, {
    ...result.view,
    chart: result.chart,
    lastNotification: result.lastNotification,
  });
}

async function handleUpdate(context: RouteContext, request: RouteRequest, reply: RouteReply) {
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

async function handleDelete(context: RouteContext, request: RouteRequest, reply: RouteReply) {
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

async function handleEnabled(context: RouteContext, request: RouteRequest, reply: RouteReply) {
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

async function handleRevealTarget(context: RouteContext, request: RouteRequest, reply: RouteReply) {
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

async function handleMetrics(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const payload = await context.b4.metrics.monitorMetrics(idOf(request), request.query);
  return sendData(reply, payload);
}

const MONITOR_OPERATIONS: Record<string, MonitorOperation> = {
  monitorsList: {
    handler: handleList,
    config: {
      ai: MONITORS_AI_DECLS.monitorsList.ai,
      aiReason: MONITORS_AI_DECLS.monitorsList.aiReason,
    },
  },
  monitorsCreate: {
    handler: handleCreate,
    config: {
      ai: writeDecl('monitorsCreate').ai,
      aiReason: writeDecl('monitorsCreate').aiReason,
      rateLimit: RATE_WRITE,
    },
  },
  monitorsGet: {
    handler: handleGet,
    config: { ai: false, aiReason: '业务接口：是否开放给 AI 工作台另行评估' },
  },
  monitorsUpdate: {
    handler: handleUpdate,
    config: {
      ai: writeDecl('monitorsUpdate').ai,
      aiReason: writeDecl('monitorsUpdate').aiReason,
      rateLimit: RATE_WRITE,
    },
  },
  monitorsDelete: {
    handler: handleDelete,
    config: {
      ai: false,
      aiReason: '业务接口：是否开放给 AI 工作台另行评估',
      rateLimit: RATE_WRITE,
    },
  },
  monitorsEnabled: {
    handler: handleEnabled,
    config: {
      ai: writeDecl('monitorsEnabled').ai,
      aiReason: writeDecl('monitorsEnabled').aiReason,
      rateLimit: RATE_WRITE,
    },
  },
  monitorsRevealTarget: {
    handler: handleRevealTarget,
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: RATE_WRITE,
    },
  },
  monitorsMetrics: {
    handler: handleMetrics,
    config: {
      ai: false,
      aiReason: '业务接口：是否开放给 AI 工作台另行评估',
      rateLimit: RATE_METRICS,
    },
    preValidation: metricsPreValidation,
  },
};

function operationsFor(context: RouteContext) {
  return Object.fromEntries(
    Object.entries(MONITOR_OPERATIONS).map(([key, value]) => [
      key,
      {
        ...value,
        ...(value.preValidation ? { preValidation: value.preValidation(context) } : {}),
        handler: (request: RouteRequest, reply: RouteReply) =>
          value.handler(context, request, reply),
      },
    ]),
  );
}

export function registerB4MonitorsRoutes(app: RouteApp, context: RouteContext) {
  registerContractRoutes(app, ROUTES, operationsFor(context));
}
