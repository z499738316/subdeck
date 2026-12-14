import { useCallback, useMemo, useState } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import type { HostItem, HostMutationInput, HostsResponse } from '../monitor-types';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';
import { errorMessage } from '@/lib/errors';
import { toast } from '@/lib/toast';
import { filterHosts, hostGroupOptions, sortHosts, summarizeHosts } from './hosts-model';
import type { HostsUrlState } from './hosts-url-state';

/** 主机 tab 的派生筛选、表单、轮换与删除动作（卡片复制见 use-host-copy-actions）。 */

export function useHostsFiltering(hosts: HostItem[], state: HostsUrlState) {
  const filtered = useMemo(
    () => filterHosts(hosts, { q: state.q, group: state.group, status: state.status }),
    [hosts, state.q, state.group, state.status],
  );
  const sorted = useMemo(() => sortHosts(filtered, state.sort), [filtered, state.sort]);
  const groups = useMemo(() => hostGroupOptions(hosts), [hosts]);
  return { sorted, groups };
}

export function updateHostCache(client: QueryClient, host: HostItem): void {
  client.setQueryData<HostsResponse>(queryKeys.hosts(), (previous) => {
    if (!previous) return previous;
    const exists = previous.data.some((item) => item.id === host.id);
    const hosts = exists
      ? previous.data.map((item) => (item.id === host.id ? host : item))
      : [...previous.data, host];
    return { ...previous, data: hosts, meta: { ...previous.meta, summary: summarizeHosts(hosts) } };
  });
}

export function useHostsForm({
  hosts,
  group,
  refresh,
  queryClient,
  onCreated,
  onGroupGone,
}: {
  hosts: HostItem[];
  group: string;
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
        const nextHosts = hosts.map((item) => (item.id === host.id ? host : item));
        const groups = hostGroupOptions(nextHosts);
        if (group && group !== '__none__' && !groups.includes(group)) onGroupGone();
        return;
      }
      const { data: host } = await api.createHost(input);
      updateHostCache(queryClient, host);
      setOpen(false);
      onCreated(host);
      void refresh();
    },
    [editing, group, hosts, onCreated, onGroupGone, queryClient, refresh],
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
      const latest = queryClient
        .getQueryData<HostsResponse>(queryKeys.hosts())
        ?.data.find((item) => item.id === target.id) ?? {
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
