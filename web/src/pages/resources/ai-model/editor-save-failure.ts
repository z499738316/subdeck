import type { FieldPath, useForm } from 'react-hook-form';
import { ApiError, errorMessage } from '@/lib/errors';
import { toast } from '@/lib/toast';
import type { SectionKey } from './constants';
import type { AiModelFormValues } from './schema';
import { mapServerFieldPath } from './error-map';
import { serverFieldIssues } from './editor-api-errors';
import type { BudgetEditor } from './use-budget-editor';

export function handleSaveFailure(
  error: unknown,
  form: ReturnType<typeof useForm<AiModelFormValues>>,
  budget: BudgetEditor,
  setSection: (value: SectionKey) => void,
  setSaveError: (message: string | null) => void,
): void {
  if (error instanceof ApiError && error.status === 409) {
    setSaveError('该资源已在其他地方被修改，请重新加载后再保存。');
    toast.error('保存失败', '资源版本冲突，请重新加载');
    return;
  }
  let budgetIssue = false;
  for (const issue of serverFieldIssues(error)) {
    if (issue.field.startsWith('ai.budget')) {
      budget.setSaveError(issue.message);
      budgetIssue = true;
      continue;
    }
    const mapped = mapServerFieldPath(issue.field);
    if (mapped) {
      form.setError(mapped as FieldPath<AiModelFormValues>, {
        type: 'server',
        message: issue.message,
      });
    }
  }
  if (budgetIssue) setSection('budget');
  setSaveError(errorMessage(error));
  toast.error('保存失败', errorMessage(error));
}
