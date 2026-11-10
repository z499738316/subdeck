import type { QueryClient } from '@tanstack/react-query';
import type { NavigateFunction } from 'react-router-dom';
import type { Aggregate, JsonObject } from '@/lib/api-types';
import { api } from '@/lib/api';
import { ApiError, errorMessage } from '@/lib/errors';
import { queryKeys } from '@/lib/query-keys';
import { toast } from '@/lib/toast';
import {
  buildAggregatePayload,
  validateAggregateForm,
  type AggregateFormState,
} from './aggregate-model';

interface SaveOptions {
  form: AggregateFormState;
  existing?: Aggregate | null;
  force: boolean;
  queryClient: QueryClient;
  navigate: NavigateFunction;
  onOpenChange: (open: boolean) => void;
  onSaved?: (aggregate: Aggregate, warnings: string[]) => void;
  setSaving: (value: boolean) => void;
  setErrors: (errors: string[]) => void;
  setDirty: (dirty: boolean) => void;
  setConflictOpen: (open: boolean) => void;
}

export async function saveAggregateEditor(options: SaveOptions) {
  const { form, existing, force, queryClient, navigate, onOpenChange, onSaved } = options;
  const found = validateAggregateForm(form, existing);
  if (found.length) return options.setErrors(found);
  options.setSaving(true);
  options.setErrors([]);
  const payload: JsonObject = { ...buildAggregatePayload(form, existing) };
  if (force) payload.force = true;
  try {
    const response = existing
      ? await api.updateAggregate(existing.id, payload)
      : await api.createAggregate(payload);
    const aggregate = response.aggregate as Aggregate;
    await queryClient.invalidateQueries({ queryKey: queryKeys.aggregates });
    await queryClient.invalidateQueries({ queryKey: queryKeys.aggregate(aggregate.id) });
    toast.success(existing ? '聚合配置已保存' : '聚合配置已创建', response.warnings?.[0]);
    options.setDirty(false);
    onSaved?.(aggregate, response.warnings || []);
    onOpenChange(false);
    if (aggregate.kind === 'profile') navigate(`/profile/${aggregate.id}`);
  } catch (err) {
    if (err instanceof ApiError && err.status === 409) options.setConflictOpen(true);
    else
      options.setErrors(
        err instanceof ApiError && err.errors.length ? err.errors : [errorMessage(err)],
      );
  } finally {
    options.setSaving(false);
  }
}

export async function deleteAggregateEditor(options: {
  existing?: Aggregate | null;
  queryClient: QueryClient;
  onOpenChange: (open: boolean) => void;
  setDeleting: (value: boolean) => void;
  setDeleteOpen: (open: boolean) => void;
  setDirty: (dirty: boolean) => void;
}) {
  if (!options.existing) return;
  options.setDeleting(true);
  try {
    await api.deleteAggregate(options.existing.id);
    await options.queryClient.invalidateQueries({ queryKey: queryKeys.aggregates });
    toast.success('聚合配置已删除');
    options.setDeleteOpen(false);
    options.setDirty(false);
    options.onOpenChange(false);
  } catch (err) {
    toast.error('删除失败', errorMessage(err));
  } finally {
    options.setDeleting(false);
  }
}
