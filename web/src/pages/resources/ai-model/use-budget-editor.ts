import { useCallback, useEffect, useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { JsonObject, ResourceDetail } from '@/lib/api-types';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { queryKeys } from '@/lib/query-keys';
import type { BudgetErrors, BudgetFormValues } from './schema';
import type { BudgetUsageView } from './form-mapping';
import { useBudgetModel } from './use-budget-model';
import { useBudgetControls } from './use-budget-controls';
import { useBudgetSave } from './use-budget-save';

export interface BudgetEditor {
  budget: BudgetFormValues;
  errors: BudgetErrors;
  setField: <K extends keyof BudgetFormValues>(key: K, value: BudgetFormValues[K]) => void;
  keyStrategy: 'rotate' | 'first';
  setKeyStrategy: (value: 'rotate' | 'first') => void;
  baseline: BudgetFormValues;
  dirty: boolean;
  zeroFields: string[];
  usage: BudgetUsageView | null;
  isLoading: boolean;
  queryError: string | null;
  refetch: () => void;
  saving: boolean;
  saveError: string | null;
  setSaveError: (message: string | null) => void;
  save: () => Promise<boolean>;
  markSaved: (budget: BudgetFormValues, strategy: 'rotate' | 'first') => void;
  reset: () => void;
}

export function useBudgetEditor(resource: ResourceDetail): BudgetEditor {
  const model = useBudgetModel(resource);
  const controls = useBudgetControls(model);
  const query = useQuery({
    queryKey: queryKeys.resourceAiBudget(resource.id),
    queryFn: () => api.resourceAiBudget(resource.id),
  });
  const usage = useMemo(() => {
    if (!query.data) return null;
    const raw = (query.data as JsonObject).usage;
    return raw && typeof raw === 'object' ? (raw as BudgetUsageView) : null;
  }, [query.data]);

  const { applyPayload, applyResource } = model;
  useEffect(() => {
    applyPayload(query.data);
  }, [applyPayload, query.data]);
  useEffect(() => {
    applyResource();
  }, [applyResource, resource.ai, resource.id, resource.revision]);

  const refetch = useCallback(() => void query.refetch(), [query]);
  const { saving, save } = useBudgetSave(
    resource.id,
    model.budget,
    model.keyStrategy,
    controls.setSaveError,
    refetch,
    controls.markSaved,
  );
  const { saveError, setSaveError, setField, setKeyStrategy, markSaved, reset } = controls;

  return {
    budget: model.budget,
    errors: model.errors,
    setField,
    keyStrategy: model.keyStrategy,
    setKeyStrategy,
    baseline: model.baseline,
    dirty: model.dirty,
    zeroFields: model.zeroFields,
    usage,
    isLoading: query.isPending,
    queryError: query.isError ? errorMessage(query.error) : null,
    refetch,
    saving,
    saveError,
    setSaveError,
    save,
    markSaved,
    reset,
  };
}
