/*
 * 存量启用产出一次性处置（Phase 3 批次 2，R2 / AC-01，T5-02 同款）：
 * - 首次启动把全部 enabled=1 的产出（不分类型，含看板组件）一次性置停用；
 * - 标记（settings 新键，不复用触发器的键）写入与 UPDATE 在同一 BEGIN IMMEDIATE 事务内；
 *   事务内复读标记防重；只改 enabled，不动 updated_at 与任何其他列；
 * - 只执行一次：管理员重新启用的行不会被再次停掉；停用条数为 0 也写标记与汇总审计恰 1 条；
 * - 汇总审计 `ai.output.bootstrap_disabled` detail 只含停用条数与固定原因，不含定义与投递配置；
 * - 失败整体回滚并在下次启动重试；环境变量关闭时仍执行（由任务层在过滤前调用）。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { OUTPUT_AUDIT_ACTIONS, outputBootstrapAuditDetail } from './audit.js';

export const OUTPUT_BOOTSTRAP_SETTING_KEY = 'ai_output_bootstrap_disabled_done';
export const OUTPUT_BOOTSTRAP_REASON = 'legacy_outputs_disabled_once';

export interface BootstrapOutputsResult {
  executed: boolean;
  disabled: number;
}

export function bootstrapLegacyOutputs(
  db: PlatformDatabase,
  clock: () => number,
  audit: { write(entry: Record<string, unknown>): unknown } | undefined,
  warn: (message: string, fields?: Record<string, unknown>) => void,
): BootstrapOutputsResult {
  const marker = db
    .prepare('SELECT value FROM settings WHERE key = ?')
    .get(OUTPUT_BOOTSTRAP_SETTING_KEY) as { value: unknown } | undefined;
  if (marker !== undefined) return { executed: false, disabled: 0 };
  const now = clock();
  let disabled: number;
  try {
    db.prepare('BEGIN IMMEDIATE').run();
    // 事务内复读标记（R2-3）：并发/重复调用时仍只执行一次。
    const again = db
      .prepare('SELECT value FROM settings WHERE key = ?')
      .get(OUTPUT_BOOTSTRAP_SETTING_KEY) as { value: unknown } | undefined;
    if (again !== undefined) {
      db.prepare('COMMIT').run();
      return { executed: false, disabled: 0 };
    }
    const countRow = db
      .prepare('SELECT COUNT(*) AS n FROM ai_workbench_outputs WHERE enabled = 1')
      .get() as { n: unknown };
    disabled = Number(countRow.n) || 0;
    db.prepare('UPDATE ai_workbench_outputs SET enabled = 0 WHERE enabled = 1').run();
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run(
      OUTPUT_BOOTSTRAP_SETTING_KEY,
      String(now),
    );
    db.prepare('COMMIT').run();
  } catch (error) {
    try {
      db.prepare('ROLLBACK').run();
    } catch {
      /* 事务可能已随错误自动回滚 */
    }
    warn('产出存量处置失败（将随下次启动重试）', {
      name: error instanceof Error ? error.name : 'Error',
    });
    return { executed: false, disabled: 0 };
  }
  try {
    audit?.write({
      action: OUTPUT_AUDIT_ACTIONS.bootstrapDisabled,
      targetType: 'ai_workbench_output',
      targetId: null,
      targetName: '',
      detail: outputBootstrapAuditDetail({
        disabledCount: disabled,
        reason: OUTPUT_BOOTSTRAP_REASON,
      }),
      username: 'system',
    });
  } catch {
    warn('产出存量处置汇总审计写入失败（处置已生效）', { disabledCount: disabled });
  }
  return { executed: true, disabled };
}
