/*
 * 密钥有序列表的单行：序号、状态标签、名称、掩码、最近使用/失败、测试+结果、启停/编辑/删除/上移/下移。
 * 纯展示：所有操作由 key-panel 处理；最后启用保护由禁用 + aria-describedby 说明。
 */
import { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, CheckCircle2, Loader2, Pencil, Trash2, XCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { StatusChip } from '@/components/common/status-chip';
import type { UpstreamKeyItem } from '../ai-model/types';
import {
  KEY_LAST_ENABLED_ID,
  cooldownDeadline,
  keyMetaLabels,
  keyStatusView,
  type KeyTestRowState,
} from './key-actions';

interface KeyRowProps {
  item: UpstreamKeyItem;
  index: number;
  total: number;
  disabled: boolean;
  lastEnabled: boolean;
  busy: boolean;
  canTest: boolean;
  testState?: KeyTestRowState;
  onToggle: (item: UpstreamKeyItem) => void;
  onEdit: (item: UpstreamKeyItem) => void;
  onDelete: (item: UpstreamKeyItem) => void;
  onMove: (index: number, direction: -1 | 1) => void;
  onTest: (item: UpstreamKeyItem) => void;
}

/**
 * 冷却倒计时时钟：剩余 <60 秒每秒重算，其余每 5 秒；到 0 立即切换，不刷新页面。
 * cooldownUntil 缺失时不伪造剩余时间（由 keyStatusView 回退「冷却」）。
 */
function useCooldownNow(item: UpstreamKeyItem): number {
  const deadline = cooldownDeadline(item);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!item.cooling || deadline === null) return undefined;
    let timer: number | undefined;
    const schedule = () => {
      const remaining = deadline - Date.now();
      if (remaining <= 0) return;
      timer = window.setTimeout(
        () => {
          setNow(Date.now());
          schedule();
        },
        remaining < 60_000 ? 1000 : 5000,
      );
    };
    setNow(Date.now());
    schedule();
    return () => {
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [item.cooling, deadline]);
  return now;
}

function KeyIdentity({ item, index, now }: { item: UpstreamKeyItem; index: number; now: number }) {
  const status = keyStatusView(item, now);
  return (
    <>
      <span
        className="w-8 shrink-0 font-mono text-meta text-muted"
        aria-label={`第 ${index + 1} 个密钥`}
      >
        #{index + 1}
      </span>
      <StatusChip
        tone={status.tone}
        testId={`key-status-${item.id}`}
        className="shrink-0 whitespace-nowrap"
      >
        {status.label}
      </StatusChip>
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
        <span key={label}>{label}</span>
      ))}
    </>
  );
}

/** 行内测试结果：空闲保留空位；文案只含状态码/固定原因。 */
function KeyTestResult({
  item,
  state,
}: {
  item: UpstreamKeyItem;
  state: KeyTestRowState | undefined;
}) {
  return (
    <span
      role="status"
      aria-live="polite"
      data-testid={`key-test-result-${item.id}`}
      className="inline-flex min-h-6 min-w-[112px] shrink-0 items-center gap-1 whitespace-nowrap text-meta"
    >
      {state?.phase === 'pending' ? (
        <>
          <Loader2 aria-hidden className="size-3.5 animate-spin text-muted" />
          <span className="text-muted">测试中…</span>
        </>
      ) : null}
      {state?.phase === 'passed' ? (
        <>
          <CheckCircle2 aria-hidden className="size-3.5 text-success" />
          <span className="text-success">{state.text}</span>
        </>
      ) : null}
      {state?.phase === 'failed' ? (
        <>
          <XCircle aria-hidden className="size-3.5 text-danger" />
          <span className="text-danger">{state.text}</span>
        </>
      ) : null}
    </span>
  );
}

function KeyTestControl({
  item,
  disabled,
  state,
  onTest,
}: {
  item: UpstreamKeyItem;
  disabled: boolean;
  state: KeyTestRowState | undefined;
  onTest: (item: UpstreamKeyItem) => void;
}) {
  const pending = state?.phase === 'pending';
  return (
    <div className="flex min-w-0 items-center gap-2">
      <Button
        variant="secondary"
        size="sm"
        loading={pending}
        loadingLabel="测试中…"
        disabled={disabled || pending}
        aria-label={`测试密钥「${item.name}」`}
        title="用这把密钥测试上游"
        onClick={() => onTest(item)}
        data-testid={`key-test-${item.id}`}
      >
        测试
      </Button>
      <KeyTestResult item={item} state={state} />
    </div>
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
  canTest,
  testState,
  onToggle,
  onEdit,
  onDelete,
  onMove,
  onTest,
}: KeyRowProps) {
  const protectedReason = lastEnabled ? KEY_LAST_ENABLED_ID : undefined;
  const now = useCooldownNow(item);
  const testing = testState?.phase === 'pending';
  return (
    <li
      data-testid={`key-row-${item.id}`}
      aria-busy={busy || testing || undefined}
      className="flex min-h-12 min-w-0 flex-col gap-2 rounded-sm border border-border-soft bg-surface-sunken p-2.5"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5">
        <KeyIdentity item={item} index={index} now={now} />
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
        {canTest ? (
          <KeyTestControl item={item} disabled={disabled} state={testState} onTest={onTest} />
        ) : null}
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
