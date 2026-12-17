import { useEffect, useMemo, useRef, useState, type ChangeEvent, type RefObject } from 'react';
import type { FormErrorItem } from '@/components/common/form-error-summary';
import type { PluginDetail, PluginPackageRequest } from '@/lib/contracts/generated';
import { toast } from '@/lib/toast';
import { usePackageFile, type PackageFileMeta } from './plugin-package-file';
import {
  errorStatus,
  inspectPluginPackage,
  isNotFoundError,
  mapInstallFieldErrors,
  officialPackageText,
  buildUpdatePackageText,
  packageRequestError,
  type PackageInspection,
} from './plugin-model';
import { useInstallPlugin, useUpdatePlugin } from './use-plugins';

export type PluginInstallMode = 'install' | 'official' | 'update';

export interface PackageSourceState {
  text: string;
  setText: (value: string) => void;
  fileMeta: PackageFileMeta | null;
  fileError: string | null;
  fileInputRef: RefObject<HTMLInputElement | null>;
  chooseFile: () => void;
  onFileChange: (event: ChangeEvent<HTMLInputElement>) => void;
  preflight: PackageInspection;
}

function applyPrefill(
  mode: PluginInstallMode,
  plugin: PluginDetail | undefined,
  official: { manifest: unknown; source: string } | undefined,
  setText: (value: string) => void,
): boolean {
  if (mode === 'update' && plugin) {
    setText(buildUpdatePackageText(plugin));
    return true;
  }
  if (mode === 'official' && official) {
    setText(officialPackageText(official));
    return true;
  }
  return false;
}

export function usePackageSource({
  open,
  mode,
  plugin,
  official,
  onChange,
}: {
  open: boolean;
  mode: PluginInstallMode;
  plugin?: PluginDetail;
  official?: { manifest: unknown; source: string };
  onChange?: () => void;
}): PackageSourceState {
  const [text, setTextState] = useState('');
  const prefillDone = useRef(false);
  const preflight = useMemo(() => inspectPluginPackage(text), [text]);
  const file = usePackageFile({
    onContent: (content) => {
      setTextState(content);
      onChange?.();
    },
    onClearContent: () => {
      setTextState('');
      onChange?.();
    },
    onChange,
  });

  useEffect(() => {
    if (!open) {
      prefillDone.current = false;
      return;
    }
    setTextState('');
    file.resetFile();
    prefillDone.current = false;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 打开或切换插件时重置包内容
  }, [open, mode, plugin?.id]);

  useEffect(() => {
    if (!open || prefillDone.current) return;
    if (applyPrefill(mode, plugin, official, setTextState)) prefillDone.current = true;
  }, [open, mode, plugin, official]);

  const setText = (value: string) => {
    setTextState(value);
    file.resetFile();
    onChange?.();
  };
  return {
    text,
    setText,
    fileMeta: file.fileMeta,
    fileError: file.fileError,
    fileInputRef: file.fileInputRef,
    chooseFile: file.chooseFile,
    onFileChange: file.onFileChange,
    preflight,
  };
}

export interface SubmitOptions {
  open: boolean;
  mode: PluginInstallMode;
  plugin?: PluginDetail;
  onOpenChange: (open: boolean) => void;
  onInstalled: (detail: PluginDetail) => void;
  onUpdated: (detail: PluginDetail) => void;
  onNotFound?: () => void;
}

function useInstallErrors({
  open,
  mode,
  pluginId,
  onNotFound,
}: {
  open: boolean;
  mode: PluginInstallMode;
  pluginId?: string;
  onNotFound?: () => void;
}) {
  const [serverErrors, setServerErrors] = useState<FormErrorItem[]>([]);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const clearErrors = () => {
    setServerErrors([]);
    setSubmitError(null);
  };
  useEffect(() => {
    if (!open) return;
    setServerErrors([]);
    setSubmitError(null);
  }, [open, mode, pluginId]);
  const handleError = (error: unknown) => {
    if (errorStatus(error) === 422) {
      setServerErrors(mapInstallFieldErrors(error));
      setSubmitError(null);
      return;
    }
    setServerErrors([]);
    setSubmitError(packageRequestError(error, mode));
    if (mode === 'update' && isNotFoundError(error)) onNotFound?.();
  };
  return { serverErrors, submitError, clearErrors, handleError };
}

export function usePluginInstallSubmit({
  open,
  mode,
  plugin,
  onOpenChange,
  onInstalled,
  onUpdated,
  onNotFound,
}: SubmitOptions) {
  const install = useInstallPlugin();
  const update = useUpdatePlugin();
  const errors = useInstallErrors({ open, mode, pluginId: plugin?.id, onNotFound });
  const saving = install.isPending || update.isPending;

  const runSuccess = (detail: PluginDetail) => {
    if (mode === 'update') {
      toast.success('更新成功', '插件自动停用，绑定保留');
      onUpdated(detail);
    } else {
      toast.success('安装成功');
      onInstalled(detail);
    }
  };

  const submit = (preflight: PackageInspection, acknowledged: boolean) => {
    if (saving || !acknowledged || preflight.state !== 'ok') return;
    errors.clearErrors();
    const body = {
      ...preflight.parsed,
      acknowledgeRisk: true,
    } as unknown as PluginPackageRequest;
    if (mode === 'update') {
      if (!plugin) return;
      update.mutate(
        { id: plugin.id, input: body },
        { onSuccess: (response) => runSuccess(response.data), onError: errors.handleError },
      );
      return;
    }
    install.mutate(body, {
      onSuccess: (response) => runSuccess(response.data),
      onError: errors.handleError,
    });
  };

  const requestClose = (next: boolean) => {
    if (saving) return;
    if (!next) errors.clearErrors();
    onOpenChange(next);
  };

  return {
    saving,
    serverErrors: errors.serverErrors,
    submitError: errors.submitError,
    clearErrors: errors.clearErrors,
    submit,
    requestClose,
  };
}
