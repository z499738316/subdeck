import { X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ListPagination } from '@/components/common/list-pagination';
import { StatusLamp } from '@/components/common/status-lamp';
import { formatDateTime, formatDuration, formatNumber } from '@/lib/format';
import { BookSourceFilters, BookSourceList } from './book-source-list';
import type { BookSourceOverview, BookSourceRun } from './types';
import { runDurationMs, runProgress, runStatusLabel, summaryStats } from './types';

export function BookSourcePanelBody({
  data,
  status,
  q,
  recheckingHash,
  onStatus,
  onQ,
  onPage,
  onOpen,
  onRecheck,
  onCancel,
}: {
  data: BookSourceOverview;
  status: string;
  q: string;
  recheckingHash: string | null;
  onStatus: (status: string) => void;
  onQ: (q: string) => void;
  onPage: (page: number) => void;
  onOpen: (hash: string) => void;
  onRecheck: (hash: string) => void;
  onCancel: (run: BookSourceRun) => void;
}) {
  const stats = summaryStats(data.summary);
  return (
    <div className="flex flex-col gap-3">
      <BookSourceSummaryStrip data={data} />
      {data.activeRun ? <BookSourceActiveRun run={data.activeRun} onCancel={onCancel} /> : null}
      <BookSourceFilters status={status} onStatus={onStatus} q={q} onQ={onQ} />
      <BookSourceList
        items={data.items}
        recheckingHash={recheckingHash}
        disabled={Boolean(data.activeRun)}
        onOpen={onOpen}
        onRecheck={onRecheck}
      />
      <ListPagination
        total={data.total}
        page={data.page}
        pageSize={data.pageSize}
        pageCount={data.pageCount}
        unit="条"
        onPageChange={onPage}
      />
      <p className="text-meta text-dim">
        体检会访问书源站点（L1/L2 探测），数量上限 {formatNumber(data.limits.maxSources ?? 0)}
        ，请确保有权访问。
        {stats.parseErrorCount ? ` 另有 ${stats.parseErrorCount} 个合集解析失败。` : ''}
      </p>
    </div>
  );
}

function BookSourceSummaryStrip({ data }: { data: BookSourceOverview }) {
  const summary = data.summary;
  const stats = summaryStats(summary);
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-sm border border-border-soft bg-surface-sunken px-2.5 py-2 text-meta">
      <StatusLamp status="ok" label={`通过 ${formatNumber(stats.passed)}`} />
      <StatusLamp status="warn" label={`疑似 ${formatNumber(stats.suspect)}`} />
      <StatusLamp status="busy" label={`未知 ${formatNumber(stats.unknown)}`} />
      <StatusLamp status="idle" label={`未体检 ${formatNumber(stats.unchecked)}`} />
      {stats.expired ? <span className="text-warn">过期 {stats.expired}</span> : null}
      <span className="text-dim">
        自动体检 {summary.autoEnabled ? `每 ${summary.autoIntervalHours ?? 24} 小时` : '已关闭'}
      </span>
      <span className="ml-auto text-dim">
        最近 {summary.lastCheckedAt ? formatDateTime(summary.lastCheckedAt) : '尚未体检'}
      </span>
    </div>
  );
}

function BookSourceActiveRun({
  run,
  onCancel,
}: {
  run: BookSourceRun;
  onCancel: (run: BookSourceRun) => void;
}) {
  return (
    <div className="rounded-sm border border-accent/40 bg-accent-soft p-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-meta">
        <span className="font-medium text-text">
          {runStatusLabel(run)} · {formatNumber(run.checked ?? 0)}/{formatNumber(run.total ?? 0)}
        </span>
        <Button
          variant="danger-outline"
          size="sm"
          onClick={() => onCancel(run)}
          data-testid="action-cancel-book-source-check"
        >
          <X aria-hidden className="size-3.5" />
          取消体检
        </Button>
      </div>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface-active">
        <div
          className="h-full rounded-full bg-accent-fill transition-[width]"
          style={{ width: `${runProgress(run)}%` }}
        />
      </div>
      <p className="mt-1 text-meta text-muted">
        已用时 {formatDuration(runDurationMs(run) / 1000)} · 请求{' '}
        {formatNumber(run.requestCount ?? 0)}
      </p>
    </div>
  );
}
