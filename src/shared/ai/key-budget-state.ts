/*
 * 密钥级限额启用状态与当前周期计数联动（管理与网关共用）：
 * 启用（含停用/清空后重新启用）时清空当前北京时间周期的 key 计数行，
 * 确保“启用后从后续请求累计、不回算启用前同周期用量”；停用/清空写标记 0，
 * 删除密钥清理标记。状态持久化在 settings（ai_key_budget_active_<keyId>）。
 */
import { budgetHasConfig, budgetIsActive, budgetPeriodRange } from './budget-config.js';
import type { PlatformDatabase } from '../../types/db.js';

export const KEY_BUDGET_MARKER_PREFIX = 'ai_key_budget_active_';

export function keyBudgetMarkerKey(keyId: number): string {
  return `${KEY_BUDGET_MARKER_PREFIX}${keyId}`;
}

export function syncKeyBudgetState(
  db: PlatformDatabase,
  keyId: unknown,
  budget: unknown,
  current: number,
) {
  const id = Number(keyId);
  if (!Number.isSafeInteger(id) || id <= 0) return;
  const active = budgetHasConfig(budget) && budgetIsActive(budget);
  const markerKey = keyBudgetMarkerKey(id);
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(markerKey) as
    { value?: unknown } | undefined;
  const stored = row ? String(row.value ?? '') : '';
  if (active) {
    if (stored === '1') return;
    const dayKey = budgetPeriodRange('day', current).key;
    const monthKey = budgetPeriodRange('month', current).key;
    db.prepare(
      `DELETE FROM ai_usage_counters
       WHERE scope_type = 'key' AND scope_id = ?
         AND ((period_type = 'day' AND period_key = ?) OR (period_type = 'month' AND period_key = ?))`,
    ).run(id, dayKey, monthKey);
    db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(markerKey, '1');
    return;
  }
  if (stored === '1') {
    db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(markerKey, '0');
  }
}

/** 删除密钥时清理遗留的启用标记（不含敏感信息、key id 不复用）。 */
export function clearKeyBudgetMarker(db: PlatformDatabase, keyId: unknown): void {
  const id = Number(keyId);
  if (!Number.isSafeInteger(id) || id <= 0) return;
  db.prepare('DELETE FROM settings WHERE key = ?').run(keyBudgetMarkerKey(id));
}
