import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import type { HostItem, HostMutationInput, HostsResponse } from '@/lib/api-types';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';
import { errorMessage } from '@/lib/errors';
import { copyText } from '@/lib/copy';
import { toast } from '@/lib/toast';
import { fetchHostInstallCommand, hostIsHttps } from './hosts-command';
import { filterHosts, hostGroupOptions, sortHosts, summarizeHosts } from './hosts-model';
import type { HostsUrlState } from './hosts-url-state';

/** 主机 tab 的派生筛选、表单、轮换、删除与卡片复制动作。 */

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
  client.setQueryData<HostsResponse>(queryKeys.hosts, (previous) => {
    if (!previous) return previous;
    const exists = previous.hosts.some((item) => item.id === host.id);
    const hosts = exists
      ? previous.hosts.map((item) => (item.id === host.id ? host : item))
      : [...previous.hosts, host];
    return { ...previous, hosts, summary: summarizeHosts(hosts) };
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
        const { host } = await api.updateHost(editing.id, input);
        updateHostCache(queryClient, host);
        setOpen(false);
        toast.success('保存完成');
        const nextHosts = hosts.map((item) => (item.id === host.id ? host : item));
        const groups = hostGroupOptions(nextHosts);
        if (group && group !== '__none__' && !groups.includes(group)) onGroupGone();
        return;
      }
      const { host } = await api.createHost(input);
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
        .getQueryData<HostsResponse>(queryKeys.hosts)
        ?.hosts.find((item) => item.id === target.id) ?? {
        ...target,
        lastRotatedAt: result.lastRotatedAt,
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

export interface HostCopyFallback {
  host: HostItem;
  value: string;
}

interface CopyAttempt {
  ok: boolean;
  value: string;
  error?: unknown;
}

async function tryCopyHostInstallCommand(hostId: number): Promise<CopyAttempt> {
  try {
    const command = await fetchHostInstallCommand(hostId);
    const result = await copyText(command.root, { sensitive: true });
    return { ok: result.ok, value: command.root };
  } catch (error: unknown) {
    return { ok: false, value: '', error };
  }
}

function useCopiedFlash() {
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const flash = useCallback((id: number) => {
    setCopiedId(id);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopiedId(null), 1600);
  }, []);
  return { copiedId, flash };
}

function useFallbackRetry(
  fallback: HostCopyFallback | null,
  runCopy: (host: HostItem) => Promise<boolean>,
  setFallback: (value: HostCopyFallback | null) => void,
) {
  return useCallback(async () => {
    if (!fallback) return;
    const ok = await runCopy(fallback.host);
    if (ok) setFallback(null);
  }, [fallback, runCopy, setFallback]);
}

export function useHostsCopyInstall() {
  const [copyingId, setCopyingId] = useState<number | null>(null);
  const [confirmHost, setConfirmHost] = useState<HostItem | null>(null);
  const [fallback, setFallback] = useState<HostCopyFallback | null>(null);
  const { copiedId, flash } = useCopiedFlash();

  const runCopy = useCallback(
    async (host: HostItem): Promise<boolean> => {
      setCopyingId(host.id);
      const result = await tryCopyHostInstallCommand(host.id);
      setCopyingId(null);
      if (result.error) {
        toast.error(errorMessage(result.error));
        return false;
      }
      if (result.ok) {
        toast.success('复制成功');
        flash(host.id);
        return true;
      }
      setFallback({ host, value: result.value });
      return false;
    },
    [flash],
  );

  const requestCopy = useCallback(
    (host: HostItem) => {
      if (!hostIsHttps()) {
        setConfirmHost(host);
        return;
      }
      void runCopy(host);
    },
    [runCopy],
  );

  const confirmCopy = useCallback(() => {
    const host = confirmHost;
    setConfirmHost(null);
    if (host) void runCopy(host);
  }, [confirmHost, runCopy]);

  const retryFallback = useFallbackRetry(fallback, runCopy, setFallback);

  return {
    copyingId,
    copiedId,
    confirmHost,
    fallback,
    requestCopy,
    confirmCopy,
    cancelConfirm: () => setConfirmHost(null),
    retryFallback,
    closeFallback: () => setFallback(null),
  };
}
