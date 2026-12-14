import type { QueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { queryKeys } from '@/lib/query-keys';
import { toast } from '@/lib/toast';
import {
  buildSubscriptionPayload,
  validateSubscriptionForm,
  type SubscriptionFormState,
  type SubscriptionSummary,
} from './subscription-model';

export async function previewSubscription(options: {
  form: SubscriptionFormState;
  setErrors: (errors: string[]) => void;
  setPreviewing: (value: boolean) => void;
  setPreview: (value: string) => void;
}) {
  const { form, setErrors, setPreviewing, setPreview } = options;
  const found = validateSubscriptionForm({ ...form, tokenEnabled: false }, false);
  if (found.length) return setErrors(found);
  setPreviewing(true);
  try {
    const response = await api.previewSubscription(
      buildSubscriptionPayload({ ...form, tokenKind: 'keep', tokenEnabled: false }),
    );
    const result = response.data;
    setPreview(
      `解析完成：原始 ${Number(result.originalCount) || 0} 个，处理后 ${Number(result.processedCount) || 0} 个节点。`,
    );
  } catch (err) {
    setErrors([errorMessage(err)]);
  } finally {
    setPreviewing(false);
  }
}

export async function saveSubscription(options: {
  queryClient: QueryClient;
  subscription: SubscriptionSummary | null;
  form: SubscriptionFormState;
  hasStored?: boolean;
  setSaving: (value: boolean) => void;
  setErrors: (errors: string[]) => void;
  setDirty: (value: boolean) => void;
  onSaved: (subscription: SubscriptionSummary) => void;
  onOpenChange: (open: boolean) => void;
  /** 新建页保存后不关闭（由调用方收敛到编辑地址）；Sheet 保持关闭。 */
  closeOnSave?: boolean;
}) {
  const { queryClient, subscription, form, onSaved, onOpenChange } = options;
  const found = validateSubscriptionForm(form, Boolean(subscription), Boolean(options.hasStored));
  if (found.length) return options.setErrors(found);
  options.setSaving(true);
  options.setErrors([]);
  try {
    const response = subscription
      ? await api.updateSubscription(
          subscription.id,
          buildSubscriptionPayload(form, { includeName: false }),
        )
      : await api.createSubscription(buildSubscriptionPayload(form));
    const saved = response.data.subscription;
    await queryClient.invalidateQueries({ queryKey: queryKeys.subscriptions });
    await queryClient.invalidateQueries({ queryKey: queryKeys.subscriptionChecks });
    await queryClient.invalidateQueries({ queryKey: queryKeys.aggregates });
    if (subscription) {
      await queryClient.invalidateQueries({ queryKey: queryKeys.subscription(subscription.id) });
    }
    toast.success(subscription ? '订阅已保存' : '订阅已创建');
    options.setDirty(false);
    onSaved(saved);
    if (options.closeOnSave !== false) onOpenChange(false);
  } catch (err) {
    options.setErrors([errorMessage(err)]);
  } finally {
    options.setSaving(false);
  }
}
