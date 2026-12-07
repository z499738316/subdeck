/*
 * 访问密钥面板（02 §2.3）：卡片弹窗与编辑器内联共用。工具行、条件提示、
 * 加载/错误/空/列表五态，新建/编辑/一次性结果/危险确认子对话框。
 */
import * as React from 'react';
import { Plus, RefreshCw } from 'lucide-react';
import type {
  AggregateKeyCreate,
  AggregateKeyUpdate,
  AggregateKeyView,
} from '@/lib/contracts/generated';
import type { Aggregate } from '@/pages/aggregates/aggregate-types';
import { errorMessage } from '@/lib/errors';
import { toast } from '@/lib/toast';
import { Alert } from '../ui-bits';
import { Button } from '@/components/ui/button';
import { isExpired } from '../aggregate-expiry-model';
import { KEY_MAX_COUNT } from './keys-model';
import {
  useAggregateKeyMutations,
  useAggregateKeysQuery,
  type AggregateKeyMutations,
} from './use-aggregate-keys';
import { KeysListBody } from './keys-list-body';
import { KeyCreateDialog } from './key-create-dialog';
import { KeyEditDialog } from './key-edit-dialog';
import { KeySecretResultDialog } from './key-secret-result';
import { KeyActionConfirmDialog, type KeyActionKind } from './key-action-confirms';

type KeyDialogState = { mode: 'create' } | { mode: 'edit'; keyView: AggregateKeyView } | null;

interface SecretState {
  mode: 'create' | 'rotate';
  keyId: number;
  keyName: string;
  secret: string;
}

interface ConfirmState {
  kind: KeyActionKind;
  keyView: AggregateKeyView;
}

function useKeysPanelState() {
  const [dialog, setDialog] = React.useState<KeyDialogState>(null);
  const [secret, setSecret] = React.useState<SecretState | null>(null);
  const [confirm, setConfirm] = React.useState<ConfirmState | null>(null);
  const [confirmPending, setConfirmPending] = React.useState(false);
  const [confirmError, setConfirmError] = React.useState('');
  return {
    dialog,
    setDialog,
    secret,
    setSecret,
    confirm,
    setConfirm,
    confirmPending,
    setConfirmPending,
    confirmError,
    setConfirmError,
  };
}

type PanelState = ReturnType<typeof useKeysPanelState>;

function useToggleActions(mutations: AggregateKeyMutations, state: PanelState) {
  const apply = async (keyView: AggregateKeyView, enabled: boolean): Promise<string> => {
    try {
      await mutations.setEnabled(keyView.id, enabled);
      toast.success(enabled ? '密钥启用' : '密钥停用');
      return '';
    } catch (err) {
      return errorMessage(err);
    }
  };
  const requestToggle = (keyView: AggregateKeyView, enabled: boolean) => {
    state.setConfirmError('');
    if (!enabled) {
      state.setConfirm({ kind: 'disable', keyView });
      return;
    }
    void apply(keyView, true).then((message) => {
      if (message) toast.error('启用失败', message);
    });
  };
  const confirmDisable = async () => {
    const keyView = state.confirm?.keyView;
    if (!keyView) return;
    state.setConfirmPending(true);
    state.setConfirmError('');
    const message = await apply(keyView, false);
    state.setConfirmPending(false);
    if (message) state.setConfirmError(message);
    else state.setConfirm(null);
  };
  return { requestToggle, confirmDisable };
}

function useCopyActions(mutations: AggregateKeyMutations, state: PanelState) {
  const requestCopy = (keyView: AggregateKeyView) => {
    state.setConfirmError('');
    state.setConfirm({ kind: 'copy', keyView });
  };
  const confirmCopy = async () => {
    const keyView = state.confirm?.keyView;
    if (!keyView) return;
    state.setConfirmPending(true);
    state.setConfirmError('');
    const message = await mutations.copyKeyLink(keyView.id);
    state.setConfirmPending(false);
    if (message) state.setConfirmError(message);
    else state.setConfirm(null);
  };
  return { requestCopy, confirmCopy };
}

function useRotateActions(mutations: AggregateKeyMutations, state: PanelState) {
  const requestRotate = (keyView: AggregateKeyView) => {
    state.setDialog(null);
    state.setConfirmError('');
    state.setConfirm({ kind: 'rotate', keyView });
  };
  const confirmRotate = async () => {
    const keyView = state.confirm?.keyView;
    if (!keyView) return;
    state.setConfirmPending(true);
    state.setConfirmError('');
    try {
      const result = await mutations.rotate(keyView.id);
      state.setSecret({
        mode: 'rotate',
        keyId: result.key.id,
        keyName: result.key.name,
        secret: result.secret,
      });
      state.setConfirm(null);
    } catch (err) {
      state.setConfirmError(errorMessage(err));
    } finally {
      state.setConfirmPending(false);
    }
  };
  return { requestRotate, confirmRotate };
}

function useDeleteActions(mutations: AggregateKeyMutations, state: PanelState) {
  const requestDelete = (keyView: AggregateKeyView) => {
    state.setConfirmError('');
    state.setConfirm({ kind: 'delete', keyView });
  };
  const confirmDelete = async () => {
    const keyView = state.confirm?.keyView;
    if (!keyView) return;
    state.setConfirmPending(true);
    state.setConfirmError('');
    try {
      await mutations.remove(keyView.id);
      toast.success('删除成功');
      state.setConfirm(null);
    } catch (err) {
      state.setConfirmError(errorMessage(err));
    } finally {
      state.setConfirmPending(false);
    }
  };
  return { requestDelete, confirmDelete };
}

function useFormActions(mutations: AggregateKeyMutations, state: PanelState) {
  const create = async (input: AggregateKeyCreate) => {
    const result = await mutations.create(input);
    state.setDialog(null);
    state.setSecret({
      mode: 'create',
      keyId: result.key.id,
      keyName: result.key.name,
      secret: result.secret,
    });
  };
  const save = async (keyView: AggregateKeyView, input: AggregateKeyUpdate) => {
    await mutations.update(keyView.id, input);
    state.setDialog(null);
    toast.success('保存成功');
  };
  const openEdit = (keyView: AggregateKeyView) => state.setDialog({ mode: 'edit', keyView });
  return { create, save, openEdit };
}

export function useAggregateKeysPanel(aggregate: Aggregate) {
  const query = useAggregateKeysQuery(aggregate);
  const mutations = useAggregateKeyMutations(aggregate.id);
  const state = useKeysPanelState();
  const toggle = useToggleActions(mutations, state);
  const copy = useCopyActions(mutations, state);
  const rotate = useRotateActions(mutations, state);
  const remove = useDeleteActions(mutations, state);
  const forms = useFormActions(mutations, state);
  return { aggregate, query, mutations, state, toggle, copy, rotate, remove, forms };
}

export type AggregateKeysPanelController = ReturnType<typeof useAggregateKeysPanel>;
type Panel = AggregateKeysPanelController;

function KeysPanelAlert({ aggregate }: { aggregate: Aggregate }) {
  const unusable = !aggregate.enabled || isExpired(aggregate.expiresAt, Date.now());
  if (!unusable) return null;
  return <Alert tone="warn">聚合停用，公开链接返回 404。</Alert>;
}

function CreateKeyButton({ panel, limitReached }: { panel: Panel; limitReached: boolean }) {
  const { query, mutations, state } = panel;
  const disabled = query.isLoading || query.isError || limitReached || mutations.creating;
  const reason =
    query.isLoading || query.isError
      ? '加载密钥后可新建'
      : limitReached
        ? `密钥上限 ${KEY_MAX_COUNT} 枚，请先删除不用的密钥`
        : undefined;
  return (
    <Button
      variant="secondary"
      size="sm"
      disabled={disabled}
      title={reason}
      aria-describedby={limitReached ? 'keys-limit-hint' : undefined}
      onClick={() => state.setDialog({ mode: 'create' })}
      data-testid="keys-create"
    >
      <Plus aria-hidden className="size-3.5" />
      新建密钥
    </Button>
  );
}

function KeysToolbar({ panel, limitReached }: { panel: Panel; limitReached: boolean }) {
  const query = panel.query;
  const data = query.data;
  const meta = data
    ? `${data.keyCount} 枚 · 启用 ${data.enabledKeyCount} 枚 · 上限 ${data.max}`
    : `上限 ${KEY_MAX_COUNT}`;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p data-testid="keys-meta" className="text-meta text-muted">
        {meta}
      </p>
      <div className="flex items-center gap-1">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="刷新密钥列表"
          title="刷新"
          loading={query.isFetching}
          disabled={query.isFetching}
          onClick={() => query.refetch()}
          data-testid="keys-refresh"
        >
          <RefreshCw aria-hidden className="size-4" />
        </Button>
        <CreateKeyButton panel={panel} limitReached={limitReached} />
      </div>
    </div>
  );
}

function KeysDialogs({ panel }: { panel: Panel }) {
  const { aggregate, query, mutations, state, toggle, copy, rotate, remove, forms } = panel;
  const keys = query.data?.keys ?? [];
  const editing = state.dialog?.mode === 'edit' ? state.dialog.keyView : null;
  const confirmKey = state.confirm?.keyView ?? null;
  const enabledCount = keys.filter((item) => item.enabled).length;
  const confirmHandler = () => {
    if (state.confirm?.kind === 'copy') void copy.confirmCopy();
    else if (state.confirm?.kind === 'rotate') void rotate.confirmRotate();
    else if (state.confirm?.kind === 'disable') void toggle.confirmDisable();
    else if (state.confirm?.kind === 'delete') void remove.confirmDelete();
  };
  return (
    <>
      <KeyCreateDialog
        open={state.dialog?.mode === 'create'}
        onOpenChange={(open) => (!open ? state.setDialog(null) : undefined)}
        aggregateName={aggregate.name}
        isAi={aggregate.kind === 'ai'}
        names={keys.map((item) => item.name)}
        pending={mutations.creating}
        onCreate={forms.create}
      />
      <KeyEditDialog
        open={Boolean(editing)}
        onOpenChange={(open) => (!open ? state.setDialog(null) : undefined)}
        keyView={editing}
        aggregateName={aggregate.name}
        isAi={aggregate.kind === 'ai'}
        names={keys.map((item) => item.name)}
        pending={mutations.isKeyPending(editing?.id ?? -1)}
        onSave={(input) => (editing ? forms.save(editing, input) : Promise.resolve())}
        onRotate={(key) => rotate.requestRotate(key)}
      />
      <KeySecretResultDialog
        open={Boolean(state.secret)}
        onOpenChange={(open) => (!open ? state.setSecret(null) : undefined)}
        mode={state.secret?.mode ?? 'create'}
        keyId={state.secret?.keyId ?? 0}
        keyName={state.secret?.keyName ?? ''}
        secret={state.secret?.secret ?? ''}
        onCopyLink={mutations.copyKeyLink}
      />
      <KeyActionConfirmDialog
        action={state.confirm?.kind ?? null}
        keyView={confirmKey}
        kind={aggregate.kind}
        isLastKey={(query.data?.keyCount ?? 0) <= 1}
        isLastEnabled={enabledCount === 1}
        loading={state.confirmPending}
        error={state.confirmError || null}
        onOpenChange={(open) => (!open ? state.setConfirm(null) : undefined)}
        onConfirm={confirmHandler}
      />
    </>
  );
}

export interface AggregateKeysPanelProps {
  aggregate: Aggregate;
  mode?: 'dialog' | 'inline';
}

export function AggregateKeysPanel({ aggregate, mode = 'dialog' }: AggregateKeysPanelProps) {
  const panel = useAggregateKeysPanel(aggregate);
  const data = panel.query.data;
  const max = data?.max ?? KEY_MAX_COUNT;
  const expired = isExpired(aggregate.expiresAt, Date.now());
  const usable = aggregate.enabled && !expired;
  const limitReached = (data?.keyCount ?? 0) >= max;
  return (
    <div
      data-testid="aggregate-keys-panel"
      data-mode={mode}
      className="flex min-w-0 flex-col gap-3"
    >
      <KeysPanelAlert aggregate={aggregate} />
      <KeysToolbar panel={panel} limitReached={limitReached} />
      <KeysListBody
        panel={panel}
        data={data}
        isAi={aggregate.kind === 'ai'}
        usable={usable}
        expired={expired}
        limitReached={limitReached}
      />
      <KeysDialogs panel={panel} />
    </div>
  );
}
