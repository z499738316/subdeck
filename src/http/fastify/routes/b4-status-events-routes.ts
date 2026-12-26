import { paginationOf, readPagination } from '../../../modules/b3b/pagination.js';
import { writeDecl } from '../contracts/ai-workbench-write-decls.js';
import type { AiCapabilityDeclaration } from '../../../modules/ai-workbench/rules.js';
import { ROUTES, STATUS_EVENTS_AI_DECLS } from '../contracts/b4-status-events-contracts.js';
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

interface RateLimit {
  max: number;
  windowMs: number;
  key: string;
}

/** 状态事件视图 seam：审计只读这些字段。 */
interface StatusEventViewLike {
  id: unknown;
  title: unknown;
  status: unknown;
  scopeType: unknown;
  scopeMonitorIds: unknown[];
  updateCount: unknown;
  [key: string]: unknown;
}

interface StatusEventServiceLike {
  list(input: { pageSize: number; offset: number }): {
    items: unknown[];
    total: unknown;
    active: unknown;
    resolved: unknown;
  };
  get(id: number): { view: StatusEventViewLike };
  create(body: Record<string, unknown>): { view: StatusEventViewLike };
  update(id: number, body: Record<string, unknown>): { view: StatusEventViewLike };
  progress(id: number, body: Record<string, unknown>): { view: StatusEventViewLike };
  remove(id: number, confirmTitle: unknown): StatusEventViewLike;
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
  b4: { statusEvents: StatusEventServiceLike };
  auditWriter?: { write(entry: Record<string, unknown>): unknown };
  getAuthService?: () => Promise<{ getAdminUsername?: () => unknown }>;
}

interface StatusEventOperation {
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

function auditDetail(view: StatusEventViewLike) {
  return {
    title: view.title,
    status: view.status,
    scopeType: view.scopeType,
    scopeCount: view.scopeType === 'monitors' ? view.scopeMonitorIds.length : 0,
    updateCount: view.updateCount,
  };
}

async function handleList(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const { page, pageSize, offset } = readPagination(request.query);
  const result = context.b4.statusEvents.list({ pageSize, offset });
  return sendList(reply, result.items, paginationOf({ page, pageSize, total: result.total }), {
    active: result.active,
    resolved: result.resolved,
  });
}

async function handleGet(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  return sendData(reply, context.b4.statusEvents.get(idOf(request)).view);
}

async function handleCreate(context: RouteContext, request: RouteRequest, reply: RouteReply) {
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

async function handleUpdate(context: RouteContext, request: RouteRequest, reply: RouteReply) {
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

async function handleProgress(context: RouteContext, request: RouteRequest, reply: RouteReply) {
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

async function handleDelete(context: RouteContext, request: RouteRequest, reply: RouteReply) {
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

const STATUS_EVENT_OPERATIONS: Record<string, StatusEventOperation> = {
  statusEventsList: {
    handler: handleList,
    config: {
      ai: STATUS_EVENTS_AI_DECLS.statusEventsList.ai,
      aiReason: STATUS_EVENTS_AI_DECLS.statusEventsList.aiReason,
    },
  },
  statusEventsCreate: {
    handler: handleCreate,
    config: {
      ai: writeDecl('statusEventsCreate').ai,
      aiReason: writeDecl('statusEventsCreate').aiReason,
      rateLimit: RATE_WRITE,
    },
  },
  statusEventsGet: {
    handler: handleGet,
    config: { ai: false, aiReason: '业务接口：是否开放给 AI 工作台另行评估' },
  },
  statusEventsUpdate: {
    handler: handleUpdate,
    config: {
      ai: false,
      aiReason: '业务接口：是否开放给 AI 工作台另行评估',
      rateLimit: RATE_WRITE,
    },
  },
  statusEventsProgress: {
    handler: handleProgress,
    config: {
      ai: false,
      aiReason: '业务接口：是否开放给 AI 工作台另行评估',
      rateLimit: RATE_WRITE,
    },
  },
  statusEventsDelete: {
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
    Object.entries(STATUS_EVENT_OPERATIONS).map(([key, value]) => [
      key,
      {
        ...value,
        handler: (request: RouteRequest, reply: RouteReply) =>
          value.handler(context, request, reply),
      },
    ]),
  );
}

export function registerB4StatusEventRoutes(app: RouteApp, context: RouteContext) {
  registerContractRoutes(app, ROUTES, operationsFor(context));
}
