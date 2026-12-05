import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ResourceView } from '@/lib/contracts/generated';
import { useResourceEditor } from './use-resource-editor';

const mocks = vi.hoisted(() => ({ updateResource: vi.fn() }));

vi.mock('@/lib/api', () => ({ api: { updateResource: mocks.updateResource } }));

const ID = 7;

function resource(overrides: Partial<ResourceView> = {}): ResourceView {
  return {
    id: ID,
    slug: 'raw-7k2m9q1x',
    name: '演示配置',
    kind: 'raw',
    ruleType: '',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    description: '',
    sourceUrl: '',
    sourceAutoUpdate: false,
    sourceInterval: 3600,
    sourceSyncedAt: '',
    sourceCheckedAt: '',
    sourceError: '',
    ai: null,
    tvbox: null,
    enabled: true,
    revision: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-02T00:00:00.000Z',
    stats: {},
    content: 'demo',
    ...overrides,
  };
}

const reload = vi.fn(async () => undefined);

afterEach(() => {
  mocks.updateResource.mockReset();
  vi.clearAllMocks();
});

describe('useResourceEditor 保存不再提交资源访问密钥', () => {
  it('payload 不含 accessToken / tokenAction，只提交资源内容与表单字段', async () => {
    const current = resource();
    mocks.updateResource.mockResolvedValue({
      data: { resource: { ...current, name: '新名字', content: 'next' }, warnings: [] },
    });
    const { result } = renderHook(() => useResourceEditor(current, reload));

    act(() => result.current.patch({ name: '新名字' }));
    act(() => result.current.setContent('next'));

    let saved = false;
    await act(async () => {
      saved = await result.current.save();
    });

    expect(saved).toBe(true);
    expect(mocks.updateResource).toHaveBeenCalledTimes(1);
    const payload = mocks.updateResource.mock.calls[0][1] as Record<string, unknown>;
    expect(payload.content).toBe('next');
    expect(payload.name).toBe('新名字');
    expect(payload).not.toHaveProperty('accessToken');
    expect(payload).not.toHaveProperty('tokenAction');
    expect(payload).not.toHaveProperty('hasStoredToken');
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  });

  it('不暴露资源密钥状态字段', () => {
    const current = resource();
    const { result } = renderHook(() => useResourceEditor(current, reload));
    expect('hasStoredToken' in result.current).toBe(false);
    expect('oneTimeToken' in result.current).toBe(false);
    expect('dismissOneTimeToken' in result.current).toBe(false);
  });

  it('表单校验失败时不发请求', async () => {
    const current = resource();
    const { result } = renderHook(() => useResourceEditor(current, reload));
    act(() => result.current.patch({ name: '' }));

    let saved = true;
    await act(async () => {
      saved = await result.current.save();
    });

    expect(saved).toBe(false);
    expect(mocks.updateResource).not.toHaveBeenCalled();
    expect(result.current.fieldErrors.name).toBe('名称不能为空');
  });
});
