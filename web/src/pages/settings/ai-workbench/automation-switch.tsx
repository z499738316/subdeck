/**
 * 自动运行面板的总开关行（批次 3，02-ui §9.3）：Switch 即时保存（开 → 关、关 → 开
 * 都不二次确认——总开关是可逆的最后一步）；状态行 role=status；失败 toast 回原状态。
 */
import * as React from 'react';
import { Switch } from '@/components/ui/switch';
import type { ApiError } from '@/lib/errors';
import { toast } from '@/lib/toast';
import { settingsApi } from '@/lib/api/settings';

export interface AutomationSwitchRowProps {
  enabled: boolean;
  saving: boolean;
  onSavingChange(next: boolean): void;
  onSaved(enabled: boolean): void;
  /** m11：失败映射行内错误（null 清除）；面板就近 role=alert 展示。 */
  onError(message: string | null): void;
}

export function AutomationSwitchRow({
  enabled,
  saving,
  onSavingChange,
  onSaved,
  onError,
}: AutomationSwitchRowProps): React.ReactElement {
  const onToggle = React.useCallback(
    (next: boolean) => {
      onSavingChange(true);
      onError(null);
      void settingsApi
        .saveAutomation({ aiTriggerSchedulerEnabled: next })
        .then((response) => {
          const settings = response.data.settings as unknown as Record<string, unknown>;
          onSaved(settings.aiTriggerSchedulerEnabled === true);
          toast.success(next ? '自动运行开启' : '自动运行关闭');
        })
        .catch((error: ApiError) => {
          const fieldMessage = error.fieldErrors?.[0]?.message;
          onError(fieldMessage ? `保存失败：${fieldMessage}` : '保存失败：请稍后重试');
        })
        .finally(() => onSavingChange(false));
    },
    [onSavingChange, onSaved, onError],
  );
  return (
    <div className="flex flex-col gap-3 border-b border-border-soft pb-4 lg:flex-row lg:items-center lg:justify-between">
      <div className="flex items-center justify-between gap-4 lg:justify-start">
        <div>
          <label htmlFor="automation-enabled" className="text-body text-text">
            总开关
          </label>
          <p role="status" className="mt-0.5 text-hint text-dim">
            {enabled
              ? '开启：下一评估周期（30 秒内）生效；在途运行跑完后照常投递；报表与复盘草稿按各自条件生成。看板读数不受此开关影响'
              : '关闭：启用中的触发器不会到点运行，事件也不会触发；报表不会生成和投递，复盘草稿也不会生成'}
          </p>
        </div>
        <Switch
          id="automation-enabled"
          aria-label="开启自动运行"
          checked={enabled}
          disabled={saving}
          onCheckedChange={onToggle}
          data-testid="automation-enabled"
        />
      </div>
    </div>
  );
}
