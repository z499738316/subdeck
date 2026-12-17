import * as React from 'react';
import { useQuery, type QueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';
import {
  fetchVersionDetail,
  fetchVersionDiff,
  fetchVersionList,
  versionDetailKey,
  versionDiffKey,
  versionListKey,
} from './version-api';
import { performConflictRefresh, performRestoreFlow } from './version-restore-flow';
import {
  isSelected,
  selectionOf,
  sortSelections,
  toVersionList,
  type VersionMeta,
  type VersionScope,
  type VersionSelection,
  type VersionTarget,
} from './version-model';

function revisionNumber(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 1
    ? Math.trunc(value)
    : null;
}

export function useVersionRevision(
  open: boolean,
  scope: VersionScope,
  target: VersionTarget | null,
) {
  const targetId = target?.id ?? 0;
  const targetRevision = revisionNumber(target?.revision);
  const [resolved, setResolved] = React.useState<number | null>(targetRevision);
  React.useEffect(() => {
    setResolved(revisionNumber(target?.revision));
  }, [open, targetId, scope, target?.revision]);
  const needsDetail =
    open && scope === 'mcp' && targetId > 0 && targetRevision === null && resolved === null;
  const revisionQuery = useQuery({
    queryKey: queryKeys.mcpAggregation(targetId),
    queryFn: () => api.mcpAggregation(targetId),
    enabled: needsDetail,
  });
  const fetched = revisionNumber(revisionQuery.data?.data?.aggregation?.revision);
  const effectiveRevision = resolved ?? fetched;
  const revisionLoading = needsDetail && revisionQuery.isPending;
  const revisionUnavailable = effectiveRevision === null && !revisionLoading;
  return {
    effectiveRevision,
    revisionLoading,
    revisionUnavailable,
    setResolvedRevision: setResolved,
  };
}

export function useVersionQueries(
  open: boolean,
  scope: VersionScope,
  target: VersionTarget | null,
  page: number,
  selection: VersionSelection[],
) {
  const targetId = target?.id ?? 0;
  const sorted = sortSelections(selection);
  const single = sorted.length === 1 ? sorted[0] : null;
  const pair = sorted.length === 2 ? { from: sorted[0], to: sorted[1] } : null;
  const listQuery = useQuery({
    queryKey: versionListKey(scope, targetId, page),
    queryFn: () => fetchVersionList(scope, targetId, page),
    enabled: open && targetId > 0,
  });
  const detailQuery = useQuery({
    queryKey: versionDetailKey(scope, targetId, single?.id ?? 0),
    queryFn: () => fetchVersionDetail(scope, targetId, single?.id ?? 0),
    enabled: open && targetId > 0 && Boolean(single?.id),
  });
  const diffQuery = useQuery({
    queryKey: versionDiffKey(scope, targetId, pair?.from.id ?? 0, pair?.to.id ?? 0),
    queryFn: () => fetchVersionDiff(scope, targetId, pair?.from.id ?? 0, pair?.to.id ?? 0),
    enabled: open && targetId > 0 && Boolean(pair),
  });
  return { listQuery, detailQuery, diffQuery, sorted };
}

export function useVersionSelection(
  open: boolean,
  scope: VersionScope,
  target: VersionTarget | null,
) {
  const targetId = target?.id ?? 0;
  const [page, setPageState] = React.useState(1);
  const [selection, setSelection] = React.useState<VersionSelection[]>([]);
  React.useEffect(() => {
    setPageState(1);
    setSelection([]);
  }, [open, targetId, scope]);
  const setPage = (next: number) => {
    setSelection([]);
    setPageState(next);
  };
  const toggleSelect = (version: VersionMeta) => {
    setSelection((current) => {
      if (isSelected(current, version)) return current.filter((item) => item.id !== version.id);
      if (current.length >= 2) return current;
      return sortSelections([...current, selectionOf(version)]);
    });
  };
  const viewVersion = (version: VersionMeta) => setSelection([selectionOf(version)]);
  const compareCurrent = (version: VersionMeta, current: VersionSelection | null) => {
    if (!current || current.id === version.id) return;
    setSelection(sortSelections([current, selectionOf(version)]));
  };
  return {
    page,
    setPage,
    selection,
    setSelection,
    toggleSelect,
    viewVersion,
    compareCurrent,
    clearSelection: () => setSelection([]),
  };
}

export function useVersionRestoreDialogs(
  open: boolean,
  scope: VersionScope,
  target: VersionTarget | null,
) {
  const targetId = target?.id ?? 0;
  const [restoreTarget, setRestoreTarget] = React.useState<VersionMeta | null>(null);
  const [restoreError, setRestoreError] = React.useState<string | null>(null);
  const [restoring, setRestoring] = React.useState(false);
  const [conflictOpen, setConflictOpen] = React.useState(false);
  const [conflictRefreshing, setConflictRefreshing] = React.useState(false);
  React.useEffect(() => {
    setRestoreTarget(null);
    setRestoreError(null);
    setRestoring(false);
    setConflictOpen(false);
    setConflictRefreshing(false);
  }, [open, targetId, scope]);
  return {
    restoreTarget,
    setRestoreTarget,
    restoreError,
    setRestoreError,
    restoring,
    setRestoring,
    conflictOpen,
    setConflictOpen,
    conflictRefreshing,
    setConflictRefreshing,
  };
}

export function useVersionRestoreHandlers(options: {
  scope: VersionScope;
  target: VersionTarget | null;
  queryClient: QueryClient;
  revision: number | null;
  revisionLoading: boolean;
  setResolvedRevision: (revision: number) => void;
  onRestored?: () => void;
  dialogs: ReturnType<typeof useVersionRestoreDialogs>;
  selection: ReturnType<typeof useVersionSelection>;
}) {
  const { scope, target, queryClient, dialogs, selection, revision } = options;
  const targetId = target?.id ?? 0;
  const requestRestore = (version: VersionMeta) => {
    dialogs.setRestoreError(null);
    dialogs.setRestoreTarget(version);
  };
  const closeRestore = (open: boolean) => {
    if (open || dialogs.restoring) return;
    dialogs.setRestoreTarget(null);
    dialogs.setRestoreError(null);
  };
  const confirmRestore = () => {
    if (dialogs.restoring || !dialogs.restoreTarget) return;
    dialogs.setRestoring(true);
    dialogs.setRestoreError(null);
    void performRestoreFlow({
      scope,
      targetId,
      queryClient,
      version: dialogs.restoreTarget,
      revision,
      revisionLoading: options.revisionLoading,
      onRestored: options.onRestored,
      setResolvedRevision: options.setResolvedRevision,
      setRestoreTarget: dialogs.setRestoreTarget,
      setRestoreError: dialogs.setRestoreError,
      setConflictOpen: dialogs.setConflictOpen,
      setPage: selection.setPage,
      setSelection: selection.setSelection,
    }).finally(() => dialogs.setRestoring(false));
  };
  const refreshConflict = () => {
    if (dialogs.conflictRefreshing) return;
    dialogs.setConflictRefreshing(true);
    void performConflictRefresh({
      scope,
      targetId,
      queryClient,
      setResolvedRevision: options.setResolvedRevision,
      setRestoreTarget: dialogs.setRestoreTarget,
      setRestoreError: dialogs.setRestoreError,
      setConflictOpen: dialogs.setConflictOpen,
    }).finally(() => dialogs.setConflictRefreshing(false));
  };
  return { requestRestore, closeRestore, confirmRestore, refreshConflict };
}

export function useVersionDialogState(options: {
  open: boolean;
  scope: VersionScope;
  target: VersionTarget | null;
  queryClient: QueryClient;
  onRestored?: () => void;
}) {
  const { open, scope, target, queryClient, onRestored } = options;
  const revision = useVersionRevision(open, scope, target);
  const selection = useVersionSelection(open, scope, target);
  const queries = useVersionQueries(open, scope, target, selection.page, selection.selection);
  const dialogs = useVersionRestoreDialogs(open, scope, target);
  const handlers = useVersionRestoreHandlers({
    scope,
    target,
    queryClient,
    revision: revision.effectiveRevision,
    revisionLoading: revision.revisionLoading,
    setResolvedRevision: revision.setResolvedRevision,
    onRestored,
    dialogs,
    selection,
  });
  const listData = React.useMemo(
    () => toVersionList(queries.listQuery.data),
    [queries.listQuery.data],
  );
  return { ...revision, ...selection, ...queries, ...dialogs, ...handlers, listData };
}

export type VersionDialogState = ReturnType<typeof useVersionDialogState>;
