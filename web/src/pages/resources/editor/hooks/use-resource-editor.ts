import { useCallback, useState } from 'react';
import type { ResourceDetail } from '@/lib/api-types';
import { api } from '@/lib/api';
import { ApiError, errorMessage } from '@/lib/errors';
import {
  buildUpdatePayload,
  mergeForm,
  validateEditorForm,
  type EditorFieldErrors,
  type EditorForm,
  type EditorSaveOptions,
} from '../editor-schema';
import { useEditorForm, useResourceContent } from './use-editor-form';

export interface SaveConflict {
  serverResource: ResourceDetail | null;
  options: EditorSaveOptions;
}

interface EditorState {
  form: EditorForm;
  content: string;
  patch: (next: Partial<EditorForm>) => void;
  setContent: (value: string) => void;
}

function readConflictResource(error: ApiError): ResourceDetail | null {
  const data = error.data as { error?: { resource?: ResourceDetail } } | null;
  return data?.error?.resource ?? null;
}

export function useResourceEditor(resource: ResourceDetail, reload: () => Promise<unknown>) {
  const { form, patch } = useEditorForm(resource);
  const { content, setContent } = useResourceContent(resource);
  const save = useResourceSave(resource, reload, { form, content, patch, setContent });
  return { form, patch, content, setContent, ...save };
}

function useResourceSave(
  resource: ResourceDetail,
  reload: () => Promise<unknown>,
  state: EditorState,
) {
  const request = useSaveRequest();
  const commitSaved = useSavedCommitter(state);
  const runner = useSaveRunner(resource, reload, state, request, commitSaved);
  const overwrite = useCallback(
    () =>
      request.conflict
        ? runner.save({ ...request.conflict.options, force: true })
        : Promise.resolve(false),
    [request.conflict, runner],
  );
  const reloadConflict = useReloadConflict(reload, state, request);
  return { ...request, save: runner.save, overwrite, reloadConflict };
}

function useSaveRequest() {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<EditorFieldErrors>({});
  const [conflict, setConflict] = useState<SaveConflict | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  return {
    saving,
    setSaving,
    error,
    setError,
    fieldErrors,
    setFieldErrors,
    conflict,
    setConflict,
    warnings,
    setWarnings,
    clearWarnings: () => setWarnings([]),
    clearError: () => setError(null),
    dismissConflict: () => setConflict(null),
  };
}

function useSavedCommitter(state: EditorState) {
  return useCallback(
    (next: ResourceDetail) => {
      state.patch({
        name: next.name,
        description: next.description || '',
        sourceUrl: next.sourceUrl || '',
        sourceAutoUpdate: next.sourceAutoUpdate !== false,
        sourceIntervalMinutes: Math.max(5, Math.round((Number(next.sourceInterval) || 3600) / 60)),
        interval: Number(next.interval) || 86400,
        behavior: (next.behavior as EditorForm['behavior']) || 'classical',
        format: (next.format as EditorForm['format']) || 'text',
        enabled: next.enabled !== false,
      });
      state.setContent(next.content ?? '');
    },
    [state],
  );
}

function prepareSave(form: EditorForm, options: EditorSaveOptions) {
  const nextForm = mergeForm(form, options.patch);
  const fieldErrors = validateEditorForm(nextForm);
  const error = Object.keys(fieldErrors).length ? '请先修正表单中的输入错误' : null;
  return { nextForm, fieldErrors, error };
}

function useSaveRunner(
  resource: ResourceDetail,
  reload: () => Promise<unknown>,
  state: EditorState,
  request: ReturnType<typeof useSaveRequest>,
  commitSaved: (next: ResourceDetail) => void,
) {
  const save = useCallback(
    async (options: EditorSaveOptions = {}) => {
      if (request.saving) return false;
      const prepared = prepareSave(state.form, options);
      request.setFieldErrors(prepared.fieldErrors);
      if (prepared.error) {
        request.setError(prepared.error);
        return false;
      }
      request.setSaving(true);
      request.setError(null);
      request.setConflict(null);
      try {
        const response = await api.updateResource(
          resource.id,
          buildUpdatePayload({
            resource,
            form: prepared.nextForm,
            content: state.content,
            force: options.force,
          }),
        );
        commitSaved(response.resource);
        request.setWarnings(response.warnings || []);
        await reload();
        return true;
      } catch (error) {
        if (error instanceof ApiError && error.status === 409) {
          request.setConflict({ serverResource: readConflictResource(error), options });
        } else {
          request.setError(errorMessage(error));
        }
        return false;
      } finally {
        request.setSaving(false);
      }
    },
    [commitSaved, reload, request, resource, state.content, state.form],
  );
  return { save };
}

function useReloadConflict(
  reload: () => Promise<unknown>,
  state: EditorState,
  request: ReturnType<typeof useSaveRequest>,
) {
  return useCallback(async () => {
    const server = request.conflict?.serverResource;
    if (server) {
      state.patch({
        name: server.name,
        description: server.description || '',
        sourceUrl: server.sourceUrl || '',
        enabled: server.enabled !== false,
      });
      state.setContent(server.content ?? '');
    }
    request.setConflict(null);
    await reload();
  }, [reload, request, state]);
}
