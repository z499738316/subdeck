import { lazy, Suspense } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';
import { LoadingState } from '@/components/common/loading-state';
import { StatReadout } from '@/components/common/stat-readout';
import type { Resource } from '@/lib/api-types';
import { api } from '@/lib/api';
import { formatDateTime, formatRelative } from '@/lib/format';
import { queryKeys } from '@/lib/query-keys';
import {
  AVAILABILITY_RANGE_LABELS,
  AVAILABILITY_RANGES,
  type AvailabilityRange,
} from './constants';
import { latencyReadout, normalizeAvailability, type AvailabilityData } from './availability-model';
import { latencyText, percentText } from './resource-stats';

/*
 * S6-Opt-3 C1：图表内容（chart-panel/recharts）按需加载，资源列表页首屏静态
 * import 闭包不再包含 chart-panel。chunk 加载失败时返回局部 ErrorState 组件，
 * 对话框内显示错误、页面其他操作不受影响（不冒泡到路由级 errorElement）。
 */
export function AvailabilityChartsFallback() {
  return (
    <ErrorState
      compact
      noRetry
      title="可用性图表加载失败"
      message="图表组件暂时无法加载，列表与其他操作不受影响。"
    />
  );
}

const AvailabilityCharts = lazy(async () => {
  try {
    const module = await import('./availability-charts');
    return { default: module.AvailabilityCharts };
  } catch {
    return { default: AvailabilityChartsFallback };
  }
});

function AvailabilityRangePicker({
  range,
  onChange,
}: {
  range: AvailabilityRange;
  onChange: (range: AvailabilityRange) => void;
}) {
  return (
    <div
      className="inline-flex items-center gap-0.5 rounded-sm border border-border-soft bg-surface p-0.5"
      role="group"
      aria-label="时间范围"
      data-testid="availability-range"
    >
      {AVAILABILITY_RANGES.map((item) => (
        <Button
          key={item}
          size="sm"
          variant={range === item ? 'secondary' : 'ghost'}
          aria-pressed={range === item}
          onClick={() => onChange(item)}
        >
          {AVAILABILITY_RANGE_LABELS[item]}
        </Button>
      ))}
    </div>
  );
}

function AvailabilitySummary({ data }: { data: AvailabilityData }) {
  const latency = latencyReadout(data.current);
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="availability-summary">
      <StatReadout
        label="当前可用性"
        value={percentText(data.current.availability)}
        hint={`最近 1 小时 · 成功 ${data.current.ok} / 失败 ${data.current.fail}`}
        tone={data.current.fail > 0 ? 'warn' : 'default'}
      />
      <StatReadout
        label={latency.label}
        value={latency.value ? latencyText(latency.value) : '—'}
        hint={`采样 ${latency.samples} 次`}
      />
      <StatReadout
        label="窗口可用性"
        value={percentText(data.totals.availability)}
        hint={`成功 ${data.totals.ok} / 失败 ${data.totals.fail}`}
      />
      <StatReadout
        label="最近调用"
        value={data.current.lastSeenAt ? formatRelative(data.current.lastSeenAt) : '—'}
        hint={
          data.current.lastSeenAt ? formatDateTime(data.current.lastSeenAt) : '窗口内没有调用记录'
        }
      />
    </div>
  );
}

function availabilityBody({
  data,
  isPending,
  hasError,
}: {
  data: AvailabilityData | null;
  isPending: boolean;
  hasError: boolean;
}) {
  if (!data || isPending || hasError) return null;
  return data.totals.attempted === 0 ? (
    <div data-testid="availability-empty">
      <EmptyState
        title="所选范围内没有调用记录"
        description="只有经过 AI 聚合网关且能识别到该模型的请求才会计入；直接访问上游不会出现在这里。"
      />
    </div>
  ) : (
    <>
      <AvailabilitySummary data={data} />
      <Suspense fallback={<LoadingState variant="chart" label="正在加载可用性图表" />}>
        <AvailabilityCharts data={data} />
      </Suspense>
    </>
  );
}

export function AvailabilityDialog({
  resource,
  open,
  onOpenChange,
  range,
  onRangeChange,
}: {
  resource: Resource | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  range: AvailabilityRange;
  onRangeChange: (range: AvailabilityRange) => void;
}) {
  const query = useQuery({
    queryKey: queryKeys.resourceAvailability(resource?.id ?? 'none', range),
    queryFn: () =>
      api.availability(resource?.id ?? 0, {
        range,
        tz: -new Date().getTimezoneOffset(),
      }),
    enabled: open && Boolean(resource?.id),
    retry: false,
  });
  const data = query.data ? normalizeAvailability(query.data) : null;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg" data-testid="availability-dialog">
        <DialogHeader>
          <DialogTitle>模型可用性</DialogTitle>
          <DialogDescription>
            {resource ? `${resource.name} · ${resource.ai?.model || '未填写模型'}` : 'AI 模型'}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-3">
          <AvailabilityRangePicker range={range} onChange={onRangeChange} />
          {query.isPending ? <LoadingState variant="chart" label="正在加载可用性" /> : null}
          {query.error ? (
            <div data-testid="availability-retry">
              <ErrorState
                title="可用性读取失败"
                error={query.error}
                onRetry={() => void query.refetch()}
              />
            </div>
          ) : null}
          {availabilityBody({
            data,
            isPending: query.isPending,
            hasError: Boolean(query.error),
          })}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
