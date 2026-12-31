/**
 * 监控看板卡（Phase 4 批 6，02-ui §3.5）：普通内容卡（不套 CardShell、不固定高、无写入口）；
 * 详情查询取 definition（图表类型 / 单位 / 时间窗口），读数复用 OutputReadings（labelledBy 卡标题 id）。
 */
import * as React from 'react';
import { InlineError } from '@/components/common/inline-error';
import type { AiWorkbenchOutputListItem } from '@/lib/contracts/generated';
import { OutputReadings } from '@/pages/ai-workbench/output-readings';
import { rangeLabel } from '@/pages/ai-workbench/workbench-model';
import { useMonitorWidgetDetail } from './use-monitor-widgets';
import './widgets.css';

function definitionRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function CardBody({
  detail,
  titleId,
}: {
  detail: ReturnType<typeof useMonitorWidgetDetail>;
  titleId: string;
}): React.ReactElement {
  if (detail.isLoading) {
    return (
      <div
        role="status"
        aria-busy="true"
        className="space-y-2"
        data-testid="monitor-widget-loading"
      >
        <div className="sd-skeleton h-5 w-2/3" />
        <div className="sd-skeleton monitor-widget-reading-skeleton w-full" />
      </div>
    );
  }
  if (detail.isError || !detail.detail) {
    return (
      <InlineError message="读数读取失败" onRetry={detail.refetch} testId="monitor-widget-error" />
    );
  }
  return (
    <OutputReadings
      outputId={detail.detail.id}
      enabled={detail.detail.enabled}
      definition={detail.detail.definition}
      labelledBy={titleId}
    />
  );
}

export function MonitorWidgetCard({
  widget,
  active,
}: {
  widget: AiWorkbenchOutputListItem;
  active: boolean;
}): React.ReactElement {
  const titleId = React.useId();
  const detail = useMonitorWidgetDetail(widget.id, active);
  const title = detail.detail?.title ?? widget.title;
  const definition = definitionRecord(detail.detail?.definition);
  return (
    <article
      data-testid="monitor-widget"
      data-output-id={widget.id}
      aria-label={`看板「${title}」`}
      className="monitor-widget-card"
    >
      <div className="flex min-w-0 items-start justify-between gap-2">
        <h3 id={titleId} title={title} className="min-w-0 truncate text-sm font-medium text-text">
          {title}
        </h3>
        <span className="shrink-0 text-meta text-muted">
          {rangeLabel(typeof definition.range === 'string' ? definition.range : undefined)}
        </span>
      </div>
      <CardBody detail={detail} titleId={titleId} />
    </article>
  );
}
