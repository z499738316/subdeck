/*
 * 触发器来源运行的多轮执行桥（Phase 2 批 2 返工，AC-09 / T6-03~06）：
 * - 复用 Phase 1 会话链的同一轮次主循环（executeRun → runRounds）：轮次 / 工具 / 时长 / Token
 *   预算先占后用、用量入账（scope=workbench）、事件落库与收尾单入口全部同一实现（返工四-1）；
 * - 降权上下文全程生效：工具清单 = 只读 ∪ 非删除类路由写（degradedToolNames 过滤），
 *   分发层按运行行来源三判据强制（先于 allowlist），提案端口按来源再兜底（删除类 / 触发器四件拒）；
 * - 无会话：conversationId=0，零消息表写入（AC-03）；历史为空；提案 conversation_id 落库 null；
 * - 提案生成路径真实可达：模型调用非删除类写工具 → dispatcher → WriteToolPort.createProposal
 *   → 提案待审批（awaiting_approval），溯源 runId / 发起者 system；
 * - 审计序：ai.trigger.fired（launch）→ ai.run.started（本文件）→ ai.run.<终态>（finalize）。
 */
import { buildToolDefinitions, parseToolPolicy, resolveBudget } from '../runtime/agents.js';
import { getAgent, selectAgentCapabilities } from '../runtime/conversations.js';
import { createFinalize, outcomeOfError } from '../runtime/run-finalize.js';
import { executeRun } from '../runtime/run-launch.js';
import { emit, type LiveRun } from '../runtime/run-state.js';
import { getRun, writeRunAudit, type RunRow } from '../runtime/store.js';
import type { CapabilityRow } from '../runtime/conversations.js';
import type { AiWorkbenchRuntime, FinalAnswer, RuntimeContext } from '../runtime/types.js';
import type { RunPreparation } from '../runtime/run-loop.js';
import { degradedToolNames } from './launch.js';

/** AgentRow 最小视图（runtime/agents 的行形状；避免跨目录私有类型导出）。 */
interface TriggerAgentRow {
  id: number;
  name: string;
  system_prompt: string;
  model_override: string | null;
  tool_policy: string;
  budget_policy: string;
  enabled: number;
}

export interface TriggerRunnerInput {
  runId: number;
  agentId: number;
  model: string;
  renderedPrompt: string;
  /** 触发器独立名额池的释放回调（launch 持有；finalize 收尾时经 LiveRun 调用，幂等）。 */
  release: () => void;
  /**
   * 值班总结预设（批次 3，T-D-04）：true = 零工具（rows=[]、allowedTools/toolDefinitions
   * 空、风险配比零——分发层 assertInPolicy 即拒一切工具）+ 结构化输入（数据块独立成段，
   * 不经整体模板信封）。取自运行行/触发器行的可信字段（preset_key），由 launch 传入。
   */
  zeroTools?: boolean;
  /** 角色来源如实写入（澄清记录 c：配置固定角色 → specified；系统回落 → auto；缺省 specified）。 */
  agentReason?: 'specified' | 'auto';
}

export interface TriggerRunnerResult {
  status: 'completed' | 'failed' | 'budget_exceeded' | 'aborted';
  /** 最终回答文本（completed 才有；诊断结构化的 conclusion 即该文本）。 */
  summary: string;
  rounds: number;
  toolCalls: number;
}

/** 降权工具清单：角色可见能力 ∩ 降权判据（只读 + 非删除路由写，排除触发器四件）。 */
function degradedCapabilities(
  ctx: RuntimeContext,
  agentName: string,
  policy: string[],
): CapabilityRow[] {
  const visible = selectAgentCapabilities(ctx.db, agentName, policy) as CapabilityRow[];
  const allowed = new Set(degradedToolNames(visible as never));
  return visible.filter((row) => allowed.has(row.tool_name));
}

/** 构造触发器来源 LiveRun（无会话；release 直通 launch 名额池，幂等由 launch 保证）。 */
function buildLive(
  ctx: RuntimeContext,
  input: TriggerRunnerInput,
  agent: TriggerAgentRow,
  budget: ReturnType<typeof resolveBudget>,
): LiveRun {
  return {
    runId: input.runId,
    conversationId: 0,
    agentId: agent.id,
    model: input.model,
    startedBy: 'system',
    controller: new AbortController(),
    release: input.release,
    seq: 0,
    partial: '',
    rounds: 0,
    toolCalls: 0,
    tokensIn: 0,
    tokensOut: 0,
    cost: 0,
    usageEstimated: false,
    budget,
    startedAt: ctx.now(),
    timer: null,
    finished: false,
    failures: new Map(),
    relatedObjects: new Set(),
    checksOk: 0,
    agentReason: input.agentReason ?? 'specified',
  };
}

/** 运行准备（降权工具清单 → 允许集 / 工具定义 / 风险配比）。 */
function buildRunPreparation(
  agentRaw: TriggerAgentRow,
  rows: CapabilityRow[],
  renderedPrompt: string,
): RunPreparation {
  return {
    agentPrompt: agentRaw.system_prompt,
    history: [],
    userContent: renderedPrompt,
    allowedTools: rows.map((row) => row.tool_name),
    toolDefinitions: buildToolDefinitions(rows),
    toolRiskMix: {
      read: rows.filter((row) => row.risk === 'read').length,
      write: rows.filter((row) => row.risk !== 'read').length,
    },
  };
}

/** 运行异常收尾（与会话链 launchRun 同一口径：outcomeOfError 收尾，告警不含正文）。 */
function finalizeRunError(
  ctx: RuntimeContext,
  finalize: ReturnType<typeof createFinalize>,
  run: RunRow,
  live: LiveRun,
  runId: number,
  err: unknown,
): void {
  try {
    if (!(err instanceof Error && /AbortError|已中止/.test(err.name + err.message))) {
      ctx.warn('ai.run 运行异常', { runId, name: (err as Error)?.name ?? 'Error' });
    }
  } catch {
    /* 告警通道失败不阻断收尾 */
  }
  try {
    finalize(getRun(ctx.db, runId) ?? run, live, outcomeOfError(err, live));
  } catch (err2: unknown) {
    ctx.warn('ai.run 收尾异常', {
      runId,
      name: (err2 as Error)?.name ?? 'Error',
    });
  }
}

/** run.started 事件 + ai.run.started 审计（R2 审计序第二环；失败只告警不阻断主循环）。 */
function emitStarted(ctx: RuntimeContext, live: LiveRun, runId: number): void {
  emit(ctx, live, 'run.started', {
    runId,
    agentId: live.agentId,
    agentReason: live.agentReason,
    model: live.model,
    budget: {
      rounds: live.budget.rounds,
      toolCalls: live.budget.toolCalls,
      durationSeconds: live.budget.durationSeconds,
      maxTokens: live.budget.maxTokens,
    },
  });
  const run = getRun(ctx.db, runId);
  if (!run) return;
  if (
    !writeRunAudit(
      ctx.audit,
      'ai.run.started',
      run,
      {
        agentId: live.agentId,
        agentReason: live.agentReason,
        model: live.model,
      },
      run.started_by,
    )
  ) {
    ctx.warn('ai.run 审计写入失败', { runId, action: 'ai.run.started' });
  }
}

/**
 * 触发器来源运行的多轮执行入口（组合根经工作台服务端口调用；b6a 任务不直接触达运行时内部）。
 * 预算 / 中止 / 收尾与会话链同一实现；summary 取最终回答文本（诊断 conclusion）。
 */
export async function runTriggerRounds(
  ctx: RuntimeContext,
  input: TriggerRunnerInput,
  runtime?: AiWorkbenchRuntime,
): Promise<TriggerRunnerResult> {
  const finalize = createFinalize(ctx);
  const agentRaw = getAgent(ctx.db, input.agentId) as unknown as TriggerAgentRow | undefined;
  const run = getRun(ctx.db, input.runId);
  if (!agentRaw || !run) {
    finalize(run ?? ({ id: input.runId } as never), null, {
      status: 'failed',
      reason: 'internal',
      error: '触发器运行缺失角色或运行行',
    });
    input.release();
    return { status: 'failed', summary: '', rounds: 0, toolCalls: 0 };
  }
  const budget = resolveBudget(agentRaw.budget_policy);
  const policy = parseToolPolicy(agentRaw.tool_policy);
  // T-D-04（批次 3）：值班总结预设运行零工具（结构化强制）——rows=[] 使 allowedTools /
  // toolDefinitions / 风险配比全空，分发层 assertInPolicy 即拒一切工具。
  const rows =
    input.zeroTools === true
      ? ([] as CapabilityRow[])
      : degradedCapabilities(ctx, agentRaw.name, policy);
  const live = buildLive(ctx, input, agentRaw, budget);
  // M-1：登记进 runtime 同一表——管理员「停止」/ 关闭链对本运行真实生效。
  runtime?.registerTriggerLive(live);
  const prep = buildRunPreparation(agentRaw, rows, input.renderedPrompt);
  emitStarted(ctx, live, input.runId);
  let final: FinalAnswer | null = null;
  try {
    final = await executeRun(ctx, live, prep, finalize);
  } catch (err: unknown) {
    finalizeRunError(ctx, finalize, run, live, input.runId, err);
  }
  runtime?.unregisterTriggerLive(input.runId);
  const after = getRun(ctx.db, input.runId);
  const status = (after?.status as TriggerRunnerResult['status'] | undefined) ?? 'failed';
  const summary = final && final.kind === 'answer' ? final.text : after?.summary_json ? '' : '';
  return { status, summary, rounds: live.rounds, toolCalls: live.toolCalls };
}
