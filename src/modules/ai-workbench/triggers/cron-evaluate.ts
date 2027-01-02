/*
 * cron 分支求值与发起（终审返工拆分，T-S-01/02 / R6）：
 * 游标窗口求值 fail-closed（T-S-02）→ 逐层限制（单触发器日上限 → 全局日上限 →
 * 全局最小间隔）→ 条件更新仲裁（防重，M-4 时序：限制全过后才仲裁）→ 发起。
 * 评估游标（进程内单调不减）由 scheduler.ts 持有并注入。
 */
import { nextFireTime, validateCronSchedule } from './cron-schedule.js';
import {
  GLOBAL_DAILY_TRIGGER_LIMIT,
  GLOBAL_MIN_INTERVAL_SECONDS,
  triggerDailyRunLimitOf,
  triggerRunsToday,
  triggerRunsTodayFor,
} from './limits.js';
import { digestPeriodOf } from './digest.js';
import { renderDigestAggregate, aggregateDigest } from './digest.js';
import { notifyAdminOnce } from './limit-notice.js';
import { launchSafe } from './trigger-launch-helpers.js';
import type { SchedulerDeps } from './scheduler.js';

/** cron 触发行最小视图（与 scheduler.ts TriggerRowLite 对齐）。 */
export interface CronTriggerRowLite {
  id: number;
  name: string;
  type: string;
  schedule: string | null;
  delivery: string;
  prompt_template: string;
  agent_id: number | null;
  preset_key?: string | null;
}

/**
 * cron 运行输入（批次 3，T-D-05(c)；B-2 终审修复拆分）：值班总结预设 = 库内模板
 * （promptTemplate，供发起闸门逐字比较）+ 独立聚合数据块（dataBlock，单独成信封，
 * 不经整体模板信封）；普通触发器 = 模板原样、dataBlock 为空。
 */
function cronDataBlockOf(deps: SchedulerDeps, row: CronTriggerRowLite, now: number): string {
  const period = digestPeriodOf(row.preset_key ?? null);
  if (!period) return '';
  const aggregate = aggregateDigest(deps.db, period, now);
  return renderDigestAggregate(aggregate, period, now);
}

/** 评估游标访问缝（scheduler.ts 持有，进程内单调不减）。 */
export interface EvalCursorStore {
  get(id: number): number | undefined;
  set(id: number, at: number): void;
}

/** 游标窗口 (lastEval, now] 内首个未评估过的触发点；无点返回 null（01 §5.1）。 */
export function nextCronFireMs(schedule: string, lastEval: number, now: number): number | null {
  let cursor = lastEval > 0 ? lastEval : now;
  for (let i = 0; i < 8; i += 1) {
    const at = nextFireTime(schedule, new Date(cursor - 1));
    if (!at) break;
    const ms = at.getTime();
    if (ms > now) break; // 超出窗口右端（不补未来的点）
    if (ms > lastEval) return ms;
    cursor = ms + 1; // 本轮已评估过的点：跳过（+1 防同点死循环），找下一个
  }
  return null;
}

/**
 * cron 逐层判定与发起（M-4 终审返工：限制先全过、条件更新仲裁最后——被挡下的到点
 * 不写 last_fired_at、不进冷却（01 §5.3「什么算触发」）；评估游标已推进故该到点不重试）。
 * 顺序：单触发器日上限 → 全局日上限 → 全局最小间隔 → 条件更新仲裁（防重）→ 发起。
 */
/**
 * M-4-残余②（测试返工）：闸门拒绝（launch 返回 null）→ 回滚 last_fired_at。
 * 仲裁先行占位防并发，发起方返回 null（零运行行）即回滚到仲裁前值。
 */
function rollbackCronArbitration(
  deps: SchedulerDeps,
  row: CronTriggerRowLite,
  fireMs: number,
  prev: number | null,
  now: number,
  prevGlobal: number,
  state: { globalLastFire: number },
): void {
  try {
    deps.db
      .prepare(
        'UPDATE ai_workbench_triggers SET last_fired_at = ? WHERE id = ? AND last_fired_at = ?',
      )
      .run(prev ?? null, row.id, fireMs);
    // 被闸门拒绝不算触发：还原全局最小间隔时钟（仅当未被后续真实触发推进）。
    if (state.globalLastFire === now) state.globalLastFire = prevGlobal;
    if (deps.lastGlobalFire?.at === now) deps.lastGlobalFire.at = prevGlobal;
  } catch {
    deps.warn('触发器仲裁回滚失败（留痕待查）', { triggerId: row.id });
  }
}

/** cron 逐层限制（单触发器日上限 → 全局日上限 → 全局最小间隔）；挡下返回 false。 */
function cronLimitsPass(
  deps: SchedulerDeps,
  row: CronTriggerRowLite,
  now: number,
  state: { globalLastFire: number },
): boolean {
  // 批次 3（N1 / T-S-03）：单触发器日上限改读设置值（默认 10、硬顶全局上限）。
  if (triggerRunsTodayFor(deps.db, row.id, now) >= triggerDailyRunLimitOf(deps.db)) {
    notifyAdminOnce(deps, 'per_trigger_daily_limit', '触发器单日运行数已达上限');
    return false;
  }
  if (triggerRunsToday(deps.db, now) >= GLOBAL_DAILY_TRIGGER_LIMIT) {
    notifyAdminOnce(deps, 'daily_limit', '触发器全局日触发上限已达，今日不再触发');
    return false;
  }
  const sinceGlobal = now - state.globalLastFire;
  if (state.globalLastFire > 0 && sinceGlobal < GLOBAL_MIN_INTERVAL_SECONDS * 1000) return false;
  return true;
}

function launchCronIfAllowed(
  deps: SchedulerDeps,
  row: CronTriggerRowLite,
  fireMs: number,
  now: number,
  state: { globalLastFire: number },
): { fired: boolean } {
  if (!cronLimitsPass(deps, row, now, state)) return { fired: false };
  const prev =
    (
      deps.db
        .prepare('SELECT last_fired_at FROM ai_workbench_triggers WHERE id = ?')
        .get(row.id) as
        | {
            last_fired_at: number | null;
          }
        | undefined
    )?.last_fired_at ?? null;
  const claimed = deps.db
    .prepare(
      'UPDATE ai_workbench_triggers SET last_fired_at = ? WHERE id = ? AND enabled = 1 AND (last_fired_at IS NULL OR last_fired_at < ?)',
    )
    .run(fireMs, row.id, fireMs);
  if (Number(claimed.changes) !== 1) return { fired: false };
  const prevGlobal = state.globalLastFire;
  state.globalLastFire = now;
  if (deps.lastGlobalFire) deps.lastGlobalFire.at = now;
  const launchOutcome = launchSafe(
    deps,
    {
      triggerId: row.id,
      triggerName: row.name,
      triggerType: row.type,
      prompt: row.prompt_template,
      dataBlock: cronDataBlockOf(deps, row, now),
      agentId: row.agent_id,
      deliveryText: row.delivery,
      eventKey: null,
      eventObjectId: null,
      eventObjectTypeName: '',
      eventFields: {},
    },
    row.id,
  );
  if (launchOutcome) {
    void launchOutcome.then((outcome: unknown) => {
      if (outcome === null || outcome === undefined)
        rollbackCronArbitration(deps, row, fireMs, prev, now, prevGlobal, state);
    });
  }
  return { fired: true };
}

/** cron 分支：回拨检查 → 游标窗口求值 → 条件更新仲裁 → 全局限制 → 发起。 */
export function evaluateCronTrigger(
  deps: SchedulerDeps,
  row: CronTriggerRowLite,
  now: number,
  state: { globalLastFire: number },
  cursors: EvalCursorStore,
  warnOnce: (key: string, clock: () => number) => boolean,
): { fired: boolean } {
  if (!row.schedule) return { fired: false };
  const lastEval = cursors.get(row.id) ?? 0;
  if (lastEval > 0 && now < lastEval) return { fired: false }; // 回拨：不倒退游标、不触发
  // 先校验再求值（T-S-02 / S11）：校验失败 → 不触发、告警一次。
  if (!validateCronSchedule(row.schedule).ok) {
    if (warnOnce(`cron:${row.id}`, deps.clock))
      deps.warn('触发器时间表达式非法（不触发）', { triggerId: row.id });
    cursors.set(row.id, Math.max(lastEval, now));
    return { fired: false };
  }
  const fireMs = nextCronFireMs(row.schedule, lastEval, now);
  cursors.set(row.id, Math.max(lastEval, now));
  if (fireMs === null) return { fired: false };
  return launchCronIfAllowed(deps, row, fireMs, now, state);
}
