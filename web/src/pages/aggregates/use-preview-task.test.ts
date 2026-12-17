import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { usePreviewTask } from './use-preview-task';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('usePreviewTask 请求序号隔离（R4）', () => {
  it('只接受最新请求结果，旧请求完成或失败都被忽略', async () => {
    const { result } = renderHook(() => usePreviewTask<number>('a'));
    const first = deferred<number>();
    const second = deferred<number>();
    act(() => {
      void result.current.run(() => first.promise);
    });
    expect(result.current.busy).toBe(true);
    act(() => {
      void result.current.run(() => second.promise);
    });
    await act(async () => {
      second.resolve(2);
      await Promise.resolve();
    });
    expect(result.current).toMatchObject({ result: 2, error: null, busy: false });

    await act(async () => {
      first.resolve(1);
      await Promise.resolve();
    });
    expect(result.current.result).toBe(2);
  });

  it('resetKey 变化清空旧结果并忽略在途响应', async () => {
    const first = deferred<number>();
    const { result, rerender } = renderHook(({ key }) => usePreviewTask<number>(key), {
      initialProps: { key: 'a' },
    });
    act(() => {
      void result.current.run(() => first.promise);
    });
    rerender({ key: 'b' });
    expect(result.current).toMatchObject({ result: null, error: null, busy: false });

    await act(async () => {
      first.resolve(9);
      await Promise.resolve();
    });
    expect(result.current.result).toBeNull();
  });
});
