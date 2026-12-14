/*
 * AI 聚合接入弹窗的鉴权行操作：复制访问密钥 + 复制完整链接。
 * 3.0 起访问密钥不再随聚合详情下发：复制密钥按需生成一次含 token 的公开链接，
 * 从链接中取出 token 后只保存在 ref 中，确认后写入剪贴板（sensitive），不进入 DOM/日志。
 */
import { useRef, useState } from 'react';
import { Copy } from 'lucide-react';
import { api } from '@/lib/api';
import { copyText } from '@/lib/copy';
import { toast } from '@/lib/toast';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { ProtectedCopyButton } from '@/components/common/copy-button';
import type { ProtectedCopyController } from '@/components/common/use-protected-copy';
import type { Aggregate } from './aggregate-types';
import { aggregateHasEnabledKey } from './aggregate-token';

const COPY_DISABLED = '启用后可复制';
const NO_ENABLED_KEY = '没有启用的密钥';
const TOKEN_READ_ERROR = '无法读取访问密钥；请重试或先轮换密钥';

function tokenFromUrl(url: string): string {
  try {
    return new URL(url, window.location.origin).searchParams.get('token') || '';
  } catch {
    return '';
  }
}

async function readAccessToken(aggregate: Aggregate): Promise<string> {
  try {
    const link = await api.aggregateLink(aggregate.id, {});
    return tokenFromUrl(link.data.url);
  } catch {
    return '';
  }
}

function useTokenCopy(aggregate: Aggregate) {
  const [loading, setLoading] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const tokenRef = useRef('');
  const disabled = !aggregate.enabled;
  const unavailable = !aggregateHasEnabledKey(aggregate);

  const requestCopy = async () => {
    if (disabled || unavailable || loading) return;
    setLoading(true);
    try {
      const token = await readAccessToken(aggregate);
      if (!token) {
        toast.warn(TOKEN_READ_ERROR);
        return;
      }
      tokenRef.current = token;
      setConfirmOpen(true);
    } finally {
      setLoading(false);
    }
  };

  const confirmCopy = async () => {
    const token = tokenRef.current;
    tokenRef.current = '';
    setConfirmOpen(false);
    if (!token) {
      toast.warn(TOKEN_READ_ERROR);
      return;
    }
    const result = await copyText(token, { sensitive: true });
    if (result.ok) toast.success('复制成功');
    else toast.error(result.reason);
  };

  return {
    loading,
    confirmOpen,
    setConfirmOpen,
    clearToken: () => {
      tokenRef.current = '';
    },
    disabled,
    unavailable,
    requestCopy,
    confirmCopy,
  };
}

/** 独立复制访问密钥：与完整链接分离，只把明文写进剪贴板。 */
function CopyTokenButton({ aggregate }: { aggregate: Aggregate }) {
  const copy = useTokenCopy(aggregate);
  const title = copy.disabled ? COPY_DISABLED : copy.unavailable ? NO_ENABLED_KEY : undefined;

  return (
    <>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        data-testid="action-copy-ai-token"
        aria-label="复制密钥"
        title={title}
        disabled={copy.disabled || copy.unavailable}
        loading={copy.loading}
        loadingLabel="读取中…"
        onClick={() => void copy.requestCopy()}
      >
        <Copy aria-hidden className="size-4" />
        复制密钥
      </Button>
      <ConfirmDialog
        open={copy.confirmOpen}
        onOpenChange={(open) => {
          copy.setConfirmOpen(open);
          if (!open) copy.clearToken();
        }}
        title="复制访问密钥？"
        description="密钥可直接访问该聚合，请勿公开分享；完整值只写入剪贴板。"
        confirmLabel="复制密钥"
        onConfirm={() => void copy.confirmCopy()}
      />
    </>
  );
}

export function AuthActions({
  aggregate,
  copy,
}: {
  aggregate: Aggregate;
  copy: ProtectedCopyController;
}) {
  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      <CopyTokenButton aggregate={aggregate} />
      <ProtectedCopyButton
        copy={copy}
        protectedLabel="复制完整链接"
        publicLabel="复制链接"
        variant="secondary"
        size="sm"
      />
    </div>
  );
}
