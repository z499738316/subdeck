/*
 * 代理订阅动作的共享结果处理（B 批 3/3 · R22）：
 * - 启停/删除成功后的提示与响应信号（warnings / X-SubDeck-Engine-Sync）；
 * - 503/unavailable 的中文映射；
 * - 启停成功后按响应值回写缓存，避免引擎不可达时列表闪回旧状态。
 */
import type { QueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { isSubscriptionEngineUnavailableError } from '@/lib/aggregate-error-copy';
import { errorMessage } from '@/lib/errors';
import { queryKeys } from '@/lib/query-keys';
import { toast } from '@/lib/toast';

export function subscriptionToggleFailureText(error: unknown): string {
  if (isSubscriptionEngineUnavailableError(error)) {
    return '订阅引擎不可用或订阅不存在，请刷新列表后重试。';
  }
  return errorMessage(error);
}

export function subscriptionDeleteFailureText(error: unknown): string {
  if (isSubscriptionEngineUnavailableError(error)) {
    return '无法在本地定位该订阅，请刷新列表后重试。';
  }
  return errorMessage(error);
}

export function subscriptionPreviewFailureText(error: unknown): string {
  if (isSubscriptionEngineUnavailableError(error)) return '订阅引擎不可用，请稍后重试。';
  return errorMessage(error);
}

export async function invalidateSubscriptionQueries(queryClient: QueryClient): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.subscriptionChecks }),
    queryClient.invalidateQueries({ queryKey: queryKeys.subscriptions }),
    queryClient.invalidateQueries({ queryKey: queryKeys.aggregates }),
  ]);
}

function recordOf(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function itemIdOf(record: Record<string, unknown>): string {
  if (typeof record.subscriptionId === 'string') return record.subscriptionId;
  return typeof record.id === 'string' ? record.id : '';
}

function patchListResponse(current: unknown, id: string, enabled: boolean): unknown {
  const record = recordOf(current);
  if (!record || !Array.isArray(record.data)) return current;
  const nextData = record.data.map((item) => {
    const row = recordOf(item);
    if (!row || itemIdOf(row) !== id) return item;
    return { ...row, enabled };
  });
  return { ...record, data: nextData };
}

function patchDetailResponse(current: unknown, enabled: boolean): unknown {
  const record = recordOf(current);
  const data = record ? recordOf(record.data) : null;
  if (!record || !data) return current;
  return { ...record, data: { ...data, enabled } };
}

/** 启停成功后按响应值回写缓存；其它字段（流量/到期/响应）保持不变。 */
export function patchSubscriptionEnabledCaches(
  queryClient: QueryClient,
  id: string,
  enabled: boolean,
): void {
  queryClient.setQueryData<unknown>(queryKeys.subscriptionChecks, (current: unknown) =>
    patchListResponse(current, id, enabled),
  );
  queryClient.setQueryData<unknown>(queryKeys.subscriptions, (current: unknown) =>
    patchListResponse(current, id, enabled),
  );
  queryClient.setQueryData<unknown>(queryKeys.subscription(id), (current: unknown) =>
    patchDetailResponse(current, enabled),
  );
}

export async function runSubscriptionToggle(
  queryClient: QueryClient,
  id: string,
  enabled: boolean,
): Promise<void> {
  const response = await api.setSubscriptionEnabled(id, enabled);
  const savedEnabled = response?.data?.subscription?.enabled ?? enabled;
  await invalidateSubscriptionQueries(queryClient);
  patchSubscriptionEnabledCaches(queryClient, id, savedEnabled);
  const warnings = response?.data?.warnings ?? [];
  if (warnings.includes('engine_unavailable_local_only')) {
    toast.warn(savedEnabled ? '订阅启用' : '订阅停用', '启停状态只在本地生效，引擎恢复后同步');
    return;
  }
  toast.success(savedEnabled ? '订阅启用' : '订阅停用');
}

export async function runSubscriptionDelete(
  queryClient: QueryClient,
  id: string,
): Promise<{ engineSyncPending: boolean }> {
  const result = (await api.deleteSubscription(id)) ?? { engineSyncPending: false };
  await invalidateSubscriptionQueries(queryClient);
  toast.success('订阅删除成功', result.engineSyncPending ? '引擎恢复后清理引擎副本' : undefined);
  return result;
}
