/**
 * 产出段的三态列表主体（Phase 3 批 3，02-ui §4.1.4）：加载骨架 / 空态 / 失败重试 /
 * 条目 / 「N 个产出均停用」行 / 「查看全部」与「显示其余」。
 * hidden = 总数 − 可见数（含停用，S5 口径）；总数 0 才是空态。
 */
import * as React from 'react';
import { InlineError } from '@/components/common/inline-error';
import { OutputRow } from './output-item';
import type { OutputListItem } from './use-outputs';

export interface OutputListBodyProps {
  isLoading: boolean;
  isError: boolean;
  full: boolean;
  shown: OutputListItem[];
  hidden: number;
  total: number;
  enabledCount: number;
  visibleCount: number;
  orderedCount: number;
  onRetry(): void;
  onOpenDetail(item: OutputListItem, entry: HTMLElement | null): void;
  onToggleRequest(item: OutputListItem, next: boolean): void;
  onExpandFull(): void;
  onShowMore(): void;
}

function SkeletonRows(): React.ReactElement {
  return (
    <div role="status" aria-busy="true" data-testid="output-skeleton" className="space-y-1">
      {[0, 1, 2].map((index) => (
        <div key={index} className="space-y-1 py-1.5">
          <div className="sd-skeleton h-5 w-3/4" />
          <div className="sd-skeleton h-4 w-1/2" />
        </div>
      ))}
    </div>
  );
}

function EmptyOutputs(): React.ReactElement {
  return (
    <div className="py-2">
      <p className="text-meta text-muted">还没有产出</p>
      <p className="text-meta text-dim">在对话里描述即可创建</p>
    </div>
  );
}

function ViewAllRow({
  hidden,
  total,
  onExpandFull,
}: {
  hidden: number;
  total: number;
  onExpandFull(): void;
}): React.ReactElement {
  return (
    <button
      type="button"
      data-testid="output-view-all"
      aria-label={`查看全部 ${total} 个产出`}
      className="mt-1 flex min-h-[40px] w-full items-center justify-between rounded-sm px-2 text-meta text-muted hover:bg-surface-hover"
      onClick={onExpandFull}
    >
      <span>另有 {hidden} 个</span>
      <span aria-hidden>查看全部 {total} 个 →</span>
    </button>
  );
}

function OutputRows({
  isLoading,
  isError,
  full,
  shown,
  total,
  enabledCount,
  onRetry,
  onOpenDetail,
  onToggleRequest,
}: Pick<
  OutputListBodyProps,
  | 'isLoading'
  | 'isError'
  | 'full'
  | 'shown'
  | 'total'
  | 'enabledCount'
  | 'onRetry'
  | 'onOpenDetail'
  | 'onToggleRequest'
>): React.ReactElement {
  if (isLoading) return <SkeletonRows />;
  if (isError)
    return <InlineError message="产出读取失败" onRetry={onRetry} testId="output-error" />;
  if (total === 0) return <EmptyOutputs />;
  const allDisabled = !full && enabledCount === 0;
  return (
    <>
      {allDisabled ? (
        <p className="px-2 py-1 text-meta text-muted" data-testid="output-all-disabled">
          {total} 个产出均停用
        </p>
      ) : null}
      {shown.map((item) => (
        <OutputRow
          key={item.id}
          item={item}
          full={full}
          onOpenDetail={onOpenDetail}
          onToggleRequest={onToggleRequest}
        />
      ))}
    </>
  );
}

export function OutputListBody({
  isLoading,
  isError,
  full,
  shown,
  hidden,
  total,
  enabledCount,
  visibleCount,
  orderedCount,
  onRetry,
  onOpenDetail,
  onToggleRequest,
  onExpandFull,
  onShowMore,
}: OutputListBodyProps): React.ReactElement {
  return (
    <>
      <div className="mt-2 space-y-1">
        <OutputRows
          isLoading={isLoading}
          isError={isError}
          full={full}
          shown={shown}
          total={total}
          enabledCount={enabledCount}
          onRetry={onRetry}
          onOpenDetail={onOpenDetail}
          onToggleRequest={onToggleRequest}
        />
      </div>
      {!isLoading && !isError && !full && hidden > 0 ? (
        <ViewAllRow hidden={hidden} total={total} onExpandFull={onExpandFull} />
      ) : null}
      {!isLoading && !isError && full && orderedCount > visibleCount ? (
        <button
          type="button"
          className="mt-1 flex min-h-[40px] w-full items-center justify-center rounded-sm text-meta text-muted hover:bg-surface-hover"
          onClick={onShowMore}
        >
          显示其余 {orderedCount - visibleCount} 个
        </button>
      ) : null}
    </>
  );
}
