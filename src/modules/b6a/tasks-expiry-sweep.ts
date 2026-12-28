/*
 * 聚合到期扫描任务（自 tasks.ts 迁出以守 600 行上限；行为不变）。
 * 只经 tasks-support / expiry-notices 缝隙运行；导出 cycle 供单测直接注入 now/dispatch。
 */
import { errText } from '../../infra/logger.js';
type Err = { message?: unknown } | null | undefined;
import { guarded, setTimer, taskStopped } from './tasks-support.js';
import type { TaskContext } from './tasks.js';
import {
  expireAggregateRows,
  runAggregateExpiredNotices,
  runAggregateExpiringNotices,
} from './expiry-notices.js';

function reminderDaysOf(ctx: TaskContext): unknown {
  try {
    return ctx.services?.settingsService?.readAggregateExpiryReminderDays?.();
  } catch {
    return undefined;
  }
}

/** 一轮到期提醒 + 到期停用扫描；导出供单测直接注入 now/dispatch。 */
export function runAggregateExpiryCycle(
  ctx: TaskContext,
  now = Number(ctx.clock?.() ?? Date.now()),
): void {
  runAggregateExpiringNotices({
    db: ctx.db,
    dispatch: ctx.dispatch,
    nowMs: now,
    reminderDays: reminderDaysOf(ctx),
    log: ctx.log,
  });
  expireAggregateRows(ctx, 'aggregates', now);
  expireAggregateRows(ctx, 'mcp_aggregations', now);
  // 到期通知单 tick 最多 20 条（普通 + MCP 聚合共享额度），剩余留到下一轮（F-01）。
  runAggregateExpiredNotices({
    db: ctx.db,
    dispatch: ctx.dispatch,
    nowMs: now,
    log: ctx.log,
  });
}

export function startAggregateExpirySweeper(ctx: TaskContext): void {
  if (ctx.stopped.has('aggregate-expiry')) return;
  let running = false;
  const run = () => {
    if (running || taskStopped(ctx, 'aggregate-expiry')) return;
    running = true;
    try {
      runAggregateExpiryCycle(ctx);
    } catch (err) {
      ctx.log?.warn?.('聚合到期扫描失败', { error: errText(err as Err) });
    } finally {
      running = false;
    }
  };
  guarded(ctx, '聚合到期扫描', run);
  setTimer(
    ctx,
    'aggregate-expiry',
    setInterval(() => guarded(ctx, '聚合到期扫描', run), 15_000),
  );
}
