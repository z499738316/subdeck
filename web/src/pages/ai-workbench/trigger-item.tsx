/**
 * 触发器条目（批次 3，02-ui §4.4）：两个并列控件（主体按钮 + 开关不翻转）；类型 /
 * 预设徽标；第二行可读时间 · 最近触发；停用标记（完整模式）。
 */
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/switch';
import { formatRelative } from '@/lib/format';
import type { TriggerListItem } from './use-triggers';
import type { TriggerSectionProps } from './trigger-section';

/** 条目第二行文案（02-ui §4.4：可读时间/事件名 · 最近触发；停用标记在完整模式）。 */
function itemSubtitle(item: TriggerListItem, full: boolean): string {
  const readable =
    item.scheduleDescription ?? (item.type === 'cron' ? item.schedule : item.eventKey) ?? '';
  const last =
    item.lastFiredAt === null
      ? '尚未触发'
      : `最近 ${formatRelative(new Date(item.lastFiredAt).toISOString())}`;
  const stopMark = full && !item.enabled ? ' · 停用' : '';
  return `${readable} · ${last}${stopMark}`;
}

function presetLabel(item: TriggerListItem): string | null {
  if (item.presetKey === 'daily') return '值班总结 · 每日';
  if (item.presetKey === 'weekly') return '值班总结 · 每周';
  return null;
}

export interface TriggerRowProps {
  item: TriggerListItem;
  full: boolean;
  onOpenDetail: TriggerSectionProps['onOpenDetail'];
  onToggleRequest(item: TriggerListItem, next: boolean): void;
}

export function TriggerRow({
  item,
  full,
  onOpenDetail,
  onToggleRequest,
}: TriggerRowProps): React.ReactElement {
  const preset = presetLabel(item);
  const subtitle = itemSubtitle(item, full);
  return (
    <div className="flex items-center gap-2">
      <button
        type="button"
        data-testid="trigger-item"
        aria-label={`查看触发器「${item.name}」`}
        className="min-h-[44px] flex-1 truncate rounded-sm px-2 py-1.5 text-left hover:bg-surface-hover lg:min-h-[40px]"
        onClick={(event) => onOpenDetail(item, event.currentTarget)}
      >
        <span className="flex items-center gap-1.5">
          <span className="truncate text-body text-text" title={item.name}>
            {item.name}
          </span>
          <Badge outlined className="shrink-0 text-[11px]">
            {item.type === 'cron' ? '定时' : '事件'}
          </Badge>
          {preset ? (
            <Badge outlined tone="accent" className="shrink-0 text-[11px]">
              {preset}
            </Badge>
          ) : null}
        </span>
        <span className="mt-0.5 block truncate text-hint text-dim" title={subtitle}>
          {subtitle}
        </span>
      </button>
      <Switch
        checked={item.enabled}
        aria-label={`${item.enabled ? '停用' : '启用'}触发器「${item.name}」`}
        data-testid="trigger-switch"
        onCheckedChange={(next) => onToggleRequest(item, next)}
      />
    </div>
  );
}
