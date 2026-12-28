/*
 * 后台任务停止链基础设施（终审返工拆分自 tasks.ts 守 600 行上限；m9：STOP_KEYS
 * 纳入触发器调度任务，stopAll 一并停止事件 sink 与定时器）。
 */
import type { TaskContext } from './tasks.js';
import { stopAiTriggerSchedulerTask } from './tasks-trigger-scheduler.js';
import { clearTimer, setTimer } from './tasks-support.js';

export const STOP_KEYS = [
  'resource-sync',
  'version-retention',
  'aggregate-version-retention',
  'subscription-checks',
  'subscription-reconcile',
  'book-source-checks',
  'tvbox-checks',
  'host-retention',
  'host-alerts',
  'monitor-scheduler',
  'monitor-retention',
  'status-event-retention',
  'cert-notices',
  'mcp-patrol',
  'aggregate-expiry',
  'holiday-refresh',
  'log-retention',
  'backup-auto',
  'ai-sampling-retention',
  'ai-workbench-retention',
  'trust-proxy',
  'ai-trigger-scheduler',
];

export function stopTask(ctx: TaskContext, name: string): void {
  ctx.stopped.add(name);
  clearTimer(ctx, name);
}

export function trackTimer(ctx: TaskContext, name: string, timer: NodeJS.Timeout): void {
  if (ctx.stopped.has(name)) {
    clearInterval(timer);
    clearTimeout(timer);
    return;
  }
  setTimer(ctx, name, timer);
}

export function stopAllTasks(ctx: TaskContext): void {
  for (const name of STOP_KEYS) stopTask(ctx, name);
  // m9 终审返工：停止链纳入触发器调度（摘事件 sink + 清调度定时器）。
  stopAiTriggerSchedulerTask();
  for (const key of [...ctx.timers.keys()]) clearTimer(ctx, key);
  if (!ctx.abort.signal.aborted) ctx.abort.abort();
}
