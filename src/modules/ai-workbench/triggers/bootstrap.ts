/*
 * T5-02 存量启用触发器处置（Phase 2 批 2，裁决一 / T-L-01 / R7 / AC-01）：
 * - 处置先于调度器与事件监听启动；标记（settings）与 UPDATE 同一事务 → 只执行一次；
 * - 只改 enabled，不动 updated_at 与其他列；汇总审计只在实际执行时写、恰一条；
 * - 动作名常量登记（R7）：`ai.trigger.bootstrap_disabled`。
 */
import type { PlatformDatabase } from '../../../types/db.js';

export const BOOTSTRAP_SETTING_KEY = 'ai_trigger_bootstrap_disabled_done';
export const BOOTSTRAP_AUDIT_ACTION = 'ai.trigger.bootstrap_disabled';

/**
 * 一次性处置：全部存量启用触发器置停用 + 汇总审计恰 1 条。
 * 幂等：settings 标记存在即跳过（管理员重新启用的行不会被再次停用，AC-01-2）。
 */
export function bootstrapLegacyTriggers(
  db: PlatformDatabase,
  clock: () => number,
  audit: { write(entry: Record<string, unknown>): unknown } | undefined,
  warn: (message: string, fields?: Record<string, unknown>) => void,
): { executed: boolean; disabled: number } {
  const marker = db
    .prepare('SELECT value FROM settings WHERE key = ?')
    .get(BOOTSTRAP_SETTING_KEY) as { value: string } | undefined;
  if (marker !== undefined) return { executed: false, disabled: 0 };
  const now = clock();
  db.exec('BEGIN IMMEDIATE');
  try {
    const countRow = db
      .prepare('SELECT COUNT(*) AS n FROM ai_workbench_triggers WHERE enabled = 1')
      .get() as { n: number };
    db.prepare('UPDATE ai_workbench_triggers SET enabled = 0 WHERE enabled = 1').run();
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run(
      BOOTSTRAP_SETTING_KEY,
      now.toString(),
    );
    db.exec('COMMIT');
    // 汇总审计恰 1 条（处置实际执行时写；写失败只告警不回滚处置——T-L-01）。
    try {
      audit?.write({
        action: BOOTSTRAP_AUDIT_ACTION,
        targetType: 'ai_workbench_trigger',
        detail: { disabledCount: countRow.n, reason: 'phase2_batch2_bootstrap' },
        username: 'system',
      });
    } catch {
      warn('触发器存量处置汇总审计写入失败（处置已生效）', { disabledCount: countRow.n });
    }
    return { executed: true, disabled: countRow.n };
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 事务可能已随错误自动回滚 */
    }
    warn('触发器存量处置失败（将随下次启动重试）', {
      message: error instanceof Error ? error.message.slice(0, 120) : String(error).slice(0, 120),
    });
    return { executed: false, disabled: 0 };
  }
}
