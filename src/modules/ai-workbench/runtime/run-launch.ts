/*
 * 运行发起（Phase 1 批次 2）：同步准备 → 创建运行行与用户消息 → 启动后台主循环。
 * - 名额同步占用（检查与占用之间无 await），创建失败路径全部归还名额（T5-04）；
 * - 会话内串行由部分唯一索引兜底（插入违反即 session_active）；
 * - 主循环入口顶层 catch-all：任何异常归入 outcomeOfError → 统一收尾；后台 Promise 永不拒绝（T8-01）；
 * - 时长定时器在启动时建立（unref，收尾清除），触发即走统一收尾（T5-03）。
 */
import { ERROR_MESSAGES, MESSAGE_MAX_CHARS, TITLE_MAX_CHARS } from './constants.js';
import {
  getRunningRunByConversation,
  insertRunningRun,
  writeRunAudit,
  type RunRow,
} from './store.js';
import {
  getConversation,
  insertMessage,
  listMessages,
  selectAgentCapabilities,
} from './conversations.js';
import {
  buildToolDefinitions,
  parseToolPolicy,
  resolveAgent,
  resolveBudget,
  visibleToolNames,
} from './agents.js';
import { emit, type LiveRun } from './run-state.js';
import { runRounds, type RunPreparation } from './run-loop.js';
import { budgetMessage, outcomeOfError } from './run-finalize.js';
import { checkConversationAgentBudget } from './agent-budget.js';
import { sanitizeString } from '../../../shared/version-redaction.js';
import { findResourceRow } from '../../b3b/resources/repository.js';
import { getMonitorRow } from '../../b4/monitors/store.js';
import { findWindowRow } from '../../b4/maintenance/store.js';
import type { SendRateLimiter } from './rate-limiter.js';
import type { BudgetSnapshot, ToolRiskMix } from './constants.js';
import type {
  FinalAnswer,
  Finalize,
  RuntimeContext,
  StartRunError,
  StartRunInput,
  StartRunResult,
} from './types.js';

interface StartPlan {
  agent: { id: number; system_prompt: string; model_override: string | null };
  reason: 'auto' | 'specified';
  /** 只带模型名与配置就绪标志：明文 key 不进入发起计划（配置快照收窄，批次 2 §8 #25 落实）。 */
  config: { model: string; configured: boolean };
  budget: BudgetSnapshot;
  allowedTools: string[];
  toolDefinitions: Array<Record<string, unknown>>;
  /** 角色可见工具集合的 risk 分布（A7 修复：安全块文案分支输入）。 */
  toolRiskMix: ToolRiskMix;
  /** 本次运行可见工具含 ≥1 个外部 MCP 工具（注入 SYSTEM_EXTERNAL_MCP_NOTE）。 */
  hasExternalTools: boolean;
  release: () => void;
}

type PlanResult =
  { ok: true; plan: StartPlan; now: number } | { ok: false; result: StartRunResult };

/**
 * 引用类型白名单（HR3）：只允许「显式引用已知对象类型」；校验存在性，非法得 invalid_reference。
 * 聚合与订阅经组合根注入的域服务端口查询（跨模块只走 service，不直读对方表）。
 */
const REFERENCE_TYPES = [
  'resource',
  'aggregate',
  'subscription',
  'monitor',
  'maintenance_window',
  'status_event',
  // 触发器（批次 3，R4 / AC-02-4）：「在对话中修改」预填引用；按数字查存在性。
  'trigger',
  // Phase 3 批 2：主机与 MCP 服务器引用（深链上下文后端参数；仅接受数字编号）。
  'host',
  'mcp_server',
  // Phase 3 批 3：产出引用（抽屉「在对话中修改」/ 启停预填；仅数字编号，只带类型与编号）。
  'output',
] as const;

/** 仅数字编号的引用类型（主机 / MCP 服务器 / 产出；slug 形态不进入运行输入与提示）。 */
const NUMERIC_ONLY_REFERENCE_TYPES: readonly string[] = ['host', 'mcp_server', 'output'];

interface ReferenceLookupDeps {
  findAggregateById?: (id: number) => { id: unknown } | null | undefined;
  findSubscriptionById?: (id: unknown) => { name: string } | null | undefined;
}

function referenceExists(
  db: Parameters<typeof getConversation>[0],
  type: string,
  id: string,
  deps: ReferenceLookupDeps,
): boolean {
  const numeric = /^\d{1,12}$/.test(id) ? Number(id) : null;
  try {
    switch (type as (typeof REFERENCE_TYPES)[number]) {
      case 'resource':
        return Boolean(findResourceRow(db, numeric ?? id));
      case 'aggregate':
        return Boolean(numeric !== null && deps.findAggregateById?.(numeric));
      case 'subscription':
        return Boolean(deps.findSubscriptionById?.(id));
      case 'monitor':
        return Boolean(numeric !== null && getMonitorRow(db, numeric));
      case 'maintenance_window':
        return Boolean(numeric !== null && findWindowRow(db, numeric));
      case 'status_event':
        return Boolean(
          numeric !== null &&
          db.prepare('SELECT 1 FROM status_page_events WHERE id = ?').get(numeric),
        );
      case 'trigger':
        // R4（批次 3）：按数字查触发器行（已删即 invalid_reference——AC-02-4）。
        return Boolean(
          numeric !== null &&
          db.prepare('SELECT 1 FROM ai_workbench_triggers WHERE id = ?').get(numeric),
        );
      case 'host':
        return Boolean(
          numeric !== null && db.prepare('SELECT 1 FROM hosts WHERE id = ?').get(numeric),
        );
      case 'mcp_server':
        return Boolean(
          numeric !== null && db.prepare('SELECT 1 FROM mcp_servers WHERE id = ?').get(numeric),
        );
      case 'output':
        // Phase 3 批 3：按数字查产出行存在性（不读取标题 / 定义 / 正文 / 投递配置）。
        return Boolean(
          numeric !== null &&
          db.prepare('SELECT 1 FROM ai_workbench_outputs WHERE id = ?').get(numeric),
        );
      default:
        return false;
    }
  } catch {
    return false;
  }
}

/** 校验引用：类型白名单 + id 形状 + 存在性；非法返回错误短语（进入 422）。 */
export function validateReferences(
  db: Parameters<typeof getConversation>[0],
  references: Array<{ type: string; id: string }> | undefined,
  deps: ReferenceLookupDeps,
): string | null {
  if (!references?.length) return null;
  for (const ref of references.slice(0, 5)) {
    if (!(REFERENCE_TYPES as readonly string[]).includes(ref.type)) return 'invalid_reference';
    if (!/^[A-Za-z0-9_.:-]{1,64}$/.test(ref.id)) return 'invalid_reference';
    if (NUMERIC_ONLY_REFERENCE_TYPES.includes(ref.type) && !/^[1-9][0-9]{0,11}$/.test(ref.id)) {
      return 'invalid_reference';
    }
    if (!referenceExists(db, ref.type, ref.id, deps)) return 'invalid_reference';
  }
  return null;
}

function conversationBudgetBlock(
  ctx: RuntimeContext,
  agent: { id: number; budget_policy: string },
  input: StartRunInput,
): StartRunResult | null {
  return checkConversationAgentBudget({
    db: ctx.db,
    audit: ctx.audit,
    warn: ctx.warn,
    now: ctx.now(),
    agentId: agent.id,
    budgetPolicy: agent.budget_policy,
    request: input.request,
  });
}

function mergeExternalTools(
  ctx: RuntimeContext,
  agent: { id: number },
  conversationId: number,
  baseAllowed: string[],
  capabilities: Array<{ tool_name: unknown }>,
) {
  if (!ctx.resolveExternalTools || conversationId <= 0) {
    return { allowedTools: [] as string[], toolDefinitions: [], readCount: 0 };
  }
  const existingNames = new Set<string>([
    ...baseAllowed,
    ...capabilities.map((row) => String(row.tool_name)),
  ]);
  return ctx.resolveExternalTools({ agentId: agent.id, agentEnabled: true, existingNames });
}

/** 发起前同步准备：会话 → 频率 → 角色 → 配置 → 预算 → 工具 → 名额（占用后无 await）。 */
function planStart(
  ctx: RuntimeContext,
  limiter: SendRateLimiter,
  input: StartRunInput,
): PlanResult {
  if (!getConversation(ctx.db, input.conversationId))
    return { ok: false, result: { error: 'conversation_missing' } };
  const limited = limiter.hit(input.conversationId);
  if (limited) return { ok: false, result: { error: 'rate_limited', detail: limited } };
  // 会话内串行：先于名额占用判定（部分唯一索引在插入时兜底，T5-04-2）。
  if (getRunningRunByConversation(ctx.db, input.conversationId)) {
    return { ok: false, result: { error: 'session_active' } };
  }
  const referenceError = validateReferences(ctx.db, input.references, {
    findAggregateById: ctx.findAggregateById,
    findSubscriptionById: ctx.findSubscriptionById,
  });
  if (referenceError) return { ok: false, result: { error: referenceError as StartRunError } };
  const resolved = resolveAgent(ctx.db, input.agent, input.input);
  if ('error' in resolved) return { ok: false, result: { error: 'agent_missing' } };
  const { agent, reason } = resolved;
  const ai = ctx.readAiConfig();
  if (!ai.apiKey || !ai.model) return { ok: false, result: { error: 'ai_not_configured' } };
  const budget = resolveBudget(agent.budget_policy);
  const budgetBlocked = conversationBudgetBlock(ctx, agent, input);
  if (budgetBlocked) return { ok: false, result: budgetBlocked };
  const policy = parseToolPolicy(agent.tool_policy);
  // 可见性接入（HR1 + 批次 3）：只读按「策略 ∩ 可见性」，写/删除按显式允许清单（T12-05）。
  const capabilities = selectAgentCapabilities(ctx.db, agent.name, policy);
  const slot = ctx.slots.acquire(agent.id);
  if (!slot.ok) {
    return {
      ok: false,
      result: { error: 'run_concurrency_exceeded', current: slot.current, limit: slot.limit },
    };
  }
  const baseAllowed = visibleToolNames(policy, capabilities);
  const baseDefinitions = buildToolDefinitions(capabilities);
  // Phase 4 批 7（Q-11）：独立外部解析器仅在会话运行（conversation_id 非空）合入。
  const external = mergeExternalTools(ctx, agent, input.conversationId, baseAllowed, capabilities);
  return {
    ok: true,
    now: ctx.now(),
    plan: {
      agent,
      reason,
      config: { model: ai.model, configured: true },
      budget,
      allowedTools: [...baseAllowed, ...external.allowedTools],
      toolDefinitions: [...baseDefinitions, ...external.toolDefinitions],
      // A7 修复：安全块文案按角色可见工具 risk 分布分支（无写=只读文案不变；有写=提案分支）。
      toolRiskMix: {
        read: capabilities.filter((row) => row.risk === 'read').length + external.readCount,
        write: capabilities.filter((row) => row.risk !== 'read').length,
      },
      hasExternalTools: external.allowedTools.length > 0,
      release: slot.release,
    },
  };
}

/** 创建运行行与用户消息；任何失败归还名额（运行行已建时按 failed 收尾）。 */
function persistStart(
  ctx: RuntimeContext,
  finalize: Finalize,
  input: StartRunInput,
  plan: StartPlan,
  now: number,
): { ok: true; run: RunRow } | { ok: false; result: StartRunResult } {
  const cleanInput = sanitizeString(input.input);
  const run = insertRunningRun(ctx.db, {
    conversationId: input.conversationId,
    agentId: plan.agent.id,
    agentReason: plan.reason,
    input: cleanInput.slice(0, MESSAGE_MAX_CHARS) || '[空]',
    title: cleanInput.slice(0, TITLE_MAX_CHARS),
    model: plan.agent.model_override || plan.config.model,
    startedBy: input.request.username,
    now,
  });
  if (!run) {
    plan.release();
    return { ok: false, result: { error: 'session_active' } };
  }
  try {
    insertMessage(ctx.db, {
      conversationId: input.conversationId,
      runId: run.id,
      role: 'user',
      content: input.input,
      meta: input.references?.length
        ? JSON.stringify({ references: input.references.slice(0, 5) })
        : null,
      now,
    });
    ctx.db
      .prepare('UPDATE ai_workbench_conversations SET title = ? WHERE id = ? AND title = ?')
      .run(run.title, input.conversationId, '');
  } catch {
    plan.release();
    finalize(run, null, {
      status: 'failed',
      reason: 'internal',
      error: ERROR_MESSAGES.internalFailure,
    });
    return { ok: false, result: { error: 'conflict' } };
  }
  return { ok: true, run };
}

function userContentOf(input: StartRunInput): string {
  if (!input.references?.length) return input.input;
  const refs = input.references.slice(0, 5).map((ref) => ({ type: ref.type, id: ref.id }));
  return `${input.input}\n\n【用户显式引用的对象】${JSON.stringify(refs)}`;
}

/**
 * 主循环入口：时长定时器 → 轮次循环 → 统一收尾；返回最终回答（触发器来源运行复用本入口，
 * Phase 2 批 2 返工：会话链与触发器链共用同一轮次 / 预算 / 收尾实现）。任何异常都向上抛
 * （发起方 catch-all 归入 outcomeOfError 收尾——会话链 launchRun / 触发器链 runner 同口径）。
 */
export async function executeRun(
  ctx: RuntimeContext,
  live: LiveRun,
  prep: RunPreparation,
  finalize: Finalize,
): Promise<FinalAnswer> {
  const run = { id: live.runId } as RunRow;
  live.timer = setTimeout(() => {
    try {
      finalize(run, live, {
        status: 'budget_exceeded',
        exceeded: ['durationSeconds'],
        error: budgetMessage(live, ['durationSeconds']),
      });
    } catch {
      /* 定时器回调不得抛出 */
    }
  }, live.budget.durationSeconds * 1000);
  live.timer.unref();
  const final = await runRounds(ctx, live, prep);
  finalize(run, live, {
    status: 'completed',
    reason: final.kind === 'clarification' ? 'clarification' : 'completed',
    final,
  });
  return final;
}

function startedEvent(
  live: LiveRun,
  run: RunRow,
  reason: 'auto' | 'specified',
): Record<string, unknown> {
  return {
    runId: run.id,
    agentId: live.agentId,
    agentReason: reason,
    model: run.model,
    budget: {
      rounds: live.budget.rounds,
      toolCalls: live.budget.toolCalls,
      durationSeconds: live.budget.durationSeconds,
      maxTokens: live.budget.maxTokens,
    },
  };
}

/** 启动：登记 live → run.started 事件 → 开始审计 → 后台主循环（catch-all + finally 清理）。 */
function prepareLoop(ctx: RuntimeContext, input: StartRunInput, plan: StartPlan): RunPreparation {
  const history = listMessages(ctx.db, input.conversationId)
    .slice(0, -1)
    .map((row) => ({ role: row.role, content: row.content }));
  return {
    agentPrompt: plan.agent.system_prompt,
    history,
    userContent: userContentOf(input),
    allowedTools: plan.allowedTools,
    toolDefinitions: plan.toolDefinitions,
    toolRiskMix: plan.toolRiskMix,
    hasExternalTools: plan.hasExternalTools,
  };
}

/** run.started 事件失败返回 false（发起方按 conflict 收尾）。 */
function emitStarted(ctx: RuntimeContext, run: RunRow, live: LiveRun, plan: StartPlan): boolean {
  try {
    emit(ctx, live, 'run.started', startedEvent(live, run, plan.reason));
    return true;
  } catch {
    return false;
  }
}

function startAudit(
  ctx: RuntimeContext,
  run: RunRow,
  live: LiveRun,
  plan: StartPlan,
  input: StartRunInput,
): void {
  const started = writeRunAudit(
    ctx.audit,
    'ai.run.started',
    run,
    { agentId: live.agentId, agentReason: plan.reason, model: run.model },
    run.started_by,
    input.request,
  );
  if (!started) ctx.warn('ai.run 审计写入失败', { runId: run.id, action: 'ai.run.started' });
}

export function launchRun(
  ctx: RuntimeContext,
  hooks: {
    liveRuns: Map<number, LiveRun>;
    finalize: Finalize;
    cleanup: (live: LiveRun) => void;
  },
  input: StartRunInput,
  run: RunRow,
  live: LiveRun,
  plan: StartPlan,
): StartRunResult {
  const { liveRuns, finalize, cleanup } = hooks;
  liveRuns.set(run.id, live);
  const prep = prepareLoop(ctx, input, plan);
  if (!emitStarted(ctx, run, live, plan)) {
    cleanup(live);
    finalize(run, null, {
      status: 'failed',
      reason: 'internal',
      error: ERROR_MESSAGES.internalFailure,
    });
    return { error: 'conflict' };
  }
  startAudit(ctx, run, live, plan, input);
  void executeRun(ctx, live, prep, finalize)
    .catch((err: unknown) => {
      // 整体收口（HR4）：处理器内任何一步（含告警本身）抛错都不产生未处理的拒绝。
      try {
        if (!(err instanceof Error && /AbortError|已中止/.test(err.name + err.message))) {
          ctx.warn('ai.run 运行异常', errorFields(run.id, err));
        }
      } catch {
        /* 告警通道失败不阻断收尾 */
      }
      try {
        finalize(run, live, outcomeOfError(err, live));
      } catch (err2: unknown) {
        try {
          ctx.warn('ai.run 收尾异常', errorFields(run.id, err2));
        } catch {
          /* 告警通道失败：终态已尽力落库 */
        }
      }
    })
    .finally(() => {
      try {
        cleanup(live);
      } catch {
        /* 清理失败不产生未处理的拒绝 */
      }
    });
  return { run };
}

export { planStart, persistStart };
export type { StartPlan };

/** 告警字段：只记异常名与截断后的自身文案（固定类别错误不含上游正文），不记对话内容。 */
function errorFields(runId: number, err: unknown): Record<string, unknown> {
  const view = err as { name?: unknown; message?: unknown } | null | undefined;
  return {
    runId,
    name: String(view?.name ?? ''),
    message: String(view?.message ?? '')
      .replace(/\s+/g, ' ')
      .slice(0, 120),
  };
}
