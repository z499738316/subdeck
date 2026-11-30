import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { JsonObject } from '@/lib/api-types';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import {
  asSubscriptionSummary,
  newSubscriptionForm,
  subscriptionForm,
  type SubscriptionDetail,
  type SubscriptionFormState,
  type SubscriptionSummary,
} from '@/pages/aggregates/subscription-model';
import {
  previewSubscription,
  saveSubscription,
} from '@/pages/aggregates/subscription-editor-state';
import { takeOneTimeLink } from './one-time-link-store';

function useSubscriptionDetail(open: boolean, subscription: SubscriptionSummary | null) {
  const detailQuery = useQuery({
    queryKey: queryKeys.subscription(subscription?.name || ''),
    queryFn: () => api.subscription(subscription!.name),
    enabled: open && Boolean(subscription),
  });
  const detail = React.useMemo(() => {
    const raw = detailQuery.data?.subscription as JsonObject | undefined;
    return raw ? ({ ...asSubscriptionSummary(raw), ...raw } as SubscriptionDetail) : null;
  }, [detailQuery.data]);
  return {
    detail,
    loading: Boolean(subscription) && detailQuery.isPending,
    error: detailQuery.error,
    refetch: detailQuery.refetch,
  };
}

function useSubscriptionFormState(
  open: boolean,
  subscription: SubscriptionSummary | null,
  detail: SubscriptionDetail | null,
) {
  const [form, setForm] = React.useState<SubscriptionFormState>(() => newSubscriptionForm());
  const [errors, setErrors] = React.useState<string[]>([]);
  const [dirty, setDirty] = React.useState(false);
  const [preview, setPreview] = React.useState('');
  const [previewing, setPreviewing] = React.useState(false);
  React.useEffect(() => {
    if (!open) return;
    if (subscription && !detail) return;
    setForm(subscription ? subscriptionForm(detail) : newSubscriptionForm());
    setErrors([]);
    setDirty(false);
    setPreview('');
  }, [open, subscription, detail]);
  const patch = (next: Partial<SubscriptionFormState>) => {
    setForm((current) => ({ ...current, ...next }));
    setDirty(true);
  };
  return {
    form,
    patch,
    errors,
    setErrors,
    dirty,
    setDirty,
    preview,
    setPreview,
    previewing,
    setPreviewing,
  };
}

function useOneTimeLinkState(initialOneTimeLink = '') {
  const [oneTimeLink, setOneTimeLink] = React.useState(initialOneTimeLink);
  const [oneTimeCopied, setOneTimeCopied] = React.useState(false);
  const [oneTimeCloseOpen, setOneTimeCloseOpen] = React.useState(false);
  const dismissOneTime = () => {
    setOneTimeLink('');
    setOneTimeCopied(false);
  };
  const showOneTimeLink = (link: string) => {
    setOneTimeLink(link);
    setOneTimeCopied(false);
  };
  React.useEffect(() => {
    if (!initialOneTimeLink) return;
    setOneTimeLink(initialOneTimeLink);
    setOneTimeCopied(false);
  }, [initialOneTimeLink]);
  return {
    oneTimeLink,
    oneTimeCopied,
    setOneTimeCopied,
    oneTimeCloseOpen,
    setOneTimeCloseOpen,
    dismissOneTime,
    showOneTimeLink,
  };
}

function useSubscriptionCloseGuard(
  dirty: boolean,
  onOpenChange: (open: boolean) => void,
  initialOneTimeLink = '',
) {
  const [closeOpen, setCloseOpen] = React.useState(false);
  const oneTime = useOneTimeLinkState(initialOneTimeLink);
  const finishOneTime = () => {
    oneTime.dismissOneTime();
    if (!dirty) onOpenChange(false);
  };
  const requestClose = () => {
    if (oneTime.oneTimeLink) {
      if (!oneTime.oneTimeCopied) {
        oneTime.setOneTimeCloseOpen(true);
        return;
      }
      oneTime.dismissOneTime();
    }
    if (dirty) return setCloseOpen(true);
    onOpenChange(false);
  };
  return { closeOpen, setCloseOpen, finishOneTime, requestClose, ...oneTime };
}

/** 订阅编辑器状态：Sheet（聚合管理）与独立页面共用，保存/预览/脏守卫行为一致。 */
export function useSubscriptionEditor(
  open: boolean,
  onOpenChange: (open: boolean) => void,
  subscription: SubscriptionSummary | null,
  onSaved: (detail: JsonObject, oneTimeLink: string) => void,
) {
  const queryClient = useQueryClient();
  const { detail, loading, error, refetch } = useSubscriptionDetail(open, subscription);
  const state = useSubscriptionFormState(open, subscription, detail);
  const hasStored = Boolean(detail?.hasAccessToken || subscription?.hasAccessToken);
  const [saving, setSaving] = React.useState(false);
  const initialOneTimeLink = React.useMemo(
    () => takeOneTimeLink(subscription?.name || ''),
    [subscription?.name],
  );
  const close = useSubscriptionCloseGuard(state.dirty, onOpenChange, initialOneTimeLink);
  const doPreview = () => {
    void previewSubscription({
      form: state.form,
      setErrors: state.setErrors,
      setPreviewing: state.setPreviewing,
      setPreview: state.setPreview,
    });
  };
  const save = () => {
    void saveSubscription({
      queryClient,
      subscription,
      form: state.form,
      hasStored,
      setSaving,
      setErrors: state.setErrors,
      setDirty: state.setDirty,
      setOneTimeLink: close.showOneTimeLink,
      onSaved,
      onOpenChange,
    });
  };
  return {
    detail,
    loading,
    error,
    refetch,
    hasStored,
    state,
    saving,
    doPreview,
    save,
    ...close,
  };
}

export type SubscriptionEditorState = ReturnType<typeof useSubscriptionEditor>;

/** 一次性链接未复制、放弃未保存修改两个确认框；页面与 Sheet 共用。 */
export function SubscriptionEditorDialogs({
  editor,
  onOpenChange,
}: {
  editor: SubscriptionEditorState;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <>
      <ConfirmDialog
        open={editor.oneTimeCloseOpen}
        onOpenChange={editor.setOneTimeCloseOpen}
        title="尚未复制，确定关闭？"
        description="关闭后该值会从内存清除，无法再次查看。"
        tone="danger"
        confirmLabel="仍然关闭"
        onConfirm={() => {
          editor.setOneTimeCloseOpen(false);
          editor.dismissOneTime();
          onOpenChange(false);
        }}
      />
      <ConfirmDialog
        open={editor.closeOpen}
        onOpenChange={editor.setCloseOpen}
        title="放弃未保存的修改？"
        description="关闭后当前订阅修改会丢失。"
        tone="danger"
        confirmLabel="放弃修改"
        onConfirm={() => {
          editor.setCloseOpen(false);
          editor.state.setDirty(false);
          onOpenChange(false);
        }}
      />
    </>
  );
}
