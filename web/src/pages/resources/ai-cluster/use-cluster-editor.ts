/*
 * AI 集群编辑器编排：三 Tab、模型卡片/抽屉、映射表、卡片测试、FetchModels、统一保存。
 * 所有编辑仍是同一份 RHF 草稿；密钥列表即时保存；抽屉/测试/Fetch 不落库。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useDirtyGuard, type DirtyGuard } from '@/hooks/use-dirty-guard';
import type { FieldPath } from 'react-hook-form';
import type { ResourceView } from '@/lib/contracts/generated';
import { normalizeModelType } from '@/lib/ai-models';
import { formModelRows } from '../ai-model/form-models';
import type { AiModelFormValues } from '../ai-model/schema';
import { useEditorForm, type EditorFormState } from '../ai-model/use-editor-form';
import { useModelTest, type ModelTestState } from '../ai-model/use-model-test';
import { useUpstreamKeys, type UpstreamKeysEditor } from '../ai-model/use-upstream-keys';
import { clusterErrorItems } from './cluster-errors';
import {
  addMappingRow,
  moveMappingRow,
  removeMappingRow,
  setMappingOriginal,
} from './mapping-table';
import { type ClusterTab, type ModelFilterState } from './types';
import type { ClusterSaveConflict, ClusterSaveState } from './use-cluster-save';
import { useClusterSaveFlow } from './use-cluster-save-flow';
import {
  useClusterDialogs,
  useClusterFilters,
  useClusterNavigation,
  useClusterTab,
} from './use-cluster-navigation';
import { useFetchModels, type FetchModelsState } from './use-fetch-models';
import { useModelDrawer, type ModelDrawer } from './use-model-drawer';

export interface ClusterEditor {
  resource: ResourceView;
  savedResource: ResourceView;
  form: EditorFormState['form'];
  values: AiModelFormValues;
  submitAttempted: boolean;
  summaryErrors: EditorFormState['summaryErrors'];
  applyIssues: EditorFormState['applyIssues'];
  resetForm: EditorFormState['resetForm'];
  tab: ClusterTab;
  setTab: (tab: ClusterTab) => void;
  guard: DirtyGuard;
  dirty: boolean;
  saving: boolean;
  saveError: string | null;
  conflict: ClusterSaveConflict | null;
  performSave: ClusterSaveState['performSave'];
  clearSaveError: ClusterSaveState['clearSaveError'];
  dismissConflict: ClusterSaveState['dismissConflict'];
  reloadConflict: ClusterSaveState['reloadConflict'];
  overwrite: ClusterSaveState['overwrite'];
  retryConflict: ClusterSaveState['retryConflict'];
  submit: () => void;
  resetAll: () => void;
  keys: UpstreamKeysEditor;
  hasEnabledKey: boolean;
  test: ModelTestState;
  fetch: FetchModelsState;
  drawer: ModelDrawer;
  rows: ReturnType<typeof formModelRows>;
  modelFilter: ModelFilterState;
  setModelFilter: (filter: ModelFilterState) => void;
  clearModelFilter: () => void;
  mappingQuery: string;
  setMappingQuery: (query: string) => void;
  clearMappingQuery: () => void;
  visibleRowIndexes: number[];
  resourceType: string;
  settingsOpen: boolean;
  openSettings: () => void;
  closeSettings: () => void;
  goToField: (path: string) => void;
  /** 切到模型映射 Tab 并聚焦该模型第一条映射。 */
  goToMappings: (index: number) => void;
  setMappingValue: (modelIndex: number, mappingIndex: number, value: string) => void;
  moveMapping: (modelIndex: number, mappingIndex: number, targetModelIndex: number) => void;
  addMapping: (modelIndex: number) => void;
  removeMapping: (modelIndex: number, mappingIndex: number) => void;
  canSave: boolean;
}

function setFormModels(form: EditorFormState['form'], next: AiModelFormValues['models']): void {
  form.setValue('models' as FieldPath<AiModelFormValues>, next as never, {
    shouldDirty: true,
    shouldValidate: true,
  });
}

function useMappingActions(form: EditorFormState['form']) {
  const apply = useCallback(
    (next: AiModelFormValues['models'] | null) => {
      if (next) setFormModels(form, next);
    },
    [form],
  );
  const setMappingValue = useCallback(
    (modelIndex: number, mappingIndex: number, value: string) =>
      apply(setMappingOriginal(form.getValues('models') ?? [], modelIndex, mappingIndex, value)),
    [apply, form],
  );
  const addMapping = useCallback(
    (modelIndex: number) => apply(addMappingRow(form.getValues('models') ?? [], modelIndex)),
    [apply, form],
  );
  const removeMapping = useCallback(
    (modelIndex: number, mappingIndex: number) =>
      apply(removeMappingRow(form.getValues('models') ?? [], modelIndex, mappingIndex)),
    [apply, form],
  );
  const moveMapping = useCallback(
    (modelIndex: number, mappingIndex: number, targetModelIndex: number) =>
      apply(
        moveMappingRow(form.getValues('models') ?? [], modelIndex, mappingIndex, targetModelIndex),
      ),
    [apply, form],
  );
  return { setMappingValue, addMapping, removeMapping, moveMapping };
}

function useGoToMappings(setTab: (tab: ClusterTab) => void, clearMappingQuery: () => void) {
  return useCallback(
    (index: number) => {
      setTab('mappings');
      clearMappingQuery();
      window.setTimeout(() => {
        document
          .querySelector<HTMLElement>(`[data-model-index="${index}"][data-mapping-index] input`)
          ?.focus();
      }, 0);
    },
    [clearMappingQuery, setTab],
  );
}

function useClusterState(resource: ResourceView) {
  const keys = useUpstreamKeys(resource);
  const formState = useEditorForm(resource);
  const rows = formModelRows(formState.values);
  const resourceType = normalizeModelType(formState.values.modelType);
  const drawer = useModelDrawer({
    form: formState.form,
    values: formState.values,
    resourceType,
  });
  const dirty = formState.form.formState.isDirty || drawer.dirty;
  const guard = useDirtyGuard(dirty);
  const [tab, setTab] = useClusterTab(dirty);
  const filters = useClusterFilters(formState.values);
  const dialogs = useClusterDialogs();
  const goToField = useClusterNavigation({ setTab, drawer, filters, dialogs });
  const hasEnabledKey = keys.data ? keys.data.enabledCount > 0 : Boolean(resource.ai?.hasKey);
  const test = useModelTest({
    resource,
    form: formState.form,
    applyIssues: formState.applyIssues,
    goToField,
  });
  const fetch = useFetchModels({
    resource,
    form: formState.form,
    hasEnabledKey,
    disabled: keys.mutating,
  });
  const mappingEdits = useMappingActions(formState.form);
  const goToMappings = useGoToMappings(setTab, filters.clearMappingQuery);
  return {
    resource,
    keys,
    formState,
    rows,
    resourceType,
    drawer,
    dirty,
    guard,
    tab,
    setTab,
    filters,
    dialogs,
    goToField,
    hasEnabledKey,
    test,
    fetch,
    goToMappings,
    ...mappingEdits,
  };
}

function composeForm(state: ReturnType<typeof useClusterState>) {
  const { resource, formState } = state;
  return {
    resource,
    form: formState.form,
    values: formState.values,
    submitAttempted: formState.submitAttempted,
    applyIssues: formState.applyIssues,
    resetForm: formState.resetForm,
    keys: state.keys,
    hasEnabledKey: state.hasEnabledKey,
    test: state.test,
    fetch: state.fetch,
  };
}

function composeFilterState(
  filters: ReturnType<typeof useClusterFilters>,
  state: ReturnType<typeof useClusterState>,
) {
  return {
    rows: state.rows,
    resourceType: state.resourceType,
    modelFilter: filters.modelFilter,
    setModelFilter: filters.setModelFilter,
    clearModelFilter: filters.clearModelFilter,
    mappingQuery: filters.mappingQuery,
    setMappingQuery: filters.setMappingQuery,
    clearMappingQuery: filters.clearMappingQuery,
    visibleRowIndexes: filters.visibleRowIndexes,
    settingsOpen: state.dialogs.settingsOpen,
    openSettings: state.dialogs.openSettings,
    closeSettings: state.dialogs.closeSettings,
  };
}

function composeFlow(
  state: ReturnType<typeof useClusterState>,
  flow: ReturnType<typeof useClusterSaveFlow>,
  summaryErrors: EditorFormState['summaryErrors'],
) {
  const { tab, setTab, guard, dirty, drawer, test, fetch, keys } = state;
  return {
    tab,
    setTab,
    guard,
    dirty,
    summaryErrors,
    saving: flow.saveState.saving,
    saveError: flow.saveState.saveError,
    conflict: flow.saveState.conflict,
    performSave: flow.saveState.performSave,
    clearSaveError: flow.saveState.clearSaveError,
    dismissConflict: flow.saveState.dismissConflict,
    reloadConflict: flow.saveState.reloadConflict,
    overwrite: flow.saveState.overwrite,
    retryConflict: flow.saveState.retryConflict,
    submit: flow.submit,
    resetAll: flow.resetAll,
    drawer,
    ...composeFilterState(state.filters, state),
    goToField: state.goToField,
    goToMappings: state.goToMappings,
    setMappingValue: state.setMappingValue,
    moveMapping: state.moveMapping,
    addMapping: state.addMapping,
    removeMapping: state.removeMapping,
    canSave:
      dirty &&
      !flow.saveState.saving &&
      drawer.target === null &&
      !test.testing &&
      !fetch.loading &&
      !keys.mutating,
  };
}

export function useClusterEditor(
  resource: ResourceView,
  reload: () => Promise<unknown>,
): ClusterEditor {
  const state = useClusterState(resource);
  const [savedResource, setSavedResource] = useState(resource);
  useEffect(() => {
    setSavedResource(resource);
  }, [resource.id, resource.revision, resource.enabled, resource.ai]);
  const flow = useClusterSaveFlow({
    resource,
    reload,
    onSavedResource: setSavedResource,
    goToField: state.goToField,
    setTab: state.setTab,
    formState: state.formState,
    test: state.test,
    keys: state.keys,
    drawer: state.drawer,
    filters: state.filters,
    dialogs: state.dialogs,
  });
  const summaryErrors = useMemo(
    () =>
      state.formState.submitAttempted
        ? clusterErrorItems(state.formState.form.formState.errors, state.rows)
        : [],
    [state.formState.form.formState.errors, state.formState.submitAttempted, state.rows],
  );
  return { ...composeForm(state), savedResource, ...composeFlow(state, flow, summaryErrors) };
}
