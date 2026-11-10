import { useCallback, useMemo, useState } from 'react';
import { useForm, useWatch, type FieldPath } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import type { ResourceDetail } from '@/lib/api-types';
import { aiModelFormSchema, type AiModelFormValues } from './schema';
import { resourceToForm } from './form-mapping';
import { flattenFormErrors } from './error-map';
import { useEditorFormSync } from './use-editor-form-sync';

export interface EditorFormState {
  form: ReturnType<typeof useForm<AiModelFormValues>>;
  values: AiModelFormValues;
  hasKey: boolean;
  setHasKey: (value: boolean) => void;
  submitAttempted: boolean;
  setSubmitAttempted: (value: boolean) => void;
  summaryErrors: ReturnType<typeof flattenFormErrors>;
  applyIssues: (issues: { path: string; message: string }[]) => void;
  resetForm: (next?: ResourceDetail) => void;
}

export function useEditorForm(resource: ResourceDetail, externalDirty: boolean): EditorFormState {
  const form = useForm<AiModelFormValues>({
    defaultValues: resourceToForm(resource),
    resolver: zodResolver(aiModelFormSchema),
    mode: 'onBlur',
  });
  const values = useWatch({ control: form.control }) as AiModelFormValues;
  const [submitAttempted, setSubmitAttempted] = useState(false);
  const dirty = externalDirty || form.formState.isDirty;
  const { hasKey, setHasKey } = useEditorFormSync(form, resource, values, dirty);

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
    (next?: ResourceDetail) => {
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
    hasKey,
    setHasKey,
    submitAttempted,
    setSubmitAttempted,
    summaryErrors,
    applyIssues,
    resetForm,
  };
}
