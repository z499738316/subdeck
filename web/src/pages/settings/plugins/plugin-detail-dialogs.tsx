import { useEffect } from 'react';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import type { PluginDetail } from '@/lib/contracts/generated';
import { toast } from '@/lib/toast';
import { bindingListDescription, confirmErrorMessage } from './plugin-model';
import { useDisablePlugin, useEnablePlugin, useUninstallPlugin } from './use-plugins';

export type PluginConfirmAction = 'enable' | 'disable' | 'uninstall' | null;

function EnableConfirm({
  plugin,
  open,
  onOpenChange,
}: {
  plugin: PluginDetail;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const mutation = useEnablePlugin();
  useEffect(() => {
    if (!open) mutation.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 关闭时清理错误
  }, [open]);
  const reEnable = plugin.autoDisabled;
  const handleChange = (next: boolean) => {
    if (mutation.isPending && !next) return;
    if (!next) mutation.reset();
    onOpenChange(next);
  };
  const confirm = () => {
    mutation.mutate(plugin.id, {
      onSuccess: () => {
        toast.success('启用成功');
        onOpenChange(false);
      },
    });
  };
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={handleChange}
      title={reEnable ? '重新启用插件？' : '启用插件？'}
      description={
        reEnable
          ? `插件「${plugin.name}」处于自动停用；重新启用会清零失败状态与最近错误，公开输出恢复按插件转换。请先确认源码可信。`
          : `插件「${plugin.name}」启用后，绑定规则聚合的公开输出按插件转换。插件运行第三方代码，请只启用可信来源。`
      }
      requireCheckbox={reEnable ? '我知晓风险，重新启用' : '我知晓风险，启用插件'}
      confirmLabel={reEnable ? '重新启用' : '启用'}
      loading={mutation.isPending}
      error={mutation.error ? confirmErrorMessage(mutation.error) : null}
      onConfirm={confirm}
    />
  );
}

function DisableConfirm({
  plugin,
  open,
  onOpenChange,
}: {
  plugin: PluginDetail;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const mutation = useDisablePlugin();
  useEffect(() => {
    if (!open) mutation.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 关闭时清理错误
  }, [open]);
  const handleChange = (next: boolean) => {
    if (mutation.isPending && !next) return;
    if (!next) mutation.reset();
    onOpenChange(next);
  };
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={handleChange}
      title="停用插件？"
      description={`插件「${plugin.name}」停用后，公开请求立即回退原文；绑定与最近错误保留。`}
      confirmLabel="停用"
      loading={mutation.isPending}
      error={mutation.error ? confirmErrorMessage(mutation.error) : null}
      onConfirm={() =>
        mutation.mutate(plugin.id, {
          onSuccess: () => {
            toast.success('停用成功');
            onOpenChange(false);
          },
        })
      }
    />
  );
}

function UninstallConfirm({
  plugin,
  open,
  onOpenChange,
  onUninstalled,
}: {
  plugin: PluginDetail;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onUninstalled: () => void;
}) {
  const mutation = useUninstallPlugin();
  useEffect(() => {
    if (!open) mutation.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 关闭时清理错误
  }, [open]);
  const handleChange = (next: boolean) => {
    if (mutation.isPending && !next) return;
    if (!next) mutation.reset();
    onOpenChange(next);
  };
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={handleChange}
      title="卸载插件？"
      description={bindingListDescription(plugin.boundCount, plugin.name)}
      confirmLabel="卸载插件"
      tone="danger"
      loading={mutation.isPending}
      error={mutation.error ? confirmErrorMessage(mutation.error) : null}
      onConfirm={() =>
        mutation.mutate(plugin.id, {
          onSuccess: () => {
            toast.success('卸载成功');
            onOpenChange(false);
            onUninstalled();
          },
        })
      }
    />
  );
}

export function PluginDetailDialogs({
  plugin,
  action,
  onOpenChange,
  onUninstalled,
}: {
  plugin: PluginDetail;
  action: PluginConfirmAction;
  onOpenChange: (action: PluginConfirmAction) => void;
  onUninstalled: () => void;
}) {
  return (
    <>
      <EnableConfirm
        plugin={plugin}
        open={action === 'enable'}
        onOpenChange={(open) => onOpenChange(open ? 'enable' : null)}
      />
      <DisableConfirm
        plugin={plugin}
        open={action === 'disable'}
        onOpenChange={(open) => onOpenChange(open ? 'disable' : null)}
      />
      <UninstallConfirm
        plugin={plugin}
        open={action === 'uninstall'}
        onOpenChange={(open) => onOpenChange(open ? 'uninstall' : null)}
        onUninstalled={onUninstalled}
      />
    </>
  );
}
