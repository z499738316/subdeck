import { useCallback, useState } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import type { HostItem, HostMutationInput, HostsResponse } from '../monitor-types';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';
import { errorMessage } from '@/lib/errors';
import { toast } from '@/lib/toast';

/** 主机表单、轮换与删除动作（卡片复制见 use-host-copy-actions）。 */

function patchHostInResponse(
  previous: HostsResponse | undefined,
  host: HostItem,
): HostsResponse | undefined {
  if (!previous || !Array.isArray(previous.data)) return previous;
  if (!previous.data.some((item) => item.id === host.id)) return previous;
  return {
    ...previous,
    data: previous.data.map((item) => (item.id === host.id ? host : item)),
  };
}

/** 回写所有已缓存主机列表页中的该主机；保留服务端 meta/pagination，不按当前页重算统计。 */
export function updateHostCache(client: QueryClient, host: HostItem): void {
  client.setQueriesData<HostsResponse>({ queryKey: queryKeys.hosts() }, (previous) =>
    patchHostInResponse(previous, host),
  );
}

function findCachedHost(client: QueryClient, id: number): HostItem | undefined {
  for (const [, data] of client.getQueriesData<HostsResponse>({ queryKey: queryKeys.hosts() })) {
    if (!data || !Array.isArray(data.data)) continue;
    const found = data.data.find((item) => item.id === id);
    if (found) return found;
  }
  return undefined;
}

function hostMatchesGroupFilter(host: HostItem, group: string): boolean {
  if (!group) return true;
  if (group === '__none__') return host.group.trim() === '';
  return host.group === group;
}

export function useHostsForm({
  group,
  total,
  refresh,
  queryClient,
  onCreated,
  onGroupGone,
}: {
  group: string;
  /** 当前筛选后的服务端总数（用于判断分组是否已随编辑消失）。 */
  total: number;
  refresh: () => Promise<void>;
  queryClient: QueryClient;
  onCreated: (host: HostItem) => void;
  onGroupGone: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<HostItem | null>(null);

  const openCreate = useCallback(() => {
    setEditing(null);
    setOpen(true);
  }, []);
  const openEdit = useCallback((host: HostItem) => {
    setEditing(host);
    setOpen(true);
  }, []);
  const close = useCallback(() => setOpen(false), []);

  const submit = useCallback(
    async (input: HostMutationInput) => {
      if (editing) {
        const { data: host } = await api.updateHost(editing.id, input);
        updateHostCache(queryClient, host);
        setOpen(false);
        toast.success('保存完成');
        if (group && group !== '__none__' && !hostMatchesGroupFilter(host, group) && total <= 1) {
          onGroupGone();
        }
        void refresh();
        return;
      }
      const { data: host } = await api.createHost(input);
      updateHostCache(queryClient, host);
      setOpen(false);
      onCreated(host);
      void refresh();
    },
    [editing, group, onCreated, onGroupGone, queryClient, refresh, total],
  );

  return { open, editing, openCreate, openEdit, close, submit };
}

export function useHostsAccess() {
  const [target, setTarget] = useState<HostItem | null>(null);
  const [open, setOpen] = useState(false);
  const openAccess = useCallback((host: HostItem) => {
    setTarget(host);
    setOpen(true);
  }, []);
  const closeAccess = useCallback(() => setOpen(false), []);
  return { target, open, openAccess, closeAccess, setOpen };
}

export function useHostsRotate({
  refresh,
  queryClient,
  onRotated,
}: {
  refresh: () => Promise<void>;
  queryClient: QueryClient;
  onRotated: (host: HostItem) => void;
}) {
  const [target, setTarget] = useState<HostItem | null>(null);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const openRotate = useCallback((host: HostItem) => {
    setTarget(host);
    setError(null);
    setOpen(true);
  }, []);
  const close = useCallback(() => setOpen(false), []);

  const confirm = useCallback(async () => {
    if (!target) return;
    setLoading(true);
    setError(null);
    try {
      const result = await api.rotateHostToken(target.id);
      await refresh();
      const latest = findCachedHost(queryClient, target.id) ?? {
        ...target,
        lastRotatedAt: result.data.lastRotatedAt,
      };
      setOpen(false);
      toast.success('轮换完成');
      onRotated(latest);
    } catch (err: unknown) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [onRotated, queryClient, refresh, target]);

  return { target, open, loading, error, openRotate, close, confirm };
}

export function useHostsDelete({
  total,
  refresh,
  onDeletedLast,
}: {
  total: number;
  refresh: () => Promise<void>;
  onDeletedLast: () => void;
}) {
  const [target, setTarget] = useState<HostItem | null>(null);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const openDelete = useCallback((host: HostItem) => {
    setTarget(host);
    setError(null);
    setOpen(true);
  }, []);
  const close = useCallback(() => setOpen(false), []);

  const confirm = useCallback(
    async (confirmName: string) => {
      if (!target) return;
      setLoading(true);
      setError(null);
      try {
        await api.deleteHost(target.id, confirmName);
        setOpen(false);
        toast.success('删除完成');
        await refresh();
        if (total <= 1) onDeletedLast();
      } catch (err: unknown) {
        setError(errorMessage(err));
      } finally {
        setLoading(false);
      }
    },
    [onDeletedLast, refresh, target, total],
  );

  return { target, open, loading, error, openDelete, close, confirm };
}
