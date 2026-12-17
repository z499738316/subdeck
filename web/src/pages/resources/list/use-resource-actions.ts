import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import type { ResourceSummary } from '@/lib/contracts/generated';
import { ApiError, errorMessage } from '@/lib/errors';
import { invalidateByResource } from '@/lib/query-keys';
import { toast } from '@/lib/toast';
import { resourceActionErrorMessage } from '@/pages/resources/editor/editor-save-errors';
import { useResourceMutations } from './use-resource-mutations';

export type PendingActionKind = 'disable' | 'delete' | 'sync';

export interface PendingResourceAction {
  kind: PendingActionKind;
  resource: ResourceSummary;
}

type Mutations = ReturnType<typeof useResourceMutations>;
type Navigate = ReturnType<typeof useNavigate>;

async function toggleResource(
  mutations: Mutations,
  resource: ResourceSummary,
  togglingRef: { current: number | null },
  setTogglingId: (id: number | null) => void,
): Promise<void> {
  if (togglingRef.current !== null) return;
  togglingRef.current = resource.id;
  setTogglingId(resource.id);
  try {
    await mutations.update.mutateAsync({
      resource,
      enabled: !resource.enabled,
    });
    toast.success(resource.enabled ? '资源停用' : '资源启用');
  } catch (err) {
    toast.error(errorMessage(err));
    throw err;
  } finally {
    togglingRef.current = null;
    setTogglingId(null);
  }
}

async function duplicateResource(
  mutations: Mutations,
  navigate: Navigate,
  resource: ResourceSummary,
) {
  try {
    const result = await mutations.duplicate.mutateAsync(resource.id);
    toast.success('副本已创建');
    navigate(`/r/${result.data.resource.id}`);
  } catch (err) {
    toast.error(errorMessage(err));
  }
}

async function applyPending(pending: PendingResourceAction, mutations: Mutations): Promise<void> {
  if (pending.kind === 'disable') {
    await mutations.update.mutateAsync({
      resource: pending.resource,
      enabled: false,
    });
    return;
  }
  if (pending.kind === 'sync') {
    const result = await mutations.sync.mutateAsync(pending.resource);
    const changed = Boolean(
      (result as { data?: { changed?: boolean } } | undefined)?.data?.changed,
    );
    toast.success('来源同步完成', changed ? '内容有变化' : '内容无变化');
    return;
  }
  await mutations.remove.mutateAsync({
    id: pending.resource.id,
    revision: pending.resource.revision,
  });
}

/** 412/409：服务端版本已变化，刷新列表，不自动覆盖。 */
function refreshOnConflict(queryClient: QueryClient, err: unknown): void {
  if (err instanceof ApiError && (err.status === 412 || err.status === 409)) {
    void invalidateByResource(queryClient, 'resources');
  }
}

async function commitPending(
  pending: PendingResourceAction,
  mutations: ReturnType<typeof useResourceMutations>,
  onDeleted?: () => void,
): Promise<void> {
  await applyPending(pending, mutations);
  if (pending.kind === 'delete') {
    toast.success('资源已删除');
    onDeleted?.();
    return;
  }
  if (pending.kind === 'disable') toast.success('资源停用');
}

export function useResourceActions({ onDeleted }: { onDeleted?: () => void } = {}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const mutations = useResourceMutations();
  const [pending, setPending] = useState<PendingResourceAction | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [togglingId, setTogglingId] = useState<number | null>(null);
  const togglingRef = useRef<number | null>(null);
  /** 同一时间只允许一个来源同步；资源卡/表格的所有同步按钮据此禁用。 */
  const syncingId = mutations.sync.isPending ? (mutations.sync.variables?.id ?? null) : null;

  /** Switch 执行中：同一时间只允许一个资源启停，防止重复请求与竞态。 */
  const enable = (resource: ResourceSummary) =>
    toggleResource(mutations, resource, togglingRef, setTogglingId).catch((err) =>
      refreshOnConflict(queryClient, err),
    );

  const request = (kind: PendingActionKind, resource: ResourceSummary) => {
    setError(null);
    setPending({ kind, resource });
  };

  const close = (open: boolean) => {
    if (!open && !busy) {
      setPending(null);
      setError(null);
    }
  };

  const confirm = async () => {
    if (!pending) return;
    setBusy(true);
    setError(null);
    try {
      await commitPending(pending, mutations, onDeleted);
      setPending(null);
    } catch (err) {
      refreshOnConflict(queryClient, err);
      setError(pending.kind === 'sync' ? resourceActionErrorMessage(err) : errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return {
    pending,
    busy,
    error,
    togglingId,
    syncingId,
    enable,
    duplicate: (resource: ResourceSummary) => duplicateResource(mutations, navigate, resource),
    request,
    close,
    confirm,
  };
}
