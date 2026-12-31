/*
 * AI 工作台路由（Phase 1 批次 1 能力表 + 批次 2 会话/运行/事件流）：
 * - 仅管理员登录会话可用（PAT 一律 403，policy.ts COOKIE_ONLY 逐条登记）；no-store；
 * - 全部 config.ai: false + 逐条理由（registry 与路由共用 AI_WORKBENCH_REASONS）；
 * - 发消息 / 事件流 / 中止带路由级限流（subject 键），错误统一走标准错误体；事件流为 SSE（hijack + 心跳 unref）。
 */
import { resolveClientIp } from '../../../infra/client-ip.js';
import { createApiError } from '../errors.js';
import { registerContractRoutes } from './b4-route-utils.js';
import { proposalOperations } from './ai-workbench-proposal-routes.js';
import { registerAiWorkbenchConfigRoutes } from './ai-workbench-config-routes.js';
import { registerAiWorkbenchExternalRoutes } from './ai-workbench-external-routes.js';
import { registerAiWorkbenchFeedbackRoutes } from './ai-workbench-feedback-routes.js';
import { planAndNotificationOperations } from './ai-workbench-plan-routes.js';
import { referencesOf, sendMessageError } from './ai-workbench-message-helpers.js';
import { normalizeConversationSearch } from '../../../modules/ai-workbench/runtime/conversation-search.js';
import { handleRunEvents } from './ai-workbench-run-events.js';
import { adminUsername, sendCreated, sendData, sendNoContent } from './b3b-helpers.js';
import { AI_WORKBENCH_ROUTES } from '../contracts/ai-workbench-contracts.js';
import { AI_WORKBENCH_TRIGGER_ROUTES } from '../contracts/ai-workbench-triggers-contracts.js';
import { AI_WORKBENCH_OUTPUT_ROUTES } from '../contracts/ai-workbench-outputs-contracts.js';
import {
  AI_WORKBENCH_CLIENT_ROUTES,
  AI_WORKBENCH_FORENSIC_ROUTES,
  AI_WORKBENCH_NOTIFICATION_CHANNEL_ROUTES,
  CLIENT_AI_REASON,
  FORENSIC_AI_REASON,
} from '../contracts/ai-workbench-forensics-contracts.js';
import { AI_WORKBENCH_PLAN_ROUTES } from '../contracts/ai-workbench-plan-contracts.js';
import {
  AI_WORKBENCH_CHAOS_ROUTES,
  CHAOS_AI_REASON,
} from '../contracts/ai-workbench-chaos-contracts.js';
import {
  AI_WORKBENCH_BUDGET_ROUTES,
  BUDGET_AI_REASON,
} from '../contracts/ai-workbench-budget-contracts.js';
import { BUDGET_READ_TOOL_NAMES } from '../../../modules/ai-workbench/budget/tool-names.js';
import { FORENSICS_AND_CONFIG_TOOL_NAMES } from '../../../modules/ai-workbench/forensics/config-tool-names.js';
import {
  CLIENT_TOOL_NAMES,
  type ClientToolName,
} from '../../../modules/ai-workbench/forensics/client-tool-names.js';
import {
  CHAOS_TOOL_NAMES,
  type ChaosToolName,
} from '../../../modules/ai-workbench/forensics/chaos-tool-names.js';
import {
  TOOL_DESCRIPTIONS,
  TOOL_INPUT_SCHEMAS,
  TOOL_OPERATIONS,
  type ToolName,
} from '../../../modules/ai-workbench/tools/schemas.js';
import { ToolDispatchError } from '../../../modules/ai-workbench/tools/types.js';
import {
  AI_WORKBENCH_PROPOSAL_ROUTES,
  AI_WORKBENCH_REASONS,
} from '../contracts/ai-workbench-proposals-contracts.js';
import type { AiWorkbenchPort, RequestActor } from '../../../modules/ai-workbench/service.js';

/** 原始响应 seam：hijack 后的 SSE 写入与监听（事件流实现见 ai-workbench-run-events.ts）。 */
export interface RawResponseLike {
  writableEnded?: boolean;
  writeHead(status: number, headers: Record<string, string>): unknown;
  write(chunk: string): unknown;
  end(chunk?: string): unknown;
  on(event: string, listener: () => void): unknown;
}

/** Fastify 请求 seam：本文件只读取这些成员（schema/guard 负责校验）。 */
export interface RouteRequest {
  id?: unknown;
  body?: Record<string, unknown>;
  query?: Record<string, unknown>;
  params?: Record<string, string>;
  headers?: Record<string, string | string[] | undefined>;
  /** @fastify/cookie 解析结果；SSE 建流只取会话名对应的令牌值并立即换哈希。 */
  cookies?: Record<string, string | undefined>;
  raw: {
    url?: string;
    socket?: { remoteAddress?: string; [key: symbol]: unknown };
    connection?: { remoteAddress?: string };
    on(event: string, listener: () => void): unknown;
  };
}

/** Fastify reply seam（含事件流 hijack 路径）。 */
export interface RouteReply {
  header(name: string, value: string): RouteReply;
  type(value: string): RouteReply;
  code(status: number): RouteReply;
  send(payload?: unknown): unknown;
  hijack(): void;
  raw: RawResponseLike;
}

/** 路由上下文 seam（运行事件流子模块经 import type 复用；运行时无相互依赖）。 */
export interface RouteContext {
  services?: { aiWorkbench?: AiWorkbenchPort };
  getAuthService?: () => Promise<{ getAdminUsername?: () => unknown }>;
  /** 会话 Cookie 名（批次 4 T19-01：心跳复核绑定打开流的那一个会话）。 */
  sessionCookieName?: string;
  /** 会话身份函数（组合根注入；Cookie 令牌 → 哈希）。 */
  sessionHashToken?: (token: unknown) => string;
}

type Handler = (request: RouteRequest, reply: RouteReply) => unknown;

interface RouteApp {
  route(options: {
    method: unknown;
    url: string;
    config: unknown;
    schema: unknown;
    handler: Handler;
  }): unknown;
}

interface OperationLike {
  handler: (context: RouteContext, request: RouteRequest, reply: RouteReply) => unknown;
  config: {
    ai: false | Record<string, unknown>;
    aiReason: string;
    rateLimit?: { max: number; windowMs: number; key: 'subject' };
  };
}

function serviceOf(context: RouteContext): AiWorkbenchPort {
  const service = context.services?.aiWorkbench;
  if (!service) throw createApiError(503, 'unavailable', 'AI 工作台服务暂不可用');
  return service;
}

function idOf(request: RouteRequest): number {
  return Number(request.params?.id);
}

/** 行为者：管理员用户名 + 客户端 IP + requestId（服务不读请求对象，显式传入）。 */
async function actorOf(context: RouteContext, request: RouteRequest): Promise<RequestActor> {
  return {
    username: String((await adminUsername(context)) ?? ''),
    ip: resolveClientIp(request.raw),
    requestId: String(request.id ?? ''),
  };
}

function sendPage(reply: RouteReply, page: { data: unknown[]; nextCursor: number | null }) {
  reply.header('Cache-Control', 'no-store').type('application/json; charset=utf-8');
  return reply.code(200).send({ data: page.data, nextCursor: page.nextCursor });
}

function optionalNumber(query: Record<string, unknown>, key: string): number | undefined {
  const value = query[key];
  return typeof value === 'number' ? value : undefined;
}

async function handleCapabilities(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  void request;
  return sendData(reply, serviceOf(context).listCapabilities());
}

/** 触发器列表（端点 17，Phase 2 批 1）：全部行、编号倒序、不含正文；只读。 */
async function handleTriggerList(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  void request;
  // sendData 内部已包 { data }（b3b-helpers）——直接传视图数组。
  return sendData(reply, serviceOf(context).listTriggers());
}

/** 触发器详情（端点 18）：带模板与配置正文；不存在返回 404 标准错误体；非法编号 422。 */
async function handleTriggerGet(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const id = idOf(request);
  if (!Number.isInteger(id) || id < 1 || String(id) !== request.params?.id) {
    throw createApiError(422, 'validation_failed', '触发器编号必须是正整数');
  }
  const detail = serviceOf(context).getTrigger(id);
  if (!detail) throw createApiError(404, 'not_found', '触发器不存在');
  return sendData(reply, detail);
}

/** 看板组件只读读数（Phase 3 批 2）：仅 widget 行；404 / 非正整数 422 / 非组件 422 固定文案。 */
async function handleOutputReadings(
  context: RouteContext,
  request: RouteRequest,
  reply: RouteReply,
) {
  const id = idOf(request);
  if (!Number.isInteger(id) || id < 1 || String(id) !== request.params?.id) {
    throw createApiError(422, 'validation_failed', '产出编号必须是正整数');
  }
  const result = serviceOf(context).getOutputReadings(id);
  if (result.ok) return sendData(reply, result.view);
  if (result.reason === 'not_found') throw createApiError(404, 'not_found', '产出不存在');
  throw createApiError(422, 'validation_failed', '该产出不是看板组件');
}

/** 取证 / 诊断只读路由处理器：与工具执行器共用同一只读函数与白名单投影。 */
function forensicsHandler(toolName: string): OperationLike['handler'] {
  return (context, request, reply) => {
    const query = request.query ?? {};
    try {
      const data = serviceOf(context).runForensicsTool(toolName, { ...query });
      return sendData(reply, data);
    } catch (error) {
      if (error instanceof ToolDispatchError) {
        if (error.code === 'invalid_args') {
          throw createApiError(422, 'validation_failed', '查询参数校验未通过');
        }
        if (error.code === 'closed') {
          throw createApiError(500, 'internal_error', '查询结果未通过安全检查');
        }
      }
      throw error;
    }
  };
}

/** 虚拟客户端模拟只读路由处理器：与工具执行器共用同一执行函数、白名单投影与敏感复扫。 */
function clientSimulationHandler(toolName: ClientToolName): OperationLike['handler'] {
  return async (context, request, reply) => {
    const query = request.query ?? {};
    try {
      const data = await serviceOf(context).runClientSimulationTool(toolName, { ...query });
      return sendData(reply, data);
    } catch (error) {
      if (error instanceof ToolDispatchError) {
        if (error.code === 'invalid_args') {
          throw createApiError(422, 'validation_failed', '查询参数校验未通过');
        }
        if (error.code === 'closed') {
          throw createApiError(500, 'internal_error', '查询结果未通过安全检查');
        }
      }
      throw error;
    }
  };
}

/** 混沌自检只读路由处理器：与工具执行器共用同一执行函数、白名单投影与敏感复扫。 */
function chaosDrillHandler(toolName: ChaosToolName): OperationLike['handler'] {
  return async (context, request, reply) => {
    const query = request.query ?? {};
    try {
      const data = await serviceOf(context).runChaosDrillTool(toolName, { ...query });
      return sendData(reply, data);
    } catch (error) {
      if (error instanceof ToolDispatchError) {
        if (error.code === 'invalid_args') {
          throw createApiError(422, 'validation_failed', '查询参数校验未通过');
        }
        if (error.code === 'closed') {
          throw createApiError(500, 'internal_error', '查询结果未通过安全检查');
        }
      }
      throw error;
    }
  };
}

/** 产出列表（端点 19，Phase 3 批 1）：全部行、编号倒序、不含定义正文与投递配置；只读。 */
async function handleOutputList(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  void request;
  return sendData(reply, serviceOf(context).listOutputs());
}

/** 产出详情（端点 20）：带定义、投递配置、渠道名称与最近生成物；写操作一律经提案。 */
async function handleOutputGet(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const id = idOf(request);
  if (!Number.isInteger(id) || id < 1 || String(id) !== request.params?.id) {
    throw createApiError(422, 'validation_failed', '产出编号必须是正整数');
  }
  const detail = serviceOf(context).getOutput(id);
  if (!detail) throw createApiError(404, 'not_found', '产出不存在');
  return sendData(reply, detail);
}

async function handleConversationCreate(
  context: RouteContext,
  request: RouteRequest,
  reply: RouteReply,
) {
  const title = request.body?.title;
  const view = serviceOf(context).createConversation(
    typeof title === 'string' && title !== '' ? { title } : {},
  );
  return sendCreated(reply, request, `/api/v1/ai-workbench/conversations/${view.id}`, view);
}

async function handleConversationList(
  context: RouteContext,
  request: RouteRequest,
  reply: RouteReply,
) {
  const query = request.query ?? {};
  const cursor = optionalNumber(query, 'cursor');
  const checkedQ = normalizeConversationSearch(query.q);
  if (!checkedQ.ok) throw createApiError(422, 'validation_failed', checkedQ.message);
  const page = serviceOf(context).listConversations({
    limit: optionalNumber(query, 'limit') ?? 20,
    ...(cursor === undefined ? {} : { cursor }),
    ...(checkedQ.value === null ? {} : { q: checkedQ.value }),
  });
  return sendPage(reply, page);
}

async function handleConversationGet(
  context: RouteContext,
  request: RouteRequest,
  reply: RouteReply,
) {
  const detail = serviceOf(context).getConversation(idOf(request));
  if (!detail) throw createApiError(404, 'not_found', '会话不存在');
  return sendData(reply, detail);
}

async function handleConversationDelete(
  context: RouteContext,
  request: RouteRequest,
  reply: RouteReply,
) {
  const actor = await actorOf(context, request);
  const result = serviceOf(context).deleteConversation(idOf(request), actor);
  if (!result) throw createApiError(404, 'not_found', '会话不存在');
  return sendNoContent(reply);
}

async function handleConversationExport(
  context: RouteContext,
  request: RouteRequest,
  reply: RouteReply,
) {
  const id = idOf(request);
  if (!Number.isInteger(id) || id < 1 || String(id) !== request.params?.id) {
    throw createApiError(422, 'validation_failed', '格式不正确');
  }
  const actor = await actorOf(context, request);
  const result = serviceOf(context).exportConversation(id, actor);
  if (!result.ok) throw createApiError(result.status, result.code, result.message);
  return reply
    .header('Cache-Control', 'no-store')
    .header('Content-Disposition', `attachment; filename="${result.filename}"`)
    .type('text/markdown; charset=utf-8')
    .code(200)
    .send(result.body);
}

async function handleMessageCreate(
  context: RouteContext,
  request: RouteRequest,
  reply: RouteReply,
) {
  const body = request.body ?? {};
  const references = Array.isArray(body.references) ? body.references : [];
  const input = {
    content: String(body.content ?? ''),
    ...(typeof body.agent === 'string' && body.agent !== '' ? { agent: body.agent } : {}),
    ...(references.length > 0 ? { references: referencesOf(references) } : {}),
  };
  const actor = await actorOf(context, request);
  const result = serviceOf(context).sendMessage(idOf(request), input, actor);
  if ('error' in result) throw sendMessageError(result);
  return sendData(reply, result.run, 202);
}

async function handleRunList(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const query = request.query ?? {};
  const cursor = optionalNumber(query, 'cursor');
  const status = query.status;
  const conversationId = optionalNumber(query, 'conversationId');
  const triggerId = optionalNumber(query, 'triggerId');
  const page = serviceOf(context).listRuns({
    limit: optionalNumber(query, 'limit') ?? 20,
    ...(cursor === undefined ? {} : { cursor }),
    ...(conversationId === undefined ? {} : { conversationId }),
    ...(triggerId === undefined ? {} : { triggerId }),
    ...(typeof status === 'string' && status !== '' ? { status } : {}),
  });
  return sendPage(reply, page);
}

async function handleRunGet(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const detail = serviceOf(context).getRun(idOf(request));
  if (!detail) throw createApiError(404, 'not_found', '运行不存在');
  return sendData(reply, detail);
}

async function handleToolCallList(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const query = request.query ?? {};
  const page = serviceOf(context).listToolCalls(idOf(request), {
    cursor: optionalNumber(query, 'cursor') ?? 0,
    limit: optionalNumber(query, 'limit') ?? 20,
  });
  if (!page) throw createApiError(404, 'not_found', '运行不存在');
  return sendPage(reply, page);
}

async function handleRunStop(context: RouteContext, request: RouteRequest, reply: RouteReply) {
  const actor = await actorOf(context, request);
  const result = serviceOf(context).stopRun(idOf(request), actor);
  if (result === 'missing') throw createApiError(404, 'not_found', '运行不存在');
  if (result === 'not_running') throw createApiError(409, 'run_not_active', '运行已结束，无法中止');
  return sendData(reply, { status: 'stopped' });
}

const RATE_MESSAGE = { max: 30, windowMs: 60_000, key: 'subject' as const };
/** 会话列表（含搜索）路由级限流（Phase 4 批 5，01 §4.4）：每 subject 每分钟 60 次。 */
const RATE_CONVERSATION_LIST = { max: 60, windowMs: 60_000, key: 'subject' as const };
const RATE_EVENTS = { max: 60, windowMs: 60_000, key: 'subject' as const };
const RATE_STOP = { max: 30, windowMs: 60_000, key: 'subject' as const };
/** 会话导出限流（Phase 4 批 5，01 §4.5）：每 subject 每分钟 10 次。 */
const RATE_EXPORT = { max: 10, windowMs: 60_000, key: 'subject' as const };

const surface = (handler: OperationLike['handler']): OperationLike => ({
  handler,
  config: { ai: false, aiReason: AI_WORKBENCH_REASONS.surface },
});
/** 触发器只读端点（MIN-7）：专属不暴露理由（正文含提示词模板与投递配置），与契约 registry 同值。 */
const triggerSurface = (handler: OperationLike['handler']): OperationLike => ({
  handler,
  config: { ai: false, aiReason: AI_WORKBENCH_REASONS.trigger },
});
/** 产出只读端点（Phase 3 批 1）：专属不暴露理由（正文、指标配置与投递配置），与契约 registry 同值。 */
const outputSurface = (handler: OperationLike['handler']): OperationLike => ({
  handler,
  config: { ai: false, aiReason: AI_WORKBENCH_REASONS.output },
});

const AI_WORKBENCH_OPERATIONS: Record<string, OperationLike> = {
  aiWorkbenchCapabilities: surface(handleCapabilities),
  aiWorkbenchTriggerList: triggerSurface(handleTriggerList),
  aiWorkbenchTriggerGet: triggerSurface(handleTriggerGet),
  aiWorkbenchOutputList: outputSurface(handleOutputList),
  aiWorkbenchOutputGet: outputSurface(handleOutputGet),
  // prettier-ignore
  aiWorkbenchOutputReadings: { handler: handleOutputReadings, config: { ai: false, aiReason: AI_WORKBENCH_REASONS.outputReadings } },
  aiWorkbenchConversationCreate: surface(handleConversationCreate),
  aiWorkbenchConversationList: {
    handler: handleConversationList,
    config: {
      ai: false,
      aiReason: AI_WORKBENCH_REASONS.surface,
      rateLimit: RATE_CONVERSATION_LIST,
    },
  },
  aiWorkbenchConversationGet: surface(handleConversationGet),
  aiWorkbenchConversationDelete: surface(handleConversationDelete),
  // prettier-ignore
  aiWorkbenchConversationExport: { handler: handleConversationExport, config: { ai: false, aiReason: AI_WORKBENCH_REASONS.export, rateLimit: RATE_EXPORT } },
  // prettier-ignore
  aiWorkbenchMessageCreate: { handler: handleMessageCreate, config: { ai: false, aiReason: AI_WORKBENCH_REASONS.message, rateLimit: RATE_MESSAGE } },
  aiWorkbenchRunList: surface(handleRunList),
  aiWorkbenchRunGet: surface(handleRunGet),
  aiWorkbenchRunEvents: {
    handler: handleRunEvents,
    config: { ai: false, aiReason: AI_WORKBENCH_REASONS.surface, rateLimit: RATE_EVENTS },
  },
  aiWorkbenchToolCallList: surface(handleToolCallList),
  aiWorkbenchRunStop: {
    handler: handleRunStop,
    config: { ai: false, aiReason: AI_WORKBENCH_REASONS.stop, rateLimit: RATE_STOP },
  },
  ...planAndNotificationOperations({
    serviceOf,
    idOf,
    actorOf,
    forensicsHandler: (toolName) => forensicsHandler(toolName),
  }),
  ...proposalOperations(),
  ...forensicsOperations(),
  ...clientSimulationOperations(),
  ...chaosDrillOperations(),
  ...budgetReadOperations(),
};

/** 取证 / 诊断只读操作表（config.ai 与契约 registry 声明逐字段一致，等价性测试锁定）。 */
function forensicsOperations(): Record<string, OperationLike> {
  const operations: Record<string, OperationLike> = {};
  for (const tool of FORENSICS_AND_CONFIG_TOOL_NAMES) {
    const operation = TOOL_OPERATIONS[tool as ToolName];
    operations[operation.operationId] = {
      handler: forensicsHandler(tool),
      config: {
        ai: {
          tool,
          description: TOOL_DESCRIPTIONS[tool as ToolName],
          risk: 'read' as const,
          inputSchema: TOOL_INPUT_SCHEMAS[tool as ToolName],
        },
        aiReason: FORENSIC_AI_REASON,
      },
    };
  }
  return operations;
}

/** 3 条预算管家只读操作表（config.ai / aiReason 与契约 registry 逐字段一致）。 */
function budgetReadOperations(): Record<string, OperationLike> {
  const operations: Record<string, OperationLike> = {};
  for (const tool of BUDGET_READ_TOOL_NAMES) {
    const operation = TOOL_OPERATIONS[tool as ToolName];
    operations[operation.operationId] = {
      handler: forensicsHandler(tool),
      config: {
        ai: {
          tool,
          description: TOOL_DESCRIPTIONS[tool as ToolName],
          risk: 'read' as const,
          inputSchema: TOOL_INPUT_SCHEMAS[tool as ToolName],
        },
        aiReason: BUDGET_AI_REASON,
      },
    };
  }
  return operations;
}

/** 5 条虚拟客户端模拟只读操作表（config.ai / aiReason 与契约 registry 逐字段一致）。 */
function clientSimulationOperations(): Record<string, OperationLike> {
  const operations: Record<string, OperationLike> = {};
  for (const tool of CLIENT_TOOL_NAMES) {
    const operation = TOOL_OPERATIONS[tool as ToolName];
    operations[operation.operationId] = {
      handler: clientSimulationHandler(tool),
      config: {
        ai: {
          tool,
          description: TOOL_DESCRIPTIONS[tool as ToolName],
          risk: 'read' as const,
          inputSchema: TOOL_INPUT_SCHEMAS[tool as ToolName],
        },
        aiReason: CLIENT_AI_REASON,
      },
    };
  }
  return operations;
}

/** 3 条混沌自检只读操作表（config.ai / aiReason 与契约 registry 逐字段一致）。 */
function chaosDrillOperations(): Record<string, OperationLike> {
  const operations: Record<string, OperationLike> = {};
  for (const tool of CHAOS_TOOL_NAMES) {
    const operation = TOOL_OPERATIONS[tool as ToolName];
    operations[operation.operationId] = {
      handler: chaosDrillHandler(tool),
      config: {
        ai: {
          tool,
          description: TOOL_DESCRIPTIONS[tool as ToolName],
          risk: 'read' as const,
          inputSchema: TOOL_INPUT_SCHEMAS[tool as ToolName],
        },
        aiReason: CHAOS_AI_REASON,
      },
    };
  }
  return operations;
}

function operationsFor(context: RouteContext) {
  // 提案写端点（approve/reject/cancel/能力覆盖）的 handler 期望 context.actorOf
  // 显式解析行为者（服务不读请求对象）；统一在此注入，避免每个 handler 重复拼装。
  const contextWithActor = {
    ...context,
    actorOf: (request: RouteRequest) => actorOf(context, request),
  };
  return Object.fromEntries(
    Object.entries(AI_WORKBENCH_OPERATIONS).map(([key, value]) => [
      key,
      {
        ...value,
        handler: (request: RouteRequest, reply: RouteReply) =>
          value.handler(contextWithActor, request, reply),
      },
    ]),
  );
}

export function registerAiWorkbenchRoutes(app: RouteApp, context: RouteContext) {
  registerContractRoutes(
    app,
    [
      ...AI_WORKBENCH_ROUTES,
      ...AI_WORKBENCH_PROPOSAL_ROUTES,
      ...AI_WORKBENCH_TRIGGER_ROUTES,
      ...AI_WORKBENCH_OUTPUT_ROUTES,
      ...AI_WORKBENCH_FORENSIC_ROUTES,
      ...AI_WORKBENCH_CLIENT_ROUTES,
      ...AI_WORKBENCH_CHAOS_ROUTES,
      ...AI_WORKBENCH_BUDGET_ROUTES,
      ...AI_WORKBENCH_NOTIFICATION_CHANNEL_ROUTES,
      ...AI_WORKBENCH_PLAN_ROUTES,
    ],
    operationsFor(context),
  );
  // 配置读写 / 连通测试 / 角色管理（批次 4 起；同一 routeContext，服务 seam 见
  // ai-workbench-config-routes.ts）。
  registerAiWorkbenchConfigRoutes(app, context);
  registerAiWorkbenchExternalRoutes(app, context as never);
  // 用户反馈（Phase 4 批 5；服务 seam 见 ai-workbench-feedback-routes.ts）。
  registerAiWorkbenchFeedbackRoutes(app, context);
}
