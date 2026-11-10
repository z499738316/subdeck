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
        'flex flex-col items-center justify-center rounded-md border border-danger/40 bg-danger-soft text-center',
        compact ? 'gap-1 px-4 py-5' : 'gap-2 px-6 py-10',
        className,
      )}
    >
      <AlertTriangle aria-hidden className={cn('text-danger', compact ? 'size-5' : 'size-7')} />
      <h3 className={cn('font-semibold text-text', compact ? 'text-body' : 'text-title-sm')}>
        {finalTitle}
      </h3>
      <p className={cn('max-w-[560px] text-muted', compact ? 'text-meta' : 'text-body')}>
        {finalMessage}
      </p>
      {!noRetry && onRetry ? (
        <Button variant="secondary" size={compact ? 'sm' : 'md'} onClick={onRetry} className="mt-1">
          <RefreshCw aria-hidden className="size-3.5" />
          {retryLabel}
        </Button>
      ) : null}
    </div>
  );
}
