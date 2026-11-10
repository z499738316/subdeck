import { useCallback, useMemo, useRef, useState } from 'react';
import type { JsonObject, ResourceDetail } from '@/lib/api-types';
import { validateBudgetForm, type BudgetErrors, type BudgetFormValues } from './schema';
import { budgetFromAi, budgetFromApiPayload, budgetZeroTransitions } from './form-mapping';

export interface BudgetModelState {
  budget: BudgetFormValues;
  baseline: BudgetFormValues;
  keyStrategy: 'rotate' | 'first';
  baselineStrategy: 'rotate' | 'first';
  errors: BudgetErrors;
  dirty: boolean;
  zeroFields: string[];
  setField: <K extends keyof BudgetFormValues>(key: K, value: BudgetFormValues[K]) => void;
  setKeyStrategy: (value: 'rotate' | 'first') => void;
  markSaved: (budget: BudgetFormValues, strategy: 'rotate' | 'first') => void;
  reset: () => void;
  applyPayload: (raw: unknown) => void;
  applyResource: () => void;
}

interface BudgetModel {
  budget: BudgetFormValues;
  baseline: BudgetFormValues;
  keyStrategy: 'rotate' | 'first';
  baselineStrategy: 'rotate' | 'first';
}

function strategyOf(value: unknown): 'rotate' | 'first' {
  return value === 'first' ? 'first' : 'rotate';
}

function initialModel(resource: ResourceDetail): BudgetModel {
  const budget = budgetFromAi(resource.ai);
  const strategy = strategyOf(resource.ai?.keyStrategy);
  return { budget, baseline: { ...budget }, keyStrategy: strategy, baselineStrategy: strategy };
}

function modelFromPayload(raw: unknown): BudgetModel {
  const data = (raw ?? {}) as JsonObject;
  const budget = budgetFromApiPayload(data.budget);
  const strategy = strategyOf(data.keyStrategy);
  return { budget, baseline: { ...budget }, keyStrategy: strategy, baselineStrategy: strategy };
}

export function useBudgetModel(resource: ResourceDetail): BudgetModelState {
  const [model, setModel] = useState<BudgetModel>(() => initialModel(resource));
  const dirty =
    JSON.stringify(model.budget) !== JSON.stringify(model.baseline) ||
    model.keyStrategy !== model.baselineStrategy;
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const errors = useMemo(() => validateBudgetForm(model.budget), [model.budget]);
  const zeroFields = useMemo(
    () => budgetZeroTransitions(model.budget, model.baseline),
    [model.budget, model.baseline],
  );

  const setField = useCallback(
    <K extends keyof BudgetFormValues>(key: K, value: BudgetFormValues[K]) => {
      setModel((current) => ({ ...current, budget: { ...current.budget, [key]: value } }));
    },
    [],
  );
  const setKeyStrategy = useCallback((value: 'rotate' | 'first') => {
    setModel((current) => ({ ...current, keyStrategy: value }));
  }, []);
  const markSaved = useCallback((budget: BudgetFormValues, strategy: 'rotate' | 'first') => {
    setModel({
      budget: { ...budget },
      baseline: { ...budget },
      keyStrategy: strategy,
      baselineStrategy: strategy,
    });
  }, []);
  const reset = useCallback(() => {
    setModel(initialModel(resource));
  }, [resource]);
  const applyPayload = useCallback((raw: unknown) => {
    if (!dirtyRef.current) setModel(modelFromPayload(raw));
  }, []);
  const applyResource = useCallback(() => {
    if (!dirtyRef.current) setModel(initialModel(resource));
  }, [resource]);

  return {
    ...model,
    errors,
    dirty,
    zeroFields,
    setField,
    setKeyStrategy,
    markSaved,
    reset,
    applyPayload,
    applyResource,
  };
}
