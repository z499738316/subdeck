import { useCallback, useMemo, useState } from 'react';
import { useForm, useWatch, type FieldPath } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import type { ResourceView } from '@/lib/contracts/generated';
import { aiModelFormSchema, type AiModelFormValues } from './schema';
import { resourceToForm } from './form-mapping';
import { flattenFormErrors } from './error-map';
import { useEditorFormSync } from './use-editor-form-sync';

export interface EditorFormState {
  form: ReturnType<typeof useForm<AiModelFormValues>>;
  values: AiModelFormValues;
  submitAttempted: boolean;
  setSubmitAttempted: (value: boolean) => void;
  summaryErrors: ReturnType<typeof flattenFormErrors>;
  applyIssues: (issues: { path: string; message: string }[]) => void;
  resetForm: (next?: ResourceView) => void;
}

export function useEditorForm(resource: ResourceView): EditorFormState {
  const form = useForm<AiModelFormValues>({
    defaultValues: resourceToForm(resource),
    resolver: zodResolver(aiModelFormSchema),
    mode: 'onBlur',
  });
  const values = useWatch({ control: form.control }) as AiModelFormValues;
  const [submitAttempted, setSubmitAttempted] = useState(false);
  useEditorFormSync(form, resource, form.formState.isDirty);

  const applyIssues = useCallback(
    (issues: { path: string; message: string }[]) => {
      for (const issue of issues) {
        form.setError(issue.path as FieldPath<AiModelFormValues>, {
          type: 'manual',
          message: issue.message,
        });
      }
    },
    [form],
  );

  const resetForm = useCallback(
    (next?: ResourceView) => {
      form.reset(resourceToForm(next ?? resource));
      setSubmitAttempted(false);
    },
    [form, resource],
  );

  const summaryErrors = useMemo(
    () => (submitAttempted ? flattenFormErrors(form.formState.errors) : []),
    [submitAttempted, form.formState.errors],
  );

  return {
    form,
    values,
    submitAttempted,
    setSubmitAttempted,
    summaryErrors,
    applyIssues,
    resetForm,
  };
}
