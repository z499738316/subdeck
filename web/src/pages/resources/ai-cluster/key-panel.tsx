/*
 * 基础信息 · 密钥：单一有序列表（P1a 契约，无旧版默认/额外/加权概念）。
 * 第一启用优先；启停/增删改/排序即时保存，不进入页面 dirty；auth=none 整面板只读。
 */
import { useEffect, useRef, useState } from 'react';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { SectionPanel } from '@/components/common/section-panel';
import { UPSTREAM_KEY_MAX } from '../ai-model/constants';
import type { UpstreamKeyItem } from '../ai-model/types';
import { UpstreamKeyDialog } from '../ai-model/upstream-key-dialog';
import {
  AUTH_NONE_NOTICE,
  KEY_LAST_ENABLED_ID,
  KEY_LIST_COOLDOWN_HINT,
  KEY_LIST_FOOTER,
  KEY_LIST_HINT,
  LAST_ENABLED_REASON,
  ORDER_FAILED,
  ORDER_SAVED,
  applyKeyOrder,
  enabledKeyCount,
  hasTestableModelRow,
  isLastEnabledKey,
  keyAddReason,
  keyTestRowState,
  movedKeyIds,
  sortKeys,
  type KeyTestRowState,
} from './key-actions';
import { KeyList } from './key-list';
import type { ClusterEditor } from './use-cluster-editor';

type KeyDialogState = { mode: 'create' | 'edit'; item?: UpstreamKeyItem } | null;

function KeyPanelDialogs({
  keys,
  dialog,
  setDialog,
  removeTarget,
  setRemoveTarget,
}: {
  keys: ClusterEditor['keys'];
  dialog: KeyDialogState;
  setDialog: (value: KeyDialogState) => void;
  removeTarget: UpstreamKeyItem | null;
  setRemoveTarget: (value: UpstreamKeyItem | null) => void;
}) {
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
        title={`删除密钥「${removeTarget?.name ?? ''}」？`}
        description="删除后无法恢复。"
        tone="danger"
        confirmLabel="删除密钥"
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

function PanelMessages({
  authNone,
  addReason,
  actionError,
  orderError,
  announcement,
}: {
  authNone: boolean;
  addReason: string | undefined;
  actionError: string | null;
  orderError: string | null;
  announcement: string;
}) {
  return (
    <>
      {authNone ? (
        <p
          data-testid="key-auth-none"
          className="rounded-sm border border-border-soft bg-surface-sunken px-2.5 py-2 text-meta text-text-soft"
        >
          {AUTH_NONE_NOTICE}
        </p>
      ) : addReason ? (
        <p data-testid="key-add-reason" className="text-meta text-muted">
          {addReason}
        </p>
      ) : null}
      {orderError ? (
        <p
          role="alert"
          data-testid="key-order-error"
          className="rounded-sm border border-danger/40 bg-danger-soft px-2.5 py-2 text-meta text-danger"
        >
          {orderError}
        </p>
      ) : null}
      {actionError && !orderError ? (
        <p
          role="alert"
          data-testid="key-action-error"
          className="rounded-sm border border-danger/40 bg-danger-soft px-2.5 py-2 text-meta text-danger"
        >
          {actionError}
        </p>
      ) : null}
      <p className="text-meta text-muted">{KEY_LIST_FOOTER}</p>
      <p id={KEY_LAST_ENABLED_ID} className="sr-only">
        {LAST_ENABLED_REASON}
      </p>
      <p role="status" data-testid="key-order-status" className="sr-only">
        {announcement}
      </p>
    </>
  );
}

function useKeyTestState(keys: ClusterEditor['keys']) {
  const [testStates, setTestStates] = useState<Record<string, KeyTestRowState>>({});
  const testInFlight = useRef<Set<string>>(new Set());
  const onTest = (item: UpstreamKeyItem) => {
    const id = String(item.id);
    if (testInFlight.current.has(id)) return;
    testInFlight.current.add(id);
    setTestStates((current) => ({ ...current, [id]: { phase: 'pending' } }));
    void keys.testKey(item).then(
      (result) => {
        testInFlight.current.delete(id);
        setTestStates((current) => ({ ...current, [id]: keyTestRowState(result) }));
      },
      () => {
        testInFlight.current.delete(id);
        setTestStates((current) => ({
          ...current,
          [id]: { phase: 'failed', text: '失败 · 网络错误' },
        }));
      },
    );
  };
  return { testStates, onTest };
}

function useKeyPanelActions(editor: ClusterEditor) {
  const keys = editor.keys;
  const [dialog, setDialog] = useState<KeyDialogState>(null);
  const [removeTarget, setRemoveTarget] = useState<UpstreamKeyItem | null>(null);
  const [orderError, setOrderError] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const [pendingOrder, setPendingOrder] = useState<Array<number | string> | null>(null);
  const { testStates, onTest } = useKeyTestState(keys);
  const baseItems = sortKeys(keys.data?.items ?? []);
  const items = pendingOrder ? applyKeyOrder(baseItems, pendingOrder) : baseItems;
  const openDialog = (value: KeyDialogState) => {
    keys.clearActionError();
    setDialog(value);
  };
  const onAdd = () => openDialog({ mode: 'create' });
  const onEdit = (item: UpstreamKeyItem) => openDialog({ mode: 'edit', item });
  const onDelete = (item: UpstreamKeyItem) => {
    keys.clearActionError();
    setRemoveTarget(item);
  };
  const onMove = (index: number, direction: -1 | 1) => {
    const ids = movedKeyIds(items, index, direction);
    if (!ids) return;
    keys.clearActionError();
    setPendingOrder(ids);
    setOrderError(null);
    void keys.reorder(ids).then((ok) => {
      setPendingOrder(null);
      if (ok) {
        setAnnouncement(ORDER_SAVED);
        return;
      }
      setOrderError(ORDER_FAILED);
      setAnnouncement(ORDER_FAILED);
      keys.refetch();
    });
  };
  const onToggle = (item: UpstreamKeyItem) => {
    if (isLastEnabledKey(items, item)) return;
    void keys.toggle(item);
  };
  return {
    dialog,
    setDialog,
    removeTarget,
    setRemoveTarget,
    orderError,
    announcement,
    items,
    testStates,
    openDialog,
    onAdd,
    onEdit,
    onDelete,
    onMove,
    onToggle,
    onTest,
  };
}

/** cooling 但缺 cooldownUntil 时回退「冷却」，并每个密钥触发一次列表 refetch。 */
function useMissingCooldownRefetch(items: UpstreamKeyItem[], refetch: () => void) {
  const refetched = useRef<Set<string>>(new Set());
  useEffect(() => {
    const missing = items.filter(
      (item) => item.cooling && !String(item.cooldownUntil ?? '').trim(),
    );
    const fresh = missing.filter((item) => !refetched.current.has(String(item.id)));
    if (!fresh.length) return;
    for (const item of fresh) refetched.current.add(String(item.id));
    refetch();
  }, [items, refetch]);
}

function KeyAddButton({
  authNone,
  addDisabled,
  addReason,
  onAdd,
}: {
  authNone: boolean;
  addDisabled: boolean;
  addReason: string | undefined;
  onAdd: () => void;
}) {
  return (
    <Button
      variant="secondary"
      size="sm"
      disabled={addDisabled}
      title={authNone ? AUTH_NONE_NOTICE : addReason}
      aria-describedby={!authNone && addReason ? 'key-add-reason' : undefined}
      onClick={onAdd}
      data-testid="key-add"
    >
      <Plus aria-hidden className="size-3.5" />
      新增密钥
    </Button>
  );
}

export function KeyPanel({ editor }: { editor: ClusterEditor }) {
  const keys = editor.keys;
  const actions = useKeyPanelActions(editor);
  const authNone = editor.values.auth === 'none';
  const max = keys.data?.max ?? UPSTREAM_KEY_MAX;
  const enabled = keys.data?.enabledCount ?? enabledKeyCount(actions.items);
  const busy = editor.saving || keys.mutating || editor.test.testing;
  const addDisabled = busy || authNone || !keys.canAdd;
  const addReason = keys.data ? keyAddReason(keys.canAdd, max) : undefined;
  const canTest = !authNone && hasTestableModelRow(editor.values);
  useMissingCooldownRefetch(actions.items, keys.refetch);
  return (
    <SectionPanel
      title="密钥"
      meta={`${enabled} 个启用 / 上限 ${max}`}
      data-testid="key-panel"
      className="min-w-0"
      actions={
        <KeyAddButton
          authNone={authNone}
          addDisabled={addDisabled}
          addReason={addReason}
          onAdd={actions.onAdd}
        />
      }
    >
      <div className="flex min-w-0 flex-col gap-2.5">
        <p className="text-meta text-muted">{KEY_LIST_HINT}</p>
        <p className="text-hint text-dim">{KEY_LIST_COOLDOWN_HINT}</p>
        <PanelMessages
          authNone={authNone}
          addReason={addReason}
          actionError={keys.actionError}
          orderError={actions.orderError}
          announcement={actions.announcement}
        />
        <KeyList
          editor={editor}
          items={actions.items}
          disabled={busy || authNone}
          canTest={canTest}
          testStates={actions.testStates}
          actions={actions}
        />
      </div>
      <KeyPanelDialogs
        keys={keys}
        dialog={actions.dialog}
        setDialog={actions.setDialog}
        removeTarget={actions.removeTarget}
        setRemoveTarget={actions.setRemoveTarget}
      />
    </SectionPanel>
  );
}
