import { AlertTriangle, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { formatHostDateTime } from './hosts-model';

/** 刷新失败但仍有旧数据：保留数据 + warn 横幅 + 重试 + 最后成功时间。 */
export function HostsRefreshBanner({
  lastSuccessAt,
  retrying,
  onRetry,
}: {
  lastSuccessAt: Date | null;
  retrying: boolean;
  onRetry: () => void;
}) {
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="hosts-refresh-banner"
      className="flex flex-wrap items-center gap-2 rounded-md border border-warn/40 bg-warn-soft px-4 py-2.5 text-body text-warn"
    >
      <AlertTriangle aria-hidden className="size-4 shrink-0" />
      <span className="min-w-0 flex-1">刷新失败，数据可能不是最新</span>
      {lastSuccessAt ? (
        <span className="text-hint text-dim">
          上次成功 {formatHostDateTime(lastSuccessAt.toISOString())}
        </span>
      ) : null}
      <Button
        variant="secondary"
        onClick={onRetry}
        loading={retrying}
        loadingLabel="重试"
        className="h-8 shrink-0 gap-1.5 max-md:h-10"
      >
        <RefreshCw aria-hidden className="size-4" />
        重试
      </Button>
    </div>
  );
}
