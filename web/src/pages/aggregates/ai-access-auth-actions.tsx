/*
 * AI 聚合接入弹窗的鉴权行操作：单独复制访问密钥 + 复制完整链接。
 * 密钥只从内存 secretVault 读取（缺失时按 id 拉取聚合，由 sanitize 写入），
 * 明文不进入 DOM/日志；复制前二次确认，剪贴板写入走 sensitive 模式。
 */
import { useState } from 'react';
import { Copy } from 'lucide-react';
import type { Aggregate } from '@/lib/api-types';
import { api } from '@/lib/api';
import { copyText } from '@/lib/copy';
import { aggregateSecretKey, secretVault } from '@/lib/secret-vault';
import { toast } from '@/lib/toast';
import { Button } from '@/components/ui/button';
import { ProtectedCopyButton } from '@/components/common/copy-button';
import type { ProtectedCopyController } from '@/components/common/use-protected-copy';
import { ConfirmDialog } from '@/components/common/confirm-dialog';

const COPY_DISABLED = '启用后可复制';
const TOKEN_READ_ERROR = '无法读取访问密钥；请重试或先轮换密钥';

async function readAggregateToken(aggregate: Aggregate): Promise<string | null> {
  const key = aggregateSecretKey(aggregate.id);
  const known = secretVault.get(key);
  if (known) return known;
  try {
    await api.aggregate(aggregate.id);
  } catch {
    return null;
  }
  return secretVault.get(key);
}

/** 独立复制访问密钥：与完整链接分离，只把明文写进剪贴板。 */
function CopyTokenButton({ aggregate }: { aggregate: Aggregate }) {
  const [loading, setLoading] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const disabled = !aggregate.enabled;

  const requestCopy = async () => {
    if (disabled || loading) return;
    setLoading(true);
    try {
      const token = await readAggregateToken(aggregate);
      if (token) setConfirmOpen(true);
      else toast.warn(TOKEN_READ_ERROR);
    } finally {
      setLoading(false);
    }
  };

  const confirmCopy = async () => {
    setConfirmOpen(false);
    const token = secretVault.get(aggregateSecretKey(aggregate.id));
    if (!token) {
      toast.warn(TOKEN_READ_ERROR);
      return;
    }
    const result = await copyText(token, { sensitive: true });
    if (result.ok) toast.success('已复制访问密钥');
    else toast.error(result.reason);
  };

  return (
    <>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        data-testid="action-copy-ai-token"
        aria-label="复制密钥"
        title={disabled ? COPY_DISABLED : undefined}
        disabled={disabled}
        loading={loading}
        loadingLabel="读取中…"
        onClick={() => void requestCopy()}
      >
        <Copy aria-hidden className="size-4" />
        复制密钥
      </Button>
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title="复制访问密钥？"
        description="密钥可直接访问该聚合，请勿公开分享；完整值只写入剪贴板。"
        confirmLabel="复制密钥"
        onConfirm={() => void confirmCopy()}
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
