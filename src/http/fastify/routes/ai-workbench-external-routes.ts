/*
 * AI 工作台外部 MCP 工具授权路由（Phase 4 批 7 / F9）：
 * - 仅管理员 Cookie 会话可用（PAT 一律 403，policy.ts 逐条登记）；no-store；config.ai:false + 理由；
 * - GET 60/min/subject、PUT 30/min/subject 路由级限流（429 + Retry-After + no-store）；
 * - 列表零写库/零外呼/零解密；PUT 校验顺序与错误文案由服务层固定返回，不回显提交值。
 */
import { HttpError } from '../../../infra/errors.js';
import { resolveClientIp } from '../../../infra/client-ip.js';
import { createApiError } from '../errors.js';
import { adminUsername, sendData } from './b3b-helpers.js';
import { registerContractRoutes } from './b4-route-utils.js';
import {
  AI_WORKBENCH_EXTERNAL_REASONS,
  AI_WORKBENCH_EXTERNAL_ROUTES,
} from '../contracts/ai-workbench-external-contracts.js';
import type {
  ExternalGrantsUpdateData,
  ExternalServiceResult,
  ExternalToolsListData,
  ExternalToolsListInput,
} from '../../../modules/ai-workbench/external/types.js';

interface ExternalPortLike {
  listExternalTools(input: ExternalToolsListInput): ExternalServiceResult<ExternalToolsListData>;
  updateExternalGrants(
    input: unknown,
    actor: { username: string; ip?: string; requestId?: string },
  ): ExternalServiceResult<ExternalGrantsUpdateData>;
}

interface RouteContext {
  services?: { aiWorkbench?: Partial<ExternalPortLike> };
  getAuthService?: () => Promise<{ getAdminUsername?: () => unknown }>;
}

interface RouteRequest {
  id?: unknown;
  body?: unknown;
  query?: Record<string, unknown>;
  raw: {
    url?: string;
    headers?: Record<string, string | string[] | undefined>;
    socket?: { remoteAddress?: string; [key: symbol]: unknown };
    connection?: { remoteAddress?: string };
  };
}

interface RouteReply {
  header(name: string, value: string): RouteReply;
  type(value: string): RouteReply;
  code(status: number): RouteReply;
  send(payload?: unknown): unknown;
}

type RouteHandler = (context: RouteContext, request: RouteRequest, reply: RouteReply) => unknown;

interface OperationLike {
  handler: RouteHandler;
  config: {
    ai: false;
    aiReason: string;
    rateLimit?: { max: number; windowMs: number; key: 'subject' | 'ip' };
  };
}

interface RouteApp {
  route(options: {
    method: unknown;
    url: string;
    config: unknown;
    schema: unknown;
    handler: unknown;
  }): unknown;
}

const RATE_LIST = { max: 60, windowMs: 60_000, key: 'subject' as const };
const RATE_GRANTS = { max: 30, windowMs: 60_000, key: 'subject' as const };

function requireService(context: RouteContext): ExternalPortLike {
  const service = context.services?.aiWorkbench;
  if (
    !service ||
    typeof service.listExternalTools !== 'function' ||
    typeof service.updateExternalGrants !== 'function'
  ) {
    throw new HttpError(503, 'AI 工作台服务暂不可用', { code: 'unavailable' });
  }
  return service as ExternalPortLike;
}

function listInputOf(query: Record<string, unknown>): ExternalToolsListInput {
  const agentId = Number(query.agentId);
  const serverId = query.serverId === undefined ? undefined : Number(query.serverId);
  const limit = query.limit === undefined ? 50 : Number(query.limit);
  const cursor = typeof query.cursor === 'string' ? query.cursor : undefined;
  return {
    agentId,
    ...(serverId === undefined ? {} : { serverId }),
    ...(cursor === undefined ? {} : { cursor }),
    limit,
  };
}

function handleList(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const service = requireService(context);
  const result = service.listExternalTools(listInputOf(request.query ?? {}));
  if (!result.ok) throw createApiError(result.status, result.code, result.message);
  return sendData(reply, result.data);
}

async function handleGrantsUpdate(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const service = requireService(context);
  const actor = {
    username: String((await adminUsername(context)) ?? ''),
    ip: resolveClientIp(request.raw),
    requestId: String(request.id ?? ''),
  };
  const result = service.updateExternalGrants(request.body, actor);
  if (!result.ok) throw createApiError(result.status, result.code, result.message);
  return sendData(reply, result.data);
}

const OPERATIONS: Record<string, OperationLike> = {
  aiWorkbenchExternalToolsList: {
    handler: handleList,
    config: {
      ai: false,
      aiReason: AI_WORKBENCH_EXTERNAL_REASONS.list,
      rateLimit: RATE_LIST,
    },
  },
  aiWorkbenchExternalToolsGrantsUpdate: {
    handler: handleGrantsUpdate,
    config: {
      ai: false,
      aiReason: AI_WORKBENCH_EXTERNAL_REASONS.grants,
      rateLimit: RATE_GRANTS,
    },
  },
};

function operationsFor(context: RouteContext) {
  return Object.fromEntries(
    Object.entries(OPERATIONS).map(([key, value]) => [
      key,
      {
        ...value,
        handler: (request: RouteRequest, reply: RouteReply) =>
          value.handler(context, request, reply),
      },
    ]),
  );
}

export function registerAiWorkbenchExternalRoutes(app: RouteApp, context: RouteContext) {
  registerContractRoutes(app, [...AI_WORKBENCH_EXTERNAL_ROUTES], operationsFor(context));
}
