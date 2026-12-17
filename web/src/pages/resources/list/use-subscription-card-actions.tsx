import { useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { queryKeys } from '@/lib/query-keys';
import { toast } from '@/lib/toast';
import {
  invalidateSubscriptionQueries,
  runSubscriptionDelete,
  runSubscriptionToggle,
  subscriptionDeleteFailureText,
  subscriptionToggleFailureText,
} from '@/pages/aggregates/subscription-actions';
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

function runSubscriptionCheck(
  item: SubscriptionCheckView,
  invalidate: () => Promise<void>,
  setBusy: SetBusy,
): void {
  const title = item.displayName || item.name;
  setBusy('check');
  void api
    .runSubscriptionCheck(item.id)
    .then(async (result) => {
      const run = result.data;
      await invalidate();
      if (run.status === 'failed') {
        toast.error('体检失败', `${title}：${run.error?.message ?? '未知错误'}`);
        return;
      }
      toast.success('体检已启动', `${title}：${run.progress.percent}%`);
    })
    .catch((err: unknown) => toast.error('体检失败', errorMessage(err)))
    .finally(() => setBusy(null));
}

function patchSubscriptionListEnabled(
  queryClient: QueryClient,
  id: string,
  enabled: boolean,
): void {
  queryClient.setQueriesData(
    { queryKey: queryKeys.subscriptionChecksList() },
    (current: unknown) => {
      if (!current || typeof current !== 'object') return current;
      const record = current as { data?: unknown };
      if (!Array.isArray(record.data)) return current;
      return {
        ...record,
        data: record.data.map((raw) => {
          if (!raw || typeof raw !== 'object') return raw;
          const item = raw as { subscriptionId?: unknown; id?: unknown };
          const itemId =
            typeof item.subscriptionId === 'string'
              ? item.subscriptionId
              : typeof item.id === 'string'
                ? item.id
                : '';
          return itemId === id ? { ...(raw as object), enabled } : raw;
        }),
      };
    },
  );
}

/** 订阅卡直接操作：启停、体检、删除走现有 API；编辑跳到独立编辑页。 */
export function useSubscriptionCardActions(item: SubscriptionCheckView): SubscriptionCardActions {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [busy, setBusy] = useState<SubscriptionCardBusy>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const invalidate = () => invalidateSubscriptionQueries(queryClient);
  const toggle = (enabled: boolean) => {
    setBusy('toggle');
    void runSubscriptionToggle(queryClient, item.id, enabled)
      .then(() => patchSubscriptionListEnabled(queryClient, item.id, enabled))
      .catch((err: unknown) => {
        toast.error('切换失败', subscriptionToggleFailureText(err));
      })
      .finally(() => setBusy(null));
  };
  const remove = () => {
    setBusy('delete');
    setDeleteError(null);
    void runSubscriptionDelete(queryClient, item.id)
      .then(() => setDeleteOpen(false))
      .catch((err: unknown) => setDeleteError(subscriptionDeleteFailureText(err)))
      .finally(() => setBusy(null));
  };
  const dialogs = (
    <SubscriptionDeleteDialog
      item={item}
      open={deleteOpen}
      onOpenChange={(open) => {
        if (!open) setDeleteError(null);
        setDeleteOpen(open);
      }}
      deleting={busy === 'delete'}
      error={deleteError}
      onDelete={remove}
    />
  );
  return {
    busy: busy !== null,
    toggling: busy === 'toggle',
    checking: busy === 'check',
    deleting: busy === 'delete',
    toggle,
    check: () => runSubscriptionCheck(item, invalidate, setBusy),
    requestEdit: () => navigate(`/subscriptions/${encodeURIComponent(item.id)}`),
    requestDelete: () => {
      setDeleteError(null);
      setDeleteOpen(true);
    },
    dialogs,
  };
}
