/*
 * 统一收尾（Phase 1 批次 2）：运行、中止、定时器、关闭链、删除会话五路共用同一入口。
 * - 条件更新（T8-02）：影响行数 0 即已被收尾，当前路径静默退出（不写审计、不发事件、不落消息）；
 * - 收尾顺序：时长重算 → 条件更新 → 终态事件（run.status + run.done，先落库再推送）→ 消息 →
 *   审计 → 释放名额 / 清定时器 / 取消在途 → 关流；逐步 try，任何一步失败不阻断其余步骤（T5-07 / T8-01）；
 * - 审计 detail 只记维度与数值；审计写入失败走告警通道（T5-07-3）；
 * - 错误只按类别映射为固定文案（T9-02）。
 */
import {
  BUDGET_DIMENSION_LABELS,
  ERROR_MESSAGES,
  MESSAGE_MAX_CHARS,
  type BudgetSnapshot,
  type RunStatus,
} from './constants.js';
import {
  emitTerminalEvents,
  getRun,
  listRunEvents,
  setRunEventCursor,
  transitionRunningRun,
  writeRunAudit,
  type RunRow,
  type TransitionFields,
} from './store.js';
import { insertMessage } from './conversations.js';
import { formatEventFrame } from './event-bus.js';
import type { LiveRun } from './run-state.js';
import {
  BudgetExceededError,
  ModelTimeoutError,
  RunAbortedError,
  ToolFailureLimitError,
  ToolTimeoutError,
  ToolsUnsupportedError,
  UpstreamUnavailableError,
} from './types.js';
import type { Finalize, Outcome, RuntimeContext } from './types.js';

export function outcomeOfError(err: unknown, live: LiveRun | null = null): Outcome {
  if (err instanceof BudgetExceededError) {
    const error = live ? budgetMessage(live, err.exceeded, err.current) : err.message;
    return { status: 'budget_exceeded', exceeded: err.exceeded, error };
  }
  if (err instanceof RunAbortedError) return { status: 'aborted', actor: 'system' };
  if (err instanceof ToolsUnsupportedError) {
    return {
      status: 'failed',
      reason: 'tools_unsupported',
      error: ERROR_MESSAGES.toolsUnsupported,
    };
  }
  if (err instanceof ModelTimeoutError) {
    return { status: 'failed', reason: 'model_timeout', error: ERROR_MESSAGES.upstreamUnavailable };
  }
  if (err instanceof ToolTimeoutError) {
    return {
      status: 'failed',
      reason: 'tool_timeout',
      error: ERROR_MESSAGES.toolFailure(err.tool),
    };
  }
  if (err instanceof ToolFailureLimitError) {
    return {
      status: 'failed',
      reason: 'tool_failure_limit',
      error: ERROR_MESSAGES.toolFailure(err.tool),
    };
  }
  if (err instanceof UpstreamUnavailableError) {
    return {
      status: 'failed',
      reason: 'upstream_unavailable',
      error: ERROR_MESSAGES.upstreamUnavailable,
    };
  }
  return { status: 'failed', reason: 'internal', error: ERROR_MESSAGES.internalFailure };
}

type Dimension = keyof BudgetSnapshot;

function usedOf(live: LiveRun, dimension: Dimension, now: number): number {
  if (dimension === 'durationSeconds') return Math.max(0, now - live.startedAt);
  if (dimension === 'maxTokens') return live.tokensIn + live.tokensOut;
  return live[dimension];
}

export function budgetUsageOf(
  live: LiveRun,
  exceeded: string[],
  now: number,
): Record<string, unknown> {
  const entry = (dimension: Dimension) => ({
    used: usedOf(live, dimension, now),
    limit: dimension === 'durationSeconds' ? live.budget[dimension] * 1000 : live.budget[dimension],
  });
  return {
    rounds: entry('rounds'),
    toolCalls: entry('toolCalls'),
    durationMs: entry('durationSeconds'),
    tokens: entry('maxTokens'),
    exceeded,
    estimated: live.usageEstimated,
  };
}

/** 固定句式「到达{维度}上限（{当前值}/{上限}）」，不带「已」（01 §4.2）。 */
export function budgetMessage(
  live: LiveRun,
  exceeded: string[],
  currentOverride: number | null = null,
): string {
  const dimension = (exceeded[0] ?? 'rounds') as Dimension;
  const measured = usedOf(live, dimension, live.startedAt + live.budget.durationSeconds * 1000);
  const current = Math.min(currentOverride ?? measured, live.budget[dimension]);
  const shown = dimension === 'durationSeconds' ? Math.ceil(current / 1000) : current;
  return ERROR_MESSAGES.budgetExceeded(
    BUDGET_DIMENSION_LABELS[dimension] ?? dimension,
    shown,
    live.budget[dimension],
  );
}

function transitionFields(
  final: Outcome,
  live: LiveRun | null,
  budgetUsage: string,
): TransitionFields {
  const summary = live
    ? JSON.stringify({
        relatedObjects: live.relatedObjects.size,
        checks: live.checksOk,
        toolCalls: live.toolCalls,
      })
    : undefined;
  // 轮次 / 工具次数以内存计数（先占后用）为准对齐落库列：run.done.usage 与 RunView.usage 据此不再恒 0。
  const usagePatch = live ? { rounds: live.rounds, toolCalls: live.toolCalls } : undefined;
  if (final.status === 'completed') {
    return {
      budgetUsage,
      interrupted: false,
      summary,
      usagePatch,
      diagnosis: final.final.diagnosis ? JSON.stringify(final.final.diagnosis) : null,
    };
  }
  return {
    error: final.status === 'aborted' ? ERROR_MESSAGES.aborted : final.error,
    budgetUsage,
    interrupted: Boolean(live && live.partial),
    summary,
    usagePatch,
  };
}

function terminalEventInput(final: Outcome): Parameters<typeof emitTerminalEvents>[2] {
  if (final.status === 'completed')
    return { status: 'completed', reason: final.reason, actor: 'model', error: '' };
  if (final.status === 'aborted') {
    return {
      status: 'aborted',
      reason: 'aborted',
      actor: final.actor,
      error: ERROR_MESSAGES.aborted,
    };
  }
  return { status: final.status, reason: final.status, actor: 'runtime', error: final.error };
}

/** 落消息：正常结束恰一条助手 / 澄清消息；非正常结束且已有部分输出时落一条带中断标记的助手消息。 */
function writeOutcomeMessages(
  ctx: RuntimeContext,
  run: RunRow,
  live: LiveRun | null,
  final: Outcome,
): void {
  const db = ctx.db;
  const now = ctx.now();
  // 触发器来源运行（Phase 2 批 2 返工）：无会话（conversationId=0），零消息表写入（AC-03）。
  if (live && live.conversationId <= 0) return;
  if (final.status === 'completed' && live) {
    const { final: answer } = final;
    const role = answer.kind === 'clarification' ? 'clarification' : 'assistant';
    const meta =
      answer.kind === 'clarification'
        ? JSON.stringify({ open: true, candidates: answer.candidates })
        : answer.diagnosis
          ? JSON.stringify({ diagnosis: answer.diagnosis })
          : null;
    insertMessage(db, {
      conversationId: live.conversationId,
      runId: run.id,
      role,
      content: answer.text,
      meta,
      now,
    });
    return;
  }
  if (live && live.partial) {
    insertMessage(db, {
      conversationId: live.conversationId,
      runId: run.id,
      role: 'assistant',
      content: live.partial.slice(0, MESSAGE_MAX_CHARS),
      meta: JSON.stringify({ interrupted: true, reason: final.status }),
      interrupted: true,
      now,
    });
  }
}

function recheckDuration(ctx: RuntimeContext, live: LiveRun | null, outcome: Outcome): Outcome {
  if (
    live &&
    outcome.status !== 'aborted' &&
    ctx.now() - live.startedAt >= live.budget.durationSeconds * 1000
  ) {
    return {
      status: 'budget_exceeded',
      exceeded: ['durationSeconds'],
      error: budgetMessage(live, ['durationSeconds']),
    };
  }
  return outcome;
}

function publishTerminalEvents(ctx: RuntimeContext, runId: number, afterSeq: number): void {
  for (const row of listRunEvents(ctx.db, runId, afterSeq))
    ctx.bus.publish(runId, formatEventFrame(row));
}

function auditDetail(
  final: Outcome,
  run: RunRow,
  exceeded: string[],
  budgetUsage: string,
): Record<string, unknown> {
  return {
    reason: final.status === 'completed' ? final.reason : final.status,
    agentId: run.agent_id,
    model: run.model,
    ...(final.status === 'budget_exceeded' ? { exceeded, budget: JSON.parse(budgetUsage) } : {}),
    ...(final.status === 'aborted' ? { actor: final.actor } : {}),
  };
}

/** 构造收尾单入口（纯函数式闭包，不持有运行状态）。 */
export function createFinalize(ctx: RuntimeContext): Finalize {
  const db = ctx.db;
  return (run, live, outcome) => {
    const final = recheckDuration(ctx, live, outcome);
    const now = ctx.now();
    const exceeded = final.status === 'budget_exceeded' ? final.exceeded : [];
    const budgetUsage = live
      ? JSON.stringify(budgetUsageOf(live, exceeded, now))
      : JSON.stringify({ exceeded });
    const applied = transitionRunningRun(
      db,
      run.id,
      final.status as RunStatus,
      transitionFields(final, live, budgetUsage),
      now,
    );
    if (!applied) return false;
    const afterSeq = Math.max(0, live?.seq ?? 0);
    try {
      emitTerminalEvents(
        db,
        getRun(db, run.id) ?? run,
        terminalEventInput(final),
        budgetUsage,
        now,
      );
      publishTerminalEvents(ctx, run.id, afterSeq);
      setRunEventCursor(db, run.id);
    } catch {
      ctx.warn('ai.run 终态事件写入失败', { runId: run.id, status: final.status });
    }
    try {
      writeOutcomeMessages(ctx, run, live, final);
    } catch {
      ctx.warn('ai.run 消息落库失败', { runId: run.id, status: final.status });
    }
    const action = `ai.run.${final.status}`;
    if (
      !writeRunAudit(
        ctx.audit,
        action,
        run,
        auditDetail(final, run, exceeded, budgetUsage),
        run.started_by,
      )
    ) {
      ctx.warn('ai.run 审计写入失败', { runId: run.id, action });
    }
    if (live) {
      if (live.timer) clearTimeout(live.timer);
      live.timer = null;
      live.finished = true;
      live.controller.abort();
      // 运行进入终态即释放名额（幂等；主循环退出后的 cleanup 再调一次无害）。
      live.release();
    }
    ctx.bus.finish(run.id);
    return true;
  };
}
