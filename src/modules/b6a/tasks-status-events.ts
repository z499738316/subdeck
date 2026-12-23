/*
 * 状态页事件保留清理（AC-01）：已恢复事件自恢复时间起保留 90 天，
 * 更新时间线一并删（存取层逐行事务先删子表再删主表，不留孤儿行）；
 * 进行中（调查中/已定位/监控中）与恢复时间缺失/非法的行一律不删。
 */
import { pruneResolvedEvents } from '../b4/status-events/store.js';
import { DAY, daily, iso, retentionNow } from './tasks-support.js';

interface RetentionContext {
  db: Parameters<typeof pruneResolvedEvents>[0];
  clock?: () => number;
  log?: { warn?: (message: string, fields?: Record<string, unknown>) => void } | null;
}

/** 保留期固定 90 天，不做配置项（与访问日志、通知去重状态、TVBox 体检结果同档）。 */
export const STATUS_EVENT_RETENTION_DAYS = 90;

/** 一轮清理：失败只记告警，不阻塞启动、不影响其他表的清理。 */
export function runStatusEventRetentionCycle(ctx: RetentionContext): number {
  const now = retentionNow(ctx);
  const cutoff = iso(now - STATUS_EVENT_RETENTION_DAYS * DAY);
  try {
    return pruneResolvedEvents(ctx.db, cutoff);
  } catch (err) {
    const error = err as { name?: unknown; code?: unknown } | null | undefined;
    ctx.log?.warn?.('status_page_events 保留清理失败', { name: error?.name, code: error?.code });
    return 0;
  }
}

interface StartContext {
  timers: Map<string, NodeJS.Timeout>;
  stopped: Set<string>;
  log: { warn: (message: string, fields?: Record<string, unknown>) => void };
}

/** 随既有 daily 调度每天一轮：状态页事件是低频运营数据，无独立 interval。 */
export function startStatusEventRetention(ctx: StartContext & RetentionContext): void {
  if (ctx.stopped.has('status-event-retention')) return;
  daily(ctx, 'status-event-retention', () => {
    runStatusEventRetentionCycle(ctx);
  });
}
