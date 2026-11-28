import { LoadingState } from '@/components/common/loading-state';
import { ErrorState } from '@/components/common/error-state';

/**
 * 1b 编辑器加载/错误态（02-ui §3.1.3）：页头骨架 + 分区骨架，不是空白页；
 * 错误态提供重试与返回列表，位置与页面编辑器一致。
 */
export function ResourceEditorLoading({
  label = '正在加载资源',
  variant = 'page',
}: {
  label?: string;
  variant?: 'page' | 'sheet';
}) {
  return (
    <div
      className="flex flex-col gap-3"
      role="status"
      aria-busy="true"
      aria-label={label}
      data-testid="editor-loading"
    >
      {variant === 'page' ? <LoadingState variant="line" /> : null}
      <LoadingState variant="form" rows={4} />
      {variant === 'page' ? <LoadingState variant="table" rows={6} /> : null}
    </div>
  );
}

export function ResourceEditorErrorState({
  title = '资源读取失败',
  error,
  message,
  onRetry,
  retryLabel = '重试',
}: {
  title?: string;
  error?: unknown;
  message?: string;
  onRetry: () => void;
  retryLabel?: string;
}) {
  return (
    <div data-testid="editor-error">
      <ErrorState
        title={title}
        error={error}
        message={message}
        onRetry={onRetry}
        retryLabel={retryLabel}
        className="my-8"
      />
    </div>
  );
}
