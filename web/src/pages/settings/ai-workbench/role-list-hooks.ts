/**
 * 角色列表动作钩子（Phase 4 批 5，02-ui §4.1 / §5.1 / §5.3）：行内启停、停用确认框
 * （含 409 revision_conflict 重新加载）、删除确认；拆分为小钩子保持单函数行数。
 */
import * as React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { aiWorkbenchConfigApi } from '@/lib/api/ai-workbench';
import type { AiWorkbenchRoleItem, AiWorkbenchRolesResponse } from '@/lib/contracts/generated';
import { apiErrorInfo } from './role-errors';

export const ROLE_QUERY_KEY = ['ai-workbench', 'roles'] as const;

export type ApplyUpdated = (role: AiWorkbenchRoleItem | undefined) => Promise<void>;

export interface ToggleConfirmTarget {
  role: AiWorkbenchRoleItem;
  next: boolean;
}

function toggleRowError(error: unknown): string {
  const info = apiErrorInfo(error);
  if (info.status === 409 && info.code === 'agent_last_enabled') return '至少保留一个启用的角色';
  if (info.status === 404) return '角色不存在';
  return '保存失败，稍后再试';
}

function toggleDialogError(error: unknown): { message: string; reload: boolean } {
  const info = apiErrorInfo(error);
  if (info.status === 409 && info.code === 'agent_last_enabled') {
    return { message: '至少保留一个启用的角色', reload: false };
  }
  if (info.status === 409 && info.code === 'revision_conflict') {
    return { message: '角色在此期间被修改，请刷新后重试', reload: true };
  }
  if (info.status === 404) return { message: '角色不存在', reload: false };
  if (info.status === 429) return { message: '保存太频繁，稍后再试', reload: false };
  return { message: '保存失败，稍后再试', reload: false };
}

function deleteErrorText(error: unknown): string {
  const info = apiErrorInfo(error);
  if (info.status === 429) return '保存太频繁，稍后再试';
  if (info.status !== undefined && info.status >= 400 && info.status < 500 && info.message) {
    return info.message;
  }
  return '保存失败，稍后再试';
}

export function useRoleCacheUpdate(): ApplyUpdated {
  const queryClient = useQueryClient();
  return (role) => {
    if (role && typeof role.id === 'number') {
      queryClient.setQueryData<AiWorkbenchRolesResponse>(ROLE_QUERY_KEY, (previous) => {
        if (!previous) return previous;
        return {
          data: {
            roles: previous.data.roles.map((item) => (item.id === role.id ? role : item)),
          },
        };
      });
      return Promise.resolve();
    }
    return queryClient.invalidateQueries({ queryKey: ROLE_QUERY_KEY });
  };
}

export function useRowToggle(applyUpdated: ApplyUpdated): {
  pending: Set<number>;
  rowErrors: Record<number, string>;
  run(role: AiWorkbenchRoleItem, next: boolean): void;
} {
  const [pending, setPending] = React.useState<Set<number>>(new Set());
  const [rowErrors, setRowErrors] = React.useState<Record<number, string>>({});
  const setPendingFor = (id: number, on: boolean): void =>
    setPending((previous) => {
      const next = new Set(previous);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  const clearError = (id: number): void =>
    setRowErrors((previous) => {
      if (!(id in previous)) return previous;
      const next = { ...previous };
      delete next[id];
      return next;
    });
  const run = (role: AiWorkbenchRoleItem, next: boolean): void => {
    if (pending.has(role.id)) return;
    setPendingFor(role.id, true);
    clearError(role.id);
    void aiWorkbenchConfigApi
      .roleUpdate(role.id, { expectedRevision: role.revision, enabled: next })
      .then((response) => applyUpdated(response?.data))
      .catch((error) => {
        setRowErrors((previous) => ({ ...previous, [role.id]: toggleRowError(error) }));
      })
      .finally(() => setPendingFor(role.id, false));
  };
  return { pending, rowErrors, run };
}

function useConfirmReload(
  onReloaded: () => void,
  onFailed: () => void,
): { reloading: boolean; reload(): void } {
  const queryClient = useQueryClient();
  const [reloading, setReloading] = React.useState(false);
  const reload = (): void => {
    if (reloading) return;
    setReloading(true);
    void aiWorkbenchConfigApi
      .roles()
      .then((response) => {
        queryClient.setQueryData(ROLE_QUERY_KEY, response);
        setReloading(false);
        onReloaded();
      })
      .catch(() => {
        setReloading(false);
        onFailed();
      });
  };
  return { reloading, reload };
}

export function useToggleConfirm(applyUpdated: ApplyUpdated): {
  target: ToggleConfirmTarget | null;
  loading: boolean;
  error: string | null;
  canReload: boolean;
  reloading: boolean;
  open(role: AiWorkbenchRoleItem, next: boolean): void;
  close(): void;
  confirm(): void;
  reload(): void;
} {
  const [target, setTarget] = React.useState<ToggleConfirmTarget | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [canReload, setCanReload] = React.useState(false);
  const { reloading, reload } = useConfirmReload(
    () => {
      setTarget(null);
      setError(null);
      setCanReload(false);
    },
    () => {
      setError('保存失败，稍后再试');
      setCanReload(false);
    },
  );
  const open = (role: AiWorkbenchRoleItem, next: boolean): void => {
    setError(null);
    setCanReload(false);
    setTarget({ role, next });
  };
  const close = (): void => {
    if (loading) return;
    setTarget(null);
    setError(null);
    setCanReload(false);
  };
  const confirm = (): void => {
    if (target === null || loading) return;
    setLoading(true);
    setError(null);
    setCanReload(false);
    void aiWorkbenchConfigApi
      .roleUpdate(target.role.id, { expectedRevision: target.role.revision, enabled: target.next })
      .then(async (response) => {
        await applyUpdated(response?.data);
        setLoading(false);
        setTarget(null);
      })
      .catch((failure) => {
        setLoading(false);
        const result = toggleDialogError(failure);
        setError(result.message);
        setCanReload(result.reload);
      });
  };
  return { target, loading, error, canReload, reloading, open, close, confirm, reload };
}

export function useDeleteConfirm(onResult: (message: string) => void): {
  target: AiWorkbenchRoleItem | null;
  loading: boolean;
  error: string | null;
  open(role: AiWorkbenchRoleItem): void;
  close(): void;
  confirm(): void;
} {
  const queryClient = useQueryClient();
  const [target, setTarget] = React.useState<AiWorkbenchRoleItem | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const open = (role: AiWorkbenchRoleItem): void => {
    setError(null);
    setTarget(role);
  };
  const close = (): void => {
    if (loading) return;
    setTarget(null);
    setError(null);
  };
  const confirm = (): void => {
    if (target === null || loading) return;
    setLoading(true);
    setError(null);
    void aiWorkbenchConfigApi
      .roleDelete(target.id)
      .then(() => {
        setLoading(false);
        setTarget(null);
        onResult('角色删除成功');
        void queryClient.invalidateQueries({ queryKey: ROLE_QUERY_KEY });
      })
      .catch((failure) => {
        setLoading(false);
        if (apiErrorInfo(failure).status === 404) {
          setTarget(null);
          onResult('角色不存在');
          void queryClient.invalidateQueries({ queryKey: ROLE_QUERY_KEY });
          return;
        }
        setError(deleteErrorText(failure));
      });
  };
  return { target, loading, error, open, close, confirm };
}
