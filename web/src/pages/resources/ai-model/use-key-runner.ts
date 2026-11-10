import { useCallback, useState } from 'react';
import { errorMessage } from '@/lib/errors';
import { toast } from '@/lib/toast';

export interface KeyRunner {
  mutating: boolean;
  actionError: string | null;
  clearActionError: () => void;
  run: (operation: () => Promise<unknown>, success: string) => Promise<boolean>;
}

export function useKeyRunner(refetch: () => void): KeyRunner {
  const [mutating, setMutating] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const clearActionError = useCallback(() => setActionError(null), []);

  const run = useCallback(
    async (operation: () => Promise<unknown>, success: string) => {
      setMutating(true);
      setActionError(null);
      try {
        await operation();
        await refetch();
        toast.success(success);
        return true;
      } catch (error) {
        const message = errorMessage(error);
        setActionError(message);
        toast.error('上游密钥操作失败', message);
        return false;
      } finally {
        setMutating(false);
      }
    },
    [refetch],
  );

  return { mutating, actionError, clearActionError, run };
}
