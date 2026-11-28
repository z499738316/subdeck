import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { CardSkeleton } from './card-frame';

/**
 * 1b 统一卡片栅格（02-ui §3.4.2）：所有资源列表（含订阅）与聚合列表共用。
 * 390 单列 / 720–1199 两列 / ≥1200 三列；不出现第 4 列。
 * 类型差异只在卡片内容区，栅格/间距/骨架必须唯一，不允许页面再定义 GRID_CLASS。
 */
export const RESOURCE_CARD_GRID_CLASS =
  'grid items-stretch gap-[var(--sd-card-gap)] md:grid-cols-2 xl:grid-cols-3';

export function ResourceCardGrid({
  children,
  testId,
  className,
}: {
  children: ReactNode;
  testId?: string;
  className?: string;
  /** 兼容保留：2.6.0 已移除逐卡入场动画，参数不再影响渲染。 */
  animate?: boolean;
}) {
  return (
    <div className={cn(RESOURCE_CARD_GRID_CLASS, className)} data-testid={testId}>
      {children}
    </div>
  );
}

/** 加载骨架：与真实卡同列同高，`aria-busy`，数据到达不跳版。 */
export function ResourceCardSkeletons({
  label = '正在加载资源',
  testId = 'state-loading',
  count = 6,
  className,
}: {
  label?: string;
  testId?: string;
  count?: number;
  className?: string;
}) {
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label={label}
      className={cn(RESOURCE_CARD_GRID_CLASS, className)}
      data-testid={testId}
    >
      {Array.from({ length: count }, (_, index) => (
        <CardSkeleton key={index} />
      ))}
    </div>
  );
}
