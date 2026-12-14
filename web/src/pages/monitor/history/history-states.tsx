import { History } from 'lucide-react';
import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';

/** 历史对话框四态：加载骨架 / 未启用 / 空 / 错误。成功态由各对话框渲染。 */

function SkeletonPanel() {
  return (
    <div className="sd-panel min-w-0 p-6 max-md:p-4" aria-hidden>
      <div className="mb-3 h-4 w-24 rounded-xs bg-surface-active" />
      <div className="h-[180px] rounded-sm bg-surface-sunken" />
    </div>
  );
}

export function HistoryLoading() {
  return (
    <div
      data-testid="history-loading"
      role="status"
      aria-busy="true"
      aria-label="正在加载历史"
      className="grid grid-cols-1 gap-4 min-[900px]:grid-cols-2"
    >
      <span className="sr-only">正在加载历史…</span>
      {Array.from({ length: 4 }).map((_, index) => (
        <SkeletonPanel key={index} />
      ))}
    </div>
  );
}

export function HistoryDisabled() {
  return (
    <div
      data-testid="history-disabled"
      data-enabled="false"
      className="sd-panel mx-auto flex max-w-[560px] flex-col items-center gap-1 px-6 py-10 text-center"
    >
      <span
        aria-hidden
        className="mb-2 flex size-12 items-center justify-center rounded-md border border-border-soft bg-surface-sunken text-dim"
      >
        <History className="size-6" />
      </span>
      <h3 className="font-semibold text-body text-text-soft">长期历史未启用</h3>
      <p className="text-meta text-muted">启用 VictoriaMetrics 后可查看长期趋势。</p>
    </div>
  );
}

export function HistoryEmpty({ kind }: { kind: 'host' | 'service' }) {
  return (
    <div className="flex min-h-[280px] items-center justify-center">
      <EmptyState
        testId="history-empty"
        icon={<History aria-hidden />}
        title="暂无历史数据"
        description={
          kind === 'host'
            ? '历史从启用后开始记录，等待下一次上报。'
            : '历史从启用后开始记录，等待下一次探测。'
        }
      />
    </div>
  );
}

export function HistoryError({ onRetry }: { onRetry: () => void }) {
  return (
    <div data-testid="history-error" className="flex min-h-[280px] items-center justify-center">
      <ErrorState
        title="长期历史暂不可用"
        message="长期历史服务暂时无法连接，稍后重试。"
        onRetry={onRetry}
        retryLabel="重试"
        retryTestId="history-retry"
        className="w-full max-w-[560px]"
      />
    </div>
  );
}
