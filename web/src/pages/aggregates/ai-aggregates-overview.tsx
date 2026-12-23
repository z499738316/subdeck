/*
 * AI 聚合列表页概览面板（02-ui §3.2）：仅 kind=ai 且存在 AI 聚合时显示。
 * 只读从已加载聚合 + AI 模型资源本地计算，不请求接口、不伪造统计。
 */
import type { ReactNode } from 'react';
import { Crosshair, HeartPulse, Tags, Waypoints } from 'lucide-react';
import type { Aggregate, Resource } from '@/pages/aggregates/aggregate-types';
import { StatStrip, type StatItem } from '@/components/common/page-toolbar';
import { AI_MODEL_TYPES } from '@/lib/ai-models';
import type { AggregateResourcesState } from './aggregate-model';
import {
  aiAggregateSummary,
  aiHealthText,
  aiTypeShort,
  createAiTargets,
  resolveAiTargets,
} from './ai-aggregate-model';

export interface AiAggregatesOverviewProps {
  /** 全部 AI 聚合（不受搜索/chips 影响）。 */
  aggregates: Aggregate[];
  resources?: Resource[] | null;
  resourcesState?: AggregateResourcesState;
  /** 聚合查询 pending：显示等高骨架，不显示假 0。 */
  loading?: boolean;
  className?: string;
}

interface OverviewData {
  targets: number;
  names: number;
  healthy: number;
  ready: boolean;
  coverage: { type: string; count: number }[];
}

function resourcesReady(props: AiAggregatesOverviewProps): boolean {
  const state = props.resourcesState;
  if (state && (state.loading || state.error)) return false;
  return Boolean(props.resources);
}

function coverageOf(aggregates: Aggregate[]): { type: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const aggregate of aggregates) {
    for (const target of createAiTargets(aggregate.config)) {
      counts.set(target.type, (counts.get(target.type) || 0) + 1);
    }
  }
  const order = new Map<string, number>(
    AI_MODEL_TYPES.map((type, index) => [type, index] as [string, number]),
  );
  return [...counts.entries()]
    .sort(
      (left, right) =>
        (order.get(left[0]) ?? 99) - (order.get(right[0]) ?? 99) || left[0].localeCompare(right[0]),
    )
    .map(([type, count]) => ({ type, count }));
}

function overviewData(props: AiAggregatesOverviewProps): OverviewData {
  const ready = resourcesReady(props);
  const coverage = coverageOf(props.aggregates);
  let targets = 0;
  const names = new Set<string>();
  let healthy = 0;
  for (const aggregate of props.aggregates) {
    const list = createAiTargets(aggregate.config);
    targets += list.length;
    if (!ready) continue;
    const resolutions = resolveAiTargets(list, props.resources);
    healthy += aiAggregateSummary(resolutions).healthy;
    // 方案 B：对外名数按有效目标的 mapping 去重（与编辑器/卡片同口径）。
    for (const resolution of resolutions) {
      if (resolution.issue) continue;
      names.add(resolution.target.mapping);
    }
  }
  return { targets, names: names.size, healthy, ready, coverage };
}

function loadingReason(props: AiAggregatesOverviewProps): string {
  return props.resourcesState?.error ? '模型资源加载失败' : '模型资源加载中';
}

function valueNode(props: {
  ready: boolean;
  value: ReactNode;
  reason: string;
  testId: string;
}): ReactNode {
  return (
    <span data-testid={props.testId} title={props.ready ? undefined : props.reason}>
      {props.ready ? props.value : '—'}
    </span>
  );
}

function healthTone(data: OverviewData): StatItem['tone'] {
  if (!data.ready || data.targets === 0) return 'default';
  if (data.healthy === data.targets) return 'success';
  return data.healthy === 0 ? 'danger' : 'warn';
}

function overviewItems(props: AiAggregatesOverviewProps, data: OverviewData): StatItem[] {
  const reason = loadingReason(props);
  return [
    {
      key: 'aggregates',
      label: 'AI 聚合',
      icon: Waypoints,
      value: <span data-testid="ai-overview-count">{props.aggregates.length}</span>,
    },
    {
      key: 'targets',
      label: '目标',
      icon: Crosshair,
      value: valueNode({
        ready: data.ready,
        value: data.targets,
        reason,
        testId: 'ai-overview-targets',
      }),
    },
    {
      key: 'names',
      label: '对外名',
      icon: Tags,
      value: valueNode({
        ready: data.ready,
        value: data.names,
        reason,
        testId: 'ai-overview-names',
      }),
    },
    {
      key: 'health',
      label: '健康',
      icon: HeartPulse,
      value: valueNode({
        ready: data.ready,
        value: aiHealthText({ targets: data.targets, healthy: data.healthy }),
        reason,
        testId: 'ai-overview-health',
      }),
      tone: healthTone(data),
    },
  ];
}

function coverageText(data: OverviewData): string {
  if (!data.coverage.length) return '还没有目标';
  const shown = data.coverage
    .slice(0, 4)
    .map((item) => `${aiTypeShort(item.type)} ${item.count}`)
    .join(' · ');
  const extra = data.coverage.length > 4 ? ` 等 ${data.coverage.length - 4} 类` : '';
  return `覆盖：${shown}${extra}`;
}

function coverageFullText(data: OverviewData): string {
  if (!data.coverage.length) return '还没有目标';
  return `覆盖：${data.coverage.map((item) => `${aiTypeShort(item.type)} ${item.count}`).join(' · ')}`;
}

function OverviewSkeleton() {
  return (
    <div
      data-testid="ai-aggregates-overview"
      role="status"
      aria-busy="true"
      aria-label="AI 聚合概览加载中"
    >
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4 lg:gap-6">
        {[0, 1, 2, 3].map((index) => (
          <div
            key={index}
            className="flex min-h-[96px] flex-col gap-2 rounded-md border border-border-soft bg-surface p-4 shadow-card md:p-6"
          >
            <span aria-hidden className="sd-skeleton h-3 w-12 rounded-xs bg-surface-active" />
            <span aria-hidden className="sd-skeleton h-7 w-16 rounded-xs bg-surface-active" />
          </div>
        ))}
      </div>
      <span aria-hidden className="mt-3 block h-3 w-2/3 rounded-xs bg-surface-active" />
    </div>
  );
}

export function AiAggregatesOverview(props: AiAggregatesOverviewProps) {
  if (props.loading) return <OverviewSkeleton />;
  if (!props.aggregates.length) return null;
  const data = overviewData(props);
  return (
    <div data-testid="ai-aggregates-overview" className={props.className}>
      <h2 className="sr-only">概览</h2>
      <StatStrip items={overviewItems(props, data)} ariaLabel="AI 聚合概览" />
      <p className="mt-3 line-clamp-2 text-meta text-muted" title={coverageFullText(data)}>
        {coverageText(data)}
      </p>
    </div>
  );
}
