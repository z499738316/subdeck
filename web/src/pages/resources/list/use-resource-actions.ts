import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { Resource } from '@/lib/api-types';
import { errorMessage } from '@/lib/errors';
import { toast } from '@/lib/toast';
import { useResourceMutations } from './use-resource-mutations';

export type PendingActionKind = 'disable' | 'delete' | 'sync';

export interface PendingResourceAction {
  kind: PendingActionKind;
  resource: Resource;
}

type Mutations = ReturnType<typeof useResourceMutations>;
type Navigate = ReturnType<typeof useNavigate>;

async function toggleResource(mutations: Mutations, resource: Resource) {
  try {
    await mutations.update.mutateAsync({
      id: resource.id,
      enabled: !resource.enabled,
      revision: resource.revision,
    });
    toast.success(resource.enabled ? '资源已停用' : '资源已启用');
  } catch (err) {
    toast.error(errorMessage(err));
  }
}

async function duplicateResource(mutations: Mutations, navigate: Navigate, resource: Resource) {
  try {
    const result = await mutations.duplicate.mutateAsync(resource.id);
    toast.success('副本已创建');
    navigate(`/r/${result.resource.id}`);
  } catch (err) {
    toast.error(errorMessage(err));
  }
}

async function applyPending(pending: PendingResourceAction, mutations: Mutations): Promise<void> {
  if (pending.kind === 'disable') {
    await mutations.update.mutateAsync({
      id: pending.resource.id,
      enabled: false,
      revision: pending.resource.revision,
    });
    return;
  }
  if (pending.kind === 'sync') {
    await mutations.sync.mutateAsync(pending.resource);
    return;
  }
  await mutations.remove.mutateAsync(pending.resource.id);
}

export function useResourceActions({ onDeleted }: { onDeleted?: () => void } = {}) {
  const navigate = useNavigate();
  const mutations = useResourceMutations();
  const [pending, setPending] = useState<PendingResourceAction | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const request = (kind: PendingActionKind, resource: Resource) => {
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
      await applyPending(pending, mutations);
      if (pending.kind === 'delete') {
        toast.success('资源已删除');
        onDeleted?.();
      } else {
        toast.success(pending.kind === 'sync' ? '来源内容已更新' : '资源已停用');
      }
      setPending(null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return {
    pending,
    busy,
    error,
    enable: (resource: Resource) => toggleResource(mutations, resource),
    duplicate: (resource: Resource) => duplicateResource(mutations, navigate, resource),
    request,
    close,
    confirm,
  };
}
