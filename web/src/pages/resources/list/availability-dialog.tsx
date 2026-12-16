import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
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
import {
  LazyErrorPanel,
  LazyLoadBoundary,
  useRetryableLazy,
} from '@/components/common/lazy-boundary';
import { LoadingState } from '@/components/common/loading-state';
import { StatReadout } from '@/components/common/stat-readout';
import type { ResourceSummary } from '@/lib/contracts/generated';
import { api } from '@/lib/api';
import { formatDateTime, formatRelative } from '@/lib/format';
import { queryKeys } from '@/lib/query-keys';
import {
  AVAILABILITY_RANGE_LABELS,
  AVAILABILITY_RANGES,
  type AvailabilityRange,
} from './constants';
import {
  AVAILABILITY_ALL_MODELS,
  availabilityModelOptions,
  defaultAvailabilityModel,
  latencyReadout,
  normalizeAvailability,
  type AvailabilityData,
  type AvailabilityModelOption,
} from './availability-model';
import { latencyText, percentText } from './resource-stats';

const loadAvailabilityCharts = () =>
  import('./availability-charts').then((module) => ({ default: module.AvailabilityCharts }));

/*
 * S6-Opt-3 C1 + W3-4/F16：图表内容（chart-panel/recharts）按需加载，资源列表页首屏静态
 * import 闭包不再包含 chart-panel。chunk 加载失败在同区域显示局部 ErrorState 与重试/刷新，
 * 对话框其他内容不受影响（不冒泡到路由级 errorElement）。
 */
export function AvailabilityChartsFallback({ onRetry }: { onRetry?: () => void }) {
  return (
    <LazyErrorPanel
      title="图表加载失败"
      message="图表组件暂时无法加载，可展开数据表查看数据。"
      onRetry={onRetry ?? (() => undefined)}
      testId="availability-charts-error"
    />
  );
}

function AvailabilityChartsArea({ data }: { data: AvailabilityData }) {
  const { Component, attempt, retry } = useRetryableLazy(loadAvailabilityCharts);
  return (
    <LazyLoadBoundary
      key={attempt}
      loading={<LoadingState variant="chart" label="正在加载可用性图表" />}
      errorFallback={<AvailabilityChartsFallback onRetry={retry} />}
    >
      <Component data={data} />
    </LazyLoadBoundary>
  );
}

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

function AvailabilityModelPicker({
  options,
  value,
  onChange,
}: {
  options: readonly AvailabilityModelOption[];
  value: string;
  onChange: (value: string) => void;
}) {
  const noModels = options.length <= 1;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <Select value={value} onValueChange={onChange} disabled={noModels}>
        <SelectTrigger
          aria-label="可用性模型"
          title={noModels ? '该集群还没有模型，按资源汇总' : '按对外名（映射）过滤可用性'}
          data-testid="availability-model"
          className="h-8 w-[min(56vw,220px)] min-w-[150px]"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {noModels ? <span className="text-meta text-muted">该集群还没有模型，按资源汇总</span> : null}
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
  model,
}: {
  data: AvailabilityData | null;
  isPending: boolean;
  hasError: boolean;
  model: string;
}) {
  if (!data || isPending || hasError) return null;
  return data.totals.attempted === 0 ? (
    <div data-testid="availability-empty">
      <EmptyState
        title={model ? `模型 ${model} 在所选范围内没有调用记录` : '所选范围内没有调用记录'}
        description={
          model
            ? '只统计经过 AI 聚合网关且命中该对外名的请求；切换到「全部模型」可查看资源汇总。'
            : '只有经过 AI 聚合网关且能识别到该模型的请求才会计入；直接访问上游不会出现在这里。'
        }
      />
    </div>
  ) : (
    <>
      <AvailabilitySummary data={data} />
      <AvailabilityChartsArea data={data} />
    </>
  );
}

/** 模型选择状态：默认首个映射；关闭时清空手选，下次打开重新回到默认值。 */
function useAvailabilityModelSelection(resource: ResourceSummary | null, open: boolean) {
  const options = useMemo(() => availabilityModelOptions(resource?.ai), [resource]);
  const fallback = useMemo(() => defaultAvailabilityModel(resource?.ai), [resource]);
  const [picked, setPicked] = useState<string | null>(null);
  useEffect(() => {
    if (!open) setPicked(null);
  }, [open]);
  const selected = picked && options.some((option) => option.value === picked) ? picked : fallback;
  return {
    options,
    selected,
    setPicked,
    model: selected === AVAILABILITY_ALL_MODELS ? '' : selected,
  };
}

function useAvailabilityQuery(
  resource: ResourceSummary | null,
  range: AvailabilityRange,
  model: string,
  open: boolean,
) {
  return useQuery({
    queryKey: queryKeys.resourceAvailability(resource?.id ?? 'none', { range, model }),
    queryFn: () =>
      api.availability(resource?.id ?? 0, {
        range,
        tzMinutes: -new Date().getTimezoneOffset(),
        ...(model ? { model } : {}),
      }),
    enabled: open && Boolean(resource?.id),
    retry: false,
  });
}

export function AvailabilityDialog({
  resource,
  open,
  onOpenChange,
  range,
  onRangeChange,
}: {
  resource: ResourceSummary | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  range: AvailabilityRange;
  onRangeChange: (range: AvailabilityRange) => void;
}) {
  const selection = useAvailabilityModelSelection(resource, open);
  const query = useAvailabilityQuery(resource, range, selection.model, open);
  const data = query.data ? normalizeAvailability(query.data) : null;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg" className="max-w-[840px]" data-testid="availability-dialog">
        <DialogHeader>
          <DialogTitle>模型可用性</DialogTitle>
          <DialogDescription data-testid="availability-scope">
            {resource ? `${resource.name} · ${selection.model || '全部模型'}` : 'AI 模型'}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <AvailabilityRangePicker range={range} onChange={onRangeChange} />
            <AvailabilityModelPicker
              options={selection.options}
              value={selection.selected}
              onChange={selection.setPicked}
            />
          </div>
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
            model: selection.model,
          })}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
