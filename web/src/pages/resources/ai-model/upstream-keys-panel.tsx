import { useState } from 'react';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { ErrorState } from '@/components/common/error-state';
import { LoadingState } from '@/components/common/loading-state';
import { StatusLamp } from '@/components/common/status-lamp';
import { formatDateTime } from '@/lib/format';
import { UPSTREAM_KEY_MAX } from './constants';
import type { UpstreamKeyItem } from './types';
import type { BudgetEditor } from './use-budget-editor';
import type { AiModelEditor } from './use-ai-model-editor';
import type { UpstreamKeysEditor } from './use-upstream-keys';
import { UpstreamKeyDialog } from './upstream-key-dialog';

function keyStatus(item: UpstreamKeyItem): {
  status: 'ok' | 'warn' | 'error' | 'idle';
  label: string;
} {
  if (item.cooling) return { status: 'warn', label: '冷却中' };
  if (!item.enabled) return { status: 'error', label: '已停用' };
  if (item.set === false) return { status: 'idle', label: '未设置' };
  return { status: 'ok', label: '启用' };
}

function keyRowMeta(item: UpstreamKeyItem) {
  return (
    <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-meta text-muted">
      <span>权重 {item.weight}</span>
      <span>最近使用 {item.lastUsedAt ? formatDateTime(item.lastUsedAt) : '—'}</span>
      {item.failureCount ? <span className="text-warn">失败 {item.failureCount} 次</span> : null}
      {item.lastErrorCode ? (
        <span className="text-danger">最后错误 {item.lastErrorCode}</span>
      ) : null}
      {item.cooling && item.cooldownUntil ? (
        <span className="text-warn">冷却至 {formatDateTime(item.cooldownUntil)}</span>
      ) : null}
    </div>
  );
}

function KeyRow({
  item,
  pending,
  onEdit,
  onToggle,
  onRemove,
}: {
  item: UpstreamKeyItem;
  pending: boolean;
  onEdit?: () => void;
  onToggle?: () => void;
  onRemove?: () => void;
}) {
  const state = keyStatus(item);
  return (
    <div className="flex flex-col gap-2 rounded-sm border border-border-soft bg-surface-sunken p-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <span className="truncate text-label font-medium text-text-soft">{item.name}</span>
          {item.isDefault ? (
            <span className="rounded-xs border border-accent-border bg-accent-soft px-1.5 py-0.5 text-meta text-accent">
              默认
            </span>
          ) : null}
          <StatusLamp status={state.status} label={state.label} />
          <span className="font-mono text-meta text-muted">
            {item.set === false ? '未设置' : item.mask || '••••••••'}
          </span>
        </div>
        {keyRowMeta(item)}
      </div>
      {!item.isDefault ? (
        <div className="flex flex-wrap gap-1.5">
          <Button variant="secondary" size="sm" disabled={pending} onClick={onToggle}>
            {item.enabled ? '停用' : '启用'}
          </Button>
          <Button variant="secondary" size="sm" disabled={pending} onClick={onEdit}>
            <Pencil aria-hidden className="size-3.5" />
            编辑
          </Button>
          <Button variant="danger-outline" size="sm" disabled={pending} onClick={onRemove}>
            <Trash2 aria-hidden className="size-3.5" />
            吊销
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function KeyStrategy({ budget }: { budget: BudgetEditor }) {
  return (
    <div className="flex flex-col gap-1.5 rounded-sm border border-border-soft bg-surface-sunken p-3">
      <span className="text-label font-medium text-text-soft">轮换策略</span>
      <RadioGroup
        value={budget.keyStrategy}
        onValueChange={(value) => budget.setKeyStrategy(value === 'first' ? 'first' : 'rotate')}
        className="grid grid-cols-1 gap-1.5 sm:grid-cols-2"
        aria-label="上游密钥轮换策略"
      >
        <label htmlFor="key-strategy-rotate" className="flex cursor-pointer items-start gap-2">
          <RadioGroupItem id="key-strategy-rotate" value="rotate" className="mt-0.5" />
          <span>
            <span className="block text-label text-text-soft">轮换（rotate）</span>
            <span className="block text-meta text-muted">按权重在可用密钥中轮换</span>
          </span>
        </label>
        <label htmlFor="key-strategy-first" className="flex cursor-pointer items-start gap-2">
          <RadioGroupItem id="key-strategy-first" value="first" className="mt-0.5" />
          <span>
            <span className="block text-label text-text-soft">优先（first）</span>
            <span className="block text-meta text-muted">优先使用第一个可用密钥</span>
          </span>
        </label>
      </RadioGroup>
      <p className="text-meta text-muted">策略随预算/页面保存提交；密钥增删改即时生效。</p>
    </div>
  );
}

function KeyList({
  keys,
  onEdit,
  onRemove,
}: {
  keys: UpstreamKeysEditor;
  onEdit: (item: UpstreamKeyItem) => void;
  onRemove: (item: UpstreamKeyItem) => void;
}) {
  if (!keys.data) return null;
  return (
    <div className="flex flex-col gap-2">
      <KeyRow item={keys.data.defaultKey} pending={keys.mutating} />
      {keys.data.items.length ? (
        keys.data.items.map((item) => (
          <KeyRow
            key={String(item.id)}
            item={item}
            pending={keys.mutating}
            onEdit={() => onEdit(item)}
            onToggle={() => void keys.toggle(item)}
            onRemove={() => onRemove(item)}
          />
        ))
      ) : (
        <p className="rounded-sm border border-dashed border-border-strong p-3 text-meta text-muted">
          还没有额外密钥；默认密钥沿用资源 API Key。
        </p>
      )}
    </div>
  );
}

interface KeyDialogControls {
  dialog: { mode: 'create' | 'edit'; item?: UpstreamKeyItem } | null;
  setDialog: (value: { mode: 'create' | 'edit'; item?: UpstreamKeyItem } | null) => void;
  removeTarget: UpstreamKeyItem | null;
  setRemoveTarget: (value: UpstreamKeyItem | null) => void;
}

function KeyDialogs({ keys, controls }: { keys: UpstreamKeysEditor; controls: KeyDialogControls }) {
  const { dialog, setDialog, removeTarget, setRemoveTarget } = controls;
  const closeDialog = () => {
    setDialog(null);
    keys.clearActionError();
  };
  return (
    <>
      <UpstreamKeyDialog
        open={Boolean(dialog)}
        mode={dialog?.mode ?? 'create'}
        item={dialog?.item}
        pending={keys.mutating}
        actionError={keys.actionError}
        onOpenChange={(open) => (!open ? closeDialog() : undefined)}
        onSubmit={(input) =>
          dialog?.mode === 'edit' && dialog.item
            ? keys.update(dialog.item, input)
            : keys.create(input)
        }
      />
      <ConfirmDialog
        open={Boolean(removeTarget)}
        onOpenChange={(open) => {
          if (!open) {
            setRemoveTarget(null);
            keys.clearActionError();
          }
        }}
        title={`吊销密钥「${removeTarget?.name ?? ''}」？`}
        description="吊销后立即从轮换池移除，使用该密钥的请求将失败；不可恢复。默认密钥需在上游连接中清除。"
        tone="danger"
        confirmLabel="吊销密钥"
        loading={keys.mutating}
        error={keys.actionError}
        onConfirm={() => {
          if (!removeTarget) return;
          void keys.remove(removeTarget).then((ok) => {
            if (ok) setRemoveTarget(null);
          });
        }}
      />
    </>
  );
}

function upstreamKeysHeader({
  keys,
  addReason,
  onAdd,
}: {
  keys: UpstreamKeysEditor;
  addReason: string | undefined;
  onAdd: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span className="text-label font-medium text-text-soft">
        上游密钥池 · {keys.data?.count ?? 0}/{keys.data?.max ?? UPSTREAM_KEY_MAX}
      </span>
      <Button
        variant="secondary"
        size="sm"
        disabled={!keys.canAdd || keys.mutating}
        title={addReason}
        onClick={onAdd}
        data-testid="action-add-upstream-key"
      >
        <Plus aria-hidden className="size-3.5" />
        新增密钥
      </Button>
    </div>
  );
}

export function UpstreamKeysPanel({ editor }: { editor: AiModelEditor }) {
  const keys = editor.keys;
  const [dialog, setDialog] = useState<KeyDialogControls['dialog']>(null);
  const [removeTarget, setRemoveTarget] = useState<UpstreamKeyItem | null>(null);
  const addReason = keys.canAdd
    ? undefined
    : `最多 ${keys.data?.max ?? UPSTREAM_KEY_MAX} 个密钥（含默认），请先吊销一个`;
  const openDialog = (mode: 'create' | 'edit', item?: UpstreamKeyItem) => {
    keys.clearActionError();
    setDialog({ mode, item });
  };

  return (
    <div className="flex flex-col gap-3" data-testid="upstream-keys-panel">
      <KeyStrategy budget={editor.budget} />
      {upstreamKeysHeader({ keys, addReason, onAdd: () => openDialog('create') })}
      {addReason ? <p className="text-meta text-muted">{addReason}</p> : null}
      {keys.isLoading ? <LoadingState variant="form" rows={2} label="正在加载上游密钥" /> : null}
      {keys.queryError ? (
        <ErrorState
          compact
          title="上游密钥加载失败"
          message={keys.queryError}
          onRetry={keys.refetch}
        />
      ) : null}
      <KeyList
        keys={keys}
        onEdit={(item) => openDialog('edit', item)}
        onRemove={(item) => {
          keys.clearActionError();
          setRemoveTarget(item);
        }}
      />
      {keys.actionError ? (
        <p
          role="alert"
          className="rounded-sm border border-danger/40 bg-danger-soft px-2.5 py-2 text-meta text-danger"
        >
          {keys.actionError}
        </p>
      ) : null}
      <KeyDialogs keys={keys} controls={{ dialog, setDialog, removeTarget, setRemoveTarget }} />
    </div>
  );
}
