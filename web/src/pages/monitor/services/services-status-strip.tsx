import { Fragment } from 'react';
import type { MonitorsSummary } from '../monitor-types';
import { cn } from '@/lib/utils';
import {
  overallStatusLabel,
  overallStatusOf,
  overallStatusTone,
  type ChipTone,
} from './services-model';

const LABEL_TONE: Record<ChipTone, string> = {
  neutral: 'text-muted',
  success: 'text-success',
  warn: 'text-warn',
  danger: 'text-danger',
  info: 'text-info',
  accent: 'text-accent',
};

const VALUE_TONE: Record<ChipTone, string> = {
  neutral: 'text-text',
  success: 'text-success',
  warn: 'text-warn',
  danger: 'text-danger',
  info: 'text-info',
  accent: 'text-accent',
};

export type ServicesStripState = 'loading' | 'error' | 'ready' | 'empty' | 'stale';

export interface ServicesStatusStripProps {
  summary?: MonitorsSummary;
  loading: boolean;
  failed: boolean;
  stale: boolean;
}

interface StripItem {
  key: string;
  label: string;
  value: string;
  labelTone?: ChipTone;
  valueTone?: ChipTone;
}

function StripCell({ item }: { item: StripItem }) {
  return (
    <span data-testid={`services-summary-${item.key}`} className="msv-strip-item">
      <span className={cn('msv-strip-label', item.labelTone && LABEL_TONE[item.labelTone])}>
        {item.label}
      </span>
      <span className={cn('msv-strip-value', item.valueTone && VALUE_TONE[item.valueTone])}>
        {item.value}
      </span>
    </span>
  );
}

function Separator({ leading }: { leading?: boolean }) {
  return (
    <span aria-hidden className={cn('msv-strip-sep', leading && 'msv-strip-sep-lead')}>
      ·
    </span>
  );
}

function Skeleton() {
  return (
    <div
      data-testid="services-summary-skeleton"
      role="status"
      aria-busy="true"
      aria-label="正在加载服务汇总"
      className="msv-strip-skeleton"
    >
      <span className="sd-skeleton h-3 w-16 rounded-xs bg-surface-active" />
      <span className="sd-skeleton h-3 w-10 rounded-xs bg-surface-active" />
      <span className="sd-skeleton h-3 w-24 rounded-xs bg-surface-active" />
    </div>
  );
}

function resolveStripState(
  summary: MonitorsSummary | undefined,
  failed: boolean,
  stale: boolean,
): ServicesStripState {
  if (failed) return 'error';
  if ((summary?.total ?? 0) === 0) return 'empty';
  return stale ? 'stale' : 'ready';
}

function countText(value: number | undefined, failed: boolean): string {
  return failed ? '—' : String(value ?? 0);
}

function buildOverallItem(summary: MonitorsSummary | undefined, failed: boolean): StripItem {
  const overall = overallStatusOf({
    total: summary?.total ?? 0,
    up: summary?.up ?? 0,
    down: summary?.down ?? 0,
    pending: summary?.pending ?? 0,
  });
  return {
    key: 'overall',
    label: '整体状态',
    value: failed ? '—' : overallStatusLabel(overall),
    valueTone: failed ? 'neutral' : overallStatusTone(overall),
  };
}

function buildCountItems(summary: MonitorsSummary | undefined, failed: boolean): StripItem[] {
  return [
    { key: 'up', label: '正常', value: countText(summary?.up, failed), labelTone: 'success' },
    { key: 'down', label: '离线', value: countText(summary?.down, failed), labelTone: 'danger' },
    {
      key: 'paused',
      label: '暂停',
      value: countText(summary?.paused, failed),
      labelTone: 'neutral',
    },
    {
      key: 'unsupported',
      label: '环境不支持',
      value: countText(summary?.unsupported, failed),
      labelTone: 'warn',
    },
    {
      key: 'pending',
      label: '待检测',
      value: countText(summary?.pending, failed),
      labelTone: 'accent',
    },
  ];
}

/** 服务汇总条：桌面 44 单行、<720 64 两行；空/加载/错误同高（02-ui §6.2）。 */
export function ServicesStatusStrip({ summary, loading, failed, stale }: ServicesStatusStripProps) {
  if (loading) return <Skeleton />;
  const counts = buildCountItems(summary, failed);

  return (
    <section
      data-testid="services-summary-strip"
      data-state={resolveStripState(summary, failed, stale)}
      aria-label="服务监控汇总"
      className="msv-strip"
    >
      <div className="msv-strip-line">
        <StripCell item={buildOverallItem(summary, failed)} />
        <Separator />
        <StripCell item={{ key: 'total', label: '共', value: countText(summary?.total, failed) }} />
      </div>
      <div className="msv-strip-line">
        <Separator leading />
        {counts.map((item, index) => (
          <Fragment key={item.key}>
            {index > 0 ? <Separator /> : null}
            <StripCell item={item} />
          </Fragment>
        ))}
      </div>
    </section>
  );
}
