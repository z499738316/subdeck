/*
 * AI 工作台领域服务（Phase 1 批次 1 + 批次 2）：
 * 批次 1：能力注册表只读查询；批次 2：会话 / 发消息（触发运行）/ 运行列表与详情 / 事件流 /
 * 工具调用分批 / 中止 / 删除会话 / 角色列表，以及运行时生命周期（启动收敛、关闭链）。
 * 路由层只消费本端口（surface → services.aiWorkbench）；运行时细节在 runtime/ 内。
 * 本服务不读取请求对象：行为者（用户名 / IP / requestId）由路由以显式 actor 传入。
 */
import type { PlatformDatabase } from '../../types/db.js';
import { listCapabilityRows, type CapabilityRowView } from './registry.js';
import type {
  EventFrame,
  EventBusSessionCheck,
  RuntimeEventBus,
  StreamOpenError,
} from './runtime/event-bus.js';
import { createRuntime } from './runtime/runner.js';
import type { AiWorkbenchRuntime, RuntimeContext, StartRunResult } from './runtime/types.js';
import { getConversation } from './runtime/conversations.js';
import {
  cleanAiWorkbenchRetention,
  type WorkbenchRetentionCounts,
} from './runtime/retention-rows.js';
import { getRun, maxEventSeq, type RunRow } from './runtime/store.js';
import {
  runView,
  type AgentView,
  type ConversationView,
  type MessageView,
  type RunDetail,
  type RunView,
} from './runtime/views.js';
import type { ToolDispatcher } from './tools/types.js';
import type { ProposalDomainDeps } from './proposals/domains.js';
import type { KnowledgeSearchResult } from './knowledge/service.js';
import {
  listTriggerViews,
  getTriggerDetailView,
  type TriggerDetailView,
  type TriggerListItemView,
} from './triggers/view.js';
import {
  listOutputViews,
  getOutputDetailView,
  type OutputDetailView,
  type OutputListItemView,
} from './outputs/view.js';
import { getOutputReadingsView, type ReadingsLookup } from './outputs/readings.js';
import { runForensicsRead } from './forensics/executors.js';
import { isBudgetReadToolName } from './budget/tool-names.js';
import { runBudgetRead } from './budget/tools.js';
import { runClientSimulationRead } from './forensics/client-simulation.js';
import { isClientToolName } from './forensics/client-tool-names.js';
import { runChaosDrillRead } from './forensics/chaos-drills.js';
import { isChaosToolName } from './forensics/chaos-tool-names.js';
import type { ChaosDrillPorts } from './forensics/chaos-types.js';
import type { ClientSimulationPorts } from './forensics/client-simulation-types.js';
import { FORENSICS_TOOL_NAMES, type ForensicsToolName } from './forensics/tool-names.js';
import { CONFIG_TOOL_NAMES, type ConfigToolName } from './forensics/config-tool-names.js';
import type { ConfigHistoryPort } from './forensics/config-types.js';
import { buildProposalStack, proposalPort } from './service-proposals.js';
import { buildContext, buildQueries, RUN_LIST_COLUMNS, type RunJoin } from './service-queries.js';
import {
  createRoleService,
  type RoleManagementItem,
  type RoleServiceResult,
} from './roles/role-service.js';
import { exportConversation, type ConversationExportResult } from './export/conversation-export.js';
import {
  createFeedbackService,
  type FeedbackClearResult,
  type FeedbackListResult,
  type FeedbackWriteResult,
} from './feedback/feedback-service.js';
import { runTriggerRounds } from './triggers/runner-bridge.js';
import type { PlanView } from './plans/plan-model.js';
import {
  NOTIFICATION_CHANNELS_TOOL_NAME,
  type NotificationChannelsPort,
} from './forensics/notification-channels.js';
import type { ExternalMcpService } from './external/service.js';
import { externalServicePorts, type ExternalServicePort } from './service-external.js';

export interface RequestActor {
  username: string;
  ip?: string;
  requestId?: string;
}

export interface SendMessageInput {
  content: string;
  agent?: string;
  references?: Array<{ type: string; id: string }>;
}

export interface ToolCallView {
  seq: number;
  at: number;
  call: number;
  tool: string;
  ok: boolean;
  failure: string | null;
  hint: string | null;
  summary: unknown;
  durationMs: number;
  source: string;
}

export interface EventStreamOpen {
  run: { id: number; status: string; maxSeq: number };
  replay: EventFrame[];
  /** 运行已结束且结束帧已投递：路由应立即关流。 */
  finished: boolean;
  close(): void;
  /**
   * 心跳复核（批次 4 T19-01/02，由路由每跳调用）：建流绑定会话时复核该会话，
   * 失效即服务端关流（额度归还 + onClose 清心跳并结束响应）并返回 false；
   * 有效或未绑定返回 true。返回 false 后不得再写响应（AC-13）。
   */
  recheckSession(): boolean;
}

export type Page<T> = { data: T[]; nextCursor: number | null };

/** AI 工作台服务端口（surface 路由只消费本端口）。 */
export interface AiWorkbenchPort extends ExternalServicePort {
  listCapabilities(): CapabilityRowView[];
  /** 触发器列表（端点 17，Phase 2 批 1）：全部行、编号倒序、不含正文。 */
  listTriggers(): TriggerListItemView[];
  /** 触发器详情（端点 18）：带模板与配置正文；不存在返回 undefined。 */
  getTrigger(id: number): TriggerDetailView | undefined;
  /** 产出列表（端点 19，Phase 3 批 1）：全部行、编号倒序；不含 definition / delivery / content。 */
  listOutputs(): OutputListItemView[];
  /** 产出详情（端点 20）：带 definition / delivery / 渠道名称 / content；不存在返回 undefined。 */
  getOutput(id: number): OutputDetailView | undefined;
  /** 看板组件只读读数（Phase 3 批 2）：只对 widget 行；不存在 / 非 widget 返回错误类别。 */
  getOutputReadings(id: number): ReadingsLookup;
  /** 7 个取证 / 诊断只读能力的共享入口（HTTP 与工具执行器同一投影与复扫）。 */
  runForensicsTool(toolName: string, args: Record<string, unknown>): Record<string, unknown>;
  /** 5 个虚拟客户端模拟只读能力的共享入口（HTTP 与工具执行器同一投影与复扫；异步）。 */
  runClientSimulationTool(
    toolName: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>>;
  /** 3 个混沌自检只读能力的共享入口（HTTP 与工具执行器同一投影与复扫；异步）。 */
  runChaosDrillTool(
    toolName: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>>;
  listAgents(): AgentView[];
  createConversation(input: { title?: string }): ConversationView;
  listConversations(input: { limit: number; cursor?: number; q?: string }): Page<ConversationView>;
  getConversation(
    id: number,
  ): { conversation: ConversationView; messages: MessageView[] } | undefined;
  deleteConversation(id: number, actor: RequestActor): { affectedRuns: number } | undefined;
  sendMessage(
    conversationId: number,
    input: SendMessageInput,
    actor: RequestActor,
  ): { run: RunView } | Extract<StartRunResult, { error: unknown }>;
  listRuns(input: {
    conversationId?: number;
    status?: string;
    /** 按触发器编号筛选（批次 3；可选，不传行为不变）。 */
    triggerId?: number;
    limit: number;
    cursor?: number;
  }): Page<RunView>;
  getRun(id: number): RunDetail | undefined;
  listRunEvents(id: number, afterSeq: number): { maxSeq: number; events: EventFrame[] } | undefined;
  listToolCalls(
    id: number,
    input: { cursor: number; limit: number },
  ): Page<ToolCallView> | undefined;
  stopRun(id: number, actor: RequestActor): 'stopped' | 'not_running' | 'missing';
  /** 建流：登记 → 回放 →（运行已结束时）投递结束帧并关闭；超限返回错误码（T5-06）。
   *  sessionTokenHash 可选（批次 4 T19-01）：传入该请求会话的令牌哈希（不持原始令牌），
   *  即参与心跳复核——吊销/过期/存储故障在下一跳关流；不传/空哈希按失败关闭关流（B-1）。 */
  openEventStream(
    runId: number,
    afterSeq: number,
    sink: (frame: EventFrame) => void,
    onClose: () => void,
    sessionTokenHash?: string,
  ): EventStreamOpen | { error: StreamOpenError | 'run_missing' };
  /** 保留清理统一入口（调度任务调用，T21-01..05）：到期未决取消 → 提案 → 事件 → 运行 → 消息 → 会话。 */
  cleanRetention(input: { retentionDays: number; batchLimit: number }): WorkbenchRetentionCounts;
  /** 入口 listen() 之前调用（含提案 executing 收敛）。 */
  convergeAtStartup(): number;
  /** 写能力提案创建（写工具端口实现；approve/reject/cancel 不在端口上——T11-01）。 */
  createWriteProposal(input: {
    toolName: string;
    capability: {
      risk: 'write' | 'delete';
      elevated: number;
      schema_hash: string;
      method: string;
      path: string;
      operation_id: string;
    };
    args: Record<string, unknown>;
    /** 运行上下文：runId/actor 溯源；conversationId 落库会话归属（复验轮 ①）。 */
    runContext: { runId: number; actor: string; conversationId?: number };
    origin?: { seq: number; objectTypes?: string[] };
    /** 运行实际可用工具（计划步骤门禁三重复核；缺省空数组 = fail-closed）。 */
    allowedTools?: readonly string[];
  }): Promise<unknown>;
  approveProposal(
    id: number,
    input: { proposalRevision: number; confirm?: unknown },
    actor: RequestActor,
  ): Promise<unknown>;
  rejectProposal(id: number, input: { proposalRevision: number }, actor: RequestActor): unknown;
  cancelProposal(id: number, input: { proposalRevision: number }, actor: RequestActor): unknown;
  listProposals(input: {
    status?: string;
    conversationId?: number;
    runId?: number;
    limit: number;
    cursor?: number;
  }): { data: unknown[]; nextCursor: number | null };
  getProposal(id: number): unknown;
  overrideCapability(
    toolName: string,
    input: CapabilityOverrideInput,
    actor: RequestActor,
  ): unknown;
  searchKnowledge(query: string): KnowledgeSearchResult;
  /** 角色管理（Phase 4 批 5，01 §4.2）：全字段含停用、按 id 升序。 */
  listRoles(): RoleManagementItem[];
  /** 创建自定义角色（校验 + 审计）。 */
  createRole(input: unknown, actor: RequestActor): RoleServiceResult;
  /** 更新角色（CAS + 校验 + 审计）。 */
  updateRole(id: number, input: unknown, actor: RequestActor): RoleServiceResult;
  /** 删除自定义角色（引用处置 + 审计）。 */
  deleteRole(id: number, actor: RequestActor): RoleServiceResult;
  /** 会话导出（Phase 4 批 5，01 §4.5）：服务端清洗 + 1 MiB 上限 + 成功写审计。 */
  exportConversation(id: number, actor: RequestActor): ConversationExportResult;
  /** 用户反馈写入（meta.feedback 合并写；不审计、不外发、不调模型）。 */
  setMessageFeedback(messageId: number, input: unknown): FeedbackWriteResult;
  /** 用户反馈清除（幂等 204）。 */
  clearMessageFeedback(messageId: number): FeedbackClearResult;
  /** 用户反馈列表与全局汇总（只含未删除会话）。 */
  listFeedback(input: {
    rating?: string;
    agentId?: number;
    limit: number;
    cursor?: number;
  }): FeedbackListResult;
  /** 到期自动取消（清理任务调用）。 */
  autoCancelExpiredProposals(maxAgeMs: number): number;
  cleanExpiredProposals(maxAgeMs: number, batchLimit: number): { proposals: number };
  cleanExpiredRunEvents(maxAgeMs: number, batchLimit: number): { events: number };
  proposalStatusLabels(): Readonly<Record<string, string>>;
  /** 跨对象多步编排（Phase 4 批 6）：计划视图与整体确认（Cookie-only 路由消费）。 */
  getRunPlan(runId: number): PlanView;
  approveRunPlan(
    runId: number,
    input: { confirm?: unknown },
    actor: RequestActor,
  ): Promise<PlanView>;
  proposalStatusLabels(): Readonly<Record<string, string>>;
  /** 知识块全量构建（幂等；按版本管理；失败关闭）。启动后后台触发，不阻塞 listen。 */
  buildKnowledgeNow(): { ready: boolean };
  /** preClose 调用。 */
  closeRuntime(): Promise<void>;
  runtimeStats(): { live: number; streams: number; slots: number };
  /** 触发器来源运行的多轮执行入口（Phase 2 批 2 返工，组合根经 b6a 任务缝调用）：
   *  复用会话链同一 runRounds / 预算 / 收尾实现；降权上下文与提案产出全程生效（AC-09）。 */
  isConvergenceDirty(): boolean;
  runTriggerDiagnostic(input: {
    runId: number;
    agentId: number;
    model: string;
    renderedPrompt: string;
    /** 触发器独立名额池释放回调（launch 持有；finalize 收尾调用，幂等）。 */
    release: () => void;
    /** 值班总结预设零工具（批次 3，T-D-04）。 */
    zeroTools?: boolean;
    /** 角色来源如实（澄清记录 c：指定 → specified；回落 → auto；缺省 specified）。 */
    agentReason?: 'specified' | 'auto';
  }): Promise<{
    status: 'completed' | 'failed' | 'budget_exceeded' | 'aborted';
    summary: string;
    rounds: number;
    toolCalls: number;
  }>;
}

export interface CapabilityOverrideInput {
  enabled?: boolean;
  descriptionOverride?: string;
  roleVisibility?: string[];
}

export interface CapabilityOverrideInput {
  enabled?: boolean;
  descriptionOverride?: string;
  roleVisibility?: string[];
}

export interface AiWorkbenchServiceDeps {
  db: PlatformDatabase;
  /** 提案域装配（批次 3）；未注入时写能力失败关闭（T11-01-2）。 */
  proposalDomains?: ProposalDomainDeps;
  /** 配置版本历史端口（Phase 4 批 1）。 */
  configHistory?: ConfigHistoryPort;
  /** 虚拟客户端模拟端口（Phase 4 批 2）。 */
  clientSimulation?: ClientSimulationPorts;
  /** 混沌自检端口（Phase 4 批 3）。 */
  chaosDrill?: ChaosDrillPorts;
  /** 通知渠道窄投影端口（Phase 4 批 6）。 */
  notificationChannels?: NotificationChannelsPort;
  /** 外部 MCP 服务（Phase 4 批 7）：组合根注入；缺失时管理面 503、运行失败关闭。 */
  externalMcp?: ExternalMcpService;
  /** 知识块仓库根与文档清单（构建期给定）。 */
  knowledgeRepoRoot?: string;
  knowledgeDocs?: Array<{ docPath: string; text: string }>;
  audit?: RuntimeContext['audit'];
  readAiConfig: RuntimeContext['readAiConfig'];
  callTool: ToolDispatcher;
  fetchImpl?: RuntimeContext['fetchImpl'];
  now?: () => number;
  warn?: RuntimeContext['warn'];
  /** SSE 心跳会话复核注入（批次 4 T19-01/02；组合根绑定 auth 层只读查询）。未注入则不复核（现行为）。 */
  sessionCheck?: EventBusSessionCheck;
}

/** 已结束运行：回放后若无结束帧（事件已随删除会话清除 / 游标恰为最大序号），合成一帧 run.done 后关流。 */
function finishedFrame(db: PlatformDatabase, run: RunRow): EventFrame {
  return {
    seq: maxEventSeq(db, run.id),
    type: 'run.done',
    at: run.finished_at ?? run.created_at,
    data: {
      status: run.status,
      reason: run.status,
      error: run.error,
      usage: {
        model: run.model,
        tokensIn: run.tokens_in,
        tokensOut: run.tokens_out,
        cost: run.cost,
        rounds: run.rounds,
        toolCalls: run.tool_calls,
      },
      budgetUsage: JSON.parse(run.budget_usage || '{}') as unknown,
      cursor: run.event_cursor,
    },
  };
}

interface OpenStreamInput {
  runId: number;
  afterSeq: number;
  sink: (frame: EventFrame) => void;
  onClose: () => void;
  /** 建流绑定的会话令牌哈希（可选，T19-01）；不传/空哈希按失败关闭关流（B-1）。 */
  sessionTokenHash?: string;
}

function openStream(
  db: PlatformDatabase,
  bus: RuntimeEventBus,
  input: OpenStreamInput,
): EventStreamOpen | { error: StreamOpenError | 'run_missing' } {
  const run = getRun(db, input.runId);
  if (!run) return { error: 'run_missing' };
  const opened = bus.openStream(
    input.runId,
    input.afterSeq,
    input.sink,
    input.onClose,
    input.sessionTokenHash,
  );
  if (!opened) return { error: 'run_missing' };
  if (!opened.ok) return { error: opened.code };
  const base = {
    run: { id: input.runId, status: run.status, maxSeq: maxEventSeq(db, input.runId) },
    replay: opened.replay,
  };
  if (run.status === 'running')
    return {
      ...base,
      finished: false,
      close: () => opened.handle.close(),
      recheckSession: () => opened.handle.recheckSession(),
    };
  const last = opened.replay[opened.replay.length - 1];
  if (!last || last.type !== 'run.done') input.sink(finishedFrame(db, run));
  opened.handle.close();
  return { ...base, finished: true, close: () => {}, recheckSession: () => false };
}

function writeConversationDeletedAudit(
  deps: AiWorkbenchServiceDeps,
  id: number,
  actor: RequestActor,
  affectedRuns: number,
): void {
  if (!deps.audit) return;
  try {
    deps.audit.write({
      action: 'ai.conversation.deleted',
      targetType: 'ai_conversation',
      targetId: id,
      targetName: `会话 #${id}`,
      detail: { affectedRuns },
      username: actor.username,
      ip: actor.ip ?? '',
      requestId: actor.requestId ?? '',
    });
  } catch {
    deps.warn?.('ai.conversation.deleted 审计写入失败', { conversationId: id });
  }
}

export function createAiWorkbenchService(deps: AiWorkbenchServiceDeps): AiWorkbenchPort {
  const { db } = deps;
  const ctx = buildContext(deps);
  const runtime: AiWorkbenchRuntime = createRuntime(ctx);
  const queries = buildQueries(deps, db, ctx.now);
  const proposalStack = buildProposalStack(deps, db, ctx.now);
  return buildServicePort(deps, db, ctx, runtime, queries, proposalStack);
}

/** 会话删除（端口方法体；校验 + 删除 + 审计一处闭环）。 */
function deleteConversationPort(
  deps: AiWorkbenchServiceDeps,
  db: AiWorkbenchServiceDeps['db'],
  runtime: AiWorkbenchRuntime,
  id: number,
  actor: RequestActor,
): { affectedRuns: number } | undefined {
  if (!getConversation(db, id)) return undefined;
  const result = runtime.deleteConversation(id);
  writeConversationDeletedAudit(deps, id, actor, result.affectedRuns);
  return { affectedRuns: result.affectedRuns };
}

/** 会话消息（端口方法体；startRun + 运行行视图一处闭环）。 */
function sendMessagePort(
  db: AiWorkbenchServiceDeps['db'],
  runtime: AiWorkbenchRuntime,
  conversationId: number,
  input: SendMessageInput,
  actor: RequestActor,
): ReturnType<AiWorkbenchPort['sendMessage']> {
  const result = runtime.startRun({
    conversationId,
    input: input.content,
    agent: input.agent,
    references: input.references,
    request: { username: actor.username, ip: actor.ip, requestId: actor.requestId },
  });
  if ('error' in result) return result;
  const row = db
    .prepare(`SELECT ${RUN_LIST_COLUMNS} WHERE r.id = ?`)
    .get(result.run.id) as unknown as RunJoin;
  return { run: runView(row) };
}

/** 取证只读端口（保持既有工具白名单与参数/投影/复扫同一入口）。 */
function runForensicsPort(
  db: AiWorkbenchServiceDeps['db'],
  deps: AiWorkbenchServiceDeps,
  now: () => number,
  toolName: string,
  args: Record<string, unknown>,
): Record<string, unknown> {
  if (isBudgetReadToolName(toolName)) return runBudgetRead(db, toolName, args, now);
  if (toolName === NOTIFICATION_CHANNELS_TOOL_NAME) {
    return runForensicsRead(db, toolName, args, now(), {
      configHistory: deps.configHistory,
      notificationChannels: deps.notificationChannels,
    });
  }
  const allowed: readonly string[] = [...FORENSICS_TOOL_NAMES, ...CONFIG_TOOL_NAMES];
  if (!allowed.includes(toolName)) throw new Error('未知取证工具');
  return runForensicsRead(db, toolName as ForensicsToolName | ConfigToolName, args, now(), {
    configHistory: deps.configHistory,
  });
}

/** 虚拟客户端模拟只读端口（Phase 4 批 2；与取证同型校验/投影/复扫）。 */
function runClientSimulationPort(
  db: AiWorkbenchServiceDeps['db'],
  deps: AiWorkbenchServiceDeps,
  now: () => number,
  toolName: string,
  args: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  if (!isClientToolName(toolName)) throw new Error('未知模拟工具');
  return runClientSimulationRead(db, toolName, args, now, deps.clientSimulation, signal);
}

/** 混沌自检只读端口（Phase 4 批 3；与虚拟客户端同型校验/投影/复扫）。 */
function runChaosDrillPort(
  db: AiWorkbenchServiceDeps['db'],
  deps: AiWorkbenchServiceDeps,
  now: () => number,
  toolName: string,
  args: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  if (!isChaosToolName(toolName)) throw new Error('未知演练工具');
  return runChaosDrillRead(db, toolName, args, now, deps.chaosDrill, signal);
}

/** Phase 4 批 5 端口：角色管理、会话导出、用户反馈（只做装配映射）。 */
function phase4b5Ports(
  deps: AiWorkbenchServiceDeps,
  db: AiWorkbenchServiceDeps['db'],
  ctx: ReturnType<typeof buildContext>,
) {
  const roleService = createRoleService({
    db,
    audit: deps.audit,
    now: ctx.now,
    warn: ctx.warn,
  });
  const feedbackService = createFeedbackService({ db, now: ctx.now });
  return {
    listRoles: () => roleService.listRoles(),
    createRole: (input: unknown, actor: RequestActor) => roleService.createRole(input, actor),
    updateRole: (id: number, input: unknown, actor: RequestActor) =>
      roleService.updateRole(id, input, actor),
    deleteRole: (id: number, actor: RequestActor) => roleService.deleteRole(id, actor),
    exportConversation: (id: number, actor: RequestActor) =>
      exportConversation(db, id, actor, { audit: deps.audit, warn: ctx.warn, now: ctx.now }),
    setMessageFeedback: (messageId: number, input: unknown) =>
      feedbackService.setFeedback(messageId, input),
    clearMessageFeedback: (messageId: number) => feedbackService.clearFeedback(messageId),
    listFeedback: (input: { rating?: string; agentId?: number; cursor?: number; limit: number }) =>
      feedbackService.listFeedback(input),
  };
}

/** 端口装配（从 createAiWorkbenchService 拆出；只做字段映射，无业务逻辑）。 */
function buildServicePort(
  deps: AiWorkbenchServiceDeps,
  db: AiWorkbenchServiceDeps['db'],
  ctx: ReturnType<typeof buildContext>,
  runtime: AiWorkbenchRuntime,
  queries: ReturnType<typeof buildQueries>,
  proposalStack: ReturnType<typeof buildProposalStack>,
): AiWorkbenchPort {
  const bus = ctx.bus;
  const now = ctx.now;
  return {
    listCapabilities: () => listCapabilityRows(db),
    listTriggers: () => listTriggerViews(db),
    getTrigger: (id) => getTriggerDetailView(db, id),
    listOutputs: () => listOutputViews(db),
    getOutput: (id) => getOutputDetailView(db, id),
    getOutputReadings: (id) => getOutputReadingsView(db, id, now()),
    runForensicsTool: (toolName, args) => runForensicsPort(db, deps, now, toolName, args),
    runClientSimulationTool: (toolName, args, signal) =>
      runClientSimulationPort(db, deps, now, toolName, args, signal),
    runChaosDrillTool: (toolName, args, signal) =>
      runChaosDrillPort(db, deps, now, toolName, args, signal),
    listAgents: queries.listAgents,
    ...externalServicePorts(deps),
    ...phase4b5Ports(deps, db, ctx),
    createConversation: queries.createConversation,
    listConversations: queries.listConversations,
    getConversation: queries.getConversation,
    deleteConversation: (id, actor) => deleteConversationPort(deps, db, runtime, id, actor),
    sendMessage: (conversationId, input, actor) =>
      sendMessagePort(db, runtime, conversationId, input, actor),
    listRuns: queries.listRuns,
    getRun: queries.getRun,
    listRunEvents: queries.listRunEvents,
    listToolCalls: queries.listToolCalls,
    stopRun: (id) => runtime.abortRun(id, 'user'),
    openEventStream: (runId, afterSeq, sink, onClose, sessionTokenHash) =>
      openStream(db, bus, { runId, afterSeq, sink, onClose, sessionTokenHash }),
    cleanRetention: (input) =>
      cleanAiWorkbenchRetention(db, {
        retentionDays: input.retentionDays,
        batchLimit: input.batchLimit,
        now: now(),
        admin: proposalStack.proposals ?? undefined,
      }),
    ...proposalPort(deps, db, proposalStack, now, runtime),
    closeRuntime: () => runtime.close(),
    runtimeStats: () => ({
      live: runtime.liveCount(),
      streams: bus.counts().instance,
      slots: ctx.slots.counts().global,
    }),
    isConvergenceDirty: () => runtime.isConvergenceDirty(),
    // M-1：runtime 传入 → 触发器 LiveRun 登记（abortRun / close 真实生效）。
    runTriggerDiagnostic: (input) => runTriggerRounds(ctx, input, runtime),
  };
}
