import { AlertTriangle } from 'lucide-react';
import { Button } from '@/components/ui/button';

/** 局部数据源错误：一行提示 + 重试，不遮住另一数据源的卡片（2.4.0 AC-M8）。 */
export function InlineError({
  message,
  onRetry,
  testId,
}: {
  message: string;
  onRetry: () => void;
  testId?: string;
}) {
  return (
    <div
      role="alert"
      data-testid={testId}
      className="flex flex-wrap items-center gap-2 rounded-sm border border-danger bg-danger-soft px-3 py-2 text-label text-danger"
    >
      <AlertTriangle aria-hidden className="size-4 shrink-0" />
      <span className="min-w-0 flex-1">{message}</span>
      <Button variant="danger-outline" size="sm" onClick={onRetry}>
        重试
      </Button>
    </div>
  );
}
