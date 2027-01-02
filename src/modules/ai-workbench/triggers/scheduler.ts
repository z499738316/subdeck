/*
 * 触发器调度器（Phase 2 批 2，AC-02 / T-S-01~04 / R1 R3 Q3 Q5）：游标评估（单调不减，跨多触发点只触发一次）→ 判定 → 条件更新仲裁 → 运行创建同段无 await（T-S-01/R6）；只用注入时钟、nextFireTime fail-closed（T-S-02）；逐触发器隔离、告警一次按（编号，原因）去重；总开关默认关，关闭期间错过的触发不补跑。去重与提醒管理员见 limit-notice.ts。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { evaluateCronTrigger } from './cron-evaluate.js';
import {
  GLOBAL_DAILY_TRIGGER_LIMIT,
  GLOBAL_MIN_INTERVAL_SECONDS,
  triggerDailyRunLimitOf,
  TRIGGER_PENDING_PROPOSAL_QUOTA,
  triggerRunsToday,
  triggerRunsTodayFor,
  triggerPendingProposals,
} from './limits.js';
import {
  DEFAULT_COOLDOWN_MS,
  clearSuppressActiveForTest,
  clearNoticeOnceForTest,
  dedupeOf,
  suppressKey,
  suppressActiveAt,
  markSuppressActive,
  expireSuppressActive,
  clearSuppressFor,
  notifyAdminOnce,
} from './limit-notice.js';
import { eventDefOf, isKnownEventKey, evaluateFilter } from './events.js';
import { launchSafe } from './trigger-launch-helpers.js';
export { firedAuditDetail } from './trigger-launch-helpers.js';

/** 调度评估周期（毫秒）。 */
export const SCHEDULE_EVAL_INTERVAL_MS = 30_000;
/** 变更生效上界（毫秒，§5.1）。 */
export const SCHEDULE_APPLY_BOUND_MS = 60_000;
/** 发起者编译期常量（T6-04）。 */
export const TRIGGER_RUN_ACTOR = 'system';
/** settings 键：总开关（00 裁决：默认关；管理员显式置 '1' 才开启）。 */
export const SCHEDULER_ENABLED_SETTING_KEY = 'ai_trigger_scheduler_enabled';

interface WarnOnceState {
  keys: Map<string, number>;
  clock: () => number;
}

const warnOnceState: WarnOnceState = { keys: new Map(), clock: () => 0 };

/** 告警一次：按（触发器编号，原因）去重且有界（T-S-03）。 */
function warnOnce(key: string, clock: () => number): boolean {
  const now = clock();
  const last = warnOnceState.keys.get(key);
  if (last !== undefined && now - last < 3600_000) return false;
  warnOnceState.keys.set(key, now);
  if (warnOnceState.keys.size > 200) {
    const oldest = warnOnceState.keys.keys().next().value;
    if (oldest !== undefined) warnOnceState.keys.delete(oldest);
  }
  return true;
}

export interface SchedulerDeps {
  db: PlatformDatabase;
  clock: () => number;
  /** 发起触发器来源运行（无会话、独立名额池、降权上下文）；同步段内建运行行，收尾异步。 */
  launch: (input: {
    triggerId: number;
    triggerName: string;
    triggerType: string;
    prompt: string;
    /** B-2：预设聚合数据块（非预设为空串），随 launch 透传给发起层独立信封渲染。 */
    dataBlock?: string;
    agentId: number | null;
    deliveryText: string;
    eventKey: string | null;
    eventObjectId: number | null;
    eventObjectTypeName: string;
    /** 事件白名单字段（M-8：目录 renderKeys 字段进渲染；cron 为空对象）。 */
    eventFields?: Record<string, unknown>;
    /** 发起结果（RunRow | null；null = 闸门拒绝零运行行，供 M-4-残余② 回滚判定）。 */
  }) => unknown | Promise<unknown>;
  warn: (message: string, fields?: Record<string, unknown>) => void;
  /** m11：审计写入器缝（notifyAdminOnce 优先走组合根审计入口；未注入降级直写）。 */
  audit?: { write(entry: Record<string, unknown>): unknown };
  /**
   * 提醒管理员缝（AC-06-5）：触达日上限 / 配额 / 队列满时按冷却恰一次；
   * 未注入 = 降级为审计 + 告警（站内可见记录，如实登记口径）。
   */
  notifyAdmin?: (input: { reason: string; message: string }) => void;
  /** 全局最近触发时刻（跨触发器最小间隔判定；由调度器自身维护，初始 0）。 */
  lastGlobalFire?: { at: number };
  eventFeed?: { publish(item: { eventKey: string }): void } | undefined;
}

interface TriggerRowLite {
  id: number;
  name: string;
  type: string;
  schedule: string | null;
  event_key: string | null;
  filter: string;
  delivery: string;
  dedupe: string;
  prompt_template: string;
  agent_id: number | null;
  last_fired_at: number | null;
  preset_key?: string | null;
}

function isSchedulerEnabled(db: PlatformDatabase): boolean {
  const row = db
    .prepare('SELECT value FROM settings WHERE key = ?')
    .get(SCHEDULER_ENABLED_SETTING_KEY) as { value: string } | undefined;
  if (row === undefined) return false; // 默认关（00 裁决补齐四：对齐按主机自动升级默认关先例）
  return row.value === '1' || row.value === 'true';
}

function parseJsonSafe(text: string | null): unknown {
  if (!text) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * 评估游标（01 §5.1「上次评估时刻」）：进程内单调不减（单实例；重启即空 = 恢复时刻
 * 起算 → 停机期间错过的触发点不补跑）；被挡下的到点同样推进游标（不写 last_fired_at）。
 */
const evalCursors = new Map<number, number>();

/** 测试隔离：清空评估游标与告警/提醒去重键（进程内状态；生产路径只在任务停止时清）。 */
export function resetSchedulerEvalState(): void {
  evalCursors.clear();
  clearSuppressActiveForTest();
  warnOnceState.keys.clear();
  clearNoticeOnceForTest();
}

/** event 分支巡检：目录键 / 过滤配置有效性 → 告警一次（事件到达时即时评估另行触发）。 */
function inspectEventTrigger(deps: SchedulerDeps, row: TriggerRowLite): void {
  if (row.event_key === null || !isKnownEventKey(row.event_key)) {
    if (warnOnce(`key:${row.id}`, deps.clock)) {
      deps.warn('触发器事件键不在目录内（不触发）', {
        triggerId: row.id,
        eventKey: row.event_key ?? '',
      });
    }
    return;
  }
  const filter = parseJsonSafe(row.filter);
  if (evaluateFilter(row.event_key, filter, {}) === null) {
    if (warnOnce(`filter:${row.id}`, deps.clock))
      deps.warn('触发器过滤配置无效（不触发）', { triggerId: row.id });
  }
}

/** 一次调度评估（同步；游标 → 触发判定 → 条件更新 → 发起）。 */
export function evaluateSchedule(deps: SchedulerDeps): { fired: number; skipped: number } {
  let fired = 0;
  let skipped = 0;
  const now = deps.clock();
  const enabled = isSchedulerEnabled(deps.db);
  const rows = deps.db
    .prepare(
      'SELECT id, name, type, schedule, event_key, filter, delivery, dedupe, prompt_template, agent_id, last_fired_at, preset_key FROM ai_workbench_triggers ORDER BY id',
    )
    .all() as unknown as TriggerRowLite[];
  const state = { globalLastFire: deps.lastGlobalFire?.at ?? 0 };
  for (const row of rows) {
    try {
      if (!enabled) continue;
      if (row.type !== 'cron' && row.type !== 'event') continue;
      if (row.type === 'cron') {
        const result = evaluateCronTrigger(deps, row, now, state, evalCursors, warnOnce);
        if (result.fired) fired += 1;
        else skipped += 1;
      } else {
        inspectEventTrigger(deps, row);
        skipped += 1;
      }
    } catch (error) {
      // 逐触发器隔离（T-S-03）：一条抛错不中断整轮。
      deps.warn('触发器调度评估异常（已隔离）', {
        triggerId: row.id,
        message: error instanceof Error ? error.message.slice(0, 120) : String(error).slice(0, 120),
      });
    }
  }
  return { fired, skipped };
}

/** C3 自激回路守卫（burst 事件 + 触发器运行在途/刚结束窗口）→ 返回短路 reason 或 null。 */
function selfLoopGuardOf(
  deps: SchedulerDeps,
  item: { eventKey: string; occurredAt: number },
): string | null {
  if (
    item.eventKey !== 'ai_gateway_error_burst' ||
    !burstSelfLoopGuardActive(deps.db, item.occurredAt)
  ) {
    return null;
  }
  if (warnOnce('self-loop-guard', deps.clock)) {
    deps.warn('AI 网关 burst 事件因触发器运行在途被切断（自激回路守卫）', {
      eventKey: item.eventKey,
    });
  }
  return 'self_loop_guard';
}

/** M-4-残余②（测试返工）：事件分支闸门拒绝回滚（last_fired_at + 去重活跃 + 全局间隔时钟；异步挂接）。 */
function attachEventArbitrationRollback(
  deps: SchedulerDeps,
  row: TriggerRowLite,
  item: Parameters<typeof evaluateEvent>[1],
  now: number,
  prev: number | null,
  prevGlobal: number,
): void {
  const launchOutcome = launchSafe(
    deps,
    {
      triggerId: row.id,
      triggerName: row.name,
      triggerType: row.type,
      prompt: row.prompt_template,
      agentId: row.agent_id,
      deliveryText: row.delivery,
      eventKey: item.eventKey,
      eventObjectId: eventObjectIdOf(item.fields),
      eventObjectTypeName: item.objectName,
      eventFields: { ...item.fields, objectName: item.objectName },
    },
    row.id,
  );
  const triggerId = row.id;
  const fireMs = now;
  const suppressKeyText = suppressKey(row.id, item);
  if (!launchOutcome) return;
  void launchOutcome.then((outcome: unknown) => {
    if (outcome === null || outcome === undefined) {
      try {
        deps.db
          .prepare(
            'UPDATE ai_workbench_triggers SET last_fired_at = ? WHERE id = ? AND last_fired_at = ?',
          )
          .run(prev, triggerId, fireMs);
        expireSuppressActive(suppressKeyText);
        // 被闸门拒绝不算触发：仅当全局时钟仍是本次推进值时还原，避免覆盖后续真实触发。
        if (deps.lastGlobalFire?.at === fireMs) deps.lastGlobalFire.at = prevGlobal;
      } catch {
        deps.warn('触发器仲裁回滚失败（留痕待查）', { triggerId });
      }
    }
  });
}

/** 单行匹配判定（M-4 拆分）：'ok' 匹配；'skip' 跳过该行；其余为全局短路 reason。 */
function matchEventRow(
  deps: SchedulerDeps,
  row: TriggerRowLite,
  item: Parameters<typeof evaluateEvent>[1],
): 'ok' | 'skip' | string {
  if (row.event_key !== item.eventKey) return 'skip';
  const filter = parseJsonSafe(row.filter);
  const match = evaluateFilter(row.event_key, filter, item.fields);
  if (match === null) {
    if (warnOnce(`filter:${row.id}`, deps.clock))
      deps.warn('触发器过滤配置无效（不触发）', { triggerId: row.id });
    return 'skip';
  }
  if (match === false) return 'skip';
  const verdict = eventRowAllowed(deps, row, item, item.occurredAt);
  if (!verdict.ok) {
    if (verdict.reason) return verdict.reason; // 全局限制触达：短路
    return 'skip'; // 该行冷却 / 去重挡下：继续扫后续触发器
  }
  return 'ok';
}

/** 事件到达评估：启用 + 键相同 + 过滤匹配 → 逐层限制 → 条件更新 → 发起（§5.2）。 */
/** 事件对象编号：按目录字段优先级取首个整数字段（statusEventId / monitorId / hostId）。 */
function eventObjectIdOf(fields: Record<string, unknown>): number | null {
  for (const key of ['statusEventId', 'monitorId', 'hostId']) {
    if (Number.isInteger(fields[key])) return Number(fields[key]);
  }
  return null;
}

/** 行级判定结果：挡下但无 reason = 该行冷却/去重（继续扫后续行）；有 reason = 全局短路。 */
type RowVerdict = { ok: true } | { ok: false; reason?: string };

/**
 * C3 终审红线：自激回路切断守卫（ai_gateway_error_burst 专属）——触发器运行经本机
 * 聚合网关，其失败计入 burst 事件，不切断即「运行失败 → burst → 再运行」回路。
 * 存在触发器来源运行在途或结束未超 10 分钟 → 视为可能由自身引起，不评估任何触发器。
 */
function burstSelfLoopGuardActive(db: PlatformDatabase, now: number): boolean {
  const row = db
    .prepare(
      "SELECT COUNT(*) AS n FROM ai_workbench_runs WHERE source = 'trigger' AND (status = 'running' OR finished_at >= ?)",
    )
    .get(now - 10 * 60_000) as { n: number };
  return Number(row.n) > 0;
}

/** 单触发器事件匹配判定：冷却 → 去重 → 逐层限制；通过 ok=true，挡下按原因区分短路/跳行。 */
function eventRowAllowed(
  deps: SchedulerDeps,
  row: TriggerRowLite,
  item: { eventKey: string; objectKey: string; fields: Record<string, unknown> },
  now: number,
): RowVerdict {
  // C2 终审收尾：全局最小间隔（与 cron 同一口径）——间隔命中为全局短路，不写游标不进冷却。
  const sinceGlobal = now - (deps.lastGlobalFire?.at ?? 0);
  if ((deps.lastGlobalFire?.at ?? 0) > 0 && sinceGlobal < GLOBAL_MIN_INTERVAL_SECONDS * 1000) {
    return { ok: false, reason: 'global_min_interval' };
  }
  const dedupe = dedupeOf(row);
  // 冷却（返工四-2，AC-05）：同一触发器两次触发最小间隔；冷却期内不触发、不补跑、不写游标。
  if (row.last_fired_at !== null && now - row.last_fired_at < dedupe.cooldownMs)
    return { ok: false };
  // 去重（返工四-2，AC-05）：同一事件键 + 同一对象活动期内只触发一次；窗口型以节拍
  // 窗口为准，边缘型以默认冷却窗口兜底（≥30 分钟防漏报）；恢复信号经 resolved 清除。
  if (dedupe.suppressDuplicate) {
    const activeAt = suppressActiveAt(suppressKey(row.id, item));
    if (activeAt !== undefined) {
      const def = eventDefOf(item.eventKey);
      const windowMs =
        def && def.kind === 'window'
          ? def.windowMs
          : Math.max(dedupe.cooldownMs, DEFAULT_COOLDOWN_MS);
      if (now - activeAt < windowMs) return { ok: false };
      expireSuppressActive(suppressKey(row.id, item));
    }
  }
  // 逐层限制（费用兜底，库派生）：单触发器日上限 → 全局日上限 → 未决提案配额（触达即全局短路）。
  // 批次 3（N1 / T-S-03）：单触发器日上限改读设置值（默认 10、硬顶全局上限）。
  if (triggerRunsTodayFor(deps.db, row.id, now) >= triggerDailyRunLimitOf(deps.db)) {
    notifyAdminOnce(deps, 'per_trigger_daily_limit', '触发器单日运行数已达上限');
    return { ok: false, reason: 'per_trigger_daily_limit' };
  }
  if (triggerRunsToday(deps.db, now) >= GLOBAL_DAILY_TRIGGER_LIMIT) {
    notifyAdminOnce(deps, 'daily_limit', '触发器全局日触发上限已达，今日不再触发');
    return { ok: false, reason: 'daily_limit' };
  }
  if (triggerPendingProposals(deps.db) >= TRIGGER_PENDING_PROPOSAL_QUOTA) {
    notifyAdminOnce(deps, 'proposal_quota', '触发器来源未决提案已达配额，自动值班暂停触发');
    return { ok: false, reason: 'proposal_quota' };
  }
  return { ok: true };
}

/** 事件到达评估：启用 + 键相同 + 过滤匹配 → 逐层限制 → 条件更新 → 发起（§5.2）。 */
export function evaluateEvent(
  deps: SchedulerDeps,
  item: {
    eventKey: string;
    objectKey: string;
    objectName: string;
    fields: Record<string, unknown>;
    occurredAt: number;
  },
): { fired: boolean; reason?: string } {
  const enabled = isSchedulerEnabled(deps.db);
  if (!enabled) return { fired: false, reason: 'disabled' };
  const guard = selfLoopGuardOf(deps, item);
  if (guard) return { fired: false, reason: guard };
  const rows = deps.db
    .prepare(
      "SELECT id, name, type, schedule, event_key, filter, delivery, dedupe, prompt_template, agent_id, last_fired_at, preset_key FROM ai_workbench_triggers WHERE type = 'event' AND enabled = 1",
    )
    .all() as unknown as TriggerRowLite[];
  // 恢复信号（§5.3 去重恢复语义）：resolved 事件到达即清除同对象键的去重活跃记录
  // （不要求有触发器订阅 resolved；清除不触发、不计审计）。
  if (item.eventKey === 'status_event_resolved') clearSuppressFor(item.objectKey);
  for (const row of rows) {
    const matched = matchEventRow(deps, row, item);
    if (matched === 'skip') continue;
    if (matched !== 'ok') return { fired: false, reason: matched };
    const now = item.occurredAt;
    // M-4-残余②/缺-D（第七轮）：仲裁前先读 prev（仲裁后读已是新值，回滚永不生效——与 cron 分支同模式）。
    const prevRow = deps.db
      .prepare('SELECT last_fired_at FROM ai_workbench_triggers WHERE id = ?')
      .get(row.id) as { last_fired_at: number | null };
    const prev = prevRow.last_fired_at;
    const claimed = deps.db
      .prepare(
        'UPDATE ai_workbench_triggers SET last_fired_at = ? WHERE id = ? AND enabled = 1 AND (last_fired_at IS NULL OR last_fired_at < ?)',
      )
      .run(now, row.id, now);
    if (Number(claimed.changes) !== 1) return { fired: false, reason: 'arbitration' };
    // 全局最小间隔与 cron 共用同一时钟对象：触发成立即推进，防止跨事件在 30 秒内连续触发。
    const prevGlobal = deps.lastGlobalFire?.at ?? 0;
    if (deps.lastGlobalFire) deps.lastGlobalFire.at = now;
    else deps.lastGlobalFire = { at: now };
    // 触发成立才记去重活跃（被挡下的到点不算触发，§5.3「什么算触发」）。
    markSuppressActive(suppressKey(row.id, item), now);
    // M-4-残余②：闸门拒绝（launch 返回 null）→ 回滚 last_fired_at、去重活跃与全局间隔时钟。
    attachEventArbitrationRollback(deps, row, item, now, prev, prevGlobal);
    return { fired: true };
  }
  return { fired: false, reason: 'no_match' };
}
