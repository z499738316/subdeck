import { MoreHorizontal } from 'lucide-react';
import type { PluginHostSummary } from '@/lib/contracts/generated';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import type { PluginCardProps } from './plugin-card';

function MoreMenuSourceItems({
  item,
  onAction,
}: {
  item: PluginHostSummary;
  onAction: PluginCardProps['onAction'];
}) {
  if (item.sourceKind === 'git') {
    return (
      <DropdownMenuItem
        data-testid={`plugin-menu-check-${item.id}`}
        onSelect={() => onAction(item, 'check')}
      >
        检查更新
      </DropdownMenuItem>
    );
  }
  return (
    <>
      <DropdownMenuItem disabled>检查更新（上传来源不支持）</DropdownMenuItem>
      <DropdownMenuItem
        data-testid={`plugin-menu-upgrade-upload-${item.id}`}
        onSelect={() => onAction(item, 'upload-upgrade')}
      >
        上传新包升级
      </DropdownMenuItem>
    </>
  );
}

function MoreMenuManageItems({
  item,
  onAction,
}: {
  item: PluginHostSummary;
  onAction: PluginCardProps['onAction'];
}) {
  return (
    <>
      <DropdownMenuItem
        data-testid={`plugin-menu-rollback-${item.id}`}
        disabled={!item.previousVersion}
        onSelect={() => onAction(item, 'rollback')}
      >
        {item.previousVersion ? `回滚到 v${item.previousVersion}` : '回滚（无上一版本）'}
      </DropdownMenuItem>
      <DropdownMenuItem
        data-testid={`plugin-menu-logs-${item.id}`}
        onSelect={() => onAction(item, 'logs')}
      >
        日志
      </DropdownMenuItem>
      <DropdownMenuItem
        data-testid={`plugin-menu-detail-${item.id}`}
        onSelect={() => onAction(item, 'detail')}
      >
        详情
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem
        destructive
        data-testid={`plugin-menu-uninstall-${item.id}`}
        onSelect={() => onAction(item, 'uninstall')}
      >
        卸载插件
      </DropdownMenuItem>
    </>
  );
}

function MoreMenu({
  item,
  disabled,
  onAction,
}: {
  item: PluginHostSummary;
  disabled: boolean;
  onAction: PluginCardProps['onAction'];
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`更多操作：${item.name}`}
          title="更多操作"
          data-testid={`plugin-more-${item.id}`}
          disabled={disabled}
        >
          <MoreHorizontal aria-hidden className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="end">
        <MoreMenuSourceItems item={item} onAction={onAction} />
        <MoreMenuManageItems item={item} onAction={onAction} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export { MoreMenu };
