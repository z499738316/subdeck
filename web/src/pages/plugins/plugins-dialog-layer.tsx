import type { PluginHostSummary } from '@/lib/contracts/generated';
import { PluginAddDialog } from './plugin-add-dialog';
import { PluginConfigDialog } from './plugin-config-dialog';
import { PluginDetailDialog } from './plugin-detail-dialog';
import { PluginLogsDialog } from './plugin-logs-dialog';
import { PluginRollbackDialog } from './plugin-rollback-dialog';
import { PluginUninstallDialog } from './plugin-uninstall-dialog';
import { PluginUpgradeDialog } from './plugin-upgrade-dialog';
import type { PluginActionKind } from './plugin-card';
import type { DialogState } from './plugins-page-actions';

type DialogSetter = (next: DialogState) => void;
type CloseHandler = () => void;

function AddDialogSlot({
  dialog,
  setDialog,
  items,
  onClose,
}: {
  dialog: DialogState;
  setDialog: DialogSetter;
  items: PluginHostSummary[];
  onClose: CloseHandler;
}) {
  const upgradeId = dialog?.kind === 'add' ? dialog.upgradeId || null : null;
  return (
    <PluginAddDialog
      open={dialog?.kind === 'add'}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      upgradeId={upgradeId}
      onResult={(result) => {
        if (result.kind !== 'closed' && result.pluginId) {
          const plugin = items.find((item) => item.id === result.pluginId) || null;
          if (plugin) setDialog({ kind: result.kind, plugin });
        }
      }}
    />
  );
}

function ConfigDialogSlot({ dialog, onClose }: { dialog: DialogState; onClose: CloseHandler }) {
  if (dialog?.kind !== 'config') return null;
  return (
    <PluginConfigDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      pluginId={dialog.plugin.id}
      pluginName={dialog.plugin.name}
      enabled={dialog.plugin.enabled}
    />
  );
}

function LogsDialogSlot({ dialog, onClose }: { dialog: DialogState; onClose: CloseHandler }) {
  if (dialog?.kind !== 'logs') return null;
  return (
    <PluginLogsDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      pluginId={dialog.plugin.id}
      pluginName={dialog.plugin.name}
    />
  );
}

function DetailDialogSlot({
  dialog,
  onClose,
  onAction,
}: {
  dialog: DialogState;
  onClose: CloseHandler;
  onAction: (item: PluginHostSummary, action: PluginActionKind) => void;
}) {
  if (dialog?.kind !== 'detail') return null;
  return (
    <PluginDetailDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      pluginId={dialog.plugin.id}
      pluginName={dialog.plugin.name}
      plugin={dialog.plugin}
      onVersionAction={(action) => onAction(dialog.plugin, action)}
    />
  );
}

function UninstallDialogSlot({ dialog, onClose }: { dialog: DialogState; onClose: CloseHandler }) {
  if (dialog?.kind !== 'uninstall') return null;
  return (
    <PluginUninstallDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      plugin={dialog.plugin}
    />
  );
}

function RollbackDialogSlot({ dialog, onClose }: { dialog: DialogState; onClose: CloseHandler }) {
  if (dialog?.kind !== 'rollback') return null;
  return (
    <PluginRollbackDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      pluginId={dialog.plugin.id}
      pluginName={dialog.plugin.name}
    />
  );
}

function UpgradeDialogSlot({ dialog, onClose }: { dialog: DialogState; onClose: CloseHandler }) {
  if (dialog?.kind !== 'upgrade') return null;
  return (
    <PluginUpgradeDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      pluginId={dialog.plugin.id}
      pluginName={dialog.plugin.name}
    />
  );
}

function PluginsDialogLayer({
  dialog,
  setDialog,
  items,
  onAction,
}: {
  dialog: DialogState;
  setDialog: DialogSetter;
  items: PluginHostSummary[];
  onAction: (item: PluginHostSummary, action: PluginActionKind) => void;
}) {
  const close = () => setDialog(null);
  return (
    <>
      <AddDialogSlot dialog={dialog} setDialog={setDialog} items={items} onClose={close} />
      <ConfigDialogSlot dialog={dialog} onClose={close} />
      <LogsDialogSlot dialog={dialog} onClose={close} />
      <DetailDialogSlot dialog={dialog} onClose={close} onAction={onAction} />
      <UninstallDialogSlot dialog={dialog} onClose={close} />
      <RollbackDialogSlot dialog={dialog} onClose={close} />
      <UpgradeDialogSlot dialog={dialog} onClose={close} />
    </>
  );
}

export { PluginsDialogLayer };
