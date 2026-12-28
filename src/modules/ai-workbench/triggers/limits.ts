/*
 * 触发器限制与配额（Phase 2 批 2，T6-05 / §5.3）：全部上限为带硬顶的常量或由库派生，
 * 非法值回落默认、绝不解释为无上限；日上限与配额由库派生（重启不绕过）。
 */
import { parseTriggerDailyRunLimit } from '../../../shared/number.js';
import type { PlatformDatabase } from '../../../types/db.js';

/** 全局最小触发间隔（秒）——任意两次触发之间的最小间隔。 */
export const GLOBAL_MIN_INTERVAL_SECONDS = 30;
/** 触发器运行独立名额池（不占会话 3 名额）。 */
export const TRIGGER_RUN_CONCURRENCY = 2;
/** 事件评估速率上限（每分钟）。 */
export const EVENT_RATE_PER_MINUTE = 120;
/** 全局每日触发次数上限。 */
export const GLOBAL_DAILY_TRIGGER_LIMIT = 200;
/**
 * 单触发器每日运行数上限（裁决补充二第二层；校正依据：每分钟类表达式无上限时一天可达
 * 1440 次，单触发器日上限 10 优先命中做费用防护，全局 200 兜底共享池；常量本批落地，
 * settings 覆盖留批 3）。
 */
export const TRIGGER_DAILY_RUN_LIMIT = 10;
/** 触发器来源未决提案配额。 */
export const TRIGGER_PENDING_PROPOSAL_QUOTA = 20;
/** 事件去重活跃记录容量（带上限淘汰，防失控增长）。 */
export const SUPPRESS_ACTIVE_MAP_LIMIT = 500;
/** 单值渲染截断（字符）。 */
export const RENDER_VALUE_MAX_CHARS = 2000;
/** 失败通知聚合窗口（毫秒）。 */
export const FAILURE_NOTIFY_AGG_WINDOW_MS = 5 * 60_000;

/** 单触发器日上限的设置键（批次 3，N1：settings 可配；默认 10、硬顶 = 全局日上限）。 */
export const TRIGGER_DAILY_RUN_LIMIT_SETTING_KEY = 'ai_trigger_daily_run_limit';

/**
 * 单触发器日上限解析（批次 3，T-S-03(c)：读取端唯一解析函数——cron 与 event 两分支、
 * 设置视图与右栏提示全部经此；非法值回落 10，绝不解释为无上限；上限为全局日上限硬顶）。
 */
export function triggerDailyRunLimitOf(db: PlatformDatabase): number {
  const row = db
    .prepare('SELECT value FROM settings WHERE key = ?')
    .get(TRIGGER_DAILY_RUN_LIMIT_SETTING_KEY) as { value: string } | undefined;
  // m4：严格十进制解析（单一实现 shared/number.ts:parseTriggerDailyRunLimit——
  // 设置视图读取同一口径），'1e9' / 'Infinity' / '0x10' 等宽松形态回落默认 10。
  return parseTriggerDailyRunLimit(row?.value, TRIGGER_DAILY_RUN_LIMIT, GLOBAL_DAILY_TRIGGER_LIMIT);
}

/** 当日（服务器本地时区）触发器来源运行数——库派生，重启不绕过。 */
export function triggerRunsToday(db: PlatformDatabase, now: number): number {
  const dayStart = new Date(now);
  dayStart.setHours(0, 0, 0, 0);
  const row = db
    .prepare(
      "SELECT COUNT(*) AS n FROM ai_workbench_runs WHERE source = 'trigger' AND created_at >= ?",
    )
    .get(dayStart.getTime()) as { n: number };
  return Number(row.n);
}

/** 单触发器当日运行数（库派生；裁决补充二第二层：每分钟类表达式的第一道费用防护）。 */
export function triggerRunsTodayFor(db: PlatformDatabase, triggerId: number, now: number): number {
  const dayStart = new Date(now);
  dayStart.setHours(0, 0, 0, 0);
  const row = db
    .prepare(
      "SELECT COUNT(*) AS n FROM ai_workbench_runs WHERE source = 'trigger' AND trigger_id = ? AND created_at >= ?",
    )
    .get(triggerId, dayStart.getTime()) as { n: number };
  return Number(row.n);
}

/** 触发器来源未决提案数——库派生（proposals.run_id ⋈ runs.source='trigger'）。 */
export function triggerPendingProposals(db: PlatformDatabase): number {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS n FROM ai_workbench_proposals p
         WHERE p.status IN ('pending','awaiting_approval','executing')
           AND EXISTS (SELECT 1 FROM ai_workbench_runs r WHERE r.id = p.run_id AND r.source = 'trigger')`,
    )
    .get() as { n: number };
  return Number(row.n);
}

/** 提案创建处纵深兜底（T6-05d）：触发器来源运行产出的未决提案超配额即拒。 */
export function assertTriggerProposalQuota(db: PlatformDatabase, runId: number): void {
  const run = db.prepare('SELECT source FROM ai_workbench_runs WHERE id = ?').get(runId) as
    { source: string } | undefined;
  if (run?.source !== 'trigger') return;
  // m4 终审返工：与 proposal-create 同一 `>=` 口径（配额判定的单一事实来源）。
  if (triggerPendingProposals(db) >= TRIGGER_PENDING_PROPOSAL_QUOTA) {
    throw new Error('触发器来源未决提案已达配额');
  }
}
