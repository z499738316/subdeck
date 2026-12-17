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
  enumParam,
  pageParam,
  pagePatch,
  positiveIntParam,
  stringParam,
  useLogsSearch,
  useTabRangeCleanup,
} from './logs-url';
import type { LogsPatch } from './logs-url';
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
  accessKey: null,
  fromSample: null,
  page: null,
};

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
      comboItems={props.comboItems}
      accessKeyId={props.accessKeyId}
      accessKeyOptions={props.accessKeyOptions}
      activeCount={activeFilterCount(props)}
      total={props.total}
      onRange={(value) => props.patch({ range: value === '7d' ? null : value, page: null })}
      onKind={(value) => props.patch({ kind: value === 'all' ? null : value, page: null })}
      onStatus={(value) => props.patch({ status: value === 'all' ? null : value, page: null })}
      onQuery={(value) => props.patch({ accessQ: value || null, page: null }, { replace: true })}
      onCombo={(value) => props.patch({ combo: value === '__all__' ? null : value, page: null })}
      onStream={(value) => props.patch({ stream: value ? '1' : null, page: null })}
      onAccessKey={(value) => {
        const id = Number(value);
        const valid = Number.isSafeInteger(id) && id >= 1;
        props.patch({ accessKey: value === '__all__' || !valid ? null : id, page: null });
      }}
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

export function AccessLogsTab() {
  const { params, patch } = useLogsSearch();
  const settings = useSettingsQuery();
  const { range, rangeOptions, waitingForSettings, retentionDays, page, owned } = useAccessRange(
    params,
    patch,
    settings,
  );
  const kind = enumParam(params, 'kind', KIND_VALUES, 'all');
  const status = enumParam(params, 'status', STATUS_VALUES, 'all');
  const q = stringParam(params, 'accessQ');
  const combo = stringParam(params, 'combo');
  const stream = params.get('stream') === '1';
  const accessKeyId = positiveIntParam(params, 'accessKey');
  const fromSample = params.get('fromSample') === '1';
  const [selected, setSelected] = React.useState<AccessLog | null>(null);
  const stats = useTraffic(trafficRangeFor(range), kind === 'ai' && owned);
  const query = useAccessLogs(
    buildAccessQuery({ range, kind, status, q, combo, stream, accessKeyId, page }),
    !waitingForSettings && owned,
  );
  const data = query.data;

  return (
    <div className="flex flex-col gap-3" data-testid="tab-access">
      <AccessFiltersSection
        range={range}
        rangeOptions={rangeOptions}
        kind={kind}
        status={status}
        q={q}
        combo={combo}
        stream={stream}
        comboItems={stats.data?.ai.accessChannels ?? []}
        accessKeyId={accessKeyId}
        accessKeyOptions={data?.accessKeys}
        patch={patch}
        total={data?.total}
      />
      <AccessLogTable
        data={data}
        isLoading={waitingForSettings || query.isLoading}
        error={query.isError ? query.error : null}
        onRetry={() => void query.refetch()}
        onRowOpen={setSelected}
        onPageChange={(next) => patch(pagePatch(next))}
        empty={
          <span className="text-meta text-muted">
            {fromSample && q && data?.total === 0
              ? '没有匹配的访问日志；该请求可能已超过访问日志保留期。'
              : '当前筛选条件下没有访问记录。'}
          </span>
        }
      />
      <AccessRetentionNote days={retentionDays} />
      <AccessLogDetail log={selected} onOpenChange={(open) => !open && setSelected(null)} />
    </div>
  );
}
