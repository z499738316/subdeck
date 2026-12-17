/*
 * 访问密钥单行（02 §2.4）：状态/名称/旧密钥/卡片默认/掩码 + 备注 + 元信息 + 操作。
 * 纯展示：启停确认、复制确认、编辑/轮换/删除均由面板处理；不显示密钥值或 id。
 */
import * as React from 'react';
import { Copy, Pencil, RefreshCw, Trash2, type LucideIcon } from 'lucide-react';
import type { AggregateKeyView } from '@/lib/contracts/generated';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { StatusChip } from '@/components/common/status-chip';
import { formatDate, formatDateTime, formatNumber, formatRelative } from '@/lib/format';
import { budgetSummary, budgetSummaryTitle, quotaSummary } from './keys-model';

export interface KeyRowProps {
  keyView: AggregateKeyView;
  isAi: boolean;
  isCardDefault: boolean;
  pending: boolean;
  aggregateEnabled: boolean;
  aggregateExpired: boolean;
  onToggle: (keyView: AggregateKeyView, enabled: boolean) => void;
  onCopyLink: (keyView: AggregateKeyView) => void;
  onEdit: (keyView: AggregateKeyView) => void;
  onRotate: (keyView: AggregateKeyView) => void;
  onDelete: (keyView: AggregateKeyView) => void;
}

function copyDisabledReason(props: {
  enabled: boolean;
  aggregateEnabled: boolean;
  aggregateExpired: boolean;
}): string {
  if (!props.enabled) return '启用密钥后可复制';
  if (props.aggregateExpired) return '聚合到期，链接不可用';
  if (!props.aggregateEnabled) return '启用聚合后可复制';
  return '';
}

function KeyRowIdentity({
  keyView,
  isLegacy,
  isCardDefault,
}: {
  keyView: AggregateKeyView;
  isLegacy: boolean;
  isCardDefault: boolean;
}) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5">
      <StatusChip tone={keyView.enabled ? 'success' : 'neutral'} className="shrink-0">
        {keyView.enabled ? '启用' : '停用'}
      </StatusChip>
      <span
        data-testid={`key-name-${keyView.id}`}
        className="min-w-0 max-w-full truncate text-label font-semibold text-text"
        title={keyView.name}
      >
        {keyView.name}
      </span>
      {isLegacy ? <Badge tone="neutral">旧密钥</Badge> : null}
      {isCardDefault && keyView.enabled ? (
        <span className="shrink-0 text-meta text-accent" title="卡片复制使用此密钥">
          卡片默认
        </span>
      ) : null}
      <span
        className="min-w-0 max-w-full truncate font-mono text-meta text-muted"
        title={keyView.mask || '无掩码'}
      >
        {keyView.mask || '—'}
      </span>
    </div>
  );
}

function KeyRowMeta({ keyView, isAi }: { keyView: AggregateKeyView; isAi: boolean }) {
  const lastUsed = keyView.lastUsedAt ? formatRelative(keyView.lastUsedAt) : '未使用';
  return (
    <>
      <span
        title={keyView.lastUsedAt ? `最后使用：${formatDateTime(keyView.lastUsedAt)}` : '从未使用'}
      >
        最后使用：{lastUsed}
      </span>
      <span>请求：{formatNumber(keyView.requestCount)}</span>
      <span title={`创建：${formatDateTime(keyView.createdAt)}`}>
        创建：{formatDate(keyView.createdAt)}
      </span>
      {isAi ? (
        <>
          <span className="max-w-full truncate" title={quotaSummary(keyView.quota)}>
            配额：{quotaSummary(keyView.quota)}
          </span>
          <span className="max-w-full truncate" title={budgetSummaryTitle(keyView.budget)}>
            {budgetSummary(keyView.budget)}
          </span>
        </>
      ) : null}
    </>
  );
}

function RowIconButton({
  testId,
  label,
  title,
  disabled,
  danger,
  describedBy,
  onClick,
  icon: Icon,
}: {
  testId: string;
  label: string;
  title: string;
  disabled: boolean;
  danger?: boolean;
  describedBy?: string;
  onClick: () => void;
  icon: LucideIcon;
}) {
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={label}
      title={title}
      aria-describedby={describedBy}
      disabled={disabled}
      onClick={onClick}
      data-testid={testId}
      className={danger ? 'text-danger hover:bg-danger-soft hover:text-danger' : undefined}
    >
      <Icon aria-hidden className="size-4" />
    </Button>
  );
}

function KeyRowActions({
  props,
  copyReason,
  reasonId,
}: {
  props: KeyRowProps;
  copyReason: string;
  reasonId: string;
}) {
  const { keyView, pending } = props;
  const name = keyView.name;
  return (
    <div className="ml-auto flex items-center gap-1">
      <Switch
        checked={keyView.enabled}
        disabled={pending}
        aria-label={`${keyView.enabled ? '停用' : '启用'}密钥「${name}」`}
        onCheckedChange={(next) => props.onToggle(keyView, next === true)}
        data-testid={`key-toggle-${keyView.id}`}
      />
      <RowIconButton
        testId={`key-copy-${keyView.id}`}
        label={`复制密钥「${name}」的受保护链接`}
        title={copyReason || '复制受保护链接'}
        describedBy={copyReason ? reasonId : undefined}
        disabled={Boolean(copyReason) || pending}
        onClick={() => props.onCopyLink(keyView)}
        icon={Copy}
      />
      <RowIconButton
        testId={`key-edit-${keyView.id}`}
        label={`编辑密钥「${name}」`}
        title="编辑密钥"
        disabled={pending}
        onClick={() => props.onEdit(keyView)}
        icon={Pencil}
      />
      <RowIconButton
        testId={`key-rotate-${keyView.id}`}
        label={`轮换密钥「${name}」`}
        title="轮换密钥"
        disabled={pending}
        onClick={() => props.onRotate(keyView)}
        icon={RefreshCw}
      />
      <RowIconButton
        testId={`key-delete-${keyView.id}`}
        label={`删除密钥「${name}」`}
        title="删除密钥"
        disabled={pending}
        danger
        onClick={() => props.onDelete(keyView)}
        icon={Trash2}
      />
    </div>
  );
}

export function KeyRow(props: KeyRowProps) {
  const { keyView, pending, isAi, isCardDefault } = props;
  const reasonId = React.useId();
  const copyReason = copyDisabledReason({
    enabled: keyView.enabled,
    aggregateEnabled: props.aggregateEnabled,
    aggregateExpired: props.aggregateExpired,
  });
  return (
    <li
      data-testid={`key-row-${keyView.id}`}
      aria-busy={pending || undefined}
      className="flex min-w-0 flex-col gap-2 rounded-sm border border-border-soft bg-surface-sunken p-2.5"
    >
      <KeyRowIdentity keyView={keyView} isLegacy={keyView.isLegacy} isCardDefault={isCardDefault} />
      {keyView.remark ? (
        <p className="min-w-0 truncate text-meta text-dim" title={keyView.remark}>
          {keyView.remark}
        </p>
      ) : null}
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 text-meta text-muted">
        <KeyRowMeta keyView={keyView} isAi={isAi} />
        <KeyRowActions props={props} copyReason={copyReason} reasonId={reasonId} />
      </div>
      {copyReason ? (
        <span id={reasonId} className="sr-only">
          {copyReason}
        </span>
      ) : null}
    </li>
  );
}
