import { QueryClient } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/errors';
import { queryKeys } from '@/lib/query-keys';
import {
  runSubscriptionDelete,
  runSubscriptionToggle,
  subscriptionDeleteFailureText,
  subscriptionPreviewFailureText,
  subscriptionToggleFailureText,
} from './subscription-actions';

const apiMocks = vi.hoisted(() => ({
  setSubscriptionEnabled: vi.fn(),
  deleteSubscription: vi.fn(),
}));
const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warn: vi.fn(),
  info: vi.fn(),
}));
vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({ toast: toastMocks }));

beforeEach(() => {
  vi.clearAllMocks();
});

function clientWithChecks(): QueryClient {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(queryKeys.subscriptionChecks, {
    data: [{ subscriptionId: 'sub-1', name: 'home', enabled: true, host: 'example.com' }],
    meta: { summary: {} },
  });
  return client;
}

describe('订阅动作降级信号（R22）', () => {
  it('启停响应含本地降级 warning：warn 文案并按响应更新缓存且保留其它字段', async () => {
    const client = clientWithChecks();
    apiMocks.setSubscriptionEnabled.mockResolvedValue({
      data: { subscription: { enabled: false }, warnings: ['engine_unavailable_local_only'] },
    });
    await runSubscriptionToggle(client, 'sub-1', false);
    expect(toastMocks.warn).toHaveBeenCalledWith(
      '订阅停用',
      '启停状态只在本地生效，引擎恢复后同步',
    );
    expect(toastMocks.success).not.toHaveBeenCalled();
    const cached = client.getQueryData<{ data: Array<Record<string, unknown>> }>(
      queryKeys.subscriptionChecks,
    );
    expect(cached?.data[0]).toMatchObject({ enabled: false, host: 'example.com' });
  });

  it('删除 pending 信号显示引擎恢复后清理引擎副本，普通成功不带描述', async () => {
    const client = clientWithChecks();
    apiMocks.deleteSubscription.mockResolvedValueOnce({ engineSyncPending: true });
    await runSubscriptionDelete(client, 'sub-1');
    expect(toastMocks.success).toHaveBeenLastCalledWith('订阅删除成功', '引擎恢复后清理引擎副本');
    apiMocks.deleteSubscription.mockResolvedValueOnce({ engineSyncPending: false });
    await runSubscriptionDelete(client, 'sub-1');
    expect(toastMocks.success).toHaveBeenLastCalledWith('订阅删除成功', undefined);
  });

  it('503/unavailable 映射固定中文文案', () => {
    const unavailable = new ApiError({
      message: '订阅引擎不可达',
      status: 503,
      code: 'unavailable',
    });
    expect(subscriptionToggleFailureText(unavailable)).toBe(
      '订阅引擎不可用或订阅不存在，请刷新列表后重试。',
    );
    expect(subscriptionDeleteFailureText(unavailable)).toBe(
      '无法在本地定位该订阅，请刷新列表后重试。',
    );
    expect(subscriptionPreviewFailureText(unavailable)).toBe('订阅引擎不可用，请稍后重试。');
  });

  it('已配置但不可达 502/upstream_error 同样映射引擎不可用文案', () => {
    const upstream = new ApiError({
      message: '订阅引擎返回异常',
      status: 502,
      code: 'upstream_error',
    });
    expect(subscriptionToggleFailureText(upstream)).toBe(
      '订阅引擎不可用或订阅不存在，请刷新列表后重试。',
    );
    expect(subscriptionDeleteFailureText(upstream)).toBe(
      '无法在本地定位该订阅，请刷新列表后重试。',
    );
    expect(subscriptionPreviewFailureText(upstream)).toBe('订阅引擎不可用，请稍后重试。');
  });
});
