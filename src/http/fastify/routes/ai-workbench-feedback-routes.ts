/*
 * 用户反馈路由（Phase 4 批 5，01 §4.6）：
 * - PUT /api/v1/ai-workbench/messages/:id/feedback（auth 由全局 Cookie-only 策略兜底，
 *   契约 operation 声明 config.ai:false + 理由）、DELETE 同路径（204 幂等）、GET /feedback；
 * - no-store；限流 PUT / DELETE / GET 每 subject 每分钟 60 次；错误固定文案，不回显提交值。
 */
import { createApiError } from '../errors.js';
import { sendData, sendNoContent } from './b3b-helpers.js';
import { registerContractRoutes } from './b4-route-utils.js';
import { AI_WORKBENCH_REASONS } from '../contracts/ai-workbench-proposals-contracts.js';
import { AI_WORKBENCH_FEEDBACK_ROUTES } from '../contracts/ai-workbench-feedback-contracts.js';

interface FeedbackPortLike {
  listFeedback(input: { rating?: string; agentId?: number; limit: number; cursor?: number }): {
    data: unknown[];
    nextCursor: number | null;
    summary: unknown;
  };
  setMessageFeedback(
    messageId: number,
    input: unknown,
  ): { ok: true; item: unknown } | { ok: false; status: number; code: string; message: string };
  clearMessageFeedback(
    messageId: number,
  ): { ok: true } | { ok: false; status: number; code: string; message: string };
}

interface RouteContext {
  services?: { aiWorkbench?: FeedbackPortLike };
}

interface RouteRequest {
  body?: Record<string, unknown>;
  query?: Record<string, unknown>;
  params?: Record<string, string>;
  id?: unknown;
  raw: { url?: string };
}

interface RouteReply {
  header(name: string, value: string): RouteReply;
  type(value: string): RouteReply;
  code(status: number): RouteReply;
  send(payload?: unknown): unknown;
}

type Handler = (context: RouteContext, request: RouteRequest, reply: RouteReply) => unknown;

interface OperationLike {
  handler: Handler;
  config: {
    ai: false;
    aiReason: string;
    rateLimit?: { max: number; windowMs: number; key: 'subject' };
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

const RATE_FEEDBACK = { max: 60, windowMs: 60_000, key: 'subject' as const };

function serviceOf(context: RouteContext): FeedbackPortLike {
  const service = context.services?.aiWorkbench;
  if (!service) throw createApiError(503, 'unavailable', 'AI 工作台服务暂不可用');
  return service;
}

function messageIdOf(request: RouteRequest): number {
  const id = Number(request.params?.id);
  if (!Number.isInteger(id) || id < 1 || String(id) !== request.params?.id) {
    throw createApiError(422, 'validation_failed', '格式不正确');
  }
  return id;
}

function optionalNumber(query: Record<string, unknown>, key: string): number | undefined {
  const value = query[key];
  return typeof value === 'number' ? value : undefined;
}

async function handleFeedbackList(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const query = request.query ?? {};
  const cursor = optionalNumber(query, 'cursor');
  const agentId = optionalNumber(query, 'agentId');
  const rating =
    query.rating === 'up' || query.rating === 'down' ? String(query.rating) : undefined;
  const page = serviceOf(context).listFeedback({
    limit: optionalNumber(query, 'limit') ?? 20,
    ...(cursor === undefined ? {} : { cursor }),
    ...(agentId === undefined ? {} : { agentId }),
    ...(rating === undefined ? {} : { rating }),
  });
  reply.header('Cache-Control', 'no-store').type('application/json; charset=utf-8');
  return reply.code(200).send({
    data: page.data,
    nextCursor: page.nextCursor,
    summary: page.summary,
  });
}

async function handleFeedbackSet(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const id = messageIdOf(request);
  const result = serviceOf(context).setMessageFeedback(id, request.body ?? {});
  if (!result.ok) throw createApiError(result.status, result.code, result.message);
  return sendData(reply, result.item);
}

async function handleFeedbackClear(
  context: RouteContext,
  request: RouteRequest,
  reply: RouteReply,
) {
  const id = messageIdOf(request);
  const result = serviceOf(context).clearMessageFeedback(id);
  if (!result.ok) throw createApiError(result.status, result.code, result.message);
  return sendNoContent(reply);
}

const OPERATIONS: Record<string, OperationLike> = {
  aiWorkbenchMessageFeedbackSet: {
    handler: handleFeedbackSet,
    config: { ai: false, aiReason: AI_WORKBENCH_REASONS.feedback, rateLimit: RATE_FEEDBACK },
  },
  aiWorkbenchMessageFeedbackClear: {
    handler: handleFeedbackClear,
    config: { ai: false, aiReason: AI_WORKBENCH_REASONS.feedback, rateLimit: RATE_FEEDBACK },
  },
  aiWorkbenchFeedbackList: {
    handler: handleFeedbackList,
    config: { ai: false, aiReason: AI_WORKBENCH_REASONS.feedback, rateLimit: RATE_FEEDBACK },
  },
};

function operationsFor(context: RouteContext) {
  return Object.fromEntries(
    Object.entries(OPERATIONS).map(([key, value]) => [
      key,
      {
        ...value,
        handler: (request: unknown, reply: unknown) =>
          value.handler(context, request as RouteRequest, reply as RouteReply),
      },
    ]),
  );
}

/** 用户反馈路由注册（并入工作台 surface 注册）。 */
export function registerAiWorkbenchFeedbackRoutes(app: RouteApp, context: RouteContext) {
  registerContractRoutes(app, [...AI_WORKBENCH_FEEDBACK_ROUTES], operationsFor(context));
}
