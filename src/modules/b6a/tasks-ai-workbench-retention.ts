/*
 * AI 保留清理类后台任务（批次 4 T21-04，从 tasks.ts 拆出满足文件行数上限）：
 * - AI 工作台保留清理：周期/批量常量、单轮清理（runAiWorkbenchRetentionCycle，导出供单测）、
 *   启动注册（startAiWorkbenchRetention：启动先跑一次，此后每 6 小时，定时器 unref）；
 * - AI 采样保留清理（startAiSamplingRetention）同属 AI 保留清理族，一并搬运；逻辑逐字不变。
 * 停止链仍由 tasks.ts 的 STOP_KEYS（'ai-workbench-retention' / 'ai-sampling-retention'）统一驱动。
 */
import { errText } from '../../infra/logger.js';
import {
  clampRetentionDays,
  type WorkbenchRetentionCounts,
} from '../ai-workbench/runtime/retention-rows.js';
import { AI_WORKBENCH_RETENTION_DAYS_DEFAULT } from '../settings/core/constants.js';
import { HOUR, guarded, scheduleInitial, setTimer, taskStopped } from './tasks-support.js';
import type { BackgroundServices, TaskContext } from './tasks.js';

type Err = { message?: unknown } | null | undefined;

/** AI 工作台保留清理周期（批次 4 T21-04）：启动后台先跑一次，此后每 6 小时。 */
export const AI_WORKBENCH_RETENTION_INTERVAL_MS = 6 * HOUR;
/** 每轮每类删除上限（调用方传入批量上限的取值；钳制在清理入口再做一次）。 */
export const AI_WORKBENCH_RETENTION_BATCH_LIMIT = 500;
/** 启动后首次清理延迟：不阻塞 listen（launchBackgroundTasks 在监听之后）。 */
const AI_WORKBENCH_RETENTION_INITIAL_DELAY_MS = 15_000;

/** 保留清理任务上下文视图（TaskContext 的结构子集，便于单测构造）。 */
interface AiWorkbenchRetentionCtx {
  services: Partial<BackgroundServices>;
  log: { warn: (message: string, fields?: Record<string, unknown>) => void };
}

/** 保留期读取（每轮从设置读取，修改后下一轮生效）；服务缺失/抛错回落默认 90 并再次钳制。 */
function aiWorkbenchRetentionDaysOf(ctx: AiWorkbenchRetentionCtx): number {
  try {
    return clampRetentionDays(ctx.services?.settingsService?.readAiWorkbenchRetentionDays?.());
  } catch {
    return AI_WORKBENCH_RETENTION_DAYS_DEFAULT;
  }
}

function writeRetentionAudit(ctx: AiWorkbenchRetentionCtx, counts: WorkbenchRetentionCounts): void {
  // 每轮恰一条汇总审计（T21-04）：detail 只记各类条数，不记任何内容或 id。
  try {
    ctx.services?.auditWriter?.write?.({
      action: 'ai.retention.cleaned',
      targetType: 'ai_workbench',
      targetId: null,
      targetName: 'AI 工作台保留清理',
      username: 'system',
      detail: { ...counts },
    });
  } catch {
    /* 审计失败不影响清理结果 */
  }
}

function zeroCounts(): WorkbenchRetentionCounts {
  return { cancelled: 0, proposals: 0, events: 0, runs: 0, messages: 0, conversations: 0 };
}

/** 一轮 AI 工作台保留清理（导出供单测注入；同步执行，失败由调用方告警）。 */
export function runAiWorkbenchRetentionCycle(
  ctx: AiWorkbenchRetentionCtx,
): WorkbenchRetentionCounts {
  const clean = ctx.services?.aiWorkbench?.cleanRetention;
  if (typeof clean !== 'function') return zeroCounts();
  const counts = clean.call(ctx.services.aiWorkbench, {
    retentionDays: aiWorkbenchRetentionDaysOf(ctx),
    batchLimit: AI_WORKBENCH_RETENTION_BATCH_LIMIT,
  });
  const safe: WorkbenchRetentionCounts = {
    cancelled: Number(counts?.cancelled) || 0,
    proposals: Number(counts?.proposals) || 0,
    events: Number(counts?.events) || 0,
    runs: Number(counts?.runs) || 0,
    messages: Number(counts?.messages) || 0,
    conversations: Number(counts?.conversations) || 0,
  };
  writeRetentionAudit(ctx, safe);
  return safe;
}

export function startAiWorkbenchRetention(ctx: TaskContext): void {
  if (ctx.stopped.has('ai-workbench-retention')) return;
  const service = ctx.services?.aiWorkbench;
  if (!service || typeof service.cleanRetention !== 'function') return;
  let running = false;
  const run = () => {
    if (running || taskStopped(ctx, 'ai-workbench-retention')) return;
    running = true;
    try {
      runAiWorkbenchRetentionCycle(ctx);
    } catch (err) {
      ctx.log.warn('AI 工作台保留清理失败', { error: errText(err as Err) });
    } finally {
      running = false;
    }
  };
  // 启动后台先跑一次再按周期（T21-04）；定时器 unref（setTimer）且关闭链清除（STOP_KEYS）。
  scheduleInitial(
    ctx,
    'ai-workbench-retention',
    () => void guarded(ctx, 'AI 工作台保留清理', run),
    AI_WORKBENCH_RETENTION_INITIAL_DELAY_MS,
  );
  setTimer(
    ctx,
    'ai-workbench-retention',
    setInterval(
      () => void guarded(ctx, 'AI 工作台保留清理', run),
      AI_WORKBENCH_RETENTION_INTERVAL_MS,
    ),
  );
}

export function startAiSamplingRetention(ctx: TaskContext): void {
  if (ctx.stopped.has('ai-sampling-retention')) return;
  const service = ctx.services?.b5a?.sampling;
  if (!service || typeof service.runRetention !== 'function') return;
  const run = () => service.runRetention();
  // 启动即清理一次；之后每小时（失败只 warn，不影响其他保留任务与请求路径）。
  guarded(ctx, 'AI 采样保留清理', run);
  setTimer(
    ctx,
    'ai-sampling-retention',
    setInterval(() => guarded(ctx, 'AI 采样保留清理', run), HOUR),
  );
}
