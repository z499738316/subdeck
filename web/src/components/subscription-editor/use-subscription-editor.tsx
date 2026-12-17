import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { JsonObject } from '@/pages/aggregates/aggregate-types';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';
import {
  asSubscriptionSummary,
  newSubscriptionForm,
  subscriptionForm,
  type SubscriptionDetail,
  type SubscriptionFieldErrors,
  type SubscriptionFormState,
  type SubscriptionSummary,
} from '@/pages/aggregates/subscription-model';
import {
  previewSubscription,
  saveSubscription,
} from '@/pages/aggregates/subscription-editor-state';

/** 详情响应固定 `{data: SubscriptionDetail}`；编辑字段直接在 data 上。 */
function detailOf(response: { data?: JsonObject } | undefined): SubscriptionDetail | null {
  const item = response?.data;
  if (!item || !Object.keys(item).length) return null;
  const base = asSubscriptionSummary(item);
  if (!base.id && !base.name) return null;
  return {
    ...base,
    hasAccessToken: base.hasAccessToken,
    url: typeof item.url === 'string' ? item.url : '',
    content: typeof item.content === 'string' ? item.content : '',
    ua: typeof item.ua === 'string' ? item.ua : '',
    subUserinfo: typeof item.subUserinfo === 'string' ? item.subUserinfo : '',
    process: Array.isArray(item.process) ? item.process : [],
  };
}

function useSubscriptionDetail(open: boolean, subscription: SubscriptionSummary | null) {
  const detailQuery = useQuery({
    queryKey: queryKeys.subscription(subscription?.id || ''),
    queryFn: () => api.subscription(subscription!.id),
    enabled: open && Boolean(subscription?.id),
  });
  const detail = React.useMemo(() => detailOf(detailQuery.data), [detailQuery.data]);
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
  const [fieldErrors, setFieldErrors] = React.useState<SubscriptionFieldErrors>({});
  const [dirty, setDirty] = React.useState(false);
  const [preview, setPreview] = React.useState('');
  const [previewing, setPreviewing] = React.useState(false);
  const [engineUnavailable, setEngineUnavailable] = React.useState<'edit' | 'create' | null>(null);
  React.useEffect(() => {
    if (!open) return;
    if (subscription && !detail) return;
    setForm(subscription ? subscriptionForm(detail) : newSubscriptionForm());
    setErrors([]);
    setFieldErrors({});
    setDirty(false);
    setPreview('');
    setEngineUnavailable(null);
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
    fieldErrors,
    setFieldErrors,
    dirty,
    setDirty,
    preview,
    setPreview,
    previewing,
    setPreviewing,
    engineUnavailable,
    setEngineUnavailable,
  };
}

function useSubscriptionCloseGuard(dirty: boolean, onOpenChange: (open: boolean) => void) {
  const [closeOpen, setCloseOpen] = React.useState(false);
  const requestClose = () => {
    if (dirty) return setCloseOpen(true);
    onOpenChange(false);
  };
  return { closeOpen, setCloseOpen, requestClose };
}

/** 订阅编辑器状态：Sheet（聚合管理）与独立页面共用，保存/预览/脏守卫行为一致。 */
export function useSubscriptionEditor(
  open: boolean,
  onOpenChange: (open: boolean) => void,
  subscription: SubscriptionSummary | null,
  onSaved: (subscription: SubscriptionSummary) => void,
  closeOnSave = true,
) {
  const queryClient = useQueryClient();
  const { detail, loading, error, refetch } = useSubscriptionDetail(open, subscription);
  const state = useSubscriptionFormState(open, subscription, detail);
  const hasStored = Boolean(detail?.hasAccessToken || subscription?.hasAccessToken);
  const [saving, setSaving] = React.useState(false);
  const close = useSubscriptionCloseGuard(state.dirty, onOpenChange);
  const doPreview = () => {
    void previewSubscription({
      form: state.form,
      setErrors: state.setErrors,
      setFieldErrors: state.setFieldErrors,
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
      setFieldErrors: state.setFieldErrors,
      setDirty: state.setDirty,
      setEngineUnavailable: state.setEngineUnavailable,
      onSaved,
      onOpenChange,
      closeOnSave,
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
