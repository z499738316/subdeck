/**
 * 监控页看板区（Phase 4 批 6，02-ui §3.5 / §4.5）：
 * 主机汇总 4 卡之下、主机工具条之上；仅启用 widget 渲染(≤6, id 升序)；
 * 无启用组件 / 403 不渲染且不请求读数；区级失败不拖累主机列表；无写入口。
 */
import * as React from 'react';
import { Link } from 'react-router-dom';
import { RESOURCE_CARD_GRID_CLASS } from '@/components/common/resource-card-grid';
import { InlineError } from '@/components/common/inline-error';
import { MonitorWidgetCard } from './monitor-widget-card';
import { useMonitorWidgets } from './use-monitor-widgets';
import './widgets.css';

function WidgetsHeader(): React.ReactElement {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 id="monitor-widgets-title" className="text-sm font-medium text-text">
        看板
      </h2>
      <Link
        to="/ai"
        data-testid="monitor-widgets-manage"
        className="inline-flex min-h-6 items-center text-meta text-accent underline-offset-4 hover:underline max-[899px]:min-h-10 focus-visible:outline-2 focus-visible:outline-focus-ring"
      >
        管理看板
      </Link>
    </div>
  );
}

function WidgetsSkeleton(): React.ReactElement {
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label="看板加载中"
      data-testid="monitor-widgets-skeleton"
      className={RESOURCE_CARD_GRID_CLASS}
    >
      {[0, 1, 2].map((index) => (
        <div key={index} className="monitor-widgets-skeleton-card sd-skeleton" />
      ))}
    </div>
  );
}

export function MonitorWidgets({ active }: { active: boolean }): React.ReactElement | null {
  const list = useMonitorWidgets(active);
  if (!active) return null;
  if (list.isLoading) {
    return (
      <section
        data-testid="monitor-widgets"
        aria-labelledby="monitor-widgets-title"
        className="flex min-w-0 flex-col gap-3"
      >
        <WidgetsHeader />
        <WidgetsSkeleton />
      </section>
    );
  }
  if (list.isError) {
    return (
      <section
        data-testid="monitor-widgets"
        aria-labelledby="monitor-widgets-title"
        className="flex min-w-0 flex-col gap-3"
      >
        <WidgetsHeader />
        <InlineError message="看板读取失败" onRetry={list.refetch} testId="monitor-widgets-error" />
      </section>
    );
  }
  if (list.widgets.length === 0) return null;
  return (
    <section
      data-testid="monitor-widgets"
      aria-labelledby="monitor-widgets-title"
      className="flex min-w-0 flex-col gap-3"
    >
      <WidgetsHeader />
      <div className={RESOURCE_CARD_GRID_CLASS} data-testid="monitor-widgets-grid">
        {list.widgets.map((widget) => (
          <MonitorWidgetCard key={widget.id} widget={widget} active={active} />
        ))}
      </div>
      {list.moreCount > 0 ? (
        <p data-testid="monitor-widgets-more" className="text-hint text-dim">
          另有 {list.moreCount} 个未展示，到 AI 工作台查看
        </p>
      ) : null}
    </section>
  );
}
