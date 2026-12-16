import * as React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { ResourceView } from '@/lib/contracts/generated';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { invalidateByResource } from '@/lib/query-keys';
import { toast } from '@/lib/toast';
import { useBookSourceOverview } from './use-book-source-data';
import type { BookSourceRun } from './types';

export type BookSourceScope = {
  mode: 'all' | 'selected';
  resourceIds: number[];
};

function useBookSourceFilterState(resource: ResourceView) {
  const [status, setStatus] = React.useState('all');
  const [q, setQ] = React.useState('');
  const [page, setPage] = React.useState(1);
  const changeStatus = React.useCallback((next: string) => {
    setStatus(next);
    setPage(1);
  }, []);
  const changeQ = React.useCallback((next: string) => {
    setQ(next);
    setPage(1);
  }, []);
  const params = React.useMemo(
    () => ({ status, collectionId: resource.id, q, page, pageSize: 20 }),
    [status, resource.id, q, page],
  );
  return {
    status,
    setStatus: changeStatus,
    q,
    setQ: changeQ,
    page,
    setPage,
    params,
  };
}

function useBookSourceRefresh(overview: ReturnType<typeof useBookSourceOverview>) {
  const queryClient = useQueryClient();
  return React.useCallback(() => {
    void invalidateByResource(queryClient, 'checks');
    void overview.refetch();
  }, [queryClient, overview]);
}

function useBookSourceStart(refresh: () => void, resetPage: () => void) {
  return async (scope: BookSourceScope) => {
    try {
      const result = await api.runBookSourceChecks(scope);
      toast.success('书源体检已启动', `批次 ${result.data.id}`);
      resetPage();
      refresh();
      return true;
    } catch (error) {
      toast.error('无法启动体检', errorMessage(error));
      return false;
    }
  };
}

function useBookSourceRecheck(refresh: () => void) {
  const [recheckingHash, setRecheckingHash] = React.useState<string | null>(null);
  const recheck = async (hash: string) => {
    setRecheckingHash(hash);
    try {
      await api.checkBookSource(hash);
      toast.success('单条复检已完成');
      refresh();
    } catch (error) {
      toast.error('复检失败', errorMessage(error));
    } finally {
      setRecheckingHash(null);
    }
  };
  return { recheckingHash, recheck };
}

function useBookSourceCancel(refresh: () => void) {
  const [cancelTarget, setCancelTarget] = React.useState<BookSourceRun | null>(null);
  const cancel = async () => {
    if (!cancelTarget) return;
    try {
      await api.cancelBookSourceRun(cancelTarget.runId);
      toast.info('已取消书源体检批次', '已完成的结果会保留');
      setCancelTarget(null);
      refresh();
    } catch (error) {
      toast.error('取消失败', errorMessage(error));
    }
  };
  return { cancelTarget, setCancelTarget, cancel };
}

export function useBookSourcePanel(resource: ResourceView) {
  const [startOpen, setStartOpen] = React.useState(false);
  const [historyOpen, setHistoryOpen] = React.useState(false);
  const [settingsOpen, setSettingsOpen] = React.useState(false);
  const [detailHash, setDetailHash] = React.useState<string | null>(null);
  const filters = useBookSourceFilterState(resource);
  const overview = useBookSourceOverview(filters.params);
  const refresh = useBookSourceRefresh(overview);
  const start = useBookSourceStart(refresh, () => filters.setPage(1));
  const recheck = useBookSourceRecheck(refresh);
  const cancel = useBookSourceCancel(refresh);
  return {
    ...filters,
    overview,
    refresh,
    start,
    ...recheck,
    ...cancel,
    startOpen,
    setStartOpen,
    historyOpen,
    setHistoryOpen,
    settingsOpen,
    setSettingsOpen,
    detailHash,
    setDetailHash,
  };
}
