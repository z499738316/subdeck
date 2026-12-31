/**
 * 角色弹窗状态钩子（Phase 4 批 5）：表单值 / 脏检查、revision 冲突重新加载、保存、
 * 关闭守卫与提交前停用确认闸门；拆分以保持单函数行数。
 */
import * as React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { aiWorkbenchConfigApi } from '@/lib/api/ai-workbench';
import type { AiWorkbenchRoleItem } from '@/lib/contracts/generated';
import { disableConfirmContent } from './role-confirm-dialog';
import type { RoleDialogMode } from './role-dialog-types';
import { executeRoleSave } from './role-dialog-save';
import {
  initialRoleValues,
  isRoleFormDirty,
  validateRoleForm,
  type RoleFormErrors,
  type RoleFormValues,
} from './role-form';
import type { BudgetKey } from './role-budget-field';

export function useRoleFormState(role: AiWorkbenchRoleItem | null): {
  values: RoleFormValues;
  errors: RoleFormErrors;
  setErrors: React.Dispatch<React.SetStateAction<RoleFormErrors>>;
  dirty: boolean;
  update(patch: Partial<RoleFormValues>): void;
  setBudget(key: BudgetKey, value: string): void;
} {
  const initial = React.useMemo(() => initialRoleValues(role), [role]);
  const [values, setValues] = React.useState<RoleFormValues>(initial);
  const [errors, setErrors] = React.useState<RoleFormErrors>({});
  const clearError = (key: keyof RoleFormErrors): void =>
    setErrors((previous) => {
      if (!(key in previous)) return previous;
      const next = { ...previous };
      delete next[key];
      return next;
    });
  const update = (patch: Partial<RoleFormValues>): void => {
    setValues((previous) => ({ ...previous, ...patch }));
    if ('name' in patch) clearError('name');
    if ('systemPrompt' in patch) clearError('systemPrompt');
    if ('modelOverride' in patch) clearError('modelOverride');
    if ('toolPolicy' in patch) clearError('toolPolicy');
    if ('enabled' in patch) clearError('enabled');
  };
  const setBudget = (key: BudgetKey, value: string): void => {
    setValues((previous) => ({ ...previous, budget: { ...previous.budget, [key]: value } }));
    clearError('budgetPolicy');
  };
  return { values, errors, setErrors, dirty: isRoleFormDirty(initial, values), update, setBudget };
}

export function useRoleConflictReload(
  role: AiWorkbenchRoleItem | null,
  onDone: (message: string) => void,
): {
  expectedRevision: number;
  conflict: string | null;
  setConflict: React.Dispatch<React.SetStateAction<string | null>>;
  conflictError: string | null;
  reloaded: boolean;
  setReloaded: React.Dispatch<React.SetStateAction<boolean>>;
  reloading: boolean;
  reload(): void;
} {
  const queryClient = useQueryClient();
  const [expectedRevision, setExpectedRevision] = React.useState(role?.revision ?? 1);
  const [conflict, setConflict] = React.useState<string | null>(null);
  const [conflictError, setConflictError] = React.useState<string | null>(null);
  const [reloaded, setReloaded] = React.useState(false);
  const [reloading, setReloading] = React.useState(false);
  const reload = (): void => {
    if (reloading || role === null) return;
    setReloading(true);
    setConflictError(null);
    void aiWorkbenchConfigApi
      .roles()
      .then((response) => {
        queryClient.setQueryData(['ai-workbench', 'roles'], response);
        const latest = response.data.roles.find((item) => item.id === role.id);
        setReloading(false);
        if (!latest) {
          onDone('角色不存在');
          return;
        }
        setExpectedRevision(latest.revision);
        setConflict(null);
        setReloaded(true);
      })
      .catch(() => {
        setReloading(false);
        setConflictError('保存失败，稍后再试');
      });
  };
  return {
    expectedRevision,
    conflict,
    setConflict,
    conflictError,
    reloaded,
    setReloaded,
    reloading,
    reload,
  };
}

export function useRoleSaving(
  mode: RoleDialogMode,
  form: ReturnType<typeof useRoleFormState>,
  conflict: ReturnType<typeof useRoleConflictReload>,
  onDone: (message: string) => void,
): {
  saving: boolean;
  topError: string | null;
  setTopError: React.Dispatch<React.SetStateAction<string | null>>;
  runSave(): void;
} {
  const [saving, setSaving] = React.useState(false);
  const [topError, setTopError] = React.useState<string | null>(null);
  const runSave = (): void => {
    if (saving) return;
    setSaving(true);
    setTopError(null);
    conflict.setReloaded(false);
    void executeRoleSave(mode, form.values, conflict.expectedRevision).then((outcome) => {
      setSaving(false);
      if (outcome.kind === 'done') {
        onDone(outcome.message);
        return;
      }
      if (outcome.kind === 'conflict') {
        conflict.setConflict(outcome.message);
        return;
      }
      if (outcome.kind === 'field') {
        form.setErrors(outcome.fields);
        setTopError(outcome.top);
        return;
      }
      setTopError(outcome.message);
    });
  };
  return { saving, topError, setTopError, runSave };
}

export function useRoleGuards(
  form: ReturnType<typeof useRoleFormState>,
  onClose: () => void,
  saving: boolean,
): {
  guardOpen: boolean;
  setGuardOpen: React.Dispatch<React.SetStateAction<boolean>>;
  requestClose(): void;
  discard(): void;
} {
  const [guardOpen, setGuardOpen] = React.useState(false);
  const requestClose = (): void => {
    if (saving) return;
    if (form.dirty) {
      setGuardOpen(true);
      return;
    }
    onClose();
  };
  const discard = (): void => {
    setGuardOpen(false);
    onClose();
  };
  return { guardOpen, setGuardOpen, requestClose, discard };
}

export function useRoleGate(
  mode: RoleDialogMode,
  form: ReturnType<typeof useRoleFormState>,
  saver: ReturnType<typeof useRoleSaving>,
  conflict: ReturnType<typeof useRoleConflictReload>,
): {
  confirmOpen: boolean;
  setConfirmOpen: React.Dispatch<React.SetStateAction<boolean>>;
  disableContent: { title: string; description: string } | null;
  needsDisableConfirm: boolean;
  handleSubmit(): void;
  confirmDisable(): void;
} {
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const disableContent = mode.kind === 'edit' ? disableConfirmContent(mode.role.name) : null;
  const needsDisableConfirm =
    mode.kind === 'edit' && mode.role.enabled && !form.values.enabled && disableContent !== null;
  const handleSubmit = (): void => {
    if (saver.saving || conflict.conflict !== null) return;
    const errors = validateRoleForm(form.values, mode.kind === 'edit' && mode.role.builtin);
    form.setErrors(errors);
    saver.setTopError(null);
    if (Object.keys(errors).length > 0) return;
    if (needsDisableConfirm) {
      setConfirmOpen(true);
      return;
    }
    saver.runSave();
  };
  const confirmDisable = (): void => {
    setConfirmOpen(false);
    saver.runSave();
  };
  return {
    confirmOpen,
    setConfirmOpen,
    disableContent,
    needsDisableConfirm,
    handleSubmit,
    confirmDisable,
  };
}
