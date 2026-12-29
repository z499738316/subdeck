/*
 * 触发器去重与提醒管理员（Phase 2 批 2 返工四-2/4，AC-05 / AC-06-5，从 scheduler 拆出）：
 * - dedupe 配置消费（§5.3）：cooldownSeconds 省略 = 300 秒、suppressDuplicate 省略 = 真；
 *   非法值回落默认、绝不解释为无上限；
 * - 去重活跃表（事件键 + 对象键 → 最近触发时刻）：进程内带上限淘汰，重启即空；
 *   窗口型事件以目录节拍窗口为准；边缘型恢复信号（resolved 清除）未全接线前以默认冷却
 *   窗口兜底（§9-6 口径，clearBeat 生产调用点留批 3）；
 * - 提醒管理员恰一次（AC-06-5）：触达日上限 / 配额 / 队列满时按原因冷却（1 小时）；
 *   渠道缺失时降级为审计 + 告警（站内可见记录，如实登记口径）。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { SUPPRESS_ACTIVE_MAP_LIMIT } from './limits.js';
import { TRIGGER_AUDIT_ACTIONS } from './audit.js';

/** 触发器 dedupe 配置（§5.3：cooldownSeconds 省略 300、suppressDuplicate 省略真）。 */
export interface DedupeConfig {
  cooldownMs: number;
  suppressDuplicate: boolean;
}

export const DEFAULT_COOLDOWN_MS = 300_000;
const COOLDOWN_MAX_SECONDS = 86_400;

export function dedupeOf(row: { dedupe: string | null }): DedupeConfig {
  let raw: unknown;
  try {
    raw = row.dedupe ? JSON.parse(row.dedupe) : undefined;
  } catch {
    raw = undefined;
  }
  const obj = (raw ?? {}) as Record<string, unknown>;
  const seconds = Number(obj.cooldownSeconds);
  const cooldownMs =
    Number.isInteger(seconds) && seconds >= 0 && seconds <= COOLDOWN_MAX_SECONDS
      ? seconds * 1000
      : DEFAULT_COOLDOWN_MS;
  // 显式 false 才关去重；省略 / 其他值 = 真（§5.3 省略 = 真）。
  return { cooldownMs, suppressDuplicate: obj.suppressDuplicate !== false };
}

/** 去重活跃表（事件键 + 对象键 → 最近触发时刻；带上限淘汰；进程内，重启即空）。 */
const suppressActive = new Map<string, number>();

export function suppressKey(
  triggerId: number,
  item: { eventKey: string; objectKey: string },
): string {
  return `${triggerId}\u0000${item.eventKey}\u0000${item.objectKey}`;
}

/** 恢复信号清除：对象键对齐的活动记录全部失效（resolved 事件到达时调用）。 */
export function clearSuppressFor(objectKey: string): void {
  const suffix = `\u0000${objectKey}`;
  for (const key of suppressActive.keys()) {
    if (key.endsWith(suffix)) suppressActive.delete(key);
  }
}

export function trimSuppressActive(): void {
  while (suppressActive.size > SUPPRESS_ACTIVE_MAP_LIMIT) {
    const oldest = suppressActive.keys().next().value;
    if (oldest === undefined) break;
    suppressActive.delete(oldest);
  }
}

/** 去重活跃记录读取（未记录返回 undefined）。 */
export function suppressActiveAt(key: string): number | undefined {
  return suppressActive.get(key);
}

/** 触发成立时记录去重活跃（被挡下的到点不算触发，不记录）。 */
export function markSuppressActive(key: string, at: number): void {
  suppressActive.set(key, at);
  trimSuppressActive();
}

/** 去重窗口过期后删除活动记录（下一次事件可再触发）。 */
export function expireSuppressActive(key: string): void {
  suppressActive.delete(key);
}

/** 测试隔离：清空去重活跃表（进程内状态；生产路径随 resetSchedulerEvalState 一起清）。 */
export function clearSuppressActiveForTest(): void {
  suppressActive.clear();
}

export type LimitNoticeReason =
  | 'daily_limit'
  | 'per_trigger_daily_limit'
  | 'proposal_quota'
  | 'notify_queue_full'
  // Phase 3 批 2：产出限额提醒（复用触发器提醒机制与动作名，原因以 output_ 前缀区分）。
  | 'output_per_daily_limit'
  | 'output_global_daily_limit';

/** 提醒去重键冷却（与 scheduler warnOnce 同款 1 小时；模块内独立表防相互挤兑）。 */
const noticeOnceKeys = new Map<string, number>();

function noticeOnce(key: string, clock: () => number): boolean {
  const now = clock();
  const last = noticeOnceKeys.get(key);
  if (last !== undefined && now - last < 3600_000) return false;
  noticeOnceKeys.set(key, now);
  if (noticeOnceKeys.size > 200) {
    const oldest = noticeOnceKeys.keys().next().value;
    if (oldest !== undefined) noticeOnceKeys.delete(oldest);
  }
  return true;
}

/** 测试隔离：清空提醒冷却键。 */
export function clearNoticeOnceForTest(): void {
  noticeOnceKeys.clear();
}

/**
 * 提醒管理员恰一次（AC-06-5）：按原因冷却（1 小时），渠道缺失时降级为审计留痕
 * （站内可见记录，如实登记口径；detail 只含标量原因与文案，不含正文、不含凭据）。
 */
export function notifyAdminOnce(
  deps: {
    db: PlatformDatabase;
    clock: () => number;
    warn: (message: string, fields?: Record<string, unknown>) => void;
    /** m11 终审返工：优先走组合根审计写入器（与全局审计同一入口）；未注入降级直写。 */
    audit?: { write(entry: Record<string, unknown>): unknown };
    notifyAdmin?: (input: { reason: string; message: string }) => void;
  },
  reason: LimitNoticeReason,
  message: string,
): void {
  if (!noticeOnce(`admin:${reason}`, deps.clock)) return;
  if (deps.audit) {
    try {
      deps.audit.write({
        action: TRIGGER_AUDIT_ACTIONS.limitNotice,
        targetType: 'ai_trigger_scheduler',
        targetId: null,
        targetName: '',
        detail: { reason, message },
        username: 'system',
      });
    } catch {
      deps.warn('触发器上限提醒审计写入失败', { reason });
    }
    try {
      deps.notifyAdmin?.({ reason, message });
    } catch {
      deps.warn('触发器上限提醒投递失败（审计已留痕）', { reason });
    }
    return;
  }
  // 降级：审计写入器未注入 → 直写 audit_logs（站内可见；组合根装配下不走此分支）。
  try {
    deps.db
      .prepare(
        "INSERT INTO audit_logs (created_at, action, target_type, target_id, target_name, detail, username, ip, user_agent) VALUES (?, ?, ?, NULL, ?, ?, ?, '', '')",
      )
      .run(
        new Date(deps.clock()).toISOString(),
        TRIGGER_AUDIT_ACTIONS.limitNotice,
        'ai_trigger_scheduler',
        '',
        JSON.stringify({ reason, message }),
        'system',
      );
  } catch {
    deps.warn('触发器上限提醒审计写入失败', { reason });
  }
  try {
    deps.notifyAdmin?.({ reason, message });
  } catch {
    deps.warn('触发器上限提醒投递失败（审计已留痕）', { reason });
  }
}
