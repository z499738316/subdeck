/*
 * 预算只读数据面设置读取（Phase 4 批 4）：
 * 仅读取常量键白名单（日志保留期 / 全局预算执行开关），不使用设置服务，
 * 不读取环境变量、请求头或任意其他 settings 键。
 */
import type { PlatformDatabase } from '../../../types/db.js';

export const BUDGET_RETENTION_DEFAULT_DAYS = 90;

/** settings.log_retention_days：1–3650 整数，否则 90。 */
export function readBudgetLogRetentionDays(db: PlatformDatabase): number {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'log_retention_days'").get() as
    { value: unknown } | undefined;
  const parsed = Number(row?.value);
  if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 3650) return parsed;
  return BUDGET_RETENTION_DEFAULT_DAYS;
}

/** settings.ai_budget_enforcement：缺省开启，仅显式 '0' 关闭。 */
export function readBudgetEnforcement(db: PlatformDatabase): boolean {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'ai_budget_enforcement'").get() as
    { value: unknown } | undefined;
  if (row === undefined) return true;
  return String(row.value) !== '0';
}
