import { useCallback, useEffect, useRef, useState } from 'react';

interface PreviewState<T> {
  key: string;
  result: T | null;
  error: unknown;
  busy: boolean;
}

export interface PreviewTask<T> {
  result: T | null;
  error: unknown;
  busy: boolean;
  run: (task: () => Promise<T>) => Promise<void>;
}

/**
 * R4 预览请求隔离：递增序号只允许最新请求写结果/错误；
 * `resetKey`（聚合 id 或输入）变化时立即失效旧请求并清空旧结果、错误与 loading。
 */
export function usePreviewTask<T>(resetKey: string): PreviewTask<T> {
  const seqRef = useRef(0);
  const [state, setState] = useState<PreviewState<T>>({
    key: resetKey,
    result: null,
    error: null,
    busy: false,
  });

  useEffect(() => {
    seqRef.current += 1;
    setState({ key: resetKey, result: null, error: null, busy: false });
    return () => {
      seqRef.current += 1;
    };
  }, [resetKey]);

  const run = useCallback(
    async (task: () => Promise<T>) => {
      const seq = ++seqRef.current;
      setState({ key: resetKey, result: null, error: null, busy: true });
      try {
        const result = await task();
        if (seqRef.current !== seq) return;
        setState({ key: resetKey, result, error: null, busy: false });
      } catch (error) {
        if (seqRef.current !== seq) return;
        setState({ key: resetKey, result: null, error, busy: false });
      }
    },
    [resetKey],
  );

  if (state.key !== resetKey) {
    return { result: null, error: null, busy: false, run };
  }
  return { result: state.result, error: state.error, busy: state.busy, run };
}
