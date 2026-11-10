import * as React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Aggregate } from '@/lib/api-types';
import { api } from '@/lib/api';
import { ApiError, errorMessage } from '@/lib/errors';
import { queryKeys } from '@/lib/query-keys';
import { toast } from '@/lib/toast';
import {
  asProfileConfig,
  profileUpdatePayload,
  validateProfileConfig,
  type ProfileConfig,
} from './profile-model';

export interface ProfileDraft {
  name: string;
  enabled: boolean;
  config: ProfileConfig;
}

export function useProfileDraft(aggregate?: Aggregate) {
  const [draft, setDraft] = React.useState<ProfileDraft | null>(null);
  const [dirty, setDirty] = React.useState(false);
  React.useEffect(() => {
    if (!aggregate || dirty) return;
    setDraft({
      name: aggregate.name,
      enabled: aggregate.enabled,
      config: asProfileConfig(aggregate.config),
    });
  }, [aggregate, dirty]);
  const patch = (next: Partial<ProfileDraft>) => {
    setDraft((current) => (current ? { ...current, ...next } : current));
    setDirty(true);
  };
  return { draft, dirty, setDirty, setDraft, patch };
}

export function useProfileSaveState(
  aggregate: Aggregate,
  draft: ProfileDraft | null,
  setDirty: (dirty: boolean) => void,
) {
  const queryClient = useQueryClient();
  const [saving, setSaving] = React.useState(false);
  const [errors, setErrors] = React.useState<string[]>([]);
  const [conflictOpen, setConflictOpen] = React.useState(false);
  const save = async (force = false) => {
    if (!draft) return;
    const found = validateProfileConfig(draft.config);
    if (!draft.name.trim()) found.unshift('名称不能为空');
    if (Array.from(draft.name).length > 80) found.unshift('名称不能超过 80 个字符');
    if (found.length) return setErrors(found);
    setSaving(true);
    setErrors([]);
    try {
      const response = await api.updateAggregate(aggregate.id, {
        ...profileUpdatePayload(aggregate, draft.name, draft.enabled, draft.config),
        ...(force ? { force: true } : {}),
      });
      await queryClient.invalidateQueries({ queryKey: queryKeys.aggregate(aggregate.id) });
      await queryClient.invalidateQueries({ queryKey: queryKeys.aggregates });
      await queryClient.invalidateQueries({
        queryKey: queryKeys.aggregateVersions(aggregate.id, 1),
      });
      setDirty(false);
      toast.success('整包配置已保存', response.warnings?.[0]);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) setConflictOpen(true);
      else
        setErrors(err instanceof ApiError && err.errors.length ? err.errors : [errorMessage(err)]);
    } finally {
      setSaving(false);
    }
  };
  return { saving, errors, conflictOpen, setConflictOpen, save };
}

export function downloadProfile(aggregate: Aggregate) {
  const link = document.createElement('a');
  link.href = `/deck/api/aggregates/${aggregate.id}/profile/download`;
  link.download = `${aggregate.slug}.yaml`;
  document.body.appendChild(link);
  link.click();
  link.remove();
}
