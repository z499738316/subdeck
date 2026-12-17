import { ConfirmDialog } from '@/components/common/confirm-dialog';
import type { SubscriptionCheckView } from './subscription-check-model';

export interface SubscriptionDeleteDialogProps {
  item: SubscriptionCheckView;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  deleting: boolean;
  error?: string | null;
  onDelete: () => void;
}

/** 订阅卡删除确认框；编辑已改为独立页面，不再在卡片上挂载编辑器。 */
export function SubscriptionDeleteDialog({
  item,
  open,
  onOpenChange,
  deleting,
  error,
  onDelete,
}: SubscriptionDeleteDialogProps) {
  const title = item.displayName || item.name;
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={`删除订阅「${title}」？`}
      description="本地配置、隐藏公开链接与体检历史会删除，并从聚合与整包配置移除；引擎恢复后再清理引擎副本。"
      tone="danger"
      confirmLabel="删除订阅"
      loading={deleting}
      error={error}
      onConfirm={onDelete}
    />
  );
}
