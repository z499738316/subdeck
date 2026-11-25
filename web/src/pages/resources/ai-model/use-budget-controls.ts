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
  // 从 model 解构出稳定函数作为依赖：useBudgetModel 每次渲染返回新对象，直接依赖 model 会放大回调身份变化。
  const {
    setField: modelSetField,
    setKeyStrategy: modelSetKeyStrategy,
    markSaved: modelMarkSaved,
    reset: modelReset,
  } = model;
  const setField = useCallback(
    <K extends keyof BudgetFormValues>(key: K, value: BudgetFormValues[K]) => {
      modelSetField(key, value);
      setSaveError(null);
    },
    [modelSetField],
  );
  const setKeyStrategy = useCallback(
    (value: 'rotate' | 'first') => {
      modelSetKeyStrategy(value);
      setSaveError(null);
    },
    [modelSetKeyStrategy],
  );
  const markSaved = useCallback(
    (budget: BudgetFormValues, strategy: 'rotate' | 'first') => {
      modelMarkSaved(budget, strategy);
      setSaveError(null);
    },
    [modelMarkSaved],
  );
  const reset = useCallback(() => {
    modelReset();
    setSaveError(null);
  }, [modelReset]);

  return { saveError, setSaveError, setField, setKeyStrategy, markSaved, reset };
}
