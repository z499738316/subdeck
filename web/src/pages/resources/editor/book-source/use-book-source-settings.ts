import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { invalidateByResource, queryKeys } from '@/lib/query-keys';
import { toast } from '@/lib/toast';

export const BOOK_SOURCE_INTERVALS = [24, 72, 168];

export function useBookSourceSettings(open: boolean, onSaved: () => void) {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: queryKeys.settings,
    queryFn: ({ signal }) => api.settings(signal),
    enabled: open,
  });
  const [enabled, setEnabled] = React.useState(false);
  const [hours, setHours] = React.useState(24);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (!open || !query.data) return;
    setEnabled(Boolean(query.data.data.settings.bookSourceCheckAutoEnabled));
    setHours(Number(query.data.data.settings.bookSourceCheckIntervalHours) || 24);
    setError(null);
  }, [open, query.data]);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.saveSettings({
        bookSourceCheckAutoEnabled: enabled,
        bookSourceCheckIntervalHours: hours,
      });
      await queryClient.invalidateQueries({ queryKey: queryKeys.settings });
      await invalidateByResource(queryClient, 'checks');
      toast.success('书源体检设置已保存');
      onSaved();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return { query, enabled, setEnabled, hours, setHours, busy, error, save };
}
