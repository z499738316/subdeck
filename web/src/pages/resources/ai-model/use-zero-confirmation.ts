import { useCallback, useState } from 'react';
import type { useForm } from 'react-hook-form';
import type { ResourceAi } from '@/lib/api-types';
import type { AiModelFormValues } from './schema';
import { budgetZeroTransitions, pricingZeroTransitions } from './form-mapping';
import type { BudgetEditor } from './use-budget-editor';

export interface ZeroConfirmation {
  mode: 'save' | 'budget';
  fields: string[];
}

export interface ZeroState {
  zero: ZeroConfirmation | null;
  requestZeroSave: () => void;
  confirmZeroSave: () => Promise<void>;
  cancelZero: () => void;
}

export function useZeroConfirmation(
  performSave: () => Promise<void>,
  form: ReturnType<typeof useForm<AiModelFormValues>>,
  ai: ResourceAi | null | undefined,
  budget: BudgetEditor,
): ZeroState {
  const [zero, setZero] = useState<ZeroConfirmation | null>(null);

  const requestZeroSave = useCallback(() => {
    const current = form.getValues();
    const fields = [
      ...pricingZeroTransitions(current, ai),
      ...budgetZeroTransitions(budget.budget, budget.baseline),
    ];
    if (!fields.length) {
      void performSave();
      return;
    }
    setZero({ mode: 'save', fields });
  }, [ai, budget.baseline, budget.budget, form, performSave]);

  const confirmZeroSave = useCallback(async () => {
    setZero(null);
    await performSave();
  }, [performSave]);

  const cancelZero = useCallback(() => setZero(null), []);

  return { zero, requestZeroSave, confirmZeroSave, cancelZero };
}
