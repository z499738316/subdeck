import { useEffect, useRef, useState, type RefObject } from 'react';
import type { PluginDetail } from '@/lib/contracts/generated';
import { toast } from '@/lib/toast';
import {
  bindingErrorMessage,
  bindingsConfirmDescription,
  isNotFoundError,
  sameBindingIds,
  sortedBindingIds,
} from './plugin-model';
import { useUpdatePluginBindings } from './use-plugins';

export interface BindingsDialogState {
  q: string;
  page: number;
  selected: Set<number>;
  error: string | null;
  confirmOpen: boolean;
  errorRef: RefObject<HTMLDivElement | null>;
  setPage: (page: number) => void;
  setError: (error: string | null) => void;
  setConfirmOpen: (open: boolean) => void;
  onSearchChange: (value: string) => void;
  onToggle: (id: number, checked: boolean) => void;
  onClear: () => void;
}

export function useBindingsDialogState(open: boolean, plugin: PluginDetail): BindingsDialogState {
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const errorRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setQ('');
    setPage(1);
    setSelected(new Set(plugin.bindings.map((binding) => binding.aggregateId)));
    setError(null);
    setConfirmOpen(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 仅在打开或切换插件时重置
  }, [open, plugin.id]);

  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);

  const onToggle = (id: number, checked: boolean) => {
    setSelected((prev) => {
      if (checked && !prev.has(id) && prev.size >= 100) return prev;
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  return {
    q,
    page,
    selected,
    error,
    confirmOpen,
    errorRef,
    setPage,
    setError,
    setConfirmOpen,
    onSearchChange: (value: string) => {
      setQ(value);
      setPage(1);
    },
    onToggle,
    onClear: () => setSelected(new Set()),
  };
}

export interface BindingsSaveState {
  saving: boolean;
  changed: boolean;
  ids: number[];
  description: string;
  onSaveClick: () => void;
  onConfirm: () => void;
  onConfirmOpenChange: (open: boolean) => void;
  onDialogOpenChange: (open: boolean) => void;
}

function useBindingsSaveMutation(
  plugin: PluginDetail,
  state: BindingsDialogState,
  onOpenChange: (open: boolean) => void,
  onSaved: () => void,
  onNotFound?: () => void,
) {
  const mutation = useUpdatePluginBindings();
  const saving = mutation.isPending;
  const ids = sortedBindingIds(state.selected);
  const runSave = () => {
    state.setError(null);
    mutation.mutate(
      { id: plugin.id, aggregateIds: ids },
      {
        onSuccess: () => {
          state.setConfirmOpen(false);
          toast.success('绑定保存成功');
          onOpenChange(false);
          onSaved();
        },
        onError: (error) => {
          state.setConfirmOpen(false);
          state.setError(bindingErrorMessage(error));
          if (isNotFoundError(error)) onNotFound?.();
        },
      },
    );
  };
  return { mutation, saving, ids, runSave };
}

export function useBindingsSave({
  active,
  plugin,
  state,
  onOpenChange,
  onSaved,
  onNotFound,
}: {
  active: boolean;
  plugin: PluginDetail;
  state: BindingsDialogState;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
  onNotFound?: () => void;
}): BindingsSaveState {
  const { mutation, saving, ids, runSave } = useBindingsSaveMutation(
    plugin,
    state,
    onOpenChange,
    onSaved,
    onNotFound,
  );
  const changed = !sameBindingIds(
    state.selected,
    plugin.bindings.map((binding) => binding.aggregateId),
  );
  useEffect(() => {
    if (!active) mutation.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 关闭对话框时清理 mutation 状态
  }, [active]);
  return {
    saving,
    changed,
    ids,
    description: bindingsConfirmDescription(ids),
    onSaveClick: () => {
      if (plugin.enabled) state.setConfirmOpen(true);
      else runSave();
    },
    onConfirm: runSave,
    onConfirmOpenChange: (next: boolean) => {
      if (saving && !next) return;
      state.setConfirmOpen(next);
    },
    onDialogOpenChange: (next: boolean) => {
      if (saving && !next) return;
      onOpenChange(next);
    },
  };
}
