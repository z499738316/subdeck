import { useState, type Dispatch, type SetStateAction } from 'react';
import { useMutation, type QueryClient } from '@tanstack/react-query';
import type { PluginHostSummary } from '@/lib/contracts/generated';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { toast } from '@/lib/toast';
import type { PluginActionKind } from './plugin-card';

export type DialogState =
  | { kind: 'add'; upgradeId?: string }
  | { kind: 'config' | 'logs' | 'detail' | 'uninstall' | 'rollback' | 'upgrade'; pluginId: string }
  | { kind: 'display-name'; pluginId: string; from: 'card' | 'detail' }
  | null;

type PendingSetter = Dispatch<SetStateAction<Record<string, string>>>;
type CheckMutation = ReturnType<typeof useCheckUpdatesMutation>;

const ACTION_API: Partial<Record<PluginActionKind, (id: string) => Promise<unknown>>> = {
  start: (id) => api.startPluginHost(id),
  stop: (id) => api.stopPluginHost(id),
  restart: (id) => api.restartPluginHost(id),
  enable: (id) => api.enablePluginHost(id),
  disable: (id) => api.disablePluginHost(id),
};

const ACTION_TITLE: Record<string, string> = {
  start: '启动失败',
  stop: '停止失败',
  restart: '重启失败',
  enable: '启用失败',
  disable: '禁用失败',
};

function useCheckUpdatesMutation(queryClient: QueryClient) {
  return useMutation({
    mutationFn: () => api.checkPluginUpdates({}),
    retry: false,
    onSuccess: (response) => {
      void queryClient.invalidateQueries({ queryKey: ['extensions'] });
      const results = response.data.results;
      const upgradable = results.filter((item) => item.updateAvailable).length;
      const failed = results.filter((item) => item.error).length;
      if (failed) toast.warn('部分插件检查失败', `失败 ${failed} 个`);
      else if (upgradable) toast.success(`发现 ${upgradable} 个可升级插件`);
      else toast.info('没有可升级插件');
    },
    onError: (error) => toast.error('检查更新失败', errorMessage(error)),
  });
}

function openPluginDialog(
  item: PluginHostSummary,
  action: PluginActionKind,
  setDialog: (next: DialogState) => void,
): boolean {
  if (
    action === 'logs' ||
    action === 'detail' ||
    action === 'config' ||
    action === 'uninstall' ||
    action === 'rollback' ||
    action === 'upgrade' ||
    action === 'display-name'
  ) {
    if (action === 'display-name') {
      setDialog({ kind: 'display-name', pluginId: item.id, from: 'card' });
      return true;
    }
    setDialog({ kind: action, pluginId: item.id });
    return true;
  }
  if (action === 'upload-upgrade') {
    setDialog({ kind: 'add', upgradeId: item.id });
    return true;
  }
  return false;
}

function handleCheckAction(
  item: PluginHostSummary,
  action: PluginActionKind,
  check: CheckMutation,
  setDialog: (next: DialogState) => void,
): boolean {
  if (action === 'check') {
    if (item.sourceKind !== 'git') {
      toast.warn('上传来源不支持检查更新');
      return true;
    }
    check.mutate();
    return true;
  }
  if (item.needsConfig && (action === 'start' || action === 'enable')) {
    toast.warn('请先完成必填配置', '保存必填项后才能启动插件');
    if (action === 'start') setDialog({ kind: 'config', pluginId: item.id });
    return true;
  }
  return false;
}

async function executeQuickAction(
  item: PluginHostSummary,
  action: PluginActionKind,
  setPending: PendingSetter,
  queryClient: QueryClient,
) {
  const call = ACTION_API[action];
  if (!call) return;
  setPending((prev) => ({ ...prev, [item.id]: action }));
  try {
    await call(item.id);
    toast.success(
      action === 'enable' ? '插件已启用' : action === 'disable' ? '插件已禁用' : '',
      action === 'enable' ? '启用后不会自动启动' : undefined,
    );
  } catch (error) {
    toast.error(ACTION_TITLE[action] || '操作失败', errorMessage(error));
  } finally {
    setPending((prev) => {
      const next = { ...prev };
      delete next[item.id];
      return next;
    });
    void queryClient.invalidateQueries({ queryKey: ['extensions'] });
  }
}

export function usePluginActions(queryClient: QueryClient, setDialog: (next: DialogState) => void) {
  const [pending, setPending] = useState<Record<string, string>>({});
  const check = useCheckUpdatesMutation(queryClient);
  const run = async (item: PluginHostSummary, action: PluginActionKind) => {
    if (openPluginDialog(item, action, setDialog)) return;
    if (handleCheckAction(item, action, check, setDialog)) return;
    await executeQuickAction(item, action, setPending, queryClient);
  };
  const toggle = (item: PluginHostSummary, next: boolean) => {
    void run(item, next ? 'enable' : 'disable');
  };
  return { pending, check, run, toggle };
}
