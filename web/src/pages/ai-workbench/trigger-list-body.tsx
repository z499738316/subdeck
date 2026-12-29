/**
 * 触发器段的三态列表主体（批次 3，02-ui §5.3）：加载骨架 / 空态 / 失败重试 / 条目 /
 * 查看全部与分批按钮。段头与弹窗在 trigger-section.tsx。
 */
import * as React from 'react';
import { InlineError } from '@/components/common/inline-error';
import { TriggerRow } from './trigger-item';
import type { TriggerListItem } from './use-triggers';
import type { TriggerSectionProps } from './trigger-section';

export interface TriggerListBodyProps {
  isLoading: boolean;
  isError: boolean;
  full: boolean;
  shown: TriggerListItem[];
  hidden: number;
  total: number;
  visibleCount: number;
  orderedCount: number;
  onRetry(): void;
  onOpenDetail: TriggerSectionProps['onOpenDetail'];
  onToggleRequest(item: TriggerListItem, next: boolean): void;
  onExpandFull(): void;
  onShowMore(): void;
}

function TriggerRows({
  isLoading,
  isError,
  full,
  shown,
  total,
  onRetry,
  onOpenDetail,
  onToggleRequest,
}: Pick<
  TriggerListBodyProps,
  | 'isLoading'
  | 'isError'
  | 'full'
  | 'shown'
  | 'total'
  | 'onRetry'
  | 'onOpenDetail'
  | 'onToggleRequest'
>): React.ReactElement {
  if (isLoading) {
    return (
      <div role="status" aria-busy="true" className="space-y-1">
        {[0, 1, 2].map((index) => (
          <div key={index} className="space-y-1 py-1.5">
            <div className="sd-skeleton h-5 w-3/4" />
            <div className="sd-skeleton h-4 w-1/2" />
          </div>
        ))}
      </div>
    );
  }
  if (isError) return <InlineError message="触发器读取失败" onRetry={onRetry} />;
  // Phase 3 批 3（S5 同址修复）：仅总数 0 显示空态；全部停用时仍可经「查看全部」到达。
  if (total === 0) {
    return (
      <div className="py-2">
        <p className="text-meta text-muted">还没有触发器</p>
        <p className="text-meta text-dim">在对话里描述即可创建</p>
      </div>
    );
  }
  return (
    <>
      {shown.map((item) => (
        <TriggerRow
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

export function TriggerListBody({
  isLoading,
  isError,
  full,
  shown,
  hidden,
  total,
  visibleCount,
  orderedCount,
  onRetry,
  onOpenDetail,
  onToggleRequest,
  onExpandFull,
  onShowMore,
}: TriggerListBodyProps): React.ReactElement {
  return (
    <>
      <div className="mt-2 space-y-1">
        <TriggerRows
          isLoading={isLoading}
          isError={isError}
          full={full}
          shown={shown}
          total={total}
          onRetry={onRetry}
          onOpenDetail={onOpenDetail}
          onToggleRequest={onToggleRequest}
        />
      </div>
      {!isLoading && !isError && !full && hidden > 0 ? (
        <button
          type="button"
          data-testid="trigger-view-all"
          aria-label={`查看全部 ${total} 个触发器`}
          className="mt-1 flex min-h-[40px] w-full items-center justify-between rounded-sm px-2 text-meta text-muted hover:bg-surface-hover"
          onClick={onExpandFull}
        >
          <span>另有 {hidden} 个</span>
          <span aria-hidden>查看全部 {total} 个 →</span>
        </button>
      ) : null}
      {!isLoading && full && orderedCount > visibleCount ? (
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
