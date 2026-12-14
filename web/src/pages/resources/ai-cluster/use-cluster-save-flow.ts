/*
 * AI 集群编辑器的保存流程：成功后刷新表单/密钥/测试态，以及整份重置。
 * 1a 起保存不再提交资源级预算/默认密钥/策略；密钥操作即时生效且独立刷新。
 */
import { useCallback, useMemo } from 'react';
import { toast } from '@/lib/toast';
import type { ResourceView } from '@/lib/contracts/generated';
import type { SaveResponse } from '../ai-model/use-editor-save';
import type { EditorFormState } from '../ai-model/use-editor-form';
import type { ModelTestState } from '../ai-model/use-model-test';
import type { UpstreamKeysEditor } from '../ai-model/use-upstream-keys';
import { firstClusterErrorPath } from './cluster-errors';
import type { ModelDrawer } from './model-drawer-types';
import type { ClusterTab } from './types';
import { useClusterSave, type ClusterSaveState } from './use-cluster-save';
import type { useClusterDialogs, useClusterFilters } from './use-cluster-navigation';

interface SaveSuccessInput {
  formState: EditorFormState;
  test: ModelTestState;
  keys: UpstreamKeysEditor;
  drawer: ModelDrawer;
  filters: ReturnType<typeof useClusterFilters>;
  reload: () => Promise<unknown>;
}

function useClusterSaveSuccess(input: SaveSuccessInput): (response: SaveResponse) => Promise<void> {
  const { formState, test, keys, drawer, filters, reload } = input;
  return useCallback(
    async (response: SaveResponse) => {
      formState.resetForm(response.data.resource);
      test.close();
      drawer.closeNow();
      filters.clearModelFilter();
      filters.clearMappingQuery();
      keys.refetch();
      toast.success('集群已保存');
      const warnings = response.data.warnings;
      if (warnings.length) {
        toast.warn('保存完成，但有提醒', warnings.join('；'));
      }
      await reload();
    },
    [drawer, filters, formState, keys, reload, test],
  );
}

function useClusterSubmit(
  formState: EditorFormState,
  goToField: (path: string) => void,
  saveState: ClusterSaveState,
): () => void {
  return useCallback(() => {
    formState.setSubmitAttempted(true);
    void formState.form.handleSubmit(
      () => saveState.performSave(),
      (errors) => {
        const first = firstClusterErrorPath(errors);
        if (first) goToField(first);
      },
    )();
  }, [formState, goToField, saveState]);
}

interface ResetInput {
  formState: EditorFormState;
  saveState: ClusterSaveState;
  test: ModelTestState;
  drawer: ModelDrawer;
  filters: ReturnType<typeof useClusterFilters>;
  dialogs: ReturnType<typeof useClusterDialogs>;
}

function useClusterReset(input: ResetInput): () => void {
  const { formState, saveState, test, drawer, filters, dialogs } = input;
  return useCallback(() => {
    formState.resetForm();
    saveState.clearSaveError();
    test.close();
    drawer.closeNow();
    filters.clearModelFilter();
    filters.clearMappingQuery();
    dialogs.closeSettings();
  }, [dialogs, drawer, filters, formState, saveState, test]);
}

type SaveFlowInput = Omit<ResetInput, 'saveState'> & {
  resource: ResourceView;
  reload: () => Promise<unknown>;
  goToField: (path: string) => void;
  setTab: (tab: ClusterTab) => void;
  keys: UpstreamKeysEditor;
};

export function useClusterSaveFlow(input: SaveFlowInput) {
  const { resource, reload, goToField, setTab, formState, test, keys } = input;
  const onSaved = useClusterSaveSuccess({
    formState,
    test,
    keys,
    drawer: input.drawer,
    filters: input.filters,
    reload,
  });
  const options = useMemo(() => ({ onSaved, goToField, setTab }), [goToField, onSaved, setTab]);
  const saveState = useClusterSave(resource, formState.form, options);
  const submit = useClusterSubmit(formState, goToField, saveState);
  const resetAll = useClusterReset({ ...input, saveState });
  return { saveState, submit, resetAll };
}
