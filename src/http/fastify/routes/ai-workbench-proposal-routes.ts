/*
 * 提案与能力覆盖路由（Phase 1 批次 3，从 ai-workbench-routes.ts 拆出满足行数上限）。
 * 全部 config.ai:false + 逐条理由；approve/reject/cancel 推进提案状态（敏感）；
 * PATCH capabilities 可重新启用能力（敏感）。行为者由路由显式解析传入（服务不读请求对象）。
 */
import { createApiError } from '../errors.js';
import {
  AI_WORKBENCH_KNOWLEDGE_SEARCH_DECL,
  AI_WORKBENCH_REASONS,
} from '../contracts/ai-workbench-proposals-contracts.js';

interface RouteReply {
  header(name: string, value: string): RouteReply;
  type(value: string): RouteReply;
  code(status: number): RouteReply;
  send(payload?: unknown): unknown;
}

interface RouteRequest {
  params?: Record<string, unknown>;
  query?: Record<string, unknown>;
  body?: unknown;
  id?: string;
  raw?: { headers?: Record<string, unknown> };
}

import type { AiWorkbenchPort, RequestActor } from '../../../modules/ai-workbench/service.js';

export interface RouteContextLike {
  services?: { aiWorkbench?: AiWorkbenchPort };
  actorOf(request: RouteRequest): Promise<RequestActor>;
  getAuthService?: () => Promise<{ getAdminUsername?: () => unknown }>;
}

type KnowledgeDeclaration = {
  tool: string;
  description: string;
  risk: 'read';
  inputSchema: Record<string, unknown>;
};

interface OperationLike {
  handler: (context: RouteContextLike, request: RouteRequest, reply: RouteReply) => unknown;
  config: {
    ai: false | KnowledgeDeclaration;
    aiReason: string;
    rateLimit?: { max: number; windowMs: number; key: 'subject' };
  };
}

const RATE_STOP = { max: 30, windowMs: 60_000, key: 'subject' as const };

function serviceOf(context: RouteContextLike): AiWorkbenchPort {
  const service = context.services?.aiWorkbench;
  if (!service) throw createApiError(503, 'unavailable', 'AI 工作台服务暂不可用');
  return service;
}

function idOf(request: RouteRequest): number {
  return Number(request.params?.id);
}

function bodyOf(request: RouteRequest): Record<string, unknown> {
  return (request.body ?? {}) as Record<string, unknown>;
}

async function actorOf(context: RouteContextLike, request: RouteRequest): Promise<RequestActor> {
  return context.actorOf(request);
}

function optionalNumber(query: Record<string, unknown>, key: string): number | undefined {
  const value = query[key];
  return typeof value === 'number' ? value : undefined;
}

function sendPage(reply: RouteReply, page: { data: unknown[]; nextCursor: number | null }) {
  reply.header('Cache-Control', 'no-store').type('application/json; charset=utf-8');
  return reply.code(200).send({ data: page.data, nextCursor: page.nextCursor });
}

async function handleProposalList(
  context: RouteContextLike,
  request: RouteRequest,
  reply: RouteReply,
) {
  const query = (request.query ?? {}) as Record<string, unknown>;
  const page = serviceOf(context).listProposals({
    status: typeof query.status === 'string' ? query.status : undefined,
    conversationId: typeof query.conversationId === 'number' ? query.conversationId : undefined,
    runId: typeof query.runId === 'number' ? query.runId : undefined,
    limit: typeof query.limit === 'number' ? query.limit : 20,
    cursor: optionalNumber(query, 'cursor'),
  });
  return sendPage(reply, page);
}

function handleProposalGet(context: RouteContextLike, request: RouteRequest, reply: RouteReply) {
  const detail = serviceOf(context).getProposal(idOf(request));
  if (!detail) throw createApiError(404, 'not_found', '提案不存在');
  return sendData(reply, { data: detail });
}

function sendData(reply: RouteReply, payload: unknown) {
  reply.header('Cache-Control', 'no-store').type('application/json; charset=utf-8');
  return reply.code(200).send(payload);
}

async function handleProposalApprove(
  context: RouteContextLike,
  request: RouteRequest,
  reply: RouteReply,
) {
  const actor = await actorOf(context, request);
  const body = bodyOf(request);
  const result = await serviceOf(context).approveProposal(
    idOf(request),
    {
      proposalRevision: Number(body.proposalRevision),
      confirm: body.confirm,
    },
    actor,
  );
  return sendData(reply, result);
}

async function handleProposalReject(
  context: RouteContextLike,
  request: RouteRequest,
  reply: RouteReply,
) {
  const actor = await actorOf(context, request);
  const body = bodyOf(request);
  const result = await serviceOf(context).rejectProposal(
    idOf(request),
    {
      proposalRevision: Number(body.proposalRevision),
    },
    actor,
  );
  return sendData(reply, result);
}

async function handleProposalCancel(
  context: RouteContextLike,
  request: RouteRequest,
  reply: RouteReply,
) {
  const actor = await actorOf(context, request);
  const body = bodyOf(request);
  const result = await serviceOf(context).cancelProposal(
    idOf(request),
    {
      proposalRevision: Number(body.proposalRevision),
    },
    actor,
  );
  return sendData(reply, result);
}

function handleKnowledgeSearch(
  context: RouteContextLike,
  request: RouteRequest,
  reply: RouteReply,
) {
  const query = (request.query ?? {}) as Record<string, unknown>;
  const result = serviceOf(context).searchKnowledge(String(query.q ?? ''));
  return sendData(reply, { data: result });
}

async function handleCapabilityOverride(
  context: RouteContextLike,
  request: RouteRequest,
  reply: RouteReply,
) {
  const toolName = String((request.params ?? {}).toolName ?? '');
  const body = bodyOf(request);
  const actor = await actorOf(context, request);
  const result = serviceOf(context).overrideCapability(
    toolName,
    {
      enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
      descriptionOverride:
        typeof body.descriptionOverride === 'string' ? body.descriptionOverride : undefined,
      roleVisibility: Array.isArray(body.roleVisibility)
        ? (body.roleVisibility as string[])
        : undefined,
    },
    actor,
  );
  return sendData(reply, { data: result });
}

/** 提案与能力覆盖操作表（并入工作台 surface 注册）。 */
export function proposalOperations(): Record<string, OperationLike> {
  return {
    aiWorkbenchProposalList: {
      handler: handleProposalList,
      config: { ai: false, aiReason: AI_WORKBENCH_REASONS.proposalRead },
    },
    aiWorkbenchProposalGet: {
      handler: handleProposalGet,
      config: { ai: false, aiReason: AI_WORKBENCH_REASONS.proposalRead },
    },
    aiWorkbenchProposalApprove: {
      handler: handleProposalApprove,
      config: { ai: false, aiReason: AI_WORKBENCH_REASONS.proposalStatus, rateLimit: RATE_STOP },
    },
    aiWorkbenchProposalReject: {
      handler: handleProposalReject,
      config: { ai: false, aiReason: AI_WORKBENCH_REASONS.proposalStatus, rateLimit: RATE_STOP },
    },
    aiWorkbenchProposalCancel: {
      handler: handleProposalCancel,
      config: { ai: false, aiReason: AI_WORKBENCH_REASONS.proposalStatus, rateLimit: RATE_STOP },
    },
    aiWorkbenchCapabilityOverride: {
      handler: handleCapabilityOverride,
      config: { ai: false, aiReason: AI_WORKBENCH_REASONS.capabilityOverride },
    },
    aiWorkbenchKnowledgeSearch: {
      handler: handleKnowledgeSearch,
      config: {
        ai: {
          tool: AI_WORKBENCH_KNOWLEDGE_SEARCH_DECL.ai.tool,
          description: AI_WORKBENCH_KNOWLEDGE_SEARCH_DECL.ai.description,
          risk: AI_WORKBENCH_KNOWLEDGE_SEARCH_DECL.ai.risk,
          inputSchema: AI_WORKBENCH_KNOWLEDGE_SEARCH_DECL.ai.inputSchema,
        },
        aiReason: AI_WORKBENCH_KNOWLEDGE_SEARCH_DECL.aiReason,
      },
    },
  };
}
