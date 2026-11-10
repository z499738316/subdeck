import { useCallback, useState } from 'react';
import type { ResourceDetail } from '@/lib/api-types';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { toast } from '@/lib/toast';
import { validateBudgetForm, type BudgetFormValues } from './schema';
import { budgetToPayload } from './form-mapping';

export interface BudgetSave {
  saving: boolean;
  save: () => Promise<boolean>;
}

export function useBudgetSave(
  resourceId: ResourceDetail['id'],
  budget: BudgetFormValues,
  keyStrategy: 'rotate' | 'first',
  setSaveError: (message: string | null) => void,
  refetch: () => void,
  markSaved: (budget: BudgetFormValues, strategy: 'rotate' | 'first') => void,
): BudgetSave {
  const [saving, setSaving] = useState(false);
  const save = useCallback(async () => {
    const firstError = Object.values(validateBudgetForm(budget))[0];
    if (firstError) {
      setSaveError(firstError);
      return false;
    }
    setSaving(true);
    setSaveError(null);
    try {
      await api.saveResourceAiBudget(resourceId, {
        budget: budgetToPayload(budget),
        keyStrategy,
      });
      markSaved(budget, keyStrategy);
      toast.success('预算与密钥策略已保存');
      refetch();
      return true;
    } catch (error) {
      const message = errorMessage(error);
      setSaveError(message);
      toast.error('预算保存失败', message);
      return false;
    } finally {
      setSaving(false);
    }
  }, [budget, keyStrategy, markSaved, refetch, resourceId, setSaveError]);

  return { saving, save };
}
