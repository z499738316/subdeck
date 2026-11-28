import { ConfirmDialog } from '@/components/common/confirm-dialog';
import type { PendingResourceAction } from './use-resource-actions';

export interface ResourceActionDialogsProps {
  pending: PendingResourceAction | null;
  busy: boolean;
  error: string | null;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}

export function ResourceActionDialogs({
  pending,
  busy,
  error,
  onOpenChange,
  onConfirm,
}: ResourceActionDialogsProps) {
  const resource = pending?.resource;
  const name = resource ? `「${resource.name}」` : '';
  return (
    <>
      <ConfirmDialog
        open={pending?.kind === 'disable'}
        onOpenChange={onOpenChange}
        title="停用资源"
        description={`停用${name}后，该资源不会参与任何聚合；版本历史与配置都会保留，可随时重新启用。`}
        confirmLabel="停用资源"
        loading={busy}
        error={error}
        onConfirm={onConfirm}
      />
      <ConfirmDialog
        open={pending?.kind === 'sync'}
        onOpenChange={onOpenChange}
        title="从来源更新"
        description={`将重新拉取${name}的第三方来源内容并覆盖服务器上的当前内容。这不会保留未同步的改动，但会生成新的版本记录，可在编辑器的版本历史中恢复。`}
        confirmLabel="继续更新"
        tone="danger"
        loading={busy}
        error={error}
        onConfirm={onConfirm}
      />
      <ConfirmDialog
        open={pending?.kind === 'delete'}
        onOpenChange={onOpenChange}
        title="删除资源"
        description={`确定删除${name}吗？该资源会从引用它的聚合中移除，版本历史与会话内的配置一起删除，此操作不可恢复。`}
        confirmLabel="删除资源"
        tone="danger"
        requireCheckbox="我了解删除后不可恢复"
        loading={busy}
        error={error}
        onConfirm={onConfirm}
      />
    </>
  );
}
