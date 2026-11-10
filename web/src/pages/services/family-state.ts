import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { ApiError, errorMessage } from '@/lib/errors';
import { queryKeys } from '@/lib/query-keys';
import { toast } from '@/lib/toast';
import type { useCheckAllCooldown } from './use-check-all-cooldown';
import {
  CHECK_ALL_COOLDOWN_SECONDS,
  asNumber,
  isRecord,
  normalizeFamilyList,
  normalizeFamilySummary,
  type FamilyServiceRow,
} from './services-model';

function invalidateFamily(queryClient: ReturnType<typeof useQueryClient>) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.familyServices }),
    queryClient.invalidateQueries({ queryKey: queryKeys.familyStatus }),
  ]);
}

export function useFamilyData() {
  const queryClient = useQueryClient();
  const listQuery = useQuery({
    queryKey: queryKeys.familyServices,
    queryFn: () => api.familyServices(),
  });
  const statusQuery = useQuery({
    queryKey: queryKeys.familyStatus,
    queryFn: () => api.familyStatus(),
  });
  const list = React.useMemo(() => normalizeFamilyList(listQuery.data), [listQuery.data]);
  const summary = React.useMemo(() => normalizeFamilySummary(statusQuery.data), [statusQuery.data]);
  return {
    listQuery,
    statusQuery,
    list,
    summary,
    refresh: () => invalidateFamily(queryClient),
  };
}

type Cooldown = ReturnType<typeof useCheckAllCooldown>;

export function useFamilyMutations(refresh: () => Promise<unknown>, cooldown: Cooldown) {
  const updateMutation = useMutation({
    mutationFn: (input: { service: FamilyServiceRow; enabled: boolean }) =>
      api.updateFamilyService(input.service.id, { enabled: input.enabled }),
    onSuccess: () => void refresh(),
    onError: (error) => toast.error(errorMessage(error)),
  });
  const checkMutation = useMutation({
    mutationFn: (service: FamilyServiceRow) => api.checkFamilyService(service.id),
    onSuccess: (_data, service) => {
      void refresh();
      toast.success(`已检查「${service.name}」`);
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
  const checkAllMutation = useMutation({
    mutationFn: () => api.checkAllFamilyServices(),
    onSuccess: (data) => {
      const checked = asNumber((isRecord(data) ? data : {}).checked);
      cooldown.start(CHECK_ALL_COOLDOWN_SECONDS);
      void refresh();
      toast.success(`全部检查完成，共检查 ${checked} 个服务`);
    },
    onError: (error) => {
      if (error instanceof ApiError && error.retryAfterSeconds > 0) {
        cooldown.start(error.retryAfterSeconds);
      }
      toast.error(errorMessage(error));
    },
  });
  const probeMutation = useMutation({
    mutationFn: (enabled: boolean) => api.setFamilyProbe(enabled),
    onSuccess: () => void refresh(),
    onError: (error) => toast.error(errorMessage(error)),
  });
  const deleteMutation = useMutation({
    mutationFn: (service: FamilyServiceRow) => api.deleteFamilyService(service.id),
    onSuccess: (_data, service) => {
      void refresh();
      toast.success(`已删除「${service.name}」`);
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
  return { updateMutation, checkMutation, checkAllMutation, probeMutation, deleteMutation };
}

export function useFamilyDialogs() {
  const [editorOpen, setEditorOpen] = React.useState(false);
  const [editing, setEditing] = React.useState<FamilyServiceRow | null>(null);
  const [historyTarget, setHistoryTarget] = React.useState<FamilyServiceRow | null>(null);
  const [deleteTarget, setDeleteTarget] = React.useState<FamilyServiceRow | null>(null);
  const openEditor = (service: FamilyServiceRow | null) => {
    setEditing(service);
    setEditorOpen(true);
  };
  const closeEditor = (open: boolean) => {
    setEditorOpen(open);
    if (!open) setEditing(null);
  };
  return {
    editorOpen,
    editing,
    openEditor,
    closeEditor,
    historyTarget,
    setHistoryTarget,
    deleteTarget,
    setDeleteTarget,
  };
}

export type useFamilyDialogsResult = ReturnType<typeof useFamilyDialogs>;
