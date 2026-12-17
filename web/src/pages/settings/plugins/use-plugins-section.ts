import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import type { PluginDetail } from '@/lib/contracts/generated';
import { queryKeys } from '@/lib/query-keys';
import type { PluginInstallMode } from './plugin-install-form';

export type DetailFocus = { kind: 'title' | 'update'; id: string } | null;

type InstallDialogState =
  { mode: 'install' | 'official' } | { mode: 'update'; plugin: PluginDetail } | null;

/** 插件 URL 唯一事实来源：只读 section=plugins 下的 plugin 参数并负责写回。 */
export function usePluginRoute() {
  const [searchParams, setSearchParams] = useSearchParams();
  const pluginParam = searchParams.get('plugin');
  const selectedId = pluginParam !== null && pluginParam !== '' ? pluginParam : null;

  useEffect(() => {
    if (pluginParam !== '') return;
    const next = new URLSearchParams(searchParams);
    next.delete('plugin');
    setSearchParams(next, { replace: true });
  }, [pluginParam, searchParams, setSearchParams]);

  const pushDetail = (id: string) => {
    const next = new URLSearchParams(searchParams);
    if (!next.get('section')) next.set('section', 'plugins');
    next.set('plugin', id);
    setSearchParams(next);
  };

  const removePlugin = (replace: boolean) => {
    const next = new URLSearchParams(searchParams);
    next.delete('plugin');
    setSearchParams(next, { replace });
  };

  return { selectedId, pushDetail, removePlugin };
}

export function useInstallDialogFlow(
  pushDetail: (id: string) => void,
  setDetailFocus: (focus: DetailFocus) => void,
): {
  installDialog: InstallDialogState;
  setInstallDialog: (state: InstallDialogState) => void;
  installed: (detail: PluginDetail) => void;
  updated: (detail: PluginDetail) => void;
  closeInstall: (next: boolean) => void;
  dialogMode: PluginInstallMode;
  dialogPlugin?: PluginDetail;
} {
  const [installDialog, setInstallDialog] = useState<InstallDialogState>(null);
  const installed = (detail: PluginDetail) => {
    setInstallDialog(null);
    setDetailFocus({ kind: 'title', id: detail.id });
    pushDetail(detail.id);
  };
  const updated = (detail: PluginDetail) => {
    setInstallDialog(null);
    setDetailFocus({ kind: 'update', id: detail.id });
  };
  return {
    installDialog,
    setInstallDialog,
    installed,
    updated,
    closeInstall: (next: boolean) => {
      if (!next) setInstallDialog(null);
    },
    dialogMode: installDialog?.mode ?? 'install',
    dialogPlugin: installDialog?.mode === 'update' ? installDialog.plugin : undefined,
  };
}

export function usePluginNotFoundRefresh(selectedId: string | null) {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.pluginsList });
    if (selectedId) {
      void queryClient.invalidateQueries({ queryKey: queryKeys.plugin(selectedId) });
    }
  };
}
