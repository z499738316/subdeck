import { ROUTES } from '../contracts/b4-status-pages-contracts.js';
import { adminUsername, sendData, writeAudit } from './b3b-helpers.js';
import { registerContractRoutes } from './b4-route-utils.js';

/* 3.0-B4 status-pages 管理路由；写/动作/reveal 30/min。 */

const RATE_WRITE = { max: 30, windowMs: 60_000, key: 'ip' };

interface RateLimit {
  max: number;
  windowMs: number;
  key: string;
}

/** 状态页视图 seam：审计只读已有布尔/标记字段。 */
interface StatusPageViewLike {
  enabled: unknown;
  tokenRequired: unknown;
  [key: string]: unknown;
}

interface StatusPageServiceLike {
  get(): { view: StatusPageViewLike };
  update(body: Record<string, unknown>): {
    view: StatusPageViewLike;
    resetSlug: unknown;
    rotatedToken: unknown;
  };
  reveal(): { token: unknown };
  rotateToken(): { view: StatusPageViewLike };
  resetSlug(): { view: StatusPageViewLike };
}

/** Fastify 请求 seam：本文件只读取这些成员（schema/guard 负责校验）。 */
interface RouteRequest {
  body?: Record<string, unknown>;
  params?: Record<string, string>;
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
  b4: { statusPages: StatusPageServiceLike };
  auditWriter?: { write(entry: Record<string, unknown>): unknown };
  getAuthService?: () => Promise<{ getAdminUsername?: () => unknown }>;
}

interface StatusPageOperation {
  handler: (context: RouteContext, request: RouteRequest, reply: RouteReply) => unknown;
  config?: { rateLimit?: RateLimit; ai?: boolean; aiReason?: string };
}

/** Fastify app seam（只声明 route 注册）。 */
interface RouteApp {
  route(options: Record<string, unknown>): unknown;
}

async function handleGet(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  return sendData(reply, context.b4.statusPages.get().view);
}

async function handleUpdate(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const result = context.b4.statusPages.update(request.body || {});
  writeAudit(
    context,
    request,
    'status_page.update',
    {
      targetType: 'monitor',
      detail: {
        enabled: result.view.enabled,
        tokenRequired: result.view.tokenRequired,
        resetSlug: result.resetSlug,
        rotatedToken: result.rotatedToken,
      },
    },
    await adminUsername(context),
  );
  return sendData(reply, result.view);
}

async function handleReveal(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const result = context.b4.statusPages.reveal();
  writeAudit(
    context,
    request,
    'status_page.reveal_token',
    { targetType: 'monitor', detail: {} },
    await adminUsername(context),
  );
  return sendData(reply, { token: result.token });
}

async function handleRotate(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const result = context.b4.statusPages.rotateToken();
  writeAudit(
    context,
    request,
    'status_page.rotate_token',
    { targetType: 'monitor', detail: {} },
    await adminUsername(context),
  );
  return sendData(reply, result.view);
}

async function handleResetSlug(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const result = context.b4.statusPages.resetSlug();
  writeAudit(
    context,
    request,
    'status_page.reset_slug',
    { targetType: 'monitor', detail: {} },
    await adminUsername(context),
  );
  return sendData(reply, result.view);
}

const STATUS_PAGE_OPERATIONS: Record<string, StatusPageOperation> = {
  statusPagesGet: {
    handler: handleGet,
    config: { ai: false, aiReason: '业务接口：是否开放给 AI 工作台另行评估' },
  },
  statusPagesUpdate: {
    handler: handleUpdate,
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: RATE_WRITE,
    },
  },
  statusPagesRevealToken: {
    handler: handleReveal,
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: RATE_WRITE,
    },
  },
  statusPagesRotateToken: {
    handler: handleRotate,
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: RATE_WRITE,
    },
  },
  statusPagesResetSlug: {
    handler: handleResetSlug,
    config: {
      ai: false,
      aiReason: '敏感：凭据、外发通道或系统配置面，默认不暴露',
      rateLimit: RATE_WRITE,
    },
  },
};

function operationsFor(context: RouteContext) {
  return Object.fromEntries(
    Object.entries(STATUS_PAGE_OPERATIONS).map(([key, value]) => [
      key,
      {
        ...value,
        handler: (request: RouteRequest, reply: RouteReply) =>
          value.handler(context, request, reply),
      },
    ]),
  );
}

export function registerB4StatusPagesRoutes(app: RouteApp, context: RouteContext) {
  registerContractRoutes(app, ROUTES, operationsFor(context));
}
