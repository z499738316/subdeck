/*
 * 运行编排（Phase 1 批次 2）：运行时对象（发起 / 中止 / 删除会话 / 启动收敛 / 关闭链）。
 * - 名额同步占用、创建失败路径归还（T5-04）；会话内串行由部分唯一索引兜底；
 * - 收尾单入口见 run-finalize.ts；发起与主循环入口见 run-launch.ts；
 * - 中止接口：条件更新后立即返回，不等待在途调用（T8-03-3）；SSE 断开不等于中止；
 * - 关闭链预算 RUNTIME_CLOSE_BUDGET_MS（小于既有 5 秒清理预算）。
 */
import { ERROR_MESSAGES, RUNTIME_CLOSE_BUDGET_MS } from './constants.js';
import { getRun } from './store.js';
import { createFinalize } from './run-finalize.js';
import { launchRun, persistStart, planStart } from './run-launch.js';
import { convergeRunningRuns, deleteConversationData } from './maintenance.js';
import { createSendRateLimiter } from './rate-limiter.js';
import type { LiveRun } from './run-state.js';
import type { AiWorkbenchRuntime, Finalize, RuntimeContext, StartRunInput } from './types.js';
import type { PlatformDatabase } from '../../../types/db.js';

export { resolveBudget } from './agents.js';

function newLiveRun(
  input: StartRunInput,
  run: { id: number; model: string },
  budget: LiveRun['budget'],
  release: () => void,
  agentId: number,
  now: number,
  agentReason: LiveRun['agentReason'],
): LiveRun {
  return {
    runId: run.id,
    conversationId: input.conversationId,
    agentId,
    model: run.model,
    startedBy: input.request.username,
    controller: new AbortController(),
    release,
    seq: 0,
    partial: '',
    rounds: 0,
    toolCalls: 0,
    tokensIn: 0,
    tokensOut: 0,
    cost: 0,
    usageEstimated: false,
    budget,
    startedAt: now,
    timer: null,
    finished: false,
    failures: new Map(),
    relatedObjects: new Set(),
    checksOk: 0,
    agentReason,
  };
}

type LiveRuns = Map<number, LiveRun>;

/** 中止：条件更新后立即返回，不等待在途调用（T8-03-3）；终态运行返回 not_running（409）。 */
function abortRunWith(
  db: PlatformDatabase,
  finalize: Finalize,
  liveRuns: LiveRuns,
  runId: number,
  actor: 'user' | 'system',
) {
  const run = getRun(db, runId);
  if (!run) return 'missing' as const;
  return finalize(run, liveRuns.get(runId) ?? null, { status: 'aborted', actor })
    ? ('stopped' as const)
    : ('not_running' as const);
}

/** 删除会话：先把在途运行收尾（aborted，决定人为用户），再在同一事务内清除正文（T8-06）。 */
function deleteConversationWith(
  ctx: RuntimeContext,
  finalize: Finalize,
  liveRuns: LiveRuns,
  conversationId: number,
) {
  const running = ctx.db
    .prepare("SELECT id FROM ai_workbench_runs WHERE conversation_id = ? AND status = 'running'")
    .all(conversationId) as Array<{ id: number }>;
  for (const row of running) {
    const run = getRun(ctx.db, row.id);
    if (run) finalize(run, liveRuns.get(row.id) ?? null, { status: 'aborted', actor: 'user' });
  }
  return deleteConversationData(ctx.db, conversationId, ctx.now());
}

/**
 * 启动收敛：running → aborted（决定人为系统）；名额归零、流登记表清空。
 * 失败关闭（T5-04-3 / T8-05-3）：收敛后库中仍有 running 行即置 dirty 并告警，之后拒绝一切新运行
 * （startRun 返回 conflict），直到进程重启重新收敛；审计写入失败走告警通道。
 */
function convergeWith(ctx: RuntimeContext, state: RuntimeState): number {
  const count = convergeRunningRuns(ctx.db, ctx.audit, ctx.now(), ctx.warn);
  ctx.slots.reset();
  ctx.bus.closeAll();
  const left = ctx.db
    .prepare("SELECT COUNT(*) AS n FROM ai_workbench_runs WHERE status = 'running'")
    .get() as { n: number };
  if (Number(left.n) !== 0) {
    state.convergenceDirty = true;
    ctx.warn('启动收敛后仍存在 running 运行，拒绝新运行直至重启（失败关闭）', {
      count: Number(left.n),
    });
  }
  return count;
}

export interface RuntimeState {
  /** 启动收敛未完成（库中仍有 running）：拒绝新运行。 */
  convergenceDirty: boolean;
}

/** 关闭链：在途运行收尾为 aborted（决定人为系统）→ 关闭全部事件流 → 预算内等待主循环退出。 */
async function closeWith(
  ctx: RuntimeContext,
  finalize: Finalize,
  liveRuns: LiveRuns,
): Promise<void> {
  for (const live of [...liveRuns.values()]) {
    const run = getRun(ctx.db, live.runId);
    if (run) finalize(run, live, { status: 'aborted', actor: 'system' });
  }
  ctx.bus.closeAll();
  const deadline = Date.now() + RUNTIME_CLOSE_BUDGET_MS;
  while (liveRuns.size > 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

export function createRuntime(
  ctx: RuntimeContext,
  state: RuntimeState = { convergenceDirty: false },
): AiWorkbenchRuntime {
  const db = ctx.db;
  const liveRuns = new Map<number, LiveRun>();
  const limiter = createSendRateLimiter(ctx.now);
  const finalize = createFinalize(ctx);

  function cleanup(live: LiveRun): void {
    if (live.timer) clearTimeout(live.timer);
    live.timer = null;
    live.release();
    liveRuns.delete(live.runId);
    ctx.bus.finish(live.runId);
  }

  function startRun(input: StartRunInput) {
    if (state.convergenceDirty) {
      return { error: 'conflict' as const, detail: 'startup_convergence_incomplete' };
    }
    const planned = planStart(ctx, limiter, input);
    if (!planned.ok) return planned.result;
    const created = persistStart(ctx, finalize, input, planned.plan, planned.now);
    if (!created.ok) return created.result;
    const live = newLiveRun(
      input,
      created.run,
      planned.plan.budget,
      planned.plan.release,
      planned.plan.agent.id,
      planned.now,
      planned.plan.reason,
    );
    return launchRun(ctx, { liveRuns, finalize, cleanup }, input, created.run, live, planned.plan);
  }

  return {
    startRun,
    abortRun: (runId, actor) => abortRunWith(db, finalize, liveRuns, runId, actor),
    deleteConversation: (conversationId) =>
      deleteConversationWith(ctx, finalize, liveRuns, conversationId),
    converge: () => convergeWith(ctx, state),
    close: () => closeWith(ctx, finalize, liveRuns),
    liveCount: () => liveRuns.size,
    isConvergenceDirty: () => state.convergenceDirty,
    // M-1 终审返工：触发器来源 LiveRun 同一登记表——abortRun / converge / close 对其真实生效。
    registerTriggerLive: (live: LiveRun) => {
      liveRuns.set(live.runId, live);
    },
    unregisterTriggerLive: (runId: number) => {
      liveRuns.delete(runId);
    },
  };
}

export { ERROR_MESSAGES };
