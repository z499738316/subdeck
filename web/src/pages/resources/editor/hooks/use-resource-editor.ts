import { useCallback, useEffect, useState } from 'react';
import type { ResourceDetail } from '@/lib/api-types';
import { api } from '@/lib/api';
import { ApiError, errorMessage } from '@/lib/errors';
import { resourceSecretKey, secretVault } from '@/lib/secret-vault';
import {
  buildUpdatePayload,
  mergeForm,
  tokenErrorMessage,
  validateEditorForm,
  type EditorFieldErrors,
  type EditorForm,
  type EditorSaveOptions,
  type TokenAction,
} from '../editor-schema';
import { isTokenKnownCleared, markTokenCleared, markTokenSet } from '../token-state';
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
  setHasStoredToken: (value: boolean) => void;
}

function readConflictResource(error: ApiError): ResourceDetail | null {
  const data = error.data as { error?: { resource?: ResourceDetail } } | null;
  return data?.error?.resource ?? null;
}

/**
 * 是否已有访问密钥：服务端下发的非敏感标记、内存 vault 与“已确认清除”三者的并集。
 * 标记来自 sanitize（本次响应带非空 accessToken 时为 true），因此路由往返命中
 * Query 缓存、vault 已清空时仍能识别；显式清除后标记变 false 且 known-cleared 优先。
 */
function hasStoredTokenFor(resourceId: number, marked: boolean | undefined): boolean {
  if (isTokenKnownCleared(resourceId)) return false;
  return marked === true || secretVault.has(resourceSecretKey(resourceId));
}

export function useResourceEditor(resource: ResourceDetail, reload: () => Promise<unknown>) {
  const { form, patch } = useEditorForm(resource);
  const { content, setContent } = useResourceContent(resource);
  const resourceId = resource.id;
  const hasAccessTokenMark = resource.stats?.hasAccessToken;
  const [hasStoredToken, setHasStoredToken] = useState(() =>
    hasStoredTokenFor(resourceId, hasAccessTokenMark),
  );

  // 后台 refetch / 路由命中缓存时，用资源标记重算，避免把有密钥的资源当成公开。
  useEffect(() => {
    setHasStoredToken(hasStoredTokenFor(resourceId, hasAccessTokenMark));
  }, [resourceId, hasAccessTokenMark]);

  const save = useResourceSave(resource, reload, {
    form,
    content,
    patch,
    setContent,
    setHasStoredToken,
  });
  return { form, patch, content, setContent, hasStoredToken, ...save };
}

function useResourceSave(
  resource: ResourceDetail,
  reload: () => Promise<unknown>,
  state: EditorState,
) {
  const request = useSaveRequest();
  const commitSaved = useSavedCommitter(resource.id, state);
  const runner = useSaveRunner(resource, reload, state, request, commitSaved);
  const overwrite = useCallback(
    () =>
      request.conflict
        ? runner.save({ ...request.conflict.options, force: true })
        : Promise.resolve(false),
    [request.conflict, runner],
  );
  const reloadConflict = useReloadConflict(resource, reload, state, request);
  return { ...request, save: runner.save, overwrite, reloadConflict };
}

function useSaveRequest() {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<EditorFieldErrors>({});
  const [conflict, setConflict] = useState<SaveConflict | null>(null);
  const [oneTimeToken, setOneTimeToken] = useState<{ value: string; label: string } | null>(null);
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
    oneTimeToken,
    setOneTimeToken,
    dismissOneTimeToken: () => setOneTimeToken(null),
    warnings,
    setWarnings,
    clearWarnings: () => setWarnings([]),
    clearError: () => setError(null),
    dismissConflict: () => setConflict(null),
  };
}

function useSavedCommitter(resourceId: number, state: EditorState) {
  return useCallback(
    (next: ResourceDetail, tokenAction: TokenAction) => {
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
      if (tokenAction.kind === 'clear') {
        state.setHasStoredToken(false);
        markTokenCleared(resourceId);
      } else if (tokenAction.kind === 'set') {
        state.setHasStoredToken(true);
        markTokenSet(resourceId);
      }
    },
    [resourceId, state],
  );
}

function prepareSave(form: EditorForm, options: EditorSaveOptions) {
  const nextForm = mergeForm(form, options.patch);
  const fieldErrors = validateEditorForm(nextForm);
  const tokenAction = options.tokenAction ?? { kind: 'keep' };
  const tokenError = tokenAction.kind === 'set' ? tokenErrorMessage(tokenAction.value) : null;
  const error = tokenError || (Object.keys(fieldErrors).length ? '请先修正表单中的输入错误' : null);
  return { nextForm, fieldErrors, tokenAction, error };
}

function useSaveRunner(
  resource: ResourceDetail,
  reload: () => Promise<unknown>,
  state: EditorState,
  request: ReturnType<typeof useSaveRequest>,
  commitSaved: (next: ResourceDetail, tokenAction: TokenAction) => void,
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
            tokenAction: prepared.tokenAction,
            force: options.force,
          }),
        );
        commitSaved(response.resource, prepared.tokenAction);
        request.setWarnings(response.warnings || []);
        if (prepared.tokenAction.kind === 'set') {
          request.setOneTimeToken({
            value: prepared.tokenAction.value.trim(),
            label: '访问密钥（新值）',
          });
        } else if (prepared.tokenAction.kind === 'clear') {
          request.setOneTimeToken(null);
        }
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
  resource: ResourceDetail,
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
      state.setHasStoredToken(hasStoredTokenFor(resource.id, resource.stats?.hasAccessToken));
    }
    request.setConflict(null);
    await reload();
  }, [reload, request, resource.id, resource.stats?.hasAccessToken, state]);
}
