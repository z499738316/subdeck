import type { ChartBodyProps } from './chart-body';
import { LazyErrorPanel, LazyLoadBoundary, useRetryableLazy } from './lazy-boundary';

/*
 * 唯一 Recharts 引入点：chart-body 只在图表实际渲染时通过动态 import 加载，
 * 类型（ChartSeries/ChartCurve/ChartYDomain）在 chart-types 轻量模块，不拖入 Recharts。
 */
const loadChartBody = () =>
  import('./chart-body').then((module) => ({ default: module.ChartBody }));

const LOADING_BAR_HEIGHTS = [20, 57, 94, 31, 68, 45, 82, 29, 76, 53, 88, 39];

/** 与真实画布同尺寸的骨架（父容器固定高度，h-full 填满；.sd-skeleton 静态动画由 CSS 处理）。 */
export function ChartLoadingPlaceholder() {
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label="正在加载图表"
      data-testid="chart-loading"
      className="flex h-full min-h-0 w-full items-end gap-1.5 rounded-sm px-2"
    >
      {LOADING_BAR_HEIGHTS.map((height, index) => (
        <span
          key={index}
          aria-hidden
          className="sd-skeleton flex-1 rounded-xs bg-surface-active"
          style={{ height: `${height}%` }}
        />
      ))}
    </div>
  );
}

function ChartLoadError({ onRetry }: { onRetry: () => void }) {
  return (
    <LazyErrorPanel
      title="图表加载失败"
      message="图表组件暂时无法加载，可展开数据表查看数据。"
      onRetry={onRetry}
      testId="chart-load-error"
    />
  );
}

export function LazyChartBody(props: ChartBodyProps) {
  const { Component, attempt, retry } = useRetryableLazy(loadChartBody);
  return (
    <LazyLoadBoundary
      key={attempt}
      loading={<ChartLoadingPlaceholder />}
      errorFallback={<ChartLoadError onRetry={retry} />}
    >
      <Component {...props} />
    </LazyLoadBoundary>
  );
}
