import * as React from 'react';
import { RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ErrorState } from '@/components/common/error-state';
import { LoadingState } from '@/components/common/loading-state';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { formatNumber } from '@/lib/format';
import { toast } from '@/lib/toast';
import { useBookSourceDetail } from './use-book-source-data';
import { BookSourceDetailTabs } from './book-source-detail-body';

function detailDialogFooter({
  checking,
  limited,
  retrySeconds,
  recheckDisabled,
  onRecheck,
  onClose,
}: {
  checking: boolean;
  limited: boolean;
  retrySeconds: number;
  recheckDisabled: boolean | undefined;
  onRecheck: () => void;
  onClose: () => void;
}) {
  return (
    <DialogFooter>
      <div className="mr-auto flex flex-wrap items-center gap-2">
        <Button
          variant="primary"
          size="sm"
          loading={checking}
          disabled={recheckDisabled}
          onClick={onRecheck}
          data-testid="action-recheck-book-source"
        >
          <RefreshCw aria-hidden className="size-3.5" />
          单条复检
        </Button>
        {limited ? (
          <span className="text-meta text-warn">约 {formatNumber(retrySeconds)} 秒后可复检</span>
        ) : null}
      </div>
      <Button variant="secondary" onClick={onClose}>
        关闭
      </Button>
    </DialogFooter>
  );
}

export function BookSourceDetailDialog({
  open,
  onOpenChange,
  hash,
  onRechecked,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  hash: string | null;
  onRechecked?: () => void;
}) {
  const detail = useBookSourceDetail(open ? hash : null);
  const [checking, setChecking] = React.useState(false);
  const recheck = async () => {
    if (!hash) return;
    setChecking(true);
    try {
      await api.checkBookSource(hash);
      toast.success('单条复检已完成');
      await detail.refetch();
      onRechecked?.();
    } catch (error) {
      toast.error('复检失败', errorMessage(error));
    } finally {
      setChecking(false);
    }
  };
  const item = detail.data;
  const limited = Boolean(item?.singleRateLimit?.limited);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="xl" className="max-w-[1080px]" data-testid="dialog-book-source-detail">
        <DialogHeader>
          <DialogTitle>{item?.name || '书源详情'}</DialogTitle>
          <DialogDescription>
            单条复检与最近 10 次结果；同一书源 5 分钟内只能复检一次。
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="flex min-h-0 flex-col gap-3">
          {detail.isPending ? <LoadingState variant="table" rows={8} /> : null}
          {detail.isError ? (
            <ErrorState error={detail.error} compact onRetry={() => void detail.refetch()} />
          ) : null}
          {item ? <BookSourceDetailTabs item={item} /> : null}
        </DialogBody>
        {detailDialogFooter({
          checking,
          limited,
          retrySeconds: item?.singleRateLimit?.retryAfterSeconds ?? 0,
          recheckDisabled: limited || item?.disabled || Boolean(item?.status === 'disabled'),
          onRecheck: () => void recheck(),
          onClose: () => onOpenChange(false),
        })}
      </DialogContent>
    </Dialog>
  );
}
