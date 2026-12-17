import * as React from 'react';
import { FlaskConical, Lock } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';
import { LoadingState } from '@/components/common/loading-state';
import type { AiSamplingListQuery, AiSamplingSampleView } from '@/lib/contracts/generated';
import { errorMessage } from '@/lib/errors';
import { toast } from '@/lib/toast';
import { SamplingConfigCard } from './ai-sampling-config';
import { SamplingDetail } from './ai-sampling-detail';
import { SamplingFilters, type SamplingFilterState } from './ai-sampling-filters';
import { SamplingList } from './ai-sampling-list';
import {
  isForbidden,
  useSamplingConfig,
  useSamplingSamples,
  useUpdateSamplingConfig,
} from './ai-sampling-queries';
import {
  SAMPLING_DEFAULTS,
  SAMPLING_RANGES,
  SAMPLING_RESULTS,
  samplingEmptyText,
  type SamplingFormValues,
} from './ai-sampling-model';
import {
  activeTabOf,
  enumParam,
  notifyRangeToast,
  pageParam,
  pagePatch,
  rangeCleanupForTab,
  stringParam,
  tabRangeToast,
  useLogsSearch,
  type LogsPatch,
} from './logs-url';

function filterStateOf(params: URLSearchParams): SamplingFilterState {
  return {
    range: enumParam(params, 'sampleRange', SAMPLING_RANGES, '24h'),
    aggregate: stringParam(params, 'sampleAggregate'),
    model: stringParam(params, 'sampleModel'),
    result: enumParam(params, 'sampleResult', SAMPLING_RESULTS, 'all'),
    errorCategory: stringParam(params, 'sampleError'),
    q: stringParam(params, 'sampleQ'),
  };
}

function activeCountOf(filters: SamplingFilterState): number {
  return [
    filters.range !== '24h',
    Boolean(filters.aggregate),
    Boolean(filters.model),
    filters.result !== 'all',
    Boolean(filters.errorCategory),
    Boolean(filters.q),
  ].filter(Boolean).length;
}

function queryOf(filters: SamplingFilterState, page: number): AiSamplingListQuery {
  return {
    range: filters.range,
    aggregate: filters.aggregate || undefined,
    model: filters.model || undefined,
    result: filters.result,
    errorCategory: (filters.errorCategory as AiSamplingListQuery['errorCategory']) || undefined,
    q: filters.q || undefined,
    page,
    pageSize: 50,
  };
}

function patchOf(filters: SamplingFilterState, page: number): LogsPatch {
  return {
    sampleRange: filters.range === '24h' ? null : filters.range,
    sampleAggregate: filters.aggregate || null,
    sampleModel: filters.model || null,
    sampleResult: filters.result === 'all' ? null : filters.result,
    sampleError: filters.errorCategory || null,
    sampleQ: filters.q || null,
    samplePage: pagePatch(page, 'samplePage').samplePage,
  };
}

function accessRangeOf(range: string): string {
  if (range === '72h') return '7d';
  if (range === 'all') return '90d';
  return '24h';
}

function summaryLine(
  meta: { total: number; earliest: string; retentionHours: number; maxTotal: number } | undefined,
): string {
  if (!meta) return '正在读取采样记录';
  const earliest = meta.earliest ? new Date(meta.earliest).toLocaleString('zh-CN') : '—';
  return `当前样本 ${meta.total} 条 · 最早 ${earliest} · 保留 ${meta.retentionHours} 小时 · 总量上限 ${meta.maxTotal.toLocaleString('zh-CN')} 条`;
}

function samplingCleanupOf(params: URLSearchParams) {
  const shared = rangeCleanupForTab('sampling', params);
  const rawSampleRange = params.get('sampleRange');
  const sampleInvalid =
    rawSampleRange !== null && !(SAMPLING_RANGES as readonly string[]).includes(rawSampleRange);
  return { sharedInvalid: shared.invalid, sampleInvalid };
}

function useSamplingData() {
  const { params, patch } = useLogsSearch();
  const owned = activeTabOf(params) === 'sampling';
  const cleanup = samplingCleanupOf(params);
  const cleaned = React.useRef('');
  React.useEffect(() => {
    if (!owned || (!cleanup.sharedInvalid && !cleanup.sampleInvalid)) {
      cleaned.current = '';
      return;
    }
    const key = params.toString();
    if (cleaned.current === key) return;
    cleaned.current = key;
    const changes: LogsPatch = {};
    if (cleanup.sharedInvalid) Object.assign(changes, { range: null, page: null });
    if (cleanup.sampleInvalid) Object.assign(changes, { sampleRange: null, samplePage: null });
    patch(changes, { replace: true });
    if (cleanup.sharedInvalid) notifyRangeToast(tabRangeToast('sampling'));
  }, [owned, cleanup.sharedInvalid, cleanup.sampleInvalid, params, patch]);
  const filters = filterStateOf(params);
  const page = cleanup.sampleInvalid && owned ? 1 : pageParam(params, 'samplePage');
  const [expanded, setExpanded] = React.useState(false);
  const [selected, setSelected] = React.useState<AiSamplingSampleView | null>(null);
  const configQuery = useSamplingConfig(owned);
  const config = configQuery.data?.data ?? SAMPLING_DEFAULTS;
  const samples = useSamplingSamples(queryOf(filters, page), owned && configQuery.isSuccess);
  const update = useUpdateSamplingConfig();
  React.useEffect(() => {
    setExpanded(false);
  }, [config.enabled]);
  return {
    params,
    patch,
    filters,
    page,
    expanded,
    setExpanded,
    selected,
    setSelected,
    configQuery,
    config,
    samples,
    update,
  };
}

function useConfigHandlers(
  config: ReturnType<typeof useSamplingData>['config'],
  update: ReturnType<typeof useSamplingData>['update'],
) {
  const [toggleError, setToggleError] = React.useState('');
  const [saveError, setSaveError] = React.useState('');
  const onToggle = async (enabled: boolean) => {
    setToggleError('');
    try {
      await update.mutateAsync({
        enabled,
        ratioPercent: config.ratioPercent,
        maxPerHour: config.maxPerHour,
        retentionHours: config.retentionHours,
      });
    } catch (err) {
      setToggleError('切换失败，请重试');
      toast.error(errorMessage(err));
    }
  };
  const onSave = async (values: SamplingFormValues): Promise<boolean> => {
    setSaveError('');
    try {
      await update.mutateAsync({
        enabled: config.enabled,
        ratioPercent: Number(values.ratioPercent),
        maxPerHour: Number(values.maxPerHour),
        retentionHours: Number(values.retentionHours),
      });
      toast.success('保存成功');
      return true;
    } catch (err) {
      setSaveError(errorMessage(err));
      return false;
    }
  };
  return { toggleError, saveError, onToggle, onSave };
}

function useFilterHandlers({
  filters,
  patch,
  setSelected,
}: Pick<ReturnType<typeof useSamplingData>, 'filters' | 'patch' | 'setSelected'>) {
  const onFilterChange = (
    changes: Partial<SamplingFilterState>,
    options?: { replace?: boolean },
  ) => {
    patch(patchOf({ ...filters, ...changes }, 1), options);
  };
  const onClear = () => {
    patch({
      sampleRange: null,
      sampleAggregate: null,
      sampleModel: null,
      sampleResult: null,
      sampleError: null,
      sampleQ: null,
      samplePage: null,
    });
  };
  const onViewAccess = React.useCallback(
    (requestId: string) => {
      setSelected(null);
      patch({
        tab: 'access',
        accessQ: requestId,
        fromSample: '1',
        openAttribution: '1',
        range: accessRangeOf(filters.range),
        kind: null,
        status: null,
        combo: null,
        stream: null,
        errorCategory: null,
        retried: null,
        failover: null,
        accessKey: null,
        page: null,
      });
      requestAnimationFrame(() => {
        document.querySelector<HTMLElement>('[data-testid="logs-tab-access"]')?.focus();
      });
    },
    [filters.range, patch, setSelected],
  );
  return { onFilterChange, onClear, onViewAccess };
}

function useSamplingHandlers(state: ReturnType<typeof useSamplingData>) {
  const configHandlers = useConfigHandlers(state.config, state.update);
  const filterHandlers = useFilterHandlers(state);
  return { ...configHandlers, ...filterHandlers };
}

function ConfigArea({
  state,
  handlers,
}: {
  state: ReturnType<typeof useSamplingData>;
  handlers: ReturnType<typeof useSamplingHandlers>;
}) {
  if (state.configQuery.isLoading) {
    return <LoadingState variant="line" label="正在读取采样配置" />;
  }
  if (state.configQuery.isError) {
    return (
      <ErrorState
        compact
        title="采样配置读取失败"
        error={state.configQuery.error}
        onRetry={() => void state.configQuery.refetch()}
      />
    );
  }
  return (
    <SamplingConfigCard
      key={`${state.config.enabled}-${state.config.ratioPercent}-${state.config.maxPerHour}-${state.config.retentionHours}`}
      config={state.config}
      togglePending={state.update.isPending}
      savePending={state.update.isPending}
      toggleError={handlers.toggleError}
      saveError={handlers.saveError}
      onToggle={(enabled) => void handlers.onToggle(enabled)}
      onSave={handlers.onSave}
    />
  );
}

function ClosedArea({ state }: { state: ReturnType<typeof useSamplingData> }) {
  const meta = state.samples.data?.meta;
  return (
    <div className="flex flex-col items-center gap-3">
      <EmptyState
        compact
        icon={<FlaskConical aria-hidden className="size-5" />}
        title="采样未开启，不会记录请求摘要"
        description="开启并保存后，下一次 AI 请求开始记录脱敏摘要。"
        secondary={
          meta && meta.total > 0 ? (
            <Button
              variant="secondary"
              size="md"
              aria-expanded={state.expanded}
              aria-controls="sampling-history"
              onClick={() => state.setExpanded((value) => !value)}
            >
              {state.expanded ? '收起历史样本' : `查看保留期内样本（${meta.total}）`}
            </Button>
          ) : undefined
        }
      />
    </div>
  );
}

function ListArea({
  state,
  handlers,
}: {
  state: ReturnType<typeof useSamplingData>;
  handlers: ReturnType<typeof useSamplingHandlers>;
}) {
  const meta = state.samples.data?.meta;
  const filteredTotal = state.samples.data?.pagination.total ?? 0;
  const emptyText = samplingEmptyText({
    enabled: state.config.enabled,
    retainedTotal: meta?.total ?? 0,
    filteredTotal,
  });
  return (
    <div className="flex flex-col gap-3" id="sampling-history">
      {state.config.enabled ? null : (
        <p className="text-meta text-muted">保留期内历史样本，只读；按保留期清理。</p>
      )}
      <p className="text-meta text-muted">{summaryLine(meta)}</p>
      <SamplingFilters
        filters={state.filters}
        facets={meta?.facets ?? { aggregates: [], models: [] }}
        retentionHours={meta?.retentionHours ?? state.config.retentionHours}
        activeCount={activeCountOf(state.filters)}
        total={state.samples.data?.pagination.total}
        onChange={handlers.onFilterChange}
        onClear={handlers.onClear}
      />
      <SamplingList
        data={
          state.samples.data
            ? {
                items: state.samples.data.data,
                total: state.samples.data.pagination.total,
                page: state.samples.data.pagination.page,
                totalPages: state.samples.data.pagination.totalPages,
              }
            : undefined
        }
        isLoading={state.samples.isLoading}
        error={state.samples.isError ? state.samples.error : null}
        onRetry={() => void state.samples.refetch()}
        onOpen={state.setSelected}
        page={state.page}
        onPageChange={(next) =>
          state.patch({ samplePage: pagePatch(next, 'samplePage').samplePage })
        }
        empty={emptyText ? <span className="text-meta text-muted">{emptyText}</span> : null}
      />
    </div>
  );
}

export function AiSamplingTab() {
  const state = useSamplingData();
  const handlers = useSamplingHandlers(state);
  const forbidden = isForbidden(state.configQuery.error);

  if (forbidden) {
    return (
      <div data-testid="tab-sampling">
        <EmptyState
          icon={<Lock aria-hidden className="size-6" />}
          title="采样仅限管理员会话"
          description="访问令牌无法查看或修改采样配置与样本。"
        />
      </div>
    );
  }

  const showList = state.configQuery.isSuccess && (state.config.enabled || state.expanded);
  return (
    <div className="flex flex-col gap-4" data-testid="tab-sampling">
      <ConfigArea state={state} handlers={handlers} />
      {state.configQuery.isSuccess && !state.config.enabled ? <ClosedArea state={state} /> : null}
      {showList ? <ListArea state={state} handlers={handlers} /> : null}
      <p className="text-meta text-muted">
        样本按保留期自动清理，超过保留期的记录不会出现在列表。采样数据不进入访问日志、审计、通知或导出。
      </p>
      <SamplingDetail
        sample={state.selected}
        onOpenChange={(open) => !open && state.setSelected(null)}
        onViewAccess={handlers.onViewAccess}
      />
    </div>
  );
}
