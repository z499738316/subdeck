/*
 * 密钥有序列表的单行：序号、状态灯+文字、名称、掩码、最近使用/失败/冷却、启停/编辑/删除/上移/下移。
 * 纯展示：所有操作由 key-panel 处理；最后启用保护由禁用 + aria-describedby 说明。
 */
import { ArrowDown, ArrowUp, Pencil, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { StatusLamp } from '@/components/common/status-lamp';
import type { UpstreamKeyItem } from '../ai-model/types';
import { KEY_LAST_ENABLED_ID, keyMetaLabels, keyStatusView } from './key-actions';

interface KeyRowProps {
  item: UpstreamKeyItem;
  index: number;
  total: number;
  disabled: boolean;
  lastEnabled: boolean;
  busy: boolean;
  onToggle: (item: UpstreamKeyItem) => void;
  onEdit: (item: UpstreamKeyItem) => void;
  onDelete: (item: UpstreamKeyItem) => void;
  onMove: (index: number, direction: -1 | 1) => void;
}

function KeyIdentity({ item, index }: { item: UpstreamKeyItem; index: number }) {
  const status = keyStatusView(item);
  return (
    <>
      <span
        className="w-8 shrink-0 font-mono text-meta text-muted"
        aria-label={`第 ${index + 1} 个密钥`}
      >
        #{index + 1}
      </span>
      <StatusLamp status={status.status} label={status.label} />
      <span
        data-testid={`key-name-${item.id}`}
        className="min-w-0 flex-1 truncate text-label font-medium text-text"
        title={item.name}
      >
        {item.name}
      </span>
      <span
        className="max-w-full truncate font-mono text-meta text-muted"
        title={item.mask || '无掩码'}
      >
        {item.mask || '—'}
      </span>
    </>
  );
}

function KeyRowActions({
  item,
  disabled,
  lastEnabled,
  protectedReason,
  onToggle,
  onEdit,
  onDelete,
}: {
  item: UpstreamKeyItem;
  disabled: boolean;
  lastEnabled: boolean;
  protectedReason: string | undefined;
  onToggle: (item: UpstreamKeyItem) => void;
  onEdit: (item: UpstreamKeyItem) => void;
  onDelete: (item: UpstreamKeyItem) => void;
}) {
  const switchDisabled = disabled || lastEnabled;
  const deleteDisabled = disabled || lastEnabled;
  return (
    <div className="ml-auto flex items-center gap-1">
      <Switch
        checked={item.enabled}
        onCheckedChange={() => onToggle(item)}
        disabled={switchDisabled}
        aria-label={`启用密钥「${item.name}」`}
        aria-describedby={protectedReason}
        title={lastEnabled ? '至少保留 1 个启用的密钥' : undefined}
        data-testid={`key-toggle-${item.id}`}
      />
      <Button
        variant="ghost"
        size="icon-lg"
        aria-label={`编辑密钥「${item.name}」`}
        title="编辑密钥"
        disabled={disabled}
        onClick={() => onEdit(item)}
        data-testid={`key-edit-${item.id}`}
      >
        <Pencil aria-hidden className="size-4" />
      </Button>
      <Button
        variant="ghost"
        size="icon-lg"
        aria-label={`删除密钥「${item.name}」`}
        title={lastEnabled ? '至少保留 1 个启用的密钥' : '删除密钥'}
        disabled={deleteDisabled}
        aria-describedby={protectedReason}
        onClick={() => onDelete(item)}
        data-testid={`key-delete-${item.id}`}
        className="text-danger hover:bg-danger-soft hover:text-danger"
      >
        <Trash2 aria-hidden className="size-4" />
      </Button>
    </div>
  );
}

function KeyMetaLabels({ item }: { item: UpstreamKeyItem }) {
  return (
    <>
      {keyMetaLabels(item).map((label) => (
        <span key={label} className={label.startsWith('冷却') ? 'text-warn' : undefined}>
          {label}
        </span>
      ))}
    </>
  );
}

function KeyMoveButtons({
  item,
  index,
  total,
  disabled,
  onMove,
}: {
  item: UpstreamKeyItem;
  index: number;
  total: number;
  disabled: boolean;
  onMove: (index: number, direction: -1 | 1) => void;
}) {
  return (
    <div className="ml-auto flex items-center gap-1">
      <Button
        variant="ghost"
        size="icon-lg"
        aria-label={`上移密钥「${item.name}」`}
        title="上移"
        disabled={disabled || index === 0}
        onClick={() => onMove(index, -1)}
        data-testid={`key-up-${item.id}`}
      >
        <ArrowUp aria-hidden className="size-4" />
      </Button>
      <Button
        variant="ghost"
        size="icon-lg"
        aria-label={`下移密钥「${item.name}」`}
        title="下移"
        disabled={disabled || index >= total - 1}
        onClick={() => onMove(index, 1)}
        data-testid={`key-down-${item.id}`}
      >
        <ArrowDown aria-hidden className="size-4" />
      </Button>
    </div>
  );
}

export function KeyRow({
  item,
  index,
  total,
  disabled,
  lastEnabled,
  busy,
  onToggle,
  onEdit,
  onDelete,
  onMove,
}: KeyRowProps) {
  const protectedReason = lastEnabled ? KEY_LAST_ENABLED_ID : undefined;
  return (
    <li
      data-testid={`key-row-${item.id}`}
      aria-busy={busy || undefined}
      className="flex min-h-12 min-w-0 flex-col gap-2 rounded-sm border border-border-soft bg-surface-sunken p-2.5"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5">
        <KeyIdentity item={item} index={index} />
        <KeyRowActions
          item={item}
          disabled={disabled}
          lastEnabled={lastEnabled}
          protectedReason={protectedReason}
          onToggle={onToggle}
          onEdit={onEdit}
          onDelete={onDelete}
        />
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-meta text-muted">
        <KeyMetaLabels item={item} />
        <KeyMoveButtons
          item={item}
          index={index}
          total={total}
          disabled={disabled}
          onMove={onMove}
        />
      </div>
    </li>
  );
}
