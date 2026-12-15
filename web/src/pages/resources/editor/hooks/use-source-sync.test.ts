import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ResourceView } from '@/lib/contracts/generated';
import { ApiError } from '@/lib/errors';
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
    expect(toast.success).toHaveBeenCalledWith('来源同步完成', '内容有变化，生成新版本');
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
    expect(toast.success).toHaveBeenCalledWith('来源同步完成', '内容无变化');
  });

  it('422 优先字段消息，多条以「；」连接并保留行内与 toast 错误', async () => {
    apiMocks.syncResource.mockRejectedValue(
      new ApiError({
        message: '请求参数校验未通过',
        status: 422,
        code: 'validation_failed',
        fieldErrors: [
          { path: 'body.content', message: '来源内容格式不合法' },
          { path: 'body.url', message: '来源地址不可用' },
        ],
      }),
    );
    const onSynced = vi.fn(async () => undefined);
    const { result } = renderHook(() => useSourceSync(resource, onSynced));

    await act(async () => {
      await result.current.run();
    });

    expect(result.current.error).toBe('来源内容格式不合法；来源地址不可用');
    expect(toast.error).toHaveBeenCalledWith('同步失败', '来源内容格式不合法；来源地址不可用');
    expect(onSynced).not.toHaveBeenCalled();
  });
});
