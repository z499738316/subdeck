import * as React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import type { Aggregate, AggregateKind, Resource } from '@/pages/aggregates/aggregate-types';
import { createAggregateForm, type AggregateFormState } from './aggregate-model';
import { deleteAggregateEditor, saveAggregateEditor } from './aggregate-editor-actions';
import { newFormForKind } from './aggregate-editor-forms';

export function useAggregateEditorState(
  open: boolean,
  existing?: Aggregate | null,
  createKind?: AggregateKind,
) {
  const [form, setForm] = React.useState(() => createAggregateForm(existing, createKind));
  const [errors, setErrors] = React.useState<string[]>([]);
  const [fullConfigRowErrors, setFullConfigRowErrors] = React.useState<Record<string, string>>({});
  const [saving, setSaving] = React.useState(false);
  const [conflictOpen, setConflictOpen] = React.useState(false);
  const [dirty, setDirty] = React.useState(false);
  const [closeOpen, setCloseOpen] = React.useState(false);
  const [deleteOpen, setDeleteOpen] = React.useState(false);
  const [deleting, setDeleting] = React.useState(false);
  React.useEffect(() => {
    if (!open) return;
    setForm(createAggregateForm(existing, createKind));
    setErrors([]);
    setFullConfigRowErrors({});
    setDirty(false);
    setConflictOpen(false);
  }, [open, existing, createKind]);
  const patch = (next: Partial<AggregateFormState>) => {
    setForm((current) => ({ ...current, ...next }));
    if (next.fullConfigTemplates !== undefined) setFullConfigRowErrors({});
    setDirty(true);
  };
  const setKind = (kind: AggregateKind) => {
    setForm((current) => newFormForKind(current, kind));
    setFullConfigRowErrors({});
    setDirty(true);
  };
  return {
    form,
    setForm,
    patch,
    setKind,
    errors,
    setErrors,
    fullConfigRowErrors,
    setFullConfigRowErrors,
    saving,
    setSaving,
    conflictOpen,
    setConflictOpen,
    dirty,
    setDirty,
    closeOpen,
    setCloseOpen,
    deleteOpen,
    setDeleteOpen,
    deleting,
    setDeleting,
  };
}

export function useAggregateEditorActions(options: {
  state: ReturnType<typeof useAggregateEditorState>;
  existing?: Aggregate | null;
  onOpenChange: (open: boolean) => void;
  onSaved?: (aggregate: Aggregate, warnings: string[]) => void;
  /** 类型选择器选中「MCP 聚合」：就地切换 MCP 编辑器，不跳路由（2.4.0）。 */
  onSwitchToMcp?: () => void;
  /** 已加载的资源；文件聚合用于删除/格式不匹配校验，null 表示未加载。 */
  resources?: Resource[] | null;
}) {
  const { state, existing, onOpenChange, onSaved, onSwitchToMcp, resources } = options;
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const buildSaveOptions = (conflictRetry?: boolean) => ({
    form: state.form,
    existing,
    conflictRetry,
    queryClient,
    navigate,
    onOpenChange,
    onSaved,
    setSaving: state.setSaving,
    setErrors: state.setErrors,
    setFullConfigRowErrors: state.setFullConfigRowErrors,
    setDirty: state.setDirty,
    setConflictOpen: state.setConflictOpen,
    resources,
  });
  const save = () => void saveAggregateEditor(buildSaveOptions());
  /** 冲突弹窗确认：基于最新 revision 重新保存，不发送 force。 */
  const retryConflict = () => void saveAggregateEditor(buildSaveOptions(true));
  const remove = () =>
    void deleteAggregateEditor({
      existing,
      queryClient,
      onOpenChange,
      setDeleting: state.setDeleting,
      setDeleteOpen: state.setDeleteOpen,
      setDirty: state.setDirty,
    });
  const requestClose = () => {
    if (state.dirty) state.setCloseOpen(true);
    else onOpenChange(false);
  };
  const switchToMcp = () => onSwitchToMcp?.();
  return { save, retryConflict, remove, requestClose, switchToMcp };
}
