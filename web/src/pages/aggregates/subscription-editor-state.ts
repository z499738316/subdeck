import type { QueryClient } from '@tanstack/react-query';
import type { JsonObject } from '@/pages/aggregates/aggregate-types';
import { api } from '@/lib/api';
import { isSubscriptionEngineUnavailableError } from '@/lib/aggregate-error-copy';
import { ApiError, errorMessage } from '@/lib/errors';
import { queryKeys } from '@/lib/query-keys';
import { toast } from '@/lib/toast';
import {
  buildSubscriptionPayload,
  validateSubscriptionFormFields,
  type SubscriptionFieldErrors,
  type SubscriptionFieldKey,
  type SubscriptionFormState,
  type SubscriptionSummary,
} from './subscription-model';

const FIELD_ORDER: SubscriptionFieldKey[] = [
  'name',
  'displayName',
  'remark',
  'source',
  'url',
  'content',
  'mergeSources',
  'ua',
  'process',
  'token',
];

const FIELD_SECTIONS: Partial<Record<SubscriptionFieldKey, string>> = {
  name: 'basic',
  displayName: 'basic',
  remark: 'basic',
  token: 'basic',
  source: 'source',
  url: 'source',
  content: 'source',
  mergeSources: 'source',
  ua: 'source',
  process: 'advanced',
};

const FIELD_SELECTORS: Partial<Record<SubscriptionFieldKey, string[]>> = {
  displayName: ['#subscription-display-name'],
  remark: ['#subscription-remark'],
  source: [
    '#subscription-source [role="radio"][aria-checked="true"]',
    '#subscription-source [role="radio"]',
  ],
  url: ['#subscription-url'],
  content: ['#subscription-content'],
  mergeSources: [
    '#subscription-merge-sources [role="radio"][aria-checked="true"]',
    '#subscription-merge-sources [role="radio"]',
  ],
  ua: ['#subscription-ua'],
  process: ['#subscription-process'],
  token: [
    '[data-subscription-token-input] input[type="password"]',
    '[data-subscription-token-input] input[type="text"]',
    '#subscription-token-enabled',
  ],
};

const SERVER_FIELDS = new Set<SubscriptionFieldKey>(FIELD_ORDER);
const FOCUSABLE_FIELDS = FIELD_ORDER.filter((field) => (FIELD_SELECTORS[field] ?? []).length > 0);

function serverFieldErrors(err: unknown): SubscriptionFieldErrors {
  if (!(err instanceof ApiError)) return {};
  const result: SubscriptionFieldErrors = {};
  for (const item of err.fieldErrors) {
    const rawField = item.path.replace(/^body\./, '');
    const field =
      rawField === 'accessToken' || rawField === 'clearAccessToken'
        ? 'token'
        : (rawField as SubscriptionFieldKey);
    if (SERVER_FIELDS.has(field) && item.message && !result[field]) result[field] = item.message;
  }
  return result;
}

function serverErrorList(err: unknown): string[] {
  if (err instanceof ApiError) {
    const found = err.fieldErrors.map((item) => item.message).filter(Boolean);
    if (found.length) return found;
  }
  return [errorMessage(err)];
}

export function firstSubscriptionFieldError(
  fieldErrors: SubscriptionFieldErrors,
): SubscriptionFieldKey | null {
  return FOCUSABLE_FIELDS.find((field) => Boolean(fieldErrors[field])) ?? null;
}

export function subscriptionFieldSection(field: SubscriptionFieldKey): string | null {
  return FIELD_SECTIONS[field] ?? null;
}

export function focusSubscriptionField(fieldErrors: SubscriptionFieldErrors): boolean {
  const first = firstSubscriptionFieldError(fieldErrors);
  if (!first) return false;
  const order = [
    first,
    ...FOCUSABLE_FIELDS.filter((field) => field !== first && fieldErrors[field]),
  ];
  for (const field of order) {
    for (const selector of FIELD_SELECTORS[field] ?? []) {
      const element = document.querySelector<HTMLElement>(selector);
      if (element) {
        element.focus();
        if (document.activeElement === element) return true;
      }
    }
  }
  return false;
}

function previewPayload(form: SubscriptionFormState): JsonObject {
  const payload = buildSubscriptionPayload({ ...form, tokenKind: 'keep', tokenEnabled: false });
  return Object.fromEntries(
    Object.entries(payload).filter(([key]) => key !== 'accessToken' && key !== 'clearAccessToken'),
  );
}

export async function previewSubscription(options: {
  form: SubscriptionFormState;
  setErrors: (errors: string[]) => void;
  setFieldErrors: (errors: SubscriptionFieldErrors) => void;
  setPreviewing: (value: boolean) => void;
  setPreview: (value: string) => void;
}) {
  const { form, setErrors, setFieldErrors, setPreviewing, setPreview } = options;
  const previewForm = { ...form, tokenKind: 'keep' as const, tokenEnabled: false };
  const validation = validateSubscriptionFormFields(previewForm, false);
  if (validation.errors.length) {
    setErrors(validation.errors);
    setFieldErrors(validation.fieldErrors);
    return;
  }
  setErrors([]);
  setFieldErrors({});
  setPreviewing(true);
  try {
    const response = await api.previewSubscription(previewPayload(previewForm));
    const result = response.data;
    setPreview(
      `解析完成：原始 ${Number(result.originalCount) || 0} 个，处理后 ${Number(result.processedCount) || 0} 个节点。`,
    );
  } catch (err) {
    if (isSubscriptionEngineUnavailableError(err)) {
      const message = '订阅引擎不可用，请稍后重试。';
      setErrors([message]);
      setFieldErrors({});
      toast.error('预览失败', message);
      return;
    }
    setErrors(serverErrorList(err));
    setFieldErrors(serverFieldErrors(err));
  } finally {
    setPreviewing(false);
  }
}

export interface SaveSubscriptionOptions {
  queryClient: QueryClient;
  subscription: SubscriptionSummary | null;
  form: SubscriptionFormState;
  hasStored?: boolean;
  setSaving: (value: boolean) => void;
  setErrors: (errors: string[]) => void;
  setFieldErrors: (errors: SubscriptionFieldErrors) => void;
  setDirty: (value: boolean) => void;
  setEngineUnavailable?: (kind: 'edit' | 'create' | null) => void;
  onSaved: (subscription: SubscriptionSummary) => void;
  onOpenChange: (open: boolean) => void;
  /** 新建页保存后不关闭（由调用方收敛到编辑地址）；Sheet 保持关闭。 */
  closeOnSave?: boolean;
}

export async function saveSubscription(options: SaveSubscriptionOptions) {
  const { queryClient, subscription, form, onSaved, onOpenChange } = options;
  const validation = validateSubscriptionFormFields(
    form,
    Boolean(subscription),
    Boolean(options.hasStored),
  );
  if (validation.errors.length) {
    options.setEngineUnavailable?.(null);
    options.setErrors(validation.errors);
    options.setFieldErrors(validation.fieldErrors);
    return;
  }
  options.setSaving(true);
  options.setErrors([]);
  options.setFieldErrors({});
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
    options.setEngineUnavailable?.(null);
    toast.success(subscription ? '订阅已保存' : '订阅已创建');
    options.setDirty(false);
    onSaved(saved);
    if (options.closeOnSave !== false) onOpenChange(false);
  } catch (err) {
    if (isSubscriptionEngineUnavailableError(err)) {
      options.setEngineUnavailable?.(subscription ? 'edit' : 'create');
      options.setErrors([]);
      options.setFieldErrors({});
      return;
    }
    options.setEngineUnavailable?.(null);
    options.setErrors(serverErrorList(err));
    options.setFieldErrors(serverFieldErrors(err));
  } finally {
    options.setSaving(false);
  }
}
