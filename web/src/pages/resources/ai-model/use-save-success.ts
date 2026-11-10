import { useCallback } from 'react';
import { toast } from '@/lib/toast';
import type { BudgetEditor } from './use-budget-editor';
import type { EditorFormState } from './use-editor-form';
import type { EditorKeyState } from './use-editor-key-state';
import type { EditorTestState } from './use-editor-test';
import type { SaveResponse } from './use-editor-save';

export function useSaveSuccess(
  budget: BudgetEditor,
  formState: EditorFormState,
  keyState: EditorKeyState,
  testState: EditorTestState,
  reload: () => Promise<unknown>,
): (response: SaveResponse) => Promise<void> {
  return useCallback(
    async (response: SaveResponse) => {
      budget.markSaved(budget.budget, budget.keyStrategy);
      formState.setHasKey(Boolean(response.resource.ai?.hasKey));
      formState.resetForm(response.resource);
      keyState.resetKeyState();
      testState.clearTest();
      toast.success('AI 模型已保存');
      if (response.warnings?.length) {
        toast.warn('保存完成，但有提醒', response.warnings.join('；'));
      }
      await reload();
    },
    [budget, formState, keyState, reload, testState],
  );
}
