/*
 * AI 集群编辑器的弹窗集合：删除模型、重新加载、历史/副本/删除集群、
 * 设置 Dialog 与模型抽屉。页面壳只负责组合。
 */
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { toast } from '@/lib/toast';
import { ResourceVersionsDialog } from '../resource-versions-dialog';
import { DeleteModelDialog, DuplicateModelDialog } from '../ai-model/editor-dialogs';
import { ClusterSettingsDialog } from './cluster-settings-dialog';
import { ModelRowDrawer } from './model-row-drawer';
import type { ClusterEditor } from './use-cluster-editor';

function DeleteModelConfirm({
  editor,
  index,
  onClose,
  onConfirm,
}: {
  editor: ClusterEditor;
  index: number | null;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const rows = editor.form.getValues('models') ?? [];
  const row = index === null ? null : editor.rows[index];
  const description =
    rows.length <= 1
      ? '移除最后一个模型后集群为 0 模型，网关不会转发；保存集群后生效。'
      : '将从集群草稿中移除该模型、对外名与端点；点击「保存集群」后生效。';
  return (
    <ConfirmDialog
      open={index !== null}
      onOpenChange={(open) => (!open ? onClose() : undefined)}
      title={`删除模型「${row?.model || '未命名'}」？`}
      description={description}
      confirmLabel="删除模型"
      tone="danger"
      onConfirm={onConfirm}
    />
  );
}

export function ClusterLifecycleDialogs({
  editor,
  reload,
  onDuplicated,
  historyOpen,
  setHistoryOpen,
  duplicateOpen,
  setDuplicateOpen,
  reloadOpen,
  setReloadOpen,
}: {
  editor: ClusterEditor;
  reload: () => Promise<unknown>;
  /** 副本创建成功后打开副本编辑器（带回原来路）。 */
  onDuplicated: (id: number | string) => void;
  historyOpen: boolean;
  setHistoryOpen: (open: boolean) => void;
  duplicateOpen: boolean;
  setDuplicateOpen: (open: boolean) => void;
  reloadOpen: boolean;
  setReloadOpen: (open: boolean) => void;
}) {
  return (
    <>
      <ConfirmDialog
        open={reloadOpen}
        onOpenChange={setReloadOpen}
        title="重新加载集群？"
        description="将丢弃本地未保存的修改并从服务端重新读取。"
        confirmLabel="重新加载"
        tone="danger"
        onConfirm={() => {
          setReloadOpen(false);
          editor.resetAll();
          void reload();
        }}
      />
      <ResourceVersionsDialog
        open={historyOpen}
        onOpenChange={setHistoryOpen}
        resourceId={editor.resource.id}
        onRestored={() => {
          setHistoryOpen(false);
          editor.resetAll();
          void reload();
        }}
      />
      <DuplicateModelDialog
        open={duplicateOpen}
        onOpenChange={setDuplicateOpen}
        resourceId={editor.resource.id}
        onDuplicated={onDuplicated}
      />
    </>
  );
}

export function ClusterModelDialogs({
  editor,
  deleteIndex,
  setDeleteIndex,
}: {
  editor: ClusterEditor;
  deleteIndex: number | null;
  setDeleteIndex: (index: number | null) => void;
}) {
  const rows = editor.form.getValues('models') ?? [];
  const confirmDelete = () => {
    if (deleteIndex === null) {
      setDeleteIndex(null);
      return;
    }
    const next = rows.filter((_, position) => position !== deleteIndex);
    editor.form.setValue('models', next as never, { shouldDirty: true, shouldValidate: true });
    editor.drawer.closeNow();
    toast.success(`模型删除成功，共 ${next.length} 个`);
    setDeleteIndex(null);
  };
  return (
    <>
      <DeleteModelConfirm
        editor={editor}
        index={deleteIndex}
        onClose={() => setDeleteIndex(null)}
        onConfirm={confirmDelete}
      />
      <ClusterSettingsDialog editor={editor} />
      <ModelRowDrawer editor={editor} />
    </>
  );
}

export function ClusterDeleteDialog({
  editor,
  open,
  onOpenChange,
  onDeleted,
}: {
  editor: ClusterEditor;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDeleted: () => void;
}) {
  return (
    <DeleteModelDialog
      open={open}
      onOpenChange={onOpenChange}
      editor={editor}
      resourceId={editor.resource.id}
      onDeleted={onDeleted}
    />
  );
}
