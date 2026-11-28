import { ConfirmDialog } from '@/components/common/confirm-dialog';
import type { SubscriptionCheckView } from './subscription-check-model';

export interface SubscriptionDeleteDialogProps {
  item: SubscriptionCheckView;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  deleting: boolean;
  onDelete: () => void;
}

/** 订阅卡删除确认框；编辑已改为独立页面，不再在卡片上挂载编辑器。 */
export function SubscriptionDeleteDialog({
  item,
  open,
  onOpenChange,
  deleting,
  onDelete,
}: SubscriptionDeleteDialogProps) {
  const title = item.displayName || item.name;
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={`删除订阅「${title}」？`}
      description="订阅会从 Sub-Store、聚合成员与整包配置中移除，相关体检历史也会删除。"
      tone="danger"
      confirmLabel="删除订阅"
      loading={deleting}
      onConfirm={onDelete}
    />
  );
}
