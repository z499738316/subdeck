import { useCallback } from 'react';
import type { SectionKey } from './constants';
import { validateBudgetForm, validateKeyRequirement } from './schema';
import { firstFormErrorPath } from './error-map';
import type { BudgetEditor } from './use-budget-editor';
import type { EditorFormState } from './use-editor-form';
import type { EditorKeyState } from './use-editor-key-state';
import type { EditorSaveState } from './use-editor-save';
import type { EditorTestState } from './use-editor-test';
import type { ZeroState } from './use-zero-confirmation';

export interface EditorActions {
  submit: () => void;
  resetAll: () => void;
}

interface EditorActionsParams {
  formState: EditorFormState;
  budget: BudgetEditor;
  saveState: EditorSaveState;
  zeroState: ZeroState;
  keyState: EditorKeyState;
  testState: EditorTestState;
  goToField: (path: string) => void;
  setSection: (value: SectionKey) => void;
}

export function useEditorActions(params: EditorActionsParams): EditorActions {
  const { formState, budget, saveState, zeroState, keyState, testState } = params;
  const { form, setSubmitAttempted } = formState;
  const { goToField, setSection } = params;

  const resetAll = useCallback(() => {
    formState.resetForm();
    budget.reset();
    saveState.setSaveError(null);
    keyState.resetKeyState();
    testState.clearTest();
    zeroState.cancelZero();
  }, [budget, formState, keyState, saveState, testState, zeroState]);

  const submit = useCallback(() => {
    setSubmitAttempted(true);
    void form.handleSubmit(
      async (current) => {
        const keyIssues = validateKeyRequirement(current, formState.hasKey);
        if (keyIssues.length) {
          formState.applyIssues(keyIssues);
          goToField(keyIssues[0].path);
          return;
        }
        const budgetErrors = validateBudgetForm(budget.budget);
        if (Object.keys(budgetErrors).length) {
          budget.setSaveError(Object.values(budgetErrors)[0] ?? '预算字段有误');
          setSection('budget');
          return;
        }
        zeroState.requestZeroSave();
      },
      (errors) => {
        const first = firstFormErrorPath(errors);
        if (first) goToField(first);
      },
    )();
  }, [budget, form, formState, goToField, setSection, setSubmitAttempted, zeroState]);

  return { submit, resetAll };
}
