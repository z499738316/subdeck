import { Plus, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Toolbar, ToolbarSpacer } from '@/components/common/toolbar';
import { familyCheckAllLabel } from './services-model';

export function FamilyToolbar({
  probeEnabled,
  probePending,
  checkingAll,
  cooldownRemaining,
  onProbeChange,
  onCheckAll,
  onCreate,
}: {
  probeEnabled: boolean;
  probePending: boolean;
  checkingAll: boolean;
  cooldownRemaining: number;
  onProbeChange: (enabled: boolean) => void;
  onCheckAll: () => void;
  onCreate: () => void;
}) {
  const cooling = cooldownRemaining > 0;
  return (
    <Toolbar className="max-[390px]:flex-col max-[390px]:items-stretch">
      <label
        htmlFor="family-global-probe"
        className="flex h-10 items-center gap-2 text-label text-text-soft max-[390px]:justify-between"
      >
        <span>全局探测</span>
        <Switch
          id="family-global-probe"
          checked={probeEnabled}
          disabled={probePending}
          aria-label="全局探测"
          onCheckedChange={onProbeChange}
        />
      </label>
      <Button
        variant="secondary"
        size="sm"
        data-testid="action-check-all-family"
        disabled={cooling || checkingAll}
        loading={checkingAll}
        title={cooling ? `冷却中，${cooldownRemaining} 秒后可再次检查` : undefined}
        onClick={onCheckAll}
      >
        <RefreshCw aria-hidden className="size-3.5" />
        {checkingAll ? '检查中…' : familyCheckAllLabel(cooldownRemaining)}
      </Button>
      <ToolbarSpacer />
      <Button
        variant="primary"
        size="sm"
        data-testid="action-create-family-service"
        onClick={onCreate}
      >
        <Plus aria-hidden className="size-3.5" />
        新建服务
      </Button>
    </Toolbar>
  );
}
