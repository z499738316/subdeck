/*
 * 聚合公开链接复制：3.0 起所有链接由服务端生成（`POST /aggregates/:id/links`）。
 * 明文只存在于点击时的局部变量，不进 Query 缓存、storage 或 URL；
 * 仍复用共享 `ProtectedCopyButton` 的交互（受保护链接二次确认、敏感剪贴板）。
 */
import * as React from 'react';
import type { AggregateLinkRequest } from '@/lib/contracts/generated';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { copyText } from '@/lib/copy';
import { toast } from '@/lib/toast';
import type { ProtectedCopyController } from '@/components/common/use-protected-copy';
import type { Aggregate } from './aggregate-types';

export interface AggregateLinkCopyOptions {
  /** 链接请求参数（格式/选项）；变化后点击时才重新生成。 */
  request?: AggregateLinkRequest;
  disabledReason?: string;
  /** 受保护模式（有启用密钥）；缺省按 `hasAccessToken`。 */
  protected?: boolean;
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

/** 服务端生成链接并复制；返回错误文案，空串表示成功/已取消。 */
async function copyGeneratedLink(
  aggregate: Aggregate,
  request: AggregateLinkRequest,
  mountedRef: { current: boolean },
): Promise<string> {
  const link = await api.aggregateLink(aggregate.id, request);
  if (!mountedRef.current) return '';
  const result = await copyText(link.data.url, { sensitive: link.data.hasAccessToken });
  if (!mountedRef.current) return '';
  if (result.ok) {
    toast.success('已复制');
    return '';
  }
  toast.error(result.reason);
  return result.reason;
}

export function useAggregateLinkCopy(
  aggregate: Aggregate | null | undefined,
  options: AggregateLinkCopyOptions = {},
): ProtectedCopyController {
  const reasonId = React.useId();
  const mountedRef = useMountedRef();
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState('');
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const hasToken = options.protected ?? aggregate?.hasAccessToken === true;
  const disabledReason = options.disabledReason ?? (aggregate ? '' : '暂无可复制的链接');

  const runCopy = React.useCallback(async () => {
    if (!aggregate) return;
    setLoading(true);
    setError('');
    try {
      const message = await copyGeneratedLink(aggregate, options.request ?? {}, mountedRef);
      if (mountedRef.current && message) setError(message);
    } catch (err) {
      if (!mountedRef.current) return;
      const message = errorMessage(err);
      setError(message);
      toast.error('生成链接失败', message);
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, [aggregate, mountedRef, options.request]);

  const handlers = useCopyHandlers(runCopy, disabledReason, hasToken, setConfirmOpen, setError);
  const visibleReason = disabledReason || error || (loading ? '正在生成链接…' : '');
  return {
    loading,
    error,
    protectedMode: hasToken,
    confirmOpen,
    setConfirmOpen,
    ...handlers,
    disabled: Boolean(visibleReason),
    disabledReason: visibleReason,
    reasonId,
    reasonTone: error || disabledReason ? 'warn' : 'muted',
  };
}

function useCopyHandlers(
  runCopy: () => void,
  disabledReason: string,
  hasToken: boolean,
  setConfirmOpen: (open: boolean) => void,
  setError: (message: string) => void,
) {
  return {
    requestCopy: () => {
      if (disabledReason) return;
      if (hasToken) return setConfirmOpen(true);
      runCopy();
    },
    confirmCopy: () => {
      setConfirmOpen(false);
      runCopy();
    },
    retry: () => {
      setError('');
      runCopy();
    },
  };
}
