import { useEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { errorMessage } from '@/lib/errors';
import { toast } from '@/lib/toast';
import {
  gitFieldsOf,
  previewPluginSource,
  submitPluginAdd,
  type AddDialogState,
  type AddSourceTab,
  type PreviewState,
} from './plugin-add-dialog-model';

export function useAddDialogState(open: boolean): AddDialogState {
  const [tab, setTab] = useState<AddSourceTab>('git');
  const [repoUrl, setRepoUrl] = useState('');
  const [repoPath, setRepoPath] = useState('');
  const [refValue, setRefValue] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [ack, setAck] = useState(false);
  const [backup, setBackup] = useState(true);
  const [result, setResult] = useState<AddDialogState['result']>(null);
  useEffect(() => {
    if (open) return;
    setPreview(null);
    setAck(false);
    setBackup(true);
    setResult(null);
    setFileError(null);
  }, [open]);
  return {
    tab,
    setTab,
    repoUrl,
    setRepoUrl,
    repoPath,
    setRepoPath,
    refValue,
    setRefValue,
    file,
    setFile,
    fileError,
    setFileError,
    preview,
    setPreview,
    ack,
    setAck,
    backup,
    setBackup,
    result,
    setResult,
  };
}

export function usePluginPreviewMutation() {
  return useMutation({
    mutationFn: (state: AddDialogState) => previewPluginSource(state),
    retry: false,
    onSuccess: (response, state) => {
      state.setPreview({
        preview: response.data,
        ...(state.file && state.tab === 'upload' ? { file: state.file } : {}),
        ...(state.tab === 'git'
          ? { git: gitFieldsOf(state.repoUrl, state.repoPath, state.refValue) }
          : {}),
      });
      state.setAck(false);
    },
  });
}

export function usePluginAddDialogController(
  open: boolean,
  upgradeId: string | null | undefined,
  onOpenChange: (open: boolean) => void,
) {
  const queryClient = useQueryClient();
  const state = useAddDialogState(open);
  const previewMutation = usePluginPreviewMutation();
  const submitMutation = usePluginSubmitMutation(queryClient, onOpenChange);
  const current = state.preview?.preview ?? null;
  const isUpgrade = Boolean(upgradeId || current?.action === 'upgrade');
  const canSubmit =
    Boolean(current) &&
    current?.action !== 'error' &&
    state.ack &&
    !submitMutation.isPending &&
    (isUpgrade || current?.action === 'install');
  const close = () => {
    if (previewMutation.isPending || submitMutation.isPending) return;
    onOpenChange(false);
  };
  const onTab = (next: AddSourceTab) => {
    state.setTab(next);
    state.setPreview(null);
    previewMutation.reset();
  };
  return { state, previewMutation, submitMutation, current, isUpgrade, canSubmit, close, onTab };
}

export interface AddSubmitInput {
  state: AddDialogState;
  upgradeId?: string | null;
}

export function usePluginSubmitMutation(
  queryClient: QueryClient,
  onOpenChange: (open: boolean) => void,
) {
  const closeRef = useRef(onOpenChange);
  closeRef.current = onOpenChange;
  return useMutation({
    mutationFn: ({ state, upgradeId }: AddSubmitInput) => submitPluginAdd(state, upgradeId),
    retry: false,
    onSuccess: (response, input) => {
      void queryClient.invalidateQueries({ queryKey: ['extensions'] });
      const { state, upgradeId } = input;
      const detail = response.data;
      const wasUpgrade = Boolean(upgradeId || state.preview?.preview.action === 'upgrade');
      if (wasUpgrade) {
        toast.success('升级成功', `当前版本 v${detail.version}`);
        closeRef.current(false);
        return;
      }
      if (detail.status === 'error') {
        state.setResult({
          kind: 'logs',
          id: detail.id,
          message: detail.lastError?.message || '插件启动失败',
        });
        return;
      }
      if (detail.needsConfig && !detail.enabled) {
        state.setResult({ kind: 'config', id: detail.id });
        return;
      }
      toast.success('安装成功', '插件已启用并启动');
      closeRef.current(false);
    },
    onError: (error, input) => {
      void queryClient.invalidateQueries({ queryKey: ['extensions'] });
      toast.error(
        input.upgradeId || input.state.preview?.preview.action === 'upgrade'
          ? '升级失败'
          : '安装失败',
        errorMessage(error),
      );
    },
  });
}
