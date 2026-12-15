/*
 * 访问密钥面板控制器：状态、查询/变更与危险操作确认编排。
 * 从组件文件拆出，避免组件文件同时导出 Hook 触发 react-refresh 警告。
 */
import * as React from 'react';
import type {
  AggregateKeyCreate,
  AggregateKeyUpdate,
  AggregateKeyView,
} from '@/lib/contracts/generated';
import type { Aggregate, AggregateKind } from '@/pages/aggregates/aggregate-types';
import { errorMessage } from '@/lib/errors';
import { toast } from '@/lib/toast';
import {
  useAggregateKeyMutations,
  useAggregateKeysQuery,
  type AggregateKeyMutations,
} from './use-aggregate-keys';
import type { KeyActionKind } from './key-confirm-text';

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

interface LinkTarget {
  id: number;
  name: string;
}

function useKeysPanelState() {
  const [dialog, setDialog] = React.useState<KeyDialogState>(null);
  const [secret, setSecret] = React.useState<SecretState | null>(null);
  const [confirm, setConfirm] = React.useState<ConfirmState | null>(null);
  const [linkTarget, setLinkTarget] = React.useState<LinkTarget | null>(null);
  const [confirmPending, setConfirmPending] = React.useState(false);
  const [confirmError, setConfirmError] = React.useState('');
  return {
    dialog,
    setDialog,
    secret,
    setSecret,
    confirm,
    setConfirm,
    linkTarget,
    setLinkTarget,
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

function useCopyActions(mutations: AggregateKeyMutations, state: PanelState, kind: AggregateKind) {
  const requestCopy = (keyView: AggregateKeyView) => {
    state.setConfirmError('');
    if (kind === 'substore') {
      state.setLinkTarget(keyView);
      return;
    }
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
  const copy = useCopyActions(mutations, state, aggregate.kind);
  const rotate = useRotateActions(mutations, state);
  const remove = useDeleteActions(mutations, state);
  const forms = useFormActions(mutations, state);
  return { aggregate, query, mutations, state, toggle, copy, rotate, remove, forms };
}

export type AggregateKeysPanelController = ReturnType<typeof useAggregateKeysPanel>;
