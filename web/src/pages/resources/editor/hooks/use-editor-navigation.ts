import * as React from 'react';
import { useNavigate } from 'react-router-dom';
import type { ResourceDetail } from '@/lib/api-types';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { toast } from '@/lib/toast';

function useEditorRedirect(dirty: boolean, resetLocal: () => void) {
  const navigate = useNavigate();
  const [redirect, setRedirect] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (!redirect || dirty) return;
    navigate(redirect, { replace: true });
    setRedirect(null);
  }, [redirect, dirty, navigate]);
  const go = React.useCallback(
    (path: string) => {
      resetLocal();
      setRedirect(path);
    },
    [resetLocal],
  );
  return go;
}

function useDuplicateResource(
  resource: ResourceDetail,
  dirty: boolean,
  go: (path: string) => void,
) {
  const [open, setOpen] = React.useState(false);
  const duplicate = async () => {
    try {
      const result = await api.duplicateResource(resource.id);
      toast.success('副本已创建');
      go(`/r/${result.resource.id}`);
    } catch (error) {
      toast.error('创建副本失败', errorMessage(error));
    }
  };
  const request = () => {
    if (dirty) setOpen(true);
    else void duplicate();
  };
  const confirm = async () => {
    setOpen(false);
    await duplicate();
  };
  return {
    duplicateOpen: open,
    setDuplicateOpen: setOpen,
    requestDuplicate: request,
    confirmDuplicate: confirm,
  };
}

function useDeleteResource(resource: ResourceDetail, go: (path: string) => void) {
  const [open, setOpen] = React.useState(false);
  const [deleting, setDeleting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const request = () => {
    setError(null);
    setOpen(true);
  };
  const confirm = async () => {
    setDeleting(true);
    setError(null);
    try {
      await api.deleteResource(resource.id);
      toast.success('资源已删除');
      go('/');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setDeleting(false);
    }
  };
  return {
    deleteOpen: open,
    setDeleteOpen: setOpen,
    requestDelete: request,
    confirmDelete: confirm,
    deleting,
    deleteError: error,
  };
}

/** 复制/删除资源与离开导航；先重置本地 dirty，再跳转，避免被未保存守卫拦下。 */
export function useEditorNavigation({
  resource,
  dirty,
  resetLocal,
}: {
  resource: ResourceDetail;
  dirty: boolean;
  resetLocal: () => void;
}) {
  const go = useEditorRedirect(dirty, resetLocal);
  const duplicate = useDuplicateResource(resource, dirty, go);
  const remove = useDeleteResource(resource, go);
  return { ...duplicate, ...remove };
}
