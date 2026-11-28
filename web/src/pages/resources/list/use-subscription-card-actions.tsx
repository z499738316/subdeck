import { useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import type { JsonObject } from '@/lib/api-types';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { queryKeys } from '@/lib/query-keys';
import { toast } from '@/lib/toast';
import type { SubscriptionCheckView } from './subscription-check-model';
import { SubscriptionDeleteDialog } from './subscription-delete-dialog';

type SubscriptionCardBusy = 'toggle' | 'check' | 'delete' | null;
type SetBusy = (busy: SubscriptionCardBusy) => void;

export interface SubscriptionCardActions {
  /** 任一操作进行中：卡片操作与启停开关都禁用。 */
  busy: boolean;
  toggling: boolean;
  checking: boolean;
  deleting: boolean;
  toggle: (enabled: boolean) => void;
  check: () => void;
  requestEdit: () => void;
  requestDelete: () => void;
  /** 删除确认框；编辑改为独立页面，不再在卡片上挂载 Sheet。 */
  dialogs: ReactNode;
}

/** 启停/体检/删除成功后统一失效订阅、体检与聚合查询。 */
function useSubscriptionInvalidate(queryClient: QueryClient): () => Promise<void> {
  return async () => {
    await queryClient.invalidateQueries({ queryKey: queryKeys.subscriptionChecks });
    await queryClient.invalidateQueries({ queryKey: queryKeys.subscriptions });
    await queryClient.invalidateQueries({ queryKey: queryKeys.aggregates });
  };
}

function toggleSubscription(
  item: SubscriptionCheckView,
  invalidate: () => Promise<void>,
  setBusy: SetBusy,
  enabled: boolean,
): void {
  setBusy('toggle');
  void api
    .setSubscriptionEnabled(item.name, enabled)
    .then(async () => {
      await invalidate();
      toast.success(enabled ? '订阅已启用' : '订阅已停用');
    })
    .catch((err: unknown) => toast.error('切换失败', errorMessage(err)))
    .finally(() => setBusy(null));
}

function runSubscriptionCheck(
  item: SubscriptionCheckView,
  invalidate: () => Promise<void>,
  setBusy: SetBusy,
): void {
  const title = item.displayName || item.name;
  setBusy('check');
  void api
    .runSubscriptionCheck(item.name)
    .then(async (result) => {
      const outcome =
        result.check && typeof result.check === 'object' ? (result.check as JsonObject) : {};
      await invalidate();
      if (result.ok) return toast.success('体检完成', `${title}：正常`);
      const detail = `${String(outcome.status || '未知')} ${String(result.notice || '')}`.trim();
      toast.error('体检失败', `${title}：${detail}`);
    })
    .catch((err: unknown) => toast.error('体检失败', errorMessage(err)))
    .finally(() => setBusy(null));
}

function deleteSubscription(
  item: SubscriptionCheckView,
  invalidate: () => Promise<void>,
  setBusy: SetBusy,
  onDeleted: () => void,
): void {
  setBusy('delete');
  void api
    .deleteSubscription(item.name)
    .then(async () => {
      await invalidate();
      toast.success('订阅已删除');
      onDeleted();
    })
    .catch((err: unknown) => toast.error('删除失败', errorMessage(err)))
    .finally(() => setBusy(null));
}

/** 订阅卡直接操作：启停、体检、删除走现有 API；编辑跳到独立编辑页。 */
export function useSubscriptionCardActions(item: SubscriptionCheckView): SubscriptionCardActions {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [busy, setBusy] = useState<SubscriptionCardBusy>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const invalidate = useSubscriptionInvalidate(queryClient);
  const remove = () => deleteSubscription(item, invalidate, setBusy, () => setDeleteOpen(false));
  const dialogs = (
    <SubscriptionDeleteDialog
      item={item}
      open={deleteOpen}
      onOpenChange={setDeleteOpen}
      deleting={busy === 'delete'}
      onDelete={remove}
    />
  );
  return {
    busy: busy !== null,
    toggling: busy === 'toggle',
    checking: busy === 'check',
    deleting: busy === 'delete',
    toggle: (enabled) => toggleSubscription(item, invalidate, setBusy, enabled),
    check: () => runSubscriptionCheck(item, invalidate, setBusy),
    requestEdit: () => navigate(`/subscriptions/${encodeURIComponent(item.name)}`),
    requestDelete: () => setDeleteOpen(true),
    dialogs,
  };
}
