/*
 * 计划视图 / 整体确认与通知渠道清单路由操作（Phase 4 批 6；从 ai-workbench-routes.ts 拆出守行数上限）：
 * - GET /runs/:id/plan 与 POST /runs/:id/plan/approve（Cookie-only、no-store、限流 10/min）；
 * - GET /forensics/notification-channels（config.ai 声明 read、精确例外第 23 条三元组）。
 */
import { sendData } from './b3b-helpers.js';
import { NOTIFICATION_CHANNEL_AI_REASON } from '../contracts/ai-workbench-forensics-contracts.js';
import { PLAN_AI_REASONS } from '../contracts/ai-workbench-plan-contracts.js';
import {
  TOOL_DESCRIPTIONS,
  TOOL_INPUT_SCHEMAS,
} from '../../../modules/ai-workbench/tools/schemas.js';
import type { AiWorkbenchPort, RequestActor } from '../../../modules/ai-workbench/service.js';
import type { RouteContext, RouteReply, RouteRequest } from './ai-workbench-routes.js';

type Handler = (context: RouteContext, request: RouteRequest, reply: RouteReply) => unknown;

interface OperationLike {
  handler: Handler;
  config: {
    ai: false | Record<string, unknown>;
    aiReason: string;
    rateLimit?: { max: number; windowMs: number; key: 'subject' };
  };
}

export interface PlanRouteDeps {
  serviceOf(context: RouteContext): AiWorkbenchPort;
  idOf(request: RouteRequest): number;
  actorOf(context: RouteContext, request: RouteRequest): Promise<RequestActor>;
  forensicsHandler(toolName: string): Handler;
}

const RATE_PLAN_APPROVE = { max: 10, windowMs: 60_000, key: 'subject' as const };

/** 计划视图：无计划 / 运行不存在 404 固定文案；纯派生 PlanView。 */
async function handleRunPlanGet(
  deps: PlanRouteDeps,
  context: RouteContext,
  request: RouteRequest,
  reply: RouteReply,
): Promise<unknown> {
  const view = deps.serviceOf(context).getRunPlan(deps.idOf(request));
  return sendData(reply, view);
}

/** 整体确认计划：confirm 严格布尔由服务层校验；单飞锁与停点语义在服务层。 */
async function handleRunPlanApprove(
  deps: PlanRouteDeps,
  context: RouteContext,
  request: RouteRequest,
  reply: RouteReply,
): Promise<unknown> {
  const actor = await deps.actorOf(context, request);
  const body = request.body ?? {};
  const view = await deps
    .serviceOf(context)
    .approveRunPlan(deps.idOf(request), { confirm: body.confirm }, actor);
  return sendData(reply, view);
}

export function planAndNotificationOperations(deps: PlanRouteDeps): Record<string, OperationLike> {
  return {
    aiWorkbenchRunPlanGet: {
      handler: (context, request, reply) => handleRunPlanGet(deps, context, request, reply),
      config: { ai: false, aiReason: PLAN_AI_REASONS.get },
    },
    aiWorkbenchRunPlanApprove: {
      handler: (context, request, reply) => handleRunPlanApprove(deps, context, request, reply),
      config: { ai: false, aiReason: PLAN_AI_REASONS.approve, rateLimit: RATE_PLAN_APPROVE },
    },
    aiWorkbenchForensicsNotificationChannels: {
      handler: deps.forensicsHandler('list_notification_channels'),
      config: {
        ai: {
          tool: 'list_notification_channels',
          description: TOOL_DESCRIPTIONS.list_notification_channels,
          risk: 'read' as const,
          inputSchema: TOOL_INPUT_SCHEMAS.list_notification_channels,
        },
        aiReason: NOTIFICATION_CHANNEL_AI_REASON,
      },
    },
  };
}
