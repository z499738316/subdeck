import * as React from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import type { ResourceView } from '@/lib/contracts/generated';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { toast } from '@/lib/toast';
import { editorBackTarget } from '../editor-back-target';

interface EditorRedirect {
  path: string;
  state?: { from: unknown };
}

/** 只把列表页写入的 `state.from` 原样带到下一页（R3：不新增任何来路数据）。 */
function originStateOf(state: unknown): { from: unknown } | undefined {
  const from = (state as { from?: unknown } | null)?.from;
  return from ? { from } : undefined;
}

function useEditorRedirect(
  dirty: boolean,
  resetLocal: () => void,
  originState?: { from: unknown },
) {
  const navigate = useNavigate();
  const [redirect, setRedirect] = React.useState<EditorRedirect | null>(null);
  React.useEffect(() => {
    if (!redirect || dirty) return;
    navigate(redirect.path, {
      replace: true,
      ...(redirect.state ? { state: redirect.state } : {}),
    });
    setRedirect(null);
  }, [redirect, dirty, navigate]);
  const go = React.useCallback(
    (path: string, state: { from: unknown } | undefined = originState) => {
      resetLocal();
      setRedirect({ path, state });
    },
    [resetLocal, originState],
  );
  return go;
}

function useDuplicateResource(
  resource: ResourceView,
  dirty: boolean,
  go: (path: string, state?: { from: unknown }) => void,
) {
  const [open, setOpen] = React.useState(false);
  const duplicate = async () => {
    try {
      const result = await api.duplicateResource(resource.id);
      toast.success('副本已创建');
      // 原样带上来路，副本编辑器的返回按钮才能回到同一列表。
      go(`/r/${result.data.resource.id}`);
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

function useDeleteResource(
  resource: ResourceView,
  go: (path: string, state?: { from: unknown }) => void,
) {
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
      await api.deleteResource(resource.id, resource.revision);
      toast.success('资源已删除');
      // 删除后落所属类型页顶部（REPLACE，编辑页不留在历史里），与无来路 fallback 同源。
      go(editorBackTarget(resource));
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

/**
 * 复制/删除资源与离开导航；先重置本地 dirty，再跳转，避免被未保存守卫拦下。
 * 返回按钮不走这里的 `go()`（R2）：返回必须是路由变更，由 useDirtyGuard 先拦截。
 */
export function useEditorNavigation({
  resource,
  dirty,
  resetLocal,
}: {
  resource: ResourceView;
  dirty: boolean;
  resetLocal: () => void;
}) {
  const location = useLocation();
  const originState = React.useMemo(() => originStateOf(location.state), [location.state]);
  const go = useEditorRedirect(dirty, resetLocal, originState);
  const duplicate = useDuplicateResource(resource, dirty, go);
  const remove = useDeleteResource(resource, go);
  return { ...duplicate, ...remove };
}
