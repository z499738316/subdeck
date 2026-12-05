import * as React from 'react';
import { DataTable } from '@/components/common/data-table';
import type { AccessLogQuery } from '@/lib/contracts/generated';
import { AccessLogDetail } from './access-log-detail';
import { AccessFilters } from './access-filters';
import { comboQuery } from './access-combo';
import { accessColumns } from './access-log-columns';
import {
  ACCESS_KIND_OPTIONS,
  ACCESS_RANGES,
  ACCESS_STATUS_OPTIONS,
  type AccessRange,
} from './logs-labels';
import { useAccessLogs, useSettingsQuery, useTraffic } from './logs-queries';
import { enumParam, pageParam, pagePatch, stringParam, useLogsSearch } from './logs-url';
import type { LogsPatch } from './logs-url';
import { LogsPager } from './logs-pager';
import type { AccessLog, LogPage } from './log-model';
import type { AiAccessChannel } from './traffic-model';

const KIND_VALUES = ACCESS_KIND_OPTIONS.map(([value]) => value);
const STATUS_VALUES = ACCESS_STATUS_OPTIONS.map(([value]) => value);

function AccessLogTable({
  data,
  isLoading,
  error,
  onRetry,
  onRowOpen,
  onPageChange,
}: {
  data: LogPage<AccessLog> | undefined;
  isLoading: boolean;
  error: unknown;
  onRetry: () => void;
  onRowOpen: (row: AccessLog) => void;
  onPageChange: (page: number) => void;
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
        empty={<span className="text-meta text-muted">当前筛选条件下没有访问记录。</span>}
        ariaLabel="访问日志"
        caption="访问日志，包含类型、目标、摘要、状态、流量、耗时与来源"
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

function AccessFiltersSection({
  range,
  kind,
  status,
  q,
  combo,
  stream,
  comboItems,
  patch,
  total,
}: {
  range: AccessRange;
  kind: (typeof KIND_VALUES)[number];
  status: (typeof STATUS_VALUES)[number];
  q: string;
  combo: string;
  stream: boolean;
  comboItems: AiAccessChannel[];
  patch: (changes: LogsPatch, options?: { replace?: boolean }) => void;
  total?: number;
}) {
  const activeCount = [
    range !== '7d',
    kind !== 'all',
    status !== 'all',
    Boolean(q),
    Boolean(combo),
    stream,
  ].filter(Boolean).length;
  return (
    <AccessFilters
      range={range}
      kind={kind}
      status={status}
      q={q}
      combo={combo}
      stream={stream}
      comboItems={comboItems}
      activeCount={activeCount}
      total={total}
      onRange={(value) => patch({ range: value === '7d' ? null : value, page: null })}
      onKind={(value) => patch({ kind: value === 'all' ? null : value, page: null })}
      onStatus={(value) => patch({ status: value === 'all' ? null : value, page: null })}
      onQuery={(value) => patch({ accessQ: value || null, page: null }, { replace: true })}
      onCombo={(value) => patch({ combo: value === '__all__' ? null : value, page: null })}
      onStream={(value) => patch({ stream: value ? '1' : null, page: null })}
      onClear={() =>
        patch({
          range: null,
          kind: null,
          status: null,
          accessQ: null,
          combo: null,
          stream: null,
          page: null,
        })
      }
    />
  );
}

export function AccessLogsTab() {
  const { params, patch } = useLogsSearch();
  const range = enumParam(params, 'range', ACCESS_RANGES, '7d');
  const kind = enumParam(params, 'kind', KIND_VALUES, 'all');
  const status = enumParam(params, 'status', STATUS_VALUES, 'all');
  const q = stringParam(params, 'accessQ');
  const combo = stringParam(params, 'combo');
  const stream = params.get('stream') === '1';
  const page = pageParam(params);
  const [selected, setSelected] = React.useState<AccessLog | null>(null);

  const statsRange = range === '90d' ? '30d' : range;
  const stats = useTraffic(statsRange, kind === 'ai');
  const settings = useSettingsQuery();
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
  const query = useAccessLogs(queryParams);
  const data = query.data;
  const retentionDays = settings.data?.data.settings.logRetentionDays || '90';

  return (
    <div className="flex flex-col gap-3" data-testid="tab-access">
      <AccessFiltersSection
        range={range}
        kind={kind}
        status={status}
        q={q}
        combo={combo}
        stream={stream}
        comboItems={stats.data?.ai.accessChannels ?? []}
        patch={patch}
        total={data?.total}
      />
      <AccessLogTable
        data={data}
        isLoading={query.isLoading}
        error={query.isError ? query.error : null}
        onRetry={() => void query.refetch()}
        onRowOpen={setSelected}
        onPageChange={(next) => patch(pagePatch(next))}
      />
      <p className="text-meta text-muted">
        访问日志保留 {retentionDays} 天（可在「日志设置」调整）；查询参数不会记录， 公开链接中的
        token 不会进入日志。点击「查看」可打开完整详情。
      </p>
      <AccessLogDetail log={selected} onOpenChange={(open) => !open && setSelected(null)} />
    </div>
  );
}
