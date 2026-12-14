import * as React from 'react';
import { copyText } from '@/lib/copy';
import { toast } from '@/lib/toast';

const READ_ERROR = '无法读取访问密钥；请重试或先轮换';
const LOADING_TEXT = '正在读取密钥…';

// 同一对象并发去重；失败后用户点“重试”会发起新的一次动作。
const inflight = new Map<string, Promise<void>>();

function refreshOnce(objectKey: string, refresh: () => Promise<void>): Promise<void> {
  const existing = inflight.get(objectKey);
  if (existing) return existing;
  const task = refresh().finally(() => inflight.delete(objectKey));
  inflight.set(objectKey, task);
  return task;
}

export interface UseProtectedCopyOptions {
  objectKey: string;
  getToken: () => string | null;
  refresh: () => Promise<void>;
  buildUrl: (token: string | null) => string;
  hasToken?: boolean;
  disabledReason?: string;
  autoEnsure?: boolean;
  onCopied?: () => void;
}

export interface ProtectedCopyController {
  loading: boolean;
  error: string;
  protectedMode: boolean;
  confirmOpen: boolean;
  setConfirmOpen: (open: boolean) => void;
  requestCopy: () => void;
  confirmCopy: () => void;
  retry: () => void;
  disabled: boolean;
  disabledReason: string;
  reasonId: string;
  reasonTone: 'muted' | 'warn';
}

type Setter<T> = (value: T) => void;

interface Setters {
  setLoading: Setter<boolean>;
  setError: Setter<string>;
  setProtectedMode: Setter<boolean>;
  setConfirmOpen: Setter<boolean>;
}

function useMountedRef() {
  const ref = React.useRef(true);
  React.useEffect(() => {
    ref.current = true;
    return () => {
      ref.current = false;
    };
  }, []);
  return ref;
}

function useEnsureToken(
  objectKey: string,
  getToken: () => string | null,
  refresh: () => Promise<void>,
) {
  const latest = React.useRef({ getToken, refresh });
  latest.current = { getToken, refresh };
  return React.useCallback(async (): Promise<string | null> => {
    const read = latest.current.getToken;
    const known = read();
    if (known) return known;
    await refreshOnce(objectKey, latest.current.refresh);
    return read();
  }, [objectKey]);
}

function useRunCopy(
  buildUrl: (token: string | null) => string,
  onCopied?: () => void,
): (token: string | null) => Promise<void> {
  const mountedRef = useMountedRef();
  const latest = React.useRef({ buildUrl, onCopied });
  latest.current = { buildUrl, onCopied };
  return React.useCallback(
    async (token: string | null) => {
      // 受保护链接不进入 DOM 降级通道；公开地址仍允许 textarea 兜底。
      const result = await copyText(latest.current.buildUrl(token), {
        sensitive: Boolean(token),
      });
      if (!mountedRef.current) return;
      if (!result.ok) {
        toast.error(result.reason);
        return;
      }
      toast.success('已复制');
      latest.current.onCopied?.();
    },
    [mountedRef],
  );
}

function useAutoEnsure(options: {
  autoEnsure?: boolean;
  hasToken?: boolean;
  getToken: () => string | null;
  ensureToken: () => Promise<string | null>;
  mountedRef: React.RefObject<boolean>;
  setLoading: Setter<boolean>;
  setError: Setter<string>;
  setProtectedMode: Setter<boolean>;
}) {
  const started = React.useRef(false);
  const { autoEnsure, hasToken, getToken, ensureToken, mountedRef } = options;
  React.useEffect(() => {
    if (!autoEnsure || started.current) return;
    if (hasToken === false || getToken()) return;
    started.current = true;
    void (async () => {
      options.setLoading(true);
      options.setError('');
      try {
        const token = await ensureToken();
        if (!mountedRef.current) return;
        if (token) options.setProtectedMode(true);
        else if (hasToken === true) options.setError(READ_ERROR);
      } catch {
        if (mountedRef.current) options.setError(READ_ERROR);
      } finally {
        if (mountedRef.current) options.setLoading(false);
      }
    })();
  }, [autoEnsure, ensureToken, getToken, hasToken, mountedRef, options]);
}

async function requestProtectedCopy(
  getToken: () => string | null,
  hasToken: boolean | undefined,
  ensureToken: () => Promise<string | null>,
  runCopy: (token: string | null) => Promise<void>,
  mountedRef: React.RefObject<boolean>,
  setters: Setters,
) {
  const token = getToken();
  if (token) {
    setters.setError('');
    setters.setProtectedMode(true);
    setters.setConfirmOpen(true);
    return;
  }
  if (hasToken === false) {
    setters.setProtectedMode(false);
    await runCopy(null);
    return;
  }
  setters.setLoading(true);
  setters.setError('');
  try {
    const next = await ensureToken();
    if (!mountedRef.current) return;
    if (next) {
      setters.setProtectedMode(true);
      setters.setConfirmOpen(true);
    } else if (hasToken === true) {
      setters.setError(READ_ERROR);
    } else {
      setters.setProtectedMode(false);
      await runCopy(null);
    }
  } catch {
    if (mountedRef.current) setters.setError(READ_ERROR);
  } finally {
    if (mountedRef.current) setters.setLoading(false);
  }
}

export function useProtectedCopy(options: UseProtectedCopyOptions): ProtectedCopyController {
  const { objectKey, getToken, refresh, buildUrl, hasToken, disabledReason } = options;
  const reasonId = React.useId();
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState('');
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const [protectedMode, setProtectedMode] = React.useState(
    hasToken === true || Boolean(getToken()),
  );
  // 清除密钥后列表会重新取数（hasToken 变 false），按钮文案必须同步回“公开地址”；
  // 否则卡片残留“复制受保护链接”，与实际可复制内容不一致（SEC-12）。
  React.useEffect(() => {
    if (hasToken === false) setProtectedMode(false);
    else if (hasToken === true) setProtectedMode(true);
  }, [hasToken]);
  const mountedRef = useMountedRef();
  const ensureToken = useEnsureToken(objectKey, getToken, refresh);
  const runCopy = useRunCopy(buildUrl, options.onCopied);
  useAutoEnsure({ ...options, ensureToken, mountedRef, setLoading, setError, setProtectedMode });
  const setters = { setLoading, setError, setProtectedMode, setConfirmOpen };

  const requestCopy = () => {
    if (disabledReason) return;
    void requestProtectedCopy(getToken, hasToken, ensureToken, runCopy, mountedRef, setters);
  };

  const confirmCopy = () => {
    setConfirmOpen(false);
    const token = getToken();
    if (!token) {
      setError(READ_ERROR);
      return;
    }
    void runCopy(token);
  };

  const retry = () => {
    setError('');
    requestCopy();
  };

  const visibleReason = disabledReason || error || (loading ? LOADING_TEXT : '');
  return {
    loading,
    error,
    protectedMode,
    confirmOpen,
    setConfirmOpen,
    requestCopy,
    confirmCopy,
    retry,
    disabled: Boolean(visibleReason),
    disabledReason: visibleReason,
    reasonId,
    reasonTone: error || disabledReason ? 'warn' : 'muted',
  };
}
