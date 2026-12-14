import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import type { ResourceVersionMeta } from '@/lib/contracts/generated';
import { api } from '@/lib/api';
import { ApiError, errorMessage } from '@/lib/errors';
import { queryKeys } from '@/lib/query-keys';
import { toast } from '@/lib/toast';

export interface VersionSelection {
  page: number;
  setPage: (page: number) => void;
  selection: ResourceVersionMeta[];
  selectVersion: (version: ResourceVersionMeta) => void;
  from?: ResourceVersionMeta;
  to?: ResourceVersionMeta;
  restoreTarget: ResourceVersionMeta | null;
  setRestoreTarget: (version: ResourceVersionMeta | null) => void;
}

export function useVersionSelection(open: boolean, resourceId: number): VersionSelection {
  const [page, setPage] = React.useState(1);
  const [selection, setSelection] = React.useState<ResourceVersionMeta[]>([]);
  const [restoreTarget, setRestoreTarget] = React.useState<ResourceVersionMeta | null>(null);
  React.useEffect(() => {
    if (!open) return;
    setPage(1);
    setSelection([]);
    setRestoreTarget(null);
  }, [open, resourceId]);
  const selectVersion = (version: ResourceVersionMeta) => {
    setSelection((current) => {
      if (current.some((item) => item.id === version.id)) {
        return current.filter((item) => item.id !== version.id);
      }
      return current.length >= 2 ? [version] : [...current, version];
    });
  };
  const sorted = [...selection].sort((a, b) => (a.versionNo ?? 0) - (b.versionNo ?? 0));
  return {
    page,
    setPage,
    selection,
    selectVersion,
    from: sorted[0],
    to: sorted[1],
    restoreTarget,
    setRestoreTarget,
  };
}

export function useVersionQueries(
  resourceId: number,
  open: boolean,
  selection: VersionSelection,
  restoreNeedsRevision: boolean,
) {
  const versions = useQuery({
    queryKey: queryKeys.resourceVersions(resourceId, selection.page),
    queryFn: () => api.resourceVersions(resourceId, { page: selection.page, pageSize: 20 }),
    enabled: open,
  });
  const current = useQuery({
    queryKey: queryKeys.resource(resourceId),
    queryFn: ({ signal }) => api.resource(resourceId, signal),
    enabled: open && restoreNeedsRevision,
  });
  const diff = useQuery({
    queryKey: queryKeys.resourceVersionDiff(
      resourceId,
      selection.from?.id ?? 0,
      selection.to?.id ?? 0,
    ),
    queryFn: () =>
      api.resourceVersionDiff(resourceId, selection.from?.id ?? 0, selection.to?.id ?? 0),
    enabled: open && Boolean(selection.from && selection.to),
  });
  return { versions, current, diff };
}

export function useRestoreVersion(
  resourceId: number,
  revision: number | undefined,
  restoreTarget: ResourceVersionMeta | null,
  setRestoreTarget: (version: ResourceVersionMeta | null) => void,
  onRestored: (() => void) | undefined,
  refetch: () => Promise<unknown>,
) {
  const [restoring, setRestoring] = React.useState(false);
  const [restoreError, setRestoreError] = React.useState<string | null>(null);
  const restore = async () => {
    if (!restoreTarget?.id) {
      setRestoreError('版本信息不完整，请关闭弹窗后重试');
      return;
    }
    if (!revision) {
      setRestoreError('无法读取当前修订号，请关闭弹窗后重试');
      return;
    }
    setRestoring(true);
    setRestoreError(null);
    try {
      await api.restoreResourceVersion(resourceId, restoreTarget.id, revision);
      toast.success(
        `已恢复版本 v${restoreTarget.versionNo ?? '—'}`,
        '恢复会生成新版本；请刷新确认内容',
      );
    } catch (error) {
      if (error instanceof ApiError) {
        setRestoreError(errorMessage(error));
        setRestoring(false);
        return;
      }
      toast.warn('恢复请求已发送', '请刷新资源确认恢复结果');
    }
    setRestoring(false);
    setRestoreTarget(null);
    onRestored?.();
    await refetch();
  };
  return { restoring, restoreError, setRestoreError, setRestoreTarget, restore };
}
