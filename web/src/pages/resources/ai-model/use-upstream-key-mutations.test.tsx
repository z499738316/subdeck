import { renderHook, act, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/errors';
import type { UpstreamKeyItem, UpstreamKeyTestResult } from './types';

const apiMocks = vi.hoisted(() => ({
  addResourceUpstreamKey: vi.fn(),
  updateResourceUpstreamKey: vi.fn(),
  deleteResourceUpstreamKey: vi.fn(),
  reorderResourceUpstreamKeys: vi.fn(),
  testResourceUpstreamKey: vi.fn(),
}));

const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({ toast: toastMocks }));

import { useUpstreamKeyMutations } from './use-upstream-key-mutations';
import { normalizeUpstreamKeysResponse } from './upstream-keys-normalize';

function key(partial: Partial<UpstreamKeyItem> = {}): UpstreamKeyItem {
  return {
    id: 11,
    name: '主账号',
    mask: '******',
    enabled: true,
    sort: 0,
    createdAt: '',
    lastUsedAt: '',
    cooldownUntil: '',
    cooling: false,
    failureCount: 0,
    lastErrorCode: '',
    ...partial,
  };
}

function renderMutations(refetch = vi.fn(), onTestPassed?: (item: UpstreamKeyItem) => void) {
  return renderHook(() => useUpstreamKeyMutations(2, refetch, onTestPassed));
}

beforeEach(() => {
  apiMocks.addResourceUpstreamKey.mockReset();
  apiMocks.updateResourceUpstreamKey.mockReset();
  apiMocks.deleteResourceUpstreamKey.mockReset();
  apiMocks.reorderResourceUpstreamKeys.mockReset();
  apiMocks.testResourceUpstreamKey.mockReset();
  toastMocks.success.mockReset();
  toastMocks.error.mockReset();
  apiMocks.addResourceUpstreamKey.mockResolvedValue({ keys: [] });
  apiMocks.updateResourceUpstreamKey.mockResolvedValue({ keys: [] });
  apiMocks.deleteResourceUpstreamKey.mockResolvedValue({ deleted: true });
  apiMocks.reorderResourceUpstreamKeys.mockResolvedValue({ keys: [] });
  apiMocks.testResourceUpstreamKey.mockResolvedValue({
    data: {
      ok: true,
      kind: 'success',
      status: 200,
      message: '',
      errorKind: '',
      durationMs: 12,
    },
  });
});

describe('useUpstreamKeyMutations · 有序列表', () => {
  it('新增密钥只提交名称与 Key，不写权重/默认/策略', async () => {
    const refetch = vi.fn();
    const { result } = renderMutations(refetch);
    let ok = false;
    await act(async () => {
      ok = await result.current.create({ name: '新密钥', key: 'sk-new', enabled: true });
    });
    expect(ok).toBe(true);
    expect(apiMocks.addResourceUpstreamKey).toHaveBeenCalledWith(2, {
      name: '新密钥',
      key: 'sk-new',
    });
    const payload = apiMocks.addResourceUpstreamKey.mock.calls[0][1] as Record<string, unknown>;
    for (const legacy of ['weight', 'isDefault', 'default', 'strategy']) {
      expect(payload).not.toHaveProperty(legacy);
    }
    expect(refetch).toHaveBeenCalled();
  });

  it('编辑留空保持原 Key；提交名称与启用状态', async () => {
    const { result } = renderMutations();
    await act(async () => {
      await result.current.update(key(), { name: '改名', key: undefined, enabled: false });
    });
    expect(apiMocks.updateResourceUpstreamKey).toHaveBeenCalledWith(2, 11, {
      name: '改名',
      enabled: false,
    });
  });

  it('编辑填写新 Key 时只提交该 Key，不提交空值', async () => {
    const { result } = renderMutations();
    await act(async () => {
      await result.current.update(key(), { name: '主账号', key: '  sk-rotated  ' });
    });
    expect(apiMocks.updateResourceUpstreamKey).toHaveBeenCalledWith(2, 11, {
      name: '主账号',
      key: 'sk-rotated',
    });
  });
});

describe('useUpstreamKeyMutations · 启停与排序', () => {
  it('行内启停翻转为当前相反状态', async () => {
    const { result } = renderMutations();
    await act(async () => {
      await result.current.toggle(key({ enabled: true }));
    });
    expect(apiMocks.updateResourceUpstreamKey).toHaveBeenCalledWith(2, 11, { enabled: false });

    await act(async () => {
      await result.current.toggle(key({ id: 12, enabled: false }));
    });
    expect(apiMocks.updateResourceUpstreamKey).toHaveBeenLastCalledWith(2, 12, { enabled: true });
  });

  it('删除调用删除接口', async () => {
    const { result } = renderMutations();
    await act(async () => {
      await result.current.remove(key({ id: 'default' }));
    });
    expect(apiMocks.deleteResourceUpstreamKey).toHaveBeenCalledWith(2, 'default');
  });

  it('排序提交完整 ids 数组并刷新列表', async () => {
    const refetch = vi.fn();
    const { result } = renderMutations(refetch);
    await act(async () => {
      await result.current.reorder([12, 11]);
    });
    expect(apiMocks.reorderResourceUpstreamKeys).toHaveBeenCalledWith(2, [12, 11]);
    expect(refetch).toHaveBeenCalled();
  });

  it('失败设置 actionError 且不刷新', async () => {
    apiMocks.reorderResourceUpstreamKeys.mockRejectedValueOnce(new Error('排序失败'));
    const refetch = vi.fn();
    const { result } = renderMutations(refetch);
    let ok = true;
    await act(async () => {
      ok = await result.current.reorder([11, 12]);
    });
    expect(ok).toBe(false);
    await waitFor(() => expect(result.current.actionError).toContain('排序失败'));
    expect(refetch).not.toHaveBeenCalled();
  });
});

describe('useUpstreamKeyMutations · 单密钥测试通过', () => {
  it('通过时回调最新密钥并刷新列表，只发一次请求', async () => {
    const tested = key({ id: 11, cooling: false, cooldownUntil: '', failureCount: 0 });
    apiMocks.testResourceUpstreamKey.mockResolvedValueOnce({
      data: {
        ok: true,
        kind: 'success',
        status: 200,
        message: '',
        errorKind: '',
        durationMs: 87,
        key: {
          id: 11,
          name: '主账号',
          keyPrefix: '******',
          enabled: true,
          sort: 0,
          createdAt: '',
          lastUsedAt: '',
          cooldownUntil: '',
          failureCount: 0,
          lastErrorCode: '',
        },
      },
    });
    const refetch = vi.fn();
    const onTestPassed = vi.fn();
    const { result } = renderMutations(refetch, onTestPassed);
    let response: UpstreamKeyTestResult | null = null;
    await act(async () => {
      response = await result.current.testKey(key({ cooling: true, failureCount: 3 }));
    });
    expect(apiMocks.testResourceUpstreamKey).toHaveBeenCalledTimes(1);
    expect(apiMocks.testResourceUpstreamKey).toHaveBeenCalledWith(2, 11);
    expect(response).toMatchObject({ ok: true, latencyMs: 87, status: 200, errorKind: '' });
    expect(onTestPassed).toHaveBeenCalledWith(tested);
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('通过但响应缺少 key 时用本地行解除冷却', async () => {
    const onTestPassed = vi.fn();
    const { result } = renderMutations(vi.fn(), onTestPassed);
    await act(async () => {
      await result.current.testKey(
        key({ cooling: true, cooldownUntil: '2026-01-01T00:00:00.000Z', failureCount: 2 }),
      );
    });
    expect(onTestPassed).toHaveBeenCalledWith(
      expect.objectContaining({ cooling: false, cooldownUntil: '', failureCount: 0 }),
    );
  });
});

describe('useUpstreamKeyMutations · 单密钥测试失败', () => {
  it('业务失败返回状态码，不改密钥状态也不刷新', async () => {
    apiMocks.testResourceUpstreamKey.mockResolvedValueOnce({
      data: {
        ok: false,
        kind: 'http_4xx',
        status: 429,
        message: '',
        errorKind: 'http_4xx',
        durationMs: 5,
      },
    });
    const refetch = vi.fn();
    const onTestPassed = vi.fn();
    const { result } = renderMutations(refetch, onTestPassed);
    let response: UpstreamKeyTestResult | null = null;
    await act(async () => {
      response = await result.current.testKey(key());
    });
    expect(response).toMatchObject({ ok: false, status: 429, errorKind: 'http_4xx' });
    expect(onTestPassed).not.toHaveBeenCalled();
    expect(refetch).not.toHaveBeenCalled();
  });

  it('请求超时/网络失败映射到固定类别', async () => {
    apiMocks.testResourceUpstreamKey.mockRejectedValueOnce(
      new ApiError({ message: '请求超时', status: 408 }),
    );
    const { result } = renderMutations();
    await act(async () => {
      const response = await result.current.testKey(key());
      expect(response).toMatchObject({ ok: false, status: 0, errorKind: 'timeout' });
    });

    apiMocks.testResourceUpstreamKey.mockRejectedValueOnce(
      new ApiError({ message: '网络连接失败', status: 0 }),
    );
    await act(async () => {
      const response = await result.current.testKey(key());
      expect(response).toMatchObject({ ok: false, status: 0, errorKind: 'network' });
    });
  });

  it('接口 401/409 等错误回状态码，不触发变更提示', async () => {
    apiMocks.testResourceUpstreamKey.mockRejectedValueOnce(
      new ApiError({ message: '未登录', status: 401 }),
    );
    const refetch = vi.fn();
    const { result } = renderMutations(refetch);
    await act(async () => {
      const response = await result.current.testKey(key());
      expect(response).toMatchObject({ ok: false, status: 401, errorKind: '' });
    });
    expect(refetch).not.toHaveBeenCalled();
    expect(toastMocks.error).not.toHaveBeenCalled();
  });
});

describe('normalizeUpstreamKeysResponse · 有序列表', () => {
  it('保留 sort，忽略 defaultKey/weight/strategy，使用接口 enabledCount', () => {
    const data = normalizeUpstreamKeysResponse({
      strategy: 'rotate',
      max: 10,
      count: 2,
      enabledCount: 1,
      defaultKey: { id: 'default', mask: '****', set: true },
      items: [
        { id: 3, name: '备用', sort: 2, weight: 50, enabled: true },
        { id: 1, name: '密钥 1', sort: 0, enabled: false },
      ],
    });
    expect(data.items[0].sort).toBe(2);
    expect(data.enabledCount).toBe(1);
    expect(data).not.toHaveProperty('defaultKey');
    expect(data.items[0]).not.toHaveProperty('weight');
  });

  it('enabledCount 缺省按 items 统计；空 items 有界', () => {
    const data = normalizeUpstreamKeysResponse({
      max: 10,
      count: 2,
      items: [
        { id: 1, name: '密钥 1', sort: 0, enabled: true },
        { id: 2, name: '备用', sort: 1, enabled: false },
      ],
    });
    expect(data.enabledCount).toBe(1);
    const empty = normalizeUpstreamKeysResponse({ items: [] });
    expect(empty.enabledCount).toBe(0);
    expect(empty.max).toBe(10);
  });
});
