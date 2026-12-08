import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { ApiError } from '@/lib/errors';
import { queryKeys } from '@/lib/query-keys';
import type { BackupStatus, RunFeedback } from './backup-model';

const RUN_POLL_MS = 3000;

export function isRunningState(state: BackupStatus['state'] | undefined | null): boolean {
  return state === 'running_local' || state === 'running_remote';
}

export function useBackupStatusQuery() {
  return useQuery({
    queryKey: queryKeys.backupAutoStatus,
    queryFn: ({ signal }) => api.backupAutoStatus(signal),
    staleTime: 0,
    refetchOnWindowFocus: true,
    refetchInterval: (query) =>
      isRunningState(query.state.data?.data.state) ? RUN_POLL_MS : false,
  });
}

export function useRunBackup() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api.runBackupAuto(),
    onSuccess: (response) => {
      queryClient.setQueryData(queryKeys.backupAutoStatus, response);
    },
  });
}

/** 429 Retry-After 冷却：到时自动解除，按钮恢复可用。 */
function useCooldown(statusCooldownUntil?: string | null) {
  const parsed = statusCooldownUntil ? Date.parse(statusCooldownUntil) : 0;
  const statusUntil = Number.isFinite(parsed) ? parsed : 0;
  const [localUntil, setLocalUntil] = useState(0);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const until = Math.max(statusUntil, localUntil);

  useEffect(() => {
    const remaining = until - Date.now();
    if (remaining <= 0) return;
    const timer = setTimeout(() => {
      setLocalUntil(0);
      setNowMs(Date.now());
    }, remaining + 50);
    return () => clearTimeout(timer);
  }, [until]);

  return { active: until > nowMs, setLocalUntil };
}

function errorFeedback(error: unknown, setCooldown: (until: number) => void): RunFeedback {
  if (error instanceof ApiError && error.status === 409) return { kind: 'conflict' };
  if (error instanceof ApiError && error.status === 429) {
    if (error.retryAfterSeconds > 0) setCooldown(Date.now() + error.retryAfterSeconds * 1000);
    return { kind: 'rate_limited' };
  }
  return { kind: 'request_failed' };
}

export interface ManualBackupControl {
  feedback: RunFeedback | null;
  runPending: boolean;
  cooldownActive: boolean;
  runLabel: string;
  trigger: () => void;
}

/**
 * 立即备份：POST 202 后按状态轮询；以点击前最新 startedAt 为基线识别本次运行结果。
 * 409 重取状态；429 按 Retry-After 冷却。
 */
export function useManualBackup({
  status,
  refetchStatus,
}: {
  status?: BackupStatus;
  refetchStatus?: () => void;
}): ManualBackupControl {
  const mutation = useRunBackup();
  const [feedback, setFeedback] = useState<RunFeedback | null>(null);
  const { active: cooldownActive, setLocalUntil } = useCooldown(status?.manualCooldownUntil);
  const baseline = useRef<{ startedAt: string | null; active: boolean }>({
    startedAt: null,
    active: false,
  });

  async function trigger() {
    setFeedback(null);
    baseline.current = { startedAt: status?.recentRuns[0]?.startedAt ?? null, active: true };
    try {
      await mutation.mutateAsync();
    } catch (error) {
      baseline.current.active = false;
      setFeedback(errorFeedback(error, setLocalUntil));
      if (error instanceof ApiError && error.status === 409) void refetchStatus?.();
    }
  }

  useEffect(() => {
    const pending = baseline.current;
    if (!pending.active || !status) return;
    if (isRunningState(status.state)) return;
    const latest = status.recentRuns[0];
    if (!latest) return;
    if (latest.startedAt === pending.startedAt) return;
    pending.active = false;
    setFeedback({ kind: 'run', run: latest });
  }, [status]);

  const running = isRunningState(status?.state);
  const runLabel =
    status?.state === 'running_remote'
      ? '上传中…'
      : running || mutation.isPending
        ? '备份中…'
        : '立即备份';

  return {
    feedback,
    runPending: mutation.isPending,
    cooldownActive,
    runLabel,
    trigger: () => void trigger(),
  };
}
