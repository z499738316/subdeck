import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { ApiError, errorMessage } from '@/lib/errors';
import { toast } from '@/lib/toast';

const REFRESH_COOLDOWN_MS = 60_000;

export function useHolidayRemote(onChanged: () => Promise<unknown>) {
  const [busy, setBusy] = useState<string | null>(null);
  const [cooldownUntil, setCooldownUntil] = useState(0);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (cooldownUntil <= Date.now()) return;
    const timer = window.setInterval(() => setTick((value) => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, [cooldownUntil, tick]);

  const cooldownLeft = Math.max(0, Math.ceil((cooldownUntil - Date.now()) / 1000));

  const run = async (key: string, task: () => Promise<unknown>, success: string) => {
    setBusy(key);
    try {
      await task();
      await onChanged();
      toast.success(success);
    } catch (error) {
      if (error instanceof ApiError && error.status === 429) {
        setCooldownUntil(Date.now() + (error.retryAfterSeconds || 60) * 1000);
      }
      toast.error(errorMessage(error));
    } finally {
      setBusy(null);
    }
  };

  return {
    busy,
    cooldownLeft,
    confirmOpen,
    setConfirmOpen,
    toggle: (enabled: boolean) => {
      void run(
        'toggle',
        () => api.saveAiHolidaySource({ enabled }),
        enabled ? '已开启远程节假日拉取' : '已关闭远程节假日拉取',
      );
    },
    setHours: (refreshHours: number) => {
      void run(
        'hours',
        () => api.saveAiHolidaySource({ refreshHours }),
        `远程刷新间隔已改为 ${refreshHours} 小时`,
      );
    },
    refresh: () => {
      setCooldownUntil(Date.now() + REFRESH_COOLDOWN_MS);
      void run('refresh', () => api.refreshAiHolidays({}), '节假日数据已刷新');
    },
    clearCache: async () => {
      await run('cache', () => api.clearAiHolidayCache(), '远程节假日缓存已清除');
      setConfirmOpen(false);
    },
  };
}
