import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ResourceView } from '@/lib/contracts/generated';
import { toast } from '@/lib/toast';
import { useSourceSync } from './use-source-sync';

const apiMocks = vi.hoisted(() => ({ syncResource: vi.fn() }));

vi.mock('@/lib/api', () => ({ api: apiMocks }));
vi.mock('@/lib/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

const resource = { id: 7, revision: 3 } as unknown as ResourceView;

beforeEach(() => {
  vi.clearAllMocks();
  apiMocks.syncResource.mockResolvedValue({ data: { changed: true } });
});

describe('useSourceSync', () => {
  it('同步请求的 revision 走 If-Match 第三参，body 不携带表单值', async () => {
    const onSynced = vi.fn(async () => undefined);
    const { result } = renderHook(() => useSourceSync(resource, onSynced));

    await act(async () => {
      await result.current.run();
    });

    expect(apiMocks.syncResource).toHaveBeenCalledTimes(1);
    expect(apiMocks.syncResource).toHaveBeenCalledWith(7, undefined, 3);
    expect(toast.success).toHaveBeenCalledWith('来源已同步并生成新版本');
    expect(onSynced).toHaveBeenCalledTimes(1);
  });

  it('内容无变化时提示检查完成', async () => {
    apiMocks.syncResource.mockResolvedValue({ data: { changed: false } });
    const { result } = renderHook(() =>
      useSourceSync(
        resource,
        vi.fn(async () => undefined),
      ),
    );

    await act(async () => {
      await result.current.run();
    });

    expect(apiMocks.syncResource).toHaveBeenCalledWith(7, undefined, 3);
    expect(toast.success).toHaveBeenCalledWith('来源已检查，内容无变化');
  });
});
