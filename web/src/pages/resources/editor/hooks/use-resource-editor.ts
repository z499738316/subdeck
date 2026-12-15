import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import type { ResourceView } from '@/lib/contracts/generated';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { toast } from '@/lib/toast';
import {
  buildUpdatePayload,
  formFromResource,
  mergeForm,
  validateEditorForm,
  type EditorFieldErrors,
  type EditorForm,
  type EditorSaveOptions,
} from '../editor-schema';
import { mapResourceSaveError, opmlClearBlockMessage } from '../editor-save-errors';
import { conflictLoadError, isConflictError, mapConflictFieldErrors } from '../save-conflict-model';
import { useEditorForm, useResourceContent } from './use-editor-form';

export interface SaveConflict {
  localRevision: number;
  serverResource: ResourceView | null;
  serverLoading: boolean;
  serverError: string | null;
  serverDeleted: boolean;
  reconflictedFrom: number | null;
  reloading: boolean;
  reloadFailed: boolean;
  saveError: string | null;
  options: EditorSaveOptions;
}

interface EditorState {
  form: EditorForm;
  content: string;
  patch: (next: Partial<EditorForm>) => void;
  setContent: (value: string) => void;
}

export function useResourceEditor(resource: ResourceView, reload: () => Promise<unknown>) {
  const { form, patch } = useEditorForm(resource);
  const { content, setContent } = useResourceContent(resource);
  const state = useMemo<EditorState>(
    () => ({ form, content, patch, setContent }),
    [form, content, patch, setContent],
  );
  const save = useResourceSave(resource, reload, state);
  return { form, patch, content, setContent, ...save };
}

function useClearContentFieldError(state: EditorState, request: ReturnType<typeof useSaveRequest>) {
  const previousContent = useRef(state.content);
  useEffect(() => {
    if (previousContent.current === state.content) return;
    previousContent.current = state.content;
    if (!request.fieldErrors.content) return;
    request.setFieldErrors((previous) => {
      if (!previous.content) return previous;
      const next = { ...previous };
      delete next.content;
      return next;
    });
  }, [request.fieldErrors.content, request.setFieldErrors, state.content]);
}

function useResourceSave(
  resource: ResourceView,
  reload: () => Promise<unknown>,
  state: EditorState,
) {
  const request = useSaveRequest();
  const conflictTokenRef = useRef(0);
  const [baseRevision, setBaseRevision] = useState(resource.revision);
  useEffect(() => {
    setBaseRevision(resource.revision);
  }, [resource.id, resource.revision]);
  const commitSaved = useSavedCommitter(state, setBaseRevision);
  const loadServerState = useConflictServerLoader(resource.id, request, conflictTokenRef);
  const runtime = { baseRevision, conflictTokenRef, loadServerState };
  const runner = useSaveRunner(resource, reload, state, request, commitSaved, runtime);
  const overwrite = useOverwriteHandler({
    resource,
    reload,
    state,
    request,
    commitSaved,
    conflictTokenRef,
    loadServerState,
  });
  const reloadConflict = useReloadConflict(
    resource.id,
    reload,
    state,
    request,
    setBaseRevision,
    conflictTokenRef,
  );
  const dismissConflict = useCallback(() => {
    if (request.saving) return;
    conflictTokenRef.current += 1;
    request.setConflict(null);
  }, [conflictTokenRef, request]);
  const retryConflict = useRetryConflict({
    resource,
    reload,
    state,
    request,
    setBaseRevision,
    conflictTokenRef,
    loadServerState,
  });
  useClearContentFieldError(state, request);
  return {
    ...request,
    save: runner.save,
    overwrite,
    reloadConflict,
    dismissConflict,
    retryConflict,
  };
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
  };
}

function useSavedCommitter(state: EditorState, setBaseRevision: (value: number) => void) {
  return useCallback(
    (next: ResourceView) => {
      state.patch(formFromResource(next));
      state.setContent(next.content ?? '');
      setBaseRevision(next.revision);
    },
    [setBaseRevision, state],
  );
}

function prepareSave(form: EditorForm, options: EditorSaveOptions) {
  const nextForm = mergeForm(form, options.patch);
  const fieldErrors = validateEditorForm(nextForm);
  const error = Object.keys(fieldErrors).length ? '请先修正表单中的输入错误' : null;
  return { nextForm, fieldErrors, error };
}

function conflictPayload(resource: ResourceView, form: EditorForm, content: string) {
  return buildUpdatePayload({ resource, form, content });
}

function useConflictServerLoader(
  resourceId: ResourceView['id'],
  request: ReturnType<typeof useSaveRequest>,
  conflictTokenRef: MutableRefObject<number>,
) {
  return useCallback(
    async (reconflictedFrom: number | null) => {
      const token = ++conflictTokenRef.current;
      request.setConflict((prev) =>
        prev
          ? {
              ...prev,
              serverLoading: true,
              serverError: null,
              serverDeleted: false,
              reconflictedFrom: reconflictedFrom ?? prev.reconflictedFrom,
              saveError: reconflictedFrom !== null ? null : prev.saveError,
            }
          : prev,
      );
      try {
        const response = await api.resource(resourceId);
        if (token !== conflictTokenRef.current) return;
        request.setConflict((prev) =>
          prev
            ? {
                ...prev,
                serverResource: response.data,
                serverLoading: false,
                serverError: null,
                serverDeleted: false,
                reloadFailed: false,
                reconflictedFrom: reconflictedFrom ?? prev.reconflictedFrom,
              }
            : prev,
        );
      } catch (error) {
        if (token !== conflictTokenRef.current) return;
        const load = conflictLoadError(error);
        request.setConflict((prev) =>
          prev
            ? {
                ...prev,
                serverResource: null,
                serverLoading: false,
                serverError: load.message,
                serverDeleted: load.deleted,
                reconflictedFrom: reconflictedFrom ?? prev.reconflictedFrom,
              }
            : prev,
        );
      }
    },
    [conflictTokenRef, request, resourceId],
  );
}

function openConflictState(localRevision: number, options: EditorSaveOptions): SaveConflict {
  return {
    localRevision,
    serverResource: null,
    serverLoading: true,
    serverError: null,
    serverDeleted: false,
    reconflictedFrom: null,
    reloading: false,
    reloadFailed: false,
    saveError: null,
    options,
  };
}

interface SaveRunnerRuntime {
  baseRevision: number;
  conflictTokenRef: MutableRefObject<number>;
  loadServerState: (reconflictedFrom: number | null) => Promise<void>;
}

async function finishSaveSuccess(
  request: ReturnType<typeof useSaveRequest>,
  commitSaved: (next: ResourceView) => void,
  reload: () => Promise<unknown>,
  response: { data: { resource: ResourceView; warnings?: string[] } },
) {
  commitSaved(response.data.resource);
  request.setFieldErrors({});
  request.setWarnings(response.data.warnings || []);
  await reload();
}

function prepareResourceSaveRequest(
  resource: ResourceView,
  state: EditorState,
  options: EditorSaveOptions,
  request: ReturnType<typeof useSaveRequest>,
): { nextForm: EditorForm; content: string } | null {
  const clearMessage = opmlClearBlockMessage(resource.kind, resource.content, state.content);
  if (clearMessage) {
    request.setFieldErrors({ content: clearMessage });
    request.setError(clearMessage);
    toast.error('保存失败', clearMessage);
    return null;
  }
  const prepared = prepareSave(state.form, options);
  request.setFieldErrors(prepared.fieldErrors);
  if (prepared.error) {
    request.setError(prepared.error);
    return null;
  }
  return { nextForm: prepared.nextForm, content: state.content };
}

function useSaveRunner(
  resource: ResourceView,
  reload: () => Promise<unknown>,
  state: EditorState,
  request: ReturnType<typeof useSaveRequest>,
  commitSaved: (next: ResourceView) => void,
  runtime: SaveRunnerRuntime,
) {
  const { baseRevision, conflictTokenRef, loadServerState } = runtime;
  const save = useCallback(
    async (options: EditorSaveOptions = {}) => {
      if (request.saving) return false;
      const prepared = prepareResourceSaveRequest(resource, state, options, request);
      if (!prepared) return false;
      request.setSaving(true);
      request.setError(null);
      request.setConflict(null);
      conflictTokenRef.current += 1;
      try {
        const response = await api.updateResource(
          resource.id,
          conflictPayload(resource, prepared.nextForm, prepared.content),
          baseRevision,
        );
        await finishSaveSuccess(request, commitSaved, reload, response);
        return true;
      } catch (error) {
        if (isConflictError(error)) {
          request.setConflict(openConflictState(baseRevision, options));
          void loadServerState(null);
        } else {
          const mapped = mapResourceSaveError(error);
          request.setFieldErrors(mapped.fieldErrors);
          const summary = mapped.messages.join('；') || errorMessage(error);
          request.setError(summary);
          toast.error('保存失败', mapped.messages[0] || summary);
        }
        return false;
      } finally {
        request.setSaving(false);
      }
    },
    [
      baseRevision,
      commitSaved,
      conflictTokenRef,
      loadServerState,
      reload,
      request,
      resource,
      state.content,
      state.form,
    ],
  );
  return { save };
}

interface OverwriteContext {
  request: ReturnType<typeof useSaveRequest>;
  commitSaved: (next: ResourceView) => void;
  conflictTokenRef: MutableRefObject<number>;
  loadServerState: (reconflictedFrom: number | null) => Promise<void>;
  reload: () => Promise<unknown>;
}

function overwriteTarget(current: SaveConflict | null, saving: boolean) {
  if (!current || saving) return null;
  const server = current.serverResource;
  if (
    !server ||
    current.serverLoading ||
    current.reloading ||
    current.serverDeleted ||
    current.serverError
  ) {
    return null;
  }
  return { current, server };
}

function closeConflictState(
  conflictTokenRef: MutableRefObject<number>,
  request: ReturnType<typeof useSaveRequest>,
) {
  conflictTokenRef.current += 1;
  request.setConflict(null);
}

async function finishOverwriteSuccess(
  ctx: OverwriteContext,
  resource: ResourceView,
  warnings: string[] | undefined,
) {
  ctx.commitSaved(resource);
  ctx.request.setWarnings(warnings || []);
  ctx.request.setFieldErrors({});
  ctx.request.setError(null);
  ctx.conflictTokenRef.current += 1;
  ctx.request.setConflict(null);
  await ctx.reload();
}

function handleOverwriteError(ctx: OverwriteContext, error: unknown, displayedRevision: number) {
  if (isConflictError(error)) {
    ctx.request.setConflict((prev) =>
      prev
        ? {
            ...prev,
            serverLoading: true,
            serverError: null,
            serverDeleted: false,
            reconflictedFrom: displayedRevision,
            reloadFailed: false,
            saveError: null,
          }
        : prev,
    );
    void ctx.loadServerState(displayedRevision);
    return;
  }
  const mapped = mapConflictFieldErrors(error);
  if (Object.keys(mapped).length) ctx.request.setFieldErrors(mapped);
  const message = errorMessage(error);
  ctx.request.setConflict((prev) => (prev ? { ...prev, saveError: message } : prev));
}

interface OverwriteHandlerOptions {
  resource: ResourceView;
  reload: () => Promise<unknown>;
  state: EditorState;
  request: ReturnType<typeof useSaveRequest>;
  commitSaved: (next: ResourceView) => void;
  conflictTokenRef: MutableRefObject<number>;
  loadServerState: (reconflictedFrom: number | null) => Promise<void>;
}

function useOverwriteHandler(options: OverwriteHandlerOptions) {
  const { resource, reload, state, request, commitSaved, conflictTokenRef, loadServerState } =
    options;
  const ctx = useMemo<OverwriteContext>(
    () => ({ request, commitSaved, conflictTokenRef, loadServerState, reload }),
    [commitSaved, conflictTokenRef, loadServerState, reload, request],
  );
  return useCallback(async () => {
    const target = overwriteTarget(request.conflict, request.saving);
    if (!target) return false;
    const { current, server } = target;
    const prepared = prepareSave(state.form, current.options);
    request.setFieldErrors(prepared.fieldErrors);
    if (prepared.error) {
      request.setError(prepared.error);
      closeConflictState(conflictTokenRef, request);
      return false;
    }
    request.setSaving(true);
    request.setError(null);
    request.setConflict((prev) => (prev ? { ...prev, saveError: null } : prev));
    try {
      const response = await api.updateResource(
        resource.id,
        conflictPayload(resource, prepared.nextForm, state.content),
        server.revision,
      );
      await finishOverwriteSuccess(ctx, response.data.resource, response.data.warnings);
      return true;
    } catch (error) {
      handleOverwriteError(ctx, error, server.revision);
      return false;
    } finally {
      request.setSaving(false);
    }
  }, [conflictTokenRef, ctx, request, resource, state.content, state.form]);
}

async function performReloadConflict(
  resourceId: ResourceView['id'],
  reload: () => Promise<unknown>,
  state: EditorState,
  request: ReturnType<typeof useSaveRequest>,
  setBaseRevision: (value: number) => void,
  conflictTokenRef: MutableRefObject<number>,
) {
  const token = ++conflictTokenRef.current;
  request.setConflict((prev) =>
    prev
      ? { ...prev, reloading: true, saveError: null, serverError: null, serverDeleted: false }
      : prev,
  );
  try {
    const response = await api.resource(resourceId);
    if (token !== conflictTokenRef.current) return false;
    const server = response.data;
    state.patch(formFromResource(server));
    state.setContent(server.content ?? '');
    setBaseRevision(server.revision);
    request.setFieldErrors({});
    request.setError(null);
    request.setConflict(null);
    await reload();
    return true;
  } catch (error) {
    if (token !== conflictTokenRef.current) return false;
    const load = conflictLoadError(error);
    request.setConflict((prev) =>
      prev
        ? {
            ...prev,
            reloading: false,
            serverResource: null,
            serverError: load.message,
            serverDeleted: load.deleted,
            reloadFailed: !load.deleted,
          }
        : prev,
    );
    return false;
  }
}

function canReloadConflict(current: SaveConflict | null, saving: boolean) {
  if (!current || saving) return false;
  return (
    !current.serverLoading && !current.reloading && !current.serverDeleted && !current.serverError
  );
}

function useReloadConflict(
  resourceId: ResourceView['id'],
  reload: () => Promise<unknown>,
  state: EditorState,
  request: ReturnType<typeof useSaveRequest>,
  setBaseRevision: (value: number) => void,
  conflictTokenRef: MutableRefObject<number>,
) {
  return useCallback(async () => {
    if (!canReloadConflict(request.conflict, request.saving)) return false;
    return performReloadConflict(
      resourceId,
      reload,
      state,
      request,
      setBaseRevision,
      conflictTokenRef,
    );
  }, [conflictTokenRef, reload, request, resourceId, setBaseRevision, state]);
}

function useRetryConflict(options: {
  resource: ResourceView;
  reload: () => Promise<unknown>;
  state: EditorState;
  request: ReturnType<typeof useSaveRequest>;
  setBaseRevision: (value: number) => void;
  conflictTokenRef: MutableRefObject<number>;
  loadServerState: (reconflictedFrom: number | null) => Promise<void>;
}) {
  const { resource, reload, state, request, setBaseRevision, conflictTokenRef, loadServerState } =
    options;
  return useCallback(async () => {
    const current = request.conflict;
    if (!current || current.serverLoading || current.reloading || request.saving) return;
    if (current.reloadFailed) {
      await performReloadConflict(
        resource.id,
        reload,
        state,
        request,
        setBaseRevision,
        conflictTokenRef,
      );
      return;
    }
    await loadServerState(current.reconflictedFrom);
  }, [conflictTokenRef, loadServerState, reload, request, resource.id, setBaseRevision, state]);
}
