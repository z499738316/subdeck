import * as React from 'react';
import { DataTable } from '@/components/common/data-table';
import type { AccessLogQuery } from '@/lib/contracts/generated';
import { AccessLogDetail } from './access-log-detail';
import { AccessFilters } from './access-filters';
import { comboQuery } from './access-combo';
import { accessColumns } from './access-log-columns';
import { ACCESS_KIND_OPTIONS, ACCESS_STATUS_OPTIONS, type AccessRange } from './logs-labels';
import { accessRangeOptions, parseRetentionDays, resolveAccessRange } from './access-range-model';
import { useAccessLogs, useSettingsQuery, useTraffic } from './logs-queries';
import {
  attributionFilterCleanup,
  attributionFilterParams,
  enumParam,
  pageParam,
  pagePatch,
  positiveIntParam,
  stringParam,
  useLogsSearch,
  useTabRangeCleanup,
  type AccessAttributionFilters,
  type LogsPatch,
} from './logs-url';
import { LogsPager } from './logs-pager';
import type { AccessKeyOption, AccessLog, LogPage } from './log-model';
import type { AiAccessChannel } from './traffic-model';

const KIND_VALUES = ACCESS_KIND_OPTIONS.map(([value]) => value);
const STATUS_VALUES = ACCESS_STATUS_OPTIONS.map(([value]) => value);
const EXTRA_RANGES = new Set<string>(['180d', '365d']);

function trafficRangeFor(range: AccessRange): '24h' | '7d' | '30d' {
  if (range === '24h' || range === '7d' || range === '30d') return range;
  return '30d';
}

function AccessLogTable({
  data,
  isLoading,
  error,
  onRetry,
  onRowOpen,
  onPageChange,
  empty,
}: {
  data: LogPage<AccessLog> | undefined;
  isLoading: boolean;
  error: unknown;
  onRetry: () => void;
  onRowOpen: (row: AccessLog) => void;
  onPageChange: (page: number) => void;
  empty: React.ReactNode;
}) {
  return (
    <div className="rounded-lg border border-border-soft bg-surface p-3">
      <DataTable
        columns={accessColumns}
        data={data?.items ?? []}
        isLoading={isLoading}
        error={error}
        onRetry={onRetry}
        getRowId={(row) => String(row.id)}
        onRowOpen={onRowOpen}
        rowLabel={(row) => `访问日志 #${row.id}`}
        empty={empty}
        ariaLabel="访问日志"
        caption="访问日志，包含类型、目标、访问密钥、摘要、状态、流量、耗时与来源"
        testId="access-logs-table"
      />
      {data ? (
        <div className="mt-3">
          <LogsPager
            total={data.total}
            page={data.page}
            pageCount={data.totalPages}
            onPageChange={onPageChange}
          />
        </div>
      ) : null}
    </div>
  );
}

interface AccessFiltersSectionProps {
  range: AccessRange;
  rangeOptions: readonly AccessRange[];
  kind: (typeof KIND_VALUES)[number];
  status: (typeof STATUS_VALUES)[number];
  q: string;
  combo: string;
  stream: boolean;
  errorCategory: AccessAttributionFilters['errorCategory'];
  retried: boolean;
  failover: boolean;
  comboItems: AiAccessChannel[];
  accessKeyId: number | null;
  accessKeyOptions?: AccessKeyOption[];
  patch: (changes: LogsPatch, options?: { replace?: boolean }) => void;
  total?: number;
}

function activeFilterCount(props: AccessFiltersSectionProps) {
  return [
    props.range !== '7d',
    props.kind !== 'all',
    props.status !== 'all',
    Boolean(props.q),
    Boolean(props.combo),
    props.stream,
    props.errorCategory !== 'all',
    props.retried,
    props.failover,
    props.accessKeyId !== null,
  ].filter(Boolean).length;
}

const CLEAR_ACCESS_PATCH: LogsPatch = {
  range: null,
  kind: null,
  status: null,
  accessQ: null,
  combo: null,
  stream: null,
  errorCategory: null,
  retried: null,
  failover: null,
  openAttribution: null,
  accessKey: null,
  fromSample: null,
  page: null,
};

function filterPatch(
  props: AccessFiltersSectionProps,
  changes: LogsPatch,
  options?: { replace?: boolean },
) {
  props.patch({ ...changes, page: null, openAttribution: null }, options);
}

function accessKeyFilterPatch(value: string): LogsPatch {
  const id = Number(value);
  const valid = Number.isSafeInteger(id) && id >= 1;
  return { accessKey: value === '__all__' || !valid ? null : id };
}

function AccessFiltersSection(props: AccessFiltersSectionProps) {
  return (
    <AccessFilters
      range={props.range}
      rangeOptions={props.rangeOptions}
      kind={props.kind}
      status={props.status}
      q={props.q}
      combo={props.combo}
      stream={props.stream}
      errorCategory={props.errorCategory}
      retried={props.retried}
      failover={props.failover}
      comboItems={props.comboItems}
      accessKeyId={props.accessKeyId}
      accessKeyOptions={props.accessKeyOptions}
      activeCount={activeFilterCount(props)}
      total={props.total}
      onRange={(value) => filterPatch(props, { range: value === '7d' ? null : value })}
      onKind={(value) => filterPatch(props, { kind: value === 'all' ? null : value })}
      onStatus={(value) => filterPatch(props, { status: value === 'all' ? null : value })}
      onQuery={(value) => filterPatch(props, { accessQ: value || null }, { replace: true })}
      onCombo={(value) => filterPatch(props, { combo: value === '__all__' ? null : value })}
      onStream={(value) => filterPatch(props, { stream: value ? '1' : null })}
      onErrorCategory={(value) =>
        filterPatch(props, { errorCategory: value === 'all' ? null : value })
      }
      onRetried={(value) => filterPatch(props, { retried: value ? '1' : null })}
      onFailover={(value) => filterPatch(props, { failover: value ? '1' : null })}
      onAccessKey={(value) => filterPatch(props, accessKeyFilterPatch(value))}
      onClear={() => props.patch(CLEAR_ACCESS_PATCH)}
    />
  );
}

interface AccessQueryInput {
  range: AccessRange;
  kind: (typeof KIND_VALUES)[number];
  status: (typeof STATUS_VALUES)[number];
  q: string;
  combo: string;
  stream: boolean;
  errorCategory: AccessAttributionFilters['errorCategory'];
  retried: boolean;
  failover: boolean;
  accessKeyId: number | null;
  page: number;
}

function buildAccessQuery({
  range,
  kind,
  status,
  q,
  combo,
  stream,
  errorCategory,
  retried,
  failover,
  accessKeyId,
  page,
}: AccessQueryInput): AccessLogQuery {
  const queryParams: AccessLogQuery = {
    range,
    kind: kind === 'all' ? undefined : kind,
    status,
    q: q || undefined,
    page,
    pageSize: 50,
  };
  if (kind === 'ai' && stream) queryParams.stream = true;
  if (kind === 'ai') Object.assign(queryParams, comboQuery(combo));
  if (kind === 'ai' && errorCategory !== 'all') queryParams.errorCategory = errorCategory;
  if (kind === 'ai' && retried) queryParams.retried = true;
  if (kind === 'ai' && failover) queryParams.failover = true;
  if (accessKeyId !== null) queryParams.accessKeyId = accessKeyId;
  return queryParams;
}

function useAccessRange(
  params: URLSearchParams,
  patch: (changes: LogsPatch, options?: { replace?: boolean }) => void,
  settings: ReturnType<typeof useSettingsQuery>,
) {
  const rawRange = params.get('range');
  const settingsReady = !settings.isPending;
  const retentionDays = parseRetentionDays(settings.data?.data.settings.logRetentionDays);
  const rangeOptions = accessRangeOptions(retentionDays);
  const resolved = resolveAccessRange(rawRange, retentionDays);
  const waitingForSettings = !settingsReady && EXTRA_RANGES.has(rawRange || '');
  const cleanup = useTabRangeCleanup('access', params, patch);
  React.useEffect(() => {
    if (!cleanup.owned || !settingsReady || cleanup.invalid || !resolved.converged) return;
    patch(
      { range: resolved.range === '7d' ? null : resolved.range, page: null },
      { replace: true },
    );
  }, [cleanup.owned, cleanup.invalid, settingsReady, resolved.converged, resolved.range, patch]);
  const page = cleanup.invalid || resolved.converged ? 1 : pageParam(params);
  return {
    range: resolved.range,
    rangeOptions,
    waitingForSettings,
    retentionDays,
    page,
    owned: cleanup.owned,
  };
}

function AccessRetentionNote({ days }: { days: number }) {
  return (
    <p className="text-meta text-muted">
      访问日志保留 {days}{' '}
      天；可查询范围随保留期扩展（可在「日志设置」调整）。查询参数不会记录，公开链接中的 token
      不会进入日志。点击「查看」可打开完整详情。
    </p>
  );
}

function useAttributionParamCleanup(
  params: URLSearchParams,
  patch: (changes: LogsPatch, options?: { replace?: boolean }) => void,
  owned: boolean,
) {
  const cleaned = React.useRef('');
  React.useEffect(() => {
    if (!owned) return;
    const changes = attributionFilterCleanup(params);
    if (Object.keys(changes).length === 0) {
      cleaned.current = '';
      return;
    }
    const key = params.toString();
    if (cleaned.current === key) return;
    cleaned.current = key;
    patch(changes, { replace: true });
  }, [owned, params, patch]);
}

interface AutoOpenOptions {
  open: boolean;
  enabled: boolean;
  ready: boolean;
  isSuccess: boolean;
  data: LogPage<AccessLog> | undefined;
  patch: (changes: LogsPatch, options?: { replace?: boolean }) => void;
  onOpen: (log: AccessLog) => void;
}

function useAutoOpenAttribution({
  open,
  enabled,
  ready,
  isSuccess,
  data,
  patch,
  onOpen,
}: AutoOpenOptions) {
  const handled = React.useRef(false);
  React.useEffect(() => {
    if (!open) {
      handled.current = false;
      return;
    }
    if (!enabled || !ready || handled.current) return;
    if (!isSuccess || !data) return;
    handled.current = true;
    if (data.items.length === 1 && data.items[0].kind === 'ai') onOpen(data.items[0]);
    patch({ openAttribution: null }, { replace: true });
  }, [open, enabled, ready, isSuccess, data, patch, onOpen]);
}

function useAccessLogTabState() {
  const { params, patch } = useLogsSearch();
  const settings = useSettingsQuery();
  const rangeState = useAccessRange(params, patch, settings);
  const { range, owned, waitingForSettings } = rangeState;
  const kind = enumParam(params, 'kind', KIND_VALUES, 'all');
  const status = enumParam(params, 'status', STATUS_VALUES, 'all');
  const q = stringParam(params, 'accessQ');
  const combo = stringParam(params, 'combo');
  const stream = params.get('stream') === '1';
  const accessKeyId = positiveIntParam(params, 'accessKey');
  const fromSample = params.get('fromSample') === '1';
  const attribution = attributionFilterParams(params);
  const openAttribution = params.get('openAttribution') === '1';
  const [selected, setSelected] = React.useState<AccessLog | null>(null);
  const stats = useTraffic(trafficRangeFor(range), kind === 'ai' && owned);
  const query = useAccessLogs(
    buildAccessQuery({
      range,
      kind,
      status,
      q,
      combo,
      stream,
      ...attribution,
      accessKeyId,
      page: rangeState.page,
    }),
    !waitingForSettings && owned,
  );
  const data = query.data;
  useAttributionParamCleanup(params, patch, owned);
  useAutoOpenAttribution({
    open: openAttribution,
    enabled: owned,
    ready: !waitingForSettings,
    isSuccess: query.isSuccess,
    data,
    patch,
    onOpen: setSelected,
  });
  return {
    ...rangeState,
    patch,
    kind,
    status,
    q,
    combo,
    stream,
    ...attribution,
    accessKeyId,
    fromSample,
    stats,
    query,
    data,
    selected,
    setSelected,
  };
}

export function AccessLogsTab() {
  const state = useAccessLogTabState();
  return (
    <div className="flex flex-col gap-3" data-testid="tab-access">
      <AccessFiltersSection
        range={state.range}
        rangeOptions={state.rangeOptions}
        kind={state.kind}
        status={state.status}
        q={state.q}
        combo={state.combo}
        stream={state.stream}
        errorCategory={state.errorCategory}
        retried={state.retried}
        failover={state.failover}
        comboItems={state.stats.data?.ai.accessChannels ?? []}
        accessKeyId={state.accessKeyId}
        accessKeyOptions={state.data?.accessKeys}
        patch={state.patch}
        total={state.data?.total}
      />
      <AccessLogTable
        data={state.data}
        isLoading={state.waitingForSettings || state.query.isLoading}
        error={state.query.isError ? state.query.error : null}
        onRetry={() => void state.query.refetch()}
        onRowOpen={state.setSelected}
        onPageChange={(next) => state.patch(pagePatch(next))}
        empty={
          <span className="text-meta text-muted">
            {state.fromSample && state.q && state.data?.total === 0
              ? '没有匹配的访问日志；该请求可能已超过访问日志保留期。'
              : '当前筛选条件下没有访问记录。'}
          </span>
        }
      />
      <AccessRetentionNote days={state.retentionDays} />
      <AccessLogDetail
        log={state.selected}
        onOpenChange={(open) => !open && state.setSelected(null)}
      />
    </div>
  );
}
