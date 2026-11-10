import { useCallback, useState } from 'react';
import type { useForm } from 'react-hook-form';
import type { ResourceDetail } from '@/lib/api-types';
import { api } from '@/lib/api';
import type { SectionKey } from './constants';
import type { AiModelFormValues } from './schema';
import { buildUpdatePayload } from './form-mapping';
import type { BudgetEditor } from './use-budget-editor';
import { handleSaveFailure } from './editor-save-failure';

export interface EditorSaveState {
  saving: boolean;
  saveError: string | null;
  setSaveError: (message: string | null) => void;
  performSave: () => Promise<void>;
}

export type SaveResponse = Awaited<ReturnType<typeof api.updateResource>>;

export function useEditorSave(
  resource: ResourceDetail,
  form: ReturnType<typeof useForm<AiModelFormValues>>,
  budget: BudgetEditor,
  setSection: (value: SectionKey) => void,
  onSuccess: (response: SaveResponse) => Promise<void>,
): EditorSaveState {
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const performSave = useCallback(async () => {
    const current = form.getValues();
    setSaving(true);
    setSaveError(null);
    try {
      const response = await api.updateResource(
        resource.id,
        buildUpdatePayload(resource, current, budget.budget, budget.keyStrategy),
      );
      await onSuccess(response);
    } catch (error) {
      handleSaveFailure(error, form, budget, setSection, setSaveError);
    } finally {
      setSaving(false);
    }
  }, [budget, form, onSuccess, resource, setSection]);

  return { saving, saveError, setSaveError, performSave };
}
