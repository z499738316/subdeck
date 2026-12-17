/*
 * 集群保存：整包 PUT 现有资源接口；字段错误映射到模型抽屉/连接。
 * 409/412 打开通用 SaveConflictDialog 状态机：拉取服务端最新摘要、取消保留草稿、
 * 重新加载丢弃草稿、覆盖保存使用最新 If-Match、再次冲突刷新并需再次确认；
 * 请求体永远不含 revision/force。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import type { useForm } from 'react-hook-form';
import type { FieldPath } from 'react-hook-form';
import type { ResourceView } from '@/lib/contracts/generated';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { toast } from '@/lib/toast';
import { buildUpdatePayload } from '../ai-model/form-write';
import { localizeAiTerm, fieldIssuesOf } from '../ai-model/editor-api-errors';
import { mapServerFieldPath } from '../ai-model/error-map';
import type { AiModelFormValues } from '../ai-model/schema';
import type { SaveResponse } from '../ai-model/use-editor-save';
import { firstClusterErrorPath } from './cluster-errors';
import { conflictLoadError, isConflictError } from '../editor/save-conflict-model';

export interface ClusterSaveConflict {
  localRevision: number;
  serverResource: ResourceView | null;
  serverLoading: boolean;
  serverError: string | null;
  serverDeleted: boolean;
  reconflictedFrom: number | null;
  reloading: boolean;
  reloadFailed: boolean;
  saveError: string | null;
}

export interface ClusterSaveState {
  saving: boolean;
  saveError: string | null;
  conflict: ClusterSaveConflict | null;
  performSave: () => Promise<void>;
  clearSaveError: () => void;
  dismissConflict: () => void;
  reloadConflict: () => Promise<void>;
  overwrite: () => Promise<boolean>;
  retryConflict: () => Promise<void>;
}

interface SaveOptions {
  onSaved: (response: SaveResponse) => Promise<void>;
  onReloaded: (resource: ResourceView) => Promise<void>;
  goToField: (path: string) => void;
  onValidationFailure: () => void;
}

type ClusterForm = ReturnType<typeof useForm<AiModelFormValues>>;

interface SaveStore {
  resource: ResourceView;
  form: ClusterForm;
  options: SaveOptions;
  saving: boolean;
  setSaving: Dispatch<SetStateAction<boolean>>;
  saveError: string | null;
  setSaveError: Dispatch<SetStateAction<string | null>>;
  conflict: ClusterSaveConflict | null;
  setConflict: Dispatch<SetStateAction<ClusterSaveConflict | null>>;
  baseRevision: number;
  setBaseRevision: Dispatch<SetStateAction<number>>;
  tokenRef: MutableRefObject<number>;
}

interface FieldIssuesResult {
  targetPath: string | null;
  unmapped: string[];
}

function applyFieldIssues(
  error: unknown,
  form: ClusterForm,
  options: SaveOptions,
): FieldIssuesResult {
  let targetPath: string | null = null;
  const unmapped: string[] = [];
  for (const issue of fieldIssuesOf(error)) {
    const mapped = mapServerFieldPath(issue.field);
    if (!mapped) {
      unmapped.push(issue.message);
      continue;
    }
    form.setError(mapped as FieldPath<AiModelFormValues>, {
      type: 'server',
      message: issue.message,
    });
    if (
      !targetPath &&
      (/^models\.\d+(\.|$)/.test(mapped) ||
        /^tts(\.|$)/.test(mapped) ||
        mapped === 'thinkingPolicy')
    ) {
      targetPath = mapped;
    }
  }
  if (targetPath) options.goToField(targetPath);
  return { targetPath, unmapped };
}

function saveErrorMessage(error: unknown, unmapped: string[]): string {
  const base = localizeAiTerm(errorMessage(error));
  if (!unmapped.length) return base;
  const slugMessages = fieldIssuesOf(error)
    .filter((issue) => issue.field === 'slug')
    .map((issue) => issue.message);
  const suffix = slugMessages.length
    ? [...new Set(slugMessages)].join('；')
    : [...new Set(unmapped.filter(Boolean))].join('；');
  if (!suffix) return base;
  if (slugMessages.length) return suffix;
  return base ? `${base}：${suffix}` : suffix;
}

function openConflictState(localRevision: number): ClusterSaveConflict {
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
  };
}

async function validateBeforeSave(form: ClusterForm, options: SaveOptions): Promise<boolean> {
  const valid = await form.trigger();
  if (valid) return true;
  options.onValidationFailure();
  const first = firstClusterErrorPath(form.formState.errors);
  if (first) options.goToField(first);
  return false;
}

function conflictStillEditable(conflict: ClusterSaveConflict | null, saving: boolean) {
  if (!conflict || saving) return;
  if (conflict.serverLoading || conflict.reloading || conflict.serverDeleted) return;
  if (conflict.serverError || !conflict.serverResource) return;
  return conflict;
}

function conflictReloadRetryTarget(conflict: ClusterSaveConflict | null, saving: boolean) {
  if (!conflict || saving) return;
  if (conflict.serverLoading || conflict.reloading || conflict.serverDeleted) return;
  if (!conflict.reloadFailed) return;
  return conflict;
}

function markServerLoading(
  prev: ClusterSaveConflict | null,
  maybeFrom: number | null,
): ClusterSaveConflict | null {
  if (!prev) return prev;
  return {
    ...prev,
    serverLoading: true,
    serverError: null,
    serverDeleted: false,
    reconflictedFrom: maybeFrom ?? prev.reconflictedFrom,
    saveError: maybeFrom !== null ? null : prev.saveError,
  };
}

function markServerLoaded(
  prev: ClusterSaveConflict | null,
  server: ResourceView,
  maybeFrom: number | null,
): ClusterSaveConflict | null {
  if (!prev) return prev;
  return {
    ...prev,
    serverResource: server,
    serverLoading: false,
    serverError: null,
    serverDeleted: false,
    reloadFailed: false,
    reconflictedFrom: maybeFrom ?? prev.reconflictedFrom,
  };
}

function markServerLoadError(
  prev: ClusterSaveConflict | null,
  load: { message: string | null; deleted: boolean },
  maybeFrom: number | null,
): ClusterSaveConflict | null {
  if (!prev) return prev;
  return {
    ...prev,
    serverResource: null,
    serverLoading: false,
    serverError: load.message,
    serverDeleted: load.deleted,
    reconflictedFrom: maybeFrom ?? prev.reconflictedFrom,
  };
}

function useClusterSaveStore(
  resource: ResourceView,
  form: ClusterForm,
  options: SaveOptions,
): SaveStore {
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<ClusterSaveConflict | null>(null);
  const [baseRevision, setBaseRevision] = useState(resource.revision);
  const tokenRef = useRef(0);
  const resourceIdRef = useRef(resource.id);
  useEffect(() => {
    // 仅在打开/切换资源时采纳 resource.revision；同 id 背景刷新不得静默推进 baseRevision。
    if (resourceIdRef.current === resource.id) return;
    resourceIdRef.current = resource.id;
    setBaseRevision(resource.revision);
  }, [resource.id, resource.revision]);
  useEffect(
    () => () => {
      // 卸载或资源切换后使在途冲突读取/重载响应失效，避免旧响应覆盖新草稿或新 revision。
      tokenRef.current += 1;
    },
    [resource.id],
  );
  return {
    resource,
    form,
    options,
    saving,
    setSaving,
    saveError,
    setSaveError,
    conflict,
    setConflict,
    baseRevision,
    setBaseRevision,
    tokenRef,
  };
}

function useServerStateLoader(store: SaveStore) {
  const { resource, tokenRef, setConflict } = store;
  return useCallback(
    async (reconflictedFrom: number | null) => {
      const token = ++tokenRef.current;
      setConflict((prev) => markServerLoading(prev, reconflictedFrom));
      try {
        const response = await api.resource(resource.id);
        if (token !== tokenRef.current) return;
        setConflict((prev) => markServerLoaded(prev, response.data, reconflictedFrom));
      } catch (error) {
        if (token !== tokenRef.current) return;
        const load = conflictLoadError(error);
        setConflict((prev) => markServerLoadError(prev, load, reconflictedFrom));
      }
    },
    [resource.id, setConflict, tokenRef],
  );
}

function reportSaveError(store: SaveStore, error: unknown, setMessage: (text: string) => void) {
  const applied = applyFieldIssues(error, store.form, store.options);
  const message = saveErrorMessage(error, applied.unmapped);
  setMessage(message);
  return message;
}

function usePerformSave(store: SaveStore, loadServerState: (from: number | null) => Promise<void>) {
  const { resource, form, options, saving, setSaving, setSaveError, setConflict, baseRevision } =
    store;
  const { setBaseRevision, tokenRef } = store;
  return useCallback(async () => {
    if (saving) return;
    if (!(await validateBeforeSave(form, options))) return;
    setSaving(true);
    setSaveError(null);
    setConflict(null);
    tokenRef.current += 1;
    try {
      const response = await api.updateResource(
        resource.id,
        buildUpdatePayload(form.getValues()),
        baseRevision,
      );
      setBaseRevision(response.data.resource.revision);
      await options.onSaved(response);
    } catch (error) {
      if (isConflictError(error)) {
        setConflict(openConflictState(baseRevision));
        void loadServerState(null);
      } else {
        const message = reportSaveError(store, error, setSaveError);
        toast.error('保存失败', message);
      }
    } finally {
      setSaving(false);
    }
  }, [baseRevision, form, loadServerState, options, resource.id, saving, store, tokenRef]);
}

function conflictSaveFailurePatch(
  prev: ClusterSaveConflict | null,
  message: string,
): ClusterSaveConflict | null {
  return prev ? { ...prev, saveError: message } : prev;
}

function useConflictOverwrite(
  store: SaveStore,
  loadServerState: (from: number | null) => Promise<void>,
) {
  const { resource, form, options, saving, setSaving, setConflict, tokenRef } = store;
  const { setBaseRevision } = store;
  return useCallback(async (): Promise<boolean> => {
    const target = conflictStillEditable(store.conflict, saving);
    if (!target) return false;
    const server = target.serverResource as ResourceView;
    if (!(await validateBeforeSave(form, options))) {
      tokenRef.current += 1;
      setConflict(null);
      return false;
    }
    setSaving(true);
    setConflict((prev) => conflictSaveFailurePatch(prev, ''));
    try {
      const response = await api.updateResource(
        resource.id,
        buildUpdatePayload(form.getValues()),
        server.revision,
      );
      tokenRef.current += 1;
      setConflict(null);
      setBaseRevision(response.data.resource.revision);
      await options.onSaved(response);
      return true;
    } catch (error) {
      if (isConflictError(error)) {
        setConflict((prev) => markServerLoading(prev, server.revision));
        void loadServerState(server.revision);
        return false;
      }
      const message = reportSaveError(store, error, () => {});
      setConflict((prev) => conflictSaveFailurePatch(prev, message));
      return false;
    } finally {
      setSaving(false);
    }
  }, [
    form,
    loadServerState,
    options,
    resource.id,
    saving,
    setBaseRevision,
    setConflict,
    setSaving,
    store,
    tokenRef,
  ]);
}

function useConflictReload(store: SaveStore) {
  const { resource, options, saving, setConflict, setBaseRevision, setSaveError, tokenRef } = store;
  return useCallback(
    async (retryFailed = false) => {
      const target = retryFailed
        ? conflictReloadRetryTarget(store.conflict, saving)
        : conflictStillEditable(store.conflict, saving);
      if (!target) return;
      const token = ++tokenRef.current;
      setConflict((prev) =>
        prev
          ? {
              ...prev,
              reloading: true,
              saveError: null,
              serverError: null,
              serverDeleted: false,
              reloadFailed: false,
            }
          : prev,
      );
      try {
        const response = await api.resource(resource.id);
        if (token !== tokenRef.current) return;
        const server = response.data;
        setBaseRevision(server.revision);
        setSaveError(null);
        setConflict(null);
        await options.onReloaded(server);
      } catch (error) {
        if (token !== tokenRef.current) return;
        const load = conflictLoadError(error);
        setConflict((prev) =>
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
      }
    },
    [options, resource.id, saving, setBaseRevision, setConflict, setSaveError, store, tokenRef],
  );
}

function useConflictRetry(
  store: SaveStore,
  loadServerState: (from: number | null) => Promise<void>,
  reloadConflict: (retryFailed?: boolean) => Promise<void>,
) {
  const { conflict, saving } = store;
  return useCallback(async () => {
    if (!conflict || conflict.serverLoading || conflict.reloading || saving) return;
    if (conflict.reloadFailed) {
      await reloadConflict(true);
      return;
    }
    await loadServerState(conflict.reconflictedFrom);
  }, [conflict, loadServerState, reloadConflict, saving]);
}

export function useClusterSave(
  resource: ResourceView,
  form: ClusterForm,
  options: SaveOptions,
): ClusterSaveState {
  const store = useClusterSaveStore(resource, form, options);
  const loadServerState = useServerStateLoader(store);
  const performSave = usePerformSave(store, loadServerState);
  const overwrite = useConflictOverwrite(store, loadServerState);
  const reloadConflictInternal = useConflictReload(store);
  const reloadConflict = useCallback(() => reloadConflictInternal(false), [reloadConflictInternal]);
  const retryConflict = useConflictRetry(store, loadServerState, reloadConflictInternal);
  const dismissConflict = useCallback(() => {
    if (store.saving) return;
    store.tokenRef.current += 1;
    store.setConflict(null);
  }, [store]);
  return {
    saving: store.saving,
    saveError: store.saveError,
    conflict: store.conflict,
    performSave,
    clearSaveError: () => {
      store.setSaveError(null);
      store.tokenRef.current += 1;
      store.setConflict(null);
    },
    dismissConflict,
    reloadConflict,
    overwrite,
    retryConflict,
  };
}
