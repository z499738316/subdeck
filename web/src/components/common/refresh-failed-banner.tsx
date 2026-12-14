import { InlineError } from './inline-error';

/** 后台刷新失败但已有缓存数据：保留列表，只提示数据可能过期。 */
export function RefreshFailedBanner({
  message,
  onRetry,
  testId,
}: {
  message: string;
  onRetry: () => void;
  testId: string;
}) {
  return (
    <div className="mb-4">
      <InlineError message={message} onRetry={onRetry} testId={testId} />
    </div>
  );
}
