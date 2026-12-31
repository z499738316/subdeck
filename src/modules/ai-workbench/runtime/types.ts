/*
 * 运行时上下文与内部错误类别（Phase 1 批次 2）。
 * - RuntimeContext 是运行时唯一的外部依赖注入口：db、审计写入器、全局 AI 配置读取点（单点，
 *   返回明文 key 的对象只在组装上游请求头的作用域内存活，T9-01）、工具分发器、用量记录器；
 * - 内部错误一律携带固定类别，运行 error / 事件 / 审计只按类别映射为固定文案（T9-02）。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import type { ToolDispatcher } from '../tools/types.js';
import type { WorkbenchUsageRecorder } from '../../ai-gateway/usage/workbench-usage.js';
import type { RuntimeEventBus } from './event-bus.js';
import type { AuditWriter } from './store.js';
import type { RunSlots } from './slots.js';
import type { RunRow } from './store.js';
import type { LiveRun } from './run-state.js';
import type { DeleteConversationResult } from './maintenance.js';

export interface AiConfigSnapshot {
  baseUrl: string;
  model: string;
  apiKey: string;
}

export type FetchPort = (input: unknown, init?: unknown) => unknown;

export interface RuntimeContext {
  db: PlatformDatabase;
  /** 聚合按 id 查内部对象（引用校验用；跨模块只走 service 端口）。 */
  findAggregateById?: (id: number) => { id: unknown } | null | undefined;
  /** 订阅按 id 查本地登记（引用校验用；跨模块只走 service 端口）。 */
  findSubscriptionById?: (id: unknown) => { name: string } | null | undefined;
  audit?: AuditWriter;
  /** 全局 AI 配置单一读取点（模块内不直接读设置 / 解密）。 */
  readAiConfig: () => AiConfigSnapshot;
  /** 只读工具分发入口（tools/dispatcher）。 */
  callTool: ToolDispatcher;
  /** 上游传输（默认统一出站）；测试注入受控上游。 */
  fetchImpl?: FetchPort;
  /** 工作台用量汇入（ai-gateway 公开函数）。 */
  recordUsage: WorkbenchUsageRecorder;
  bus: RuntimeEventBus;
  slots: RunSlots;
  now: () => number;
  /** 审计写入失败等不得无声的告警通道（不含正文）。 */
  warn: (message: string, fields?: Record<string, unknown>) => void;
  /** 外部 MCP 独立解析器（Phase 4 批 7，Q-11）：仅 planStart 会话运行合入外部只读工具。 */
  resolveExternalTools?: (input: {
    agentId: number;
    agentEnabled: boolean;
    existingNames: ReadonlySet<string>;
  }) => {
    allowedTools: string[];
    toolDefinitions: Array<Record<string, unknown>>;
    readCount: number;
  };
}

/** 原因类别（事件 / 审计用，固定枚举；用户可见文案由 ERROR_MESSAGES 映射）。 */
export type RunReason =
  | 'completed'
  | 'clarification'
  | 'aborted'
  | 'budget_exceeded'
  | 'upstream_unavailable'
  | 'model_timeout'
  | 'tools_unsupported'
  | 'tool_timeout'
  | 'tool_failure_limit'
  | 'internal';

/** 运行被中止（用户 / 系统 / 关闭链）；不是失败。 */
export class RunAbortedError extends Error {
  constructor() {
    super('运行被中止');
    this.name = 'RunAbortedError';
  }
}

export class BudgetExceededError extends Error {
  readonly exceeded: string[];
  /** 触达时的当前值（Token 维度含下一次调用的输入预估）；缺省由收尾按内存计数计算。 */
  readonly current: number | null;
  constructor(exceeded: string[], current: number | null = null) {
    super(`到达${exceeded.join('/')}上限`);
    this.name = 'BudgetExceededError';
    this.exceeded = exceeded;
    this.current = current;
  }
}

/** 单次模型调用超时（取剩余时长较小者后的超时，归类 failed / model_timeout）。 */
export class ModelTimeoutError extends Error {
  constructor() {
    super('模型调用超时');
    this.name = 'ModelTimeoutError';
  }
}

/** 上游对带工具请求的明确拒绝（结构化判定，不复用旧宽泛正则）。 */
export class ToolsUnsupportedError extends Error {
  constructor() {
    super('所选模型不支持工具调用');
    this.name = 'ToolsUnsupportedError';
  }
}

export class UpstreamUnavailableError extends Error {
  constructor() {
    super('模型或上游暂时不可用');
    this.name = 'UpstreamUnavailableError';
  }
}

export class ToolTimeoutError extends Error {
  readonly tool: string;
  constructor(tool: string) {
    super(`工具执行超时：${tool}`);
    this.name = 'ToolTimeoutError';
    this.tool = tool;
  }
}

export class ToolFailureLimitError extends Error {
  readonly tool: string;
  constructor(tool: string) {
    super(`工具连续失败达上限：${tool}`);
    this.name = 'ToolFailureLimitError';
    this.tool = tool;
  }
}

export function isAbortSignalError(err: unknown): boolean {
  const view = err as { name?: unknown; code?: unknown } | null | undefined;
  return view?.name === 'AbortError' || view?.code === 'CLIENT_ABORTED';
}

/** 最终回答：纯文本 / 澄清 / 带诊断结构（解析失败降级为纯文本）。 */
export interface FinalAnswer {
  kind: 'answer' | 'clarification';
  text: string;
  candidates: Array<Record<string, unknown>>;
  diagnosis: Record<string, unknown> | null;
}

/** 收尾结果（终态 + 原因 + 用户可见固定文案）。 */
export type Outcome =
  | {
      status: 'completed';
      reason: 'completed' | 'clarification';
      final: FinalAnswer;
    }
  | { status: 'failed'; reason: RunReason; error: string }
  | { status: 'aborted'; actor: 'user' | 'system' }
  | { status: 'budget_exceeded'; exceeded: string[]; error: string };

export type StartRunError =
  | 'conversation_missing'
  | 'invalid_reference'
  | 'ai_not_configured'
  | 'agent_missing'
  | 'rate_limited'
  | 'run_concurrency_exceeded'
  | 'agent_budget_exceeded'
  | 'session_active'
  | 'conflict';

export interface StartRunInput {
  conversationId: number;
  input: string;
  agent?: unknown;
  references?: Array<{ type: string; id: string }>;
  request: { username: string; ip?: string; requestId?: string };
}

export type StartRunResult =
  | { run: RunRow }
  | {
      error: StartRunError;
      current?: number;
      limit?: number;
      detail?: string;
      budget?: { period: 'day' | 'month'; limit: number; used: number; resetAt: string };
    };

/** 收尾单入口（条件更新 → 终态事件 → 消息 → 审计 → 关流 → 释放 → 取消在途）。 */
export type Finalize = (run: RunRow, live: LiveRun | null, outcome: Outcome) => boolean;

export interface AiWorkbenchRuntime {
  startRun(input: StartRunInput): StartRunResult;
  abortRun(runId: number, actor: 'user' | 'system'): 'stopped' | 'not_running' | 'missing';
  /** 删除会话：先收尾在途运行，再在同一事务内清除正文（T8-06）。 */
  deleteConversation(conversationId: number): DeleteConversationResult;
  /** 启动收敛（listen 之前）：running → aborted（决定人为系统），名额归零、流登记表清空。 */
  converge(): number;
  /** 关闭链（preClose，预算 RUNTIME_CLOSE_BUDGET_MS）：收敛在途运行、关闭全部事件流。 */
  close(): Promise<void>;
  liveCount(): number;
  /** m2：启动收敛状态（true = 收敛未完成，后台发起失败关闭）。 */
  isConvergenceDirty(): boolean;
  /** M-1：触发器来源 LiveRun 同一登记表（abortRun / converge / close 真实生效）。 */
  registerTriggerLive(live: LiveRun): void;
  unregisterTriggerLive(runId: number): void;
}
