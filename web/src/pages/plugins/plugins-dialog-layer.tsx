import type { PluginHostSummary } from '@/lib/contracts/generated';
import { pluginTitle } from '@/lib/plugin-name';
import { PluginAddDialog } from './plugin-add-dialog';
import { PluginConfigDialog } from './plugin-config-dialog';
import { PluginDetailDialog } from './plugin-detail-dialog';
import { PluginDisplayNameDialog } from './plugin-display-name-dialog';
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
  onClose,
}: {
  dialog: DialogState;
  setDialog: DialogSetter;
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
          setDialog({ kind: result.kind, pluginId: result.pluginId });
        }
      }}
    />
  );
}

/**
 * 各对话框的对象名一律按 id 从最新列表派生（items.find），不再用打开时的快照；
 * 改名后已打开的各对话框标题随之更新。找不到时列表对象缺失，卸载/编辑走「插件不存在」。
 */
function pluginOf(items: PluginHostSummary[], pluginId: string | undefined) {
  if (!pluginId) return null;
  return items.find((item) => item.id === pluginId) || null;
}

function ConfigDialogSlot({
  dialog,
  items,
  onClose,
}: {
  dialog: DialogState;
  items: PluginHostSummary[];
  onClose: CloseHandler;
}) {
  if (dialog?.kind !== 'config') return null;
  const plugin = pluginOf(items, dialog.pluginId);
  return (
    <PluginConfigDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      pluginId={dialog.pluginId}
      pluginName={plugin ? pluginTitle(plugin) : '插件'}
      enabled={plugin?.enabled ?? false}
    />
  );
}

function LogsDialogSlot({
  dialog,
  items,
  onClose,
}: {
  dialog: DialogState;
  items: PluginHostSummary[];
  onClose: CloseHandler;
}) {
  if (dialog?.kind !== 'logs') return null;
  const plugin = pluginOf(items, dialog.pluginId);
  return (
    <PluginLogsDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      pluginId={dialog.pluginId}
      pluginName={plugin ? pluginTitle(plugin) : '插件'}
    />
  );
}

function DetailDialogSlot({
  dialog,
  items,
  onClose,
  onAction,
  onEditDisplayName,
}: {
  dialog: DialogState;
  items: PluginHostSummary[];
  onClose: CloseHandler;
  onAction: (item: PluginHostSummary, action: PluginActionKind) => void;
  onEditDisplayName: (pluginId: string) => void;
}) {
  if (dialog?.kind !== 'detail') return null;
  const plugin = pluginOf(items, dialog.pluginId);
  return (
    <PluginDetailDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      pluginId={dialog.pluginId}
      pluginName={plugin ? pluginTitle(plugin) : '插件'}
      plugin={plugin}
      onVersionAction={(action) => {
        if (!plugin) return;
        onAction(plugin, action);
      }}
      onEditDisplayName={() => onEditDisplayName(dialog.pluginId)}
    />
  );
}

function UninstallDialogSlot({
  dialog,
  items,
  onClose,
}: {
  dialog: DialogState;
  items: PluginHostSummary[];
  onClose: CloseHandler;
}) {
  if (dialog?.kind !== 'uninstall') return null;
  const plugin = pluginOf(items, dialog.pluginId);
  return (
    <PluginUninstallDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      plugin={plugin}
    />
  );
}

function RollbackDialogSlot({
  dialog,
  items,
  onClose,
}: {
  dialog: DialogState;
  items: PluginHostSummary[];
  onClose: CloseHandler;
}) {
  if (dialog?.kind !== 'rollback') return null;
  const plugin = pluginOf(items, dialog.pluginId);
  return (
    <PluginRollbackDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      pluginId={dialog.pluginId}
      pluginName={plugin ? pluginTitle(plugin) : '插件'}
    />
  );
}

function UpgradeDialogSlot({
  dialog,
  items,
  onClose,
}: {
  dialog: DialogState;
  items: PluginHostSummary[];
  onClose: CloseHandler;
}) {
  if (dialog?.kind !== 'upgrade') return null;
  const plugin = pluginOf(items, dialog.pluginId);
  return (
    <PluginUpgradeDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      pluginId={dialog.pluginId}
      pluginName={plugin ? pluginTitle(plugin) : '插件'}
    />
  );
}

function DisplayNameDialogSlot({
  dialog,
  items,
  setDialog,
  onClose,
}: {
  dialog: DialogState;
  items: PluginHostSummary[];
  setDialog: DialogSetter;
  onClose: CloseHandler;
}) {
  if (dialog?.kind !== 'display-name') return null;
  const plugin = pluginOf(items, dialog.pluginId);
  const finish = () => {
    // 保存成功/取消后的收尾：from=detail 回详情（标题与显示名行已刷新），from=card 直接关。
    if (dialog.from === 'detail') setDialog({ kind: 'detail', pluginId: dialog.pluginId });
    else onClose();
  };
  return (
    <PluginDisplayNameDialog
      open
      onOpenChange={(open) => {
        if (open) return;
        if (!plugin) {
          onClose();
          return;
        }
        finish();
      }}
      plugin={plugin}
      onClose={finish}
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
  const openDisplayName = (pluginId: string) =>
    setDialog({ kind: 'display-name', pluginId, from: 'detail' });
  return (
    <>
      <AddDialogSlot dialog={dialog} setDialog={setDialog} onClose={close} />
      <ConfigDialogSlot dialog={dialog} items={items} onClose={close} />
      <LogsDialogSlot dialog={dialog} items={items} onClose={close} />
      <DetailDialogSlot
        dialog={dialog}
        items={items}
        onClose={close}
        onAction={onAction}
        onEditDisplayName={openDisplayName}
      />
      <UninstallDialogSlot dialog={dialog} items={items} onClose={close} />
      <RollbackDialogSlot dialog={dialog} items={items} onClose={close} />
      <UpgradeDialogSlot dialog={dialog} items={items} onClose={close} />
      <DisplayNameDialogSlot dialog={dialog} items={items} setDialog={setDialog} onClose={close} />
    </>
  );
}

export { PluginsDialogLayer };
