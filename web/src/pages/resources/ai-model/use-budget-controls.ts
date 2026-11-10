import { useCallback, useState } from 'react';
import type { BudgetFormValues } from './schema';
import type { BudgetModelState } from './use-budget-model';

export interface BudgetControls {
  saveError: string | null;
  setSaveError: (message: string | null) => void;
  setField: <K extends keyof BudgetFormValues>(key: K, value: BudgetFormValues[K]) => void;
  setKeyStrategy: (value: 'rotate' | 'first') => void;
  markSaved: (budget: BudgetFormValues, strategy: 'rotate' | 'first') => void;
  reset: () => void;
}

export function useBudgetControls(model: BudgetModelState): BudgetControls {
  const [saveError, setSaveError] = useState<string | null>(null);
  const setField = useCallback(
    <K extends keyof BudgetFormValues>(key: K, value: BudgetFormValues[K]) => {
      model.setField(key, value);
      setSaveError(null);
    },
    [model.setField],
  );
  const setKeyStrategy = useCallback(
    (value: 'rotate' | 'first') => {
      model.setKeyStrategy(value);
      setSaveError(null);
    },
    [model.setKeyStrategy],
  );
  const markSaved = useCallback(
    (budget: BudgetFormValues, strategy: 'rotate' | 'first') => {
      model.markSaved(budget, strategy);
      setSaveError(null);
    },
    [model.markSaved],
  );
  const reset = useCallback(() => {
    model.reset();
    setSaveError(null);
  }, [model.reset]);

  return { saveError, setSaveError, setField, setKeyStrategy, markSaved, reset };
}
