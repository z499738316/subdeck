import { useState, type Dispatch, type SetStateAction } from 'react';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';

export interface MonitorTargetRevealState {
  target: string | null;
  targetLoading: boolean;
  targetError: string | null;
  setTarget: Dispatch<SetStateAction<string | null>>;
  revealTarget: () => Promise<void>;
}

export function useMonitorTargetReveal(monitorId: number): MonitorTargetRevealState {
  const [target, setTarget] = useState<string | null>(null);
  const [targetLoading, setTargetLoading] = useState(false);
  const [targetError, setTargetError] = useState<string | null>(null);

  const revealTarget = async () => {
    setTargetLoading(true);
    setTargetError(null);
    try {
      const result = await api.monitorTarget(monitorId);
      setTarget(result.data.target);
    } catch (error) {
      setTargetError(errorMessage(error));
    } finally {
      setTargetLoading(false);
    }
  };

  return { target, targetLoading, targetError, setTarget, revealTarget };
}
