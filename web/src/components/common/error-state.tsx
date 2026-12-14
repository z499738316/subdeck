import { AlertTriangle, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { errorMessage, errorTitle } from '@/lib/errors';
import { cn } from '@/lib/utils';

export interface ErrorStateProps {
  title?: string;
  message?: string;
  error?: unknown;
  onRetry?: () => void;
  retryLabel?: string;
  /** 可选：重试按钮的 data-testid（历史对话框等需要稳定测试锚点）。 */
  retryTestId?: string;
  compact?: boolean;
  noRetry?: boolean;
  className?: string;
}

export function ErrorState({
  title,
  message,
  error,
  onRetry,
  retryLabel = '重试',
  retryTestId,
  compact,
  noRetry,
  className,
}: ErrorStateProps) {
  const finalTitle = title || (error ? errorTitle(error) : '加载失败');
  const finalMessage = message || (error ? errorMessage(error) : '请稍后重试。');
  return (
    <div
      role="alert"
      className={cn(
        'flex flex-col items-center justify-center rounded-lg border border-danger/40 bg-danger-soft text-center',
        compact ? 'gap-1 px-4 py-5' : 'gap-3 px-6 py-10',
        className,
      )}
    >
      <span
        aria-hidden
        className={cn(
          'flex items-center justify-center rounded-md border border-danger/30 bg-surface text-danger',
          compact ? 'size-8' : 'size-12',
        )}
      >
        <AlertTriangle className={compact ? 'size-4' : 'size-6'} />
      </span>
      <h3 className={cn('font-semibold text-text', compact ? 'text-body' : 'text-xl')}>
        {finalTitle}
      </h3>
      <p className={cn('max-w-[560px] text-muted', compact ? 'text-meta' : 'text-body')}>
        {finalMessage}
      </p>
      {!noRetry && onRetry ? (
        <Button
          variant="secondary"
          size={compact ? 'sm' : 'md'}
          onClick={onRetry}
          data-testid={retryTestId}
          className={compact ? 'mt-1' : 'mt-1 h-10 max-lg:h-11'}
        >
          <RefreshCw aria-hidden className="size-4" />
          {retryLabel}
        </Button>
      ) : null}
    </div>
  );
}
