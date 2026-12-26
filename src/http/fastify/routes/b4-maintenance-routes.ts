import { MAINTENANCE_AI_DECLS, ROUTES } from '../contracts/b4-maintenance-contracts.js';
import { writeDecl } from '../contracts/ai-workbench-write-decls.js';
import type { AiCapabilityDeclaration } from '../../../modules/ai-workbench/rules.js';
import { adminUsername, sendCreated, sendData, sendNoContent, writeAudit } from './b3b-helpers.js';
import { registerContractRoutes } from './b4-route-utils.js';

/* 3.0-B4 维护窗口管理路由；全部 auth:true，写/动作 30/min。 */

const RATE_WRITE = { max: 30, windowMs: 60_000, key: 'ip' };

interface RateLimit {
  max: number;
  windowMs: number;
  key: string;
}

/** 维护窗口视图 seam：审计只读这些字段。 */
interface MaintenanceViewLike {
  id: unknown;
  title: unknown;
  scopeType: unknown;
  scopeMonitorIds: unknown[];
  startsAt: unknown;
  endsAt: unknown;
  [key: string]: unknown;
}

interface MaintenanceServiceLike {
  list(): { items: unknown[]; active: unknown; upcoming: unknown; ended: unknown };
  create(body: Record<string, unknown>): { view: MaintenanceViewLike };
  update(id: number, body: Record<string, unknown>): { view: MaintenanceViewLike };
  end(id: number, confirmTitle: unknown): { view: MaintenanceViewLike };
  remove(id: number, confirmTitle: unknown): MaintenanceViewLike;
}

/** Fastify 请求 seam：本文件只读取这些成员（schema/guard 负责校验）。 */
interface RouteRequest {
  body?: Record<string, unknown>;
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
  b4: { maintenance: MaintenanceServiceLike };
  auditWriter?: { write(entry: Record<string, unknown>): unknown };
  getAuthService?: () => Promise<{ getAdminUsername?: () => unknown }>;
}

interface MaintenanceOperation {
  handler: (context: RouteContext, request: RouteRequest, reply: RouteReply) => unknown;
  config?: { rateLimit?: RateLimit; ai?: boolean | AiCapabilityDeclaration; aiReason?: string };
}

/** Fastify app seam（只声明 route 注册）。 */
interface RouteApp {
  route(options: Record<string, unknown>): unknown;
}

function idOf(request: RouteRequest) {
  return Number(request.params.id);
}

function auditDetail(view: MaintenanceViewLike) {
  return {
    title: view.title,
    scopeType: view.scopeType,
    scopeCount: view.scopeType === 'monitors' ? view.scopeMonitorIds.length : 0,
    startsAt: view.startsAt,
    endsAt: view.endsAt,
  };
}

async function handleList(context: RouteContext, request: RouteRequest, reply: RouteReply) {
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

async function handleCreate(context: RouteContext, request: RouteRequest, reply: RouteReply) {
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

async function handleUpdate(context: RouteContext, request: RouteRequest, reply: RouteReply) {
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

async function handleEnd(context: RouteContext, request: RouteRequest, reply: RouteReply) {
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

async function handleDelete(context: RouteContext, request: RouteRequest, reply: RouteReply) {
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

const MAINTENANCE_OPERATIONS: Record<string, MaintenanceOperation> = {
  maintenanceList: {
    handler: handleList,
    config: {
      ai: MAINTENANCE_AI_DECLS.maintenanceList.ai,
      aiReason: MAINTENANCE_AI_DECLS.maintenanceList.aiReason,
    },
  },
  maintenanceCreate: {
    handler: handleCreate,
    config: {
      ai: writeDecl('maintenanceCreate').ai,
      aiReason: writeDecl('maintenanceCreate').aiReason,
      rateLimit: RATE_WRITE,
    },
  },
  maintenanceUpdate: {
    handler: handleUpdate,
    config: {
      ai: false,
      aiReason: '业务接口：是否开放给 AI 工作台另行评估',
      rateLimit: RATE_WRITE,
    },
  },
  maintenanceEnd: {
    handler: handleEnd,
    config: {
      ai: false,
      aiReason: '业务接口：是否开放给 AI 工作台另行评估',
      rateLimit: RATE_WRITE,
    },
  },
  maintenanceDelete: {
    handler: handleDelete,
    config: {
      ai: false,
      aiReason: '业务接口：是否开放给 AI 工作台另行评估',
      rateLimit: RATE_WRITE,
    },
  },
};

function operationsFor(context: RouteContext) {
  return Object.fromEntries(
    Object.entries(MAINTENANCE_OPERATIONS).map(([key, value]) => [
      key,
      {
        ...value,
        handler: (request: RouteRequest, reply: RouteReply) =>
          value.handler(context, request, reply),
      },
    ]),
  );
}

export function registerB4MaintenanceRoutes(app: RouteApp, context: RouteContext) {
  registerContractRoutes(app, ROUTES, operationsFor(context));
}
