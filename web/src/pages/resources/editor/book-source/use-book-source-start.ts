import * as React from 'react';
import type { ResourceView } from '@/lib/contracts/generated';
import { errorMessage } from '@/lib/errors';
import { useBookSourceEstimate } from './use-book-source-data';
import type { BookSourceScope } from './use-book-source-panel';

export function useBookSourceStart(
  open: boolean,
  resource: ResourceView,
  onStart: (scope: BookSourceScope) => Promise<boolean>,
  onClose: () => void,
) {
  const [mode, setMode] = React.useState<BookSourceScope['mode']>('all');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const scope = React.useMemo<BookSourceScope>(
    () => (mode === 'all' ? { mode, resourceIds: [] } : { mode, resourceIds: [resource.id] }),
    [mode, resource.id],
  );
  const estimate = useBookSourceEstimate(open, scope);
  React.useEffect(() => {
    if (!open) return;
    setMode('all');
    setError(null);
  }, [open]);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      if (await onStart(scope)) onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const data = estimate.data;
  const blocked = Boolean(data && (data.total <= 0 || data.rateLimit?.limited || data.activeRun));
  return { mode, setMode, busy, error, estimate, data, blocked, submit };
}
