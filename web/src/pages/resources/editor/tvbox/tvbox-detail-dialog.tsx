import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';
import { ListPagination } from '@/components/common/list-pagination';
import { LoadingState } from '@/components/common/loading-state';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { formatDateTime, formatDuration, formatNumber } from '@/lib/format';
import { cn } from '@/lib/utils';
import { ApiError } from '@/lib/errors';
import { useTvboxDetail, useTvboxRuns } from './use-tvbox-data';
import type { TvboxDetail, TvboxRun, TvboxRunIssue } from './types';
import { runDurationMs, runProgress, runScopeLabel, runStatusLabel } from './types';

export function TvboxDetailDialog({
  open,
  onOpenChange,
  runId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  runId: string | null;
}) {
  const detail = useTvboxDetail(open ? runId : null);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="xl" className="max-w-[1080px]" data-testid="dialog-tvbox-detail">
        <DialogHeader>
          <DialogTitle>TVBox 体检详情</DialogTitle>
          <DialogDescription>批次 {runId || '—'} · 进行中会自动刷新</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex min-h-0 flex-col gap-3">
          {detail.isPending ? <LoadingState variant="table" rows={10} /> : null}
          {detail.isError ? (
            detail.error instanceof ApiError && detail.error.status === 404 ? (
              <ErrorState
                title="作业已过期"
                message="已过期，请重新发起。"
                compact
                onRetry={() => void detail.refetch()}
              />
            ) : (
              <ErrorState error={detail.error} compact onRetry={() => void detail.refetch()} />
            )
          ) : null}
          {detail.data ? <DetailBody detail={detail.data} /> : null}
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DetailBody({ detail }: { detail: TvboxDetail }) {
  const run = detail.run;
  const [tab, setTab] = useState('summary');
  return (
    <>
      <RunOverview run={run} />
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList aria-label="体检详情分区">
          <TabsTrigger value="summary">汇总</TabsTrigger>
          <TabsTrigger value="issues">
            解析失败 {detail.parseErrors.length + detail.skipped.length}
          </TabsTrigger>
          <TabsTrigger value="history">历史</TabsTrigger>
        </TabsList>
        <TabsContent value="summary">
          <RunSummary run={run} />
        </TabsContent>
        <TabsContent value="issues">
          <IssueList parseErrors={detail.parseErrors} skipped={detail.skipped} />
        </TabsContent>
        <TabsContent value="history">
          <RunHistory currentRunId={run.runId} />
        </TabsContent>
      </Tabs>
    </>
  );
}

function RunOverview({ run }: { run: TvboxRun }) {
  return (
    <div className="rounded-sm border border-border-soft bg-surface-sunken p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-meta">
          <span className="font-mono text-body font-semibold text-text">{runStatusLabel(run)}</span>
          <span className="text-muted">{formatDateTime(run.startedAt)}</span>
          <span className="text-muted">耗时 {formatDuration(runDurationMs(run) / 1000)}</span>
        </div>
        <span className="font-mono text-meta text-text-soft">
          {formatNumber(run.checked ?? 0)}/{formatNumber(run.total ?? 0)}
        </span>
      </div>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface-active">
        <div
          className="h-full rounded-full bg-accent-fill transition-[width]"
          style={{ width: `${runProgress(run)}%` }}
        />
      </div>
      <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-meta text-muted sm:grid-cols-4">
        <div>
          <dt className="inline text-dim">范围 </dt>
          <dd className="inline text-text-soft">{runScopeLabel(run)}</dd>
        </div>
        <div>
          <dt className="inline text-dim">通过 </dt>
          <dd className="inline text-success">{formatNumber(run.passed ?? 0)}</dd>
        </div>
        <div>
          <dt className="inline text-dim">疑似 </dt>
          <dd className="inline text-warn">{formatNumber(run.suspect ?? 0)}</dd>
        </div>
        <div>
          <dt className="inline text-dim">请求 </dt>
          <dd className="inline text-text-soft">{formatNumber(run.requestCount ?? 0)}</dd>
        </div>
      </dl>
    </div>
  );
}

function RunSummary({ run }: { run: TvboxRun }) {
  const rows: Array<{ label: string; value: number; tone?: string }> = [
    { label: '通过', value: run.passed ?? 0, tone: 'text-success' },
    { label: '疑似', value: run.suspect ?? 0, tone: 'text-warn' },
    { label: '未知', value: run.unknown ?? 0 },
    { label: '未开始', value: run.notStarted ?? 0 },
    { label: '已取消', value: run.cancelled ? 1 : 0 },
    { label: '超时', value: run.timedOut ? 1 : 0 },
    { label: '已中断', value: run.interrupted ? 1 : 0 },
    { label: '抽样直播', value: run.sampleChannels ? 1 : 0 },
    { label: '直播源', value: run.liveLists ?? 0 },
    { label: '频道', value: run.channels ?? 0 },
    { label: '坏行', value: run.badLines ?? 0 },
  ];
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-1 rounded-sm border border-border-soft bg-surface p-3 text-meta sm:grid-cols-4">
      {rows.map((row) => (
        <div key={row.label} className="flex items-center justify-between gap-2">
          <dt className="text-dim">{row.label}</dt>
          <dd className={cn('font-mono text-text-soft', row.tone)}>{formatNumber(row.value)}</dd>
        </div>
      ))}
    </dl>
  );
}

function issueRow(issue: TvboxRunIssue, index: number) {
  return (
    <tr
      key={`${issue.id ?? issue.name ?? 'issue'}-${index}`}
      className="border-t border-border-soft"
    >
      <td className="max-w-[260px] truncate px-2 py-1.5 text-text-soft">
        {issue.displayName || issue.name || '—'}
      </td>
      <td className="max-w-[320px] truncate px-2 py-1.5 text-muted">{issue.reason || '—'}</td>
      <td className="px-2 py-1.5 font-mono text-text-soft">{issue.id ?? '—'}</td>
    </tr>
  );
}

function IssueList({
  parseErrors,
  skipped,
}: {
  parseErrors: TvboxRunIssue[];
  skipped: TvboxRunIssue[];
}) {
  if (!parseErrors.length && !skipped.length) {
    return <EmptyState compact title="没有解析失败或跳过的资源" />;
  }
  return (
    <div className="flex flex-col gap-3">
      <IssueSection title={`解析失败 ${parseErrors.length}`} issues={parseErrors} />
      <IssueSection title={`已跳过 ${skipped.length}`} issues={skipped} />
    </div>
  );
}

function IssueSection({ title, issues }: { title: string; issues: TvboxRunIssue[] }) {
  if (!issues.length) return null;
  return (
    <div className="max-h-[32dvh] overflow-auto rounded-sm border border-border-soft">
      <table className="w-full min-w-[520px] text-meta">
        <caption className="bg-surface-sunken px-2 py-1.5 text-left text-muted">{title}</caption>
        <thead className="bg-surface-sunken text-left text-muted">
          <tr>
            <th className="px-2 py-1.5 font-medium">资源</th>
            <th className="px-2 py-1.5 font-medium">原因</th>
            <th className="px-2 py-1.5 font-medium">ID</th>
          </tr>
        </thead>
        <tbody>{issues.map((issue, index) => issueRow(issue, index))}</tbody>
      </table>
    </div>
  );
}

function RunHistory({ currentRunId }: { currentRunId?: string }) {
  const [page, setPage] = useState(1);
  const runs = useTvboxRuns(true, page);
  if (runs.isPending) return <LoadingState variant="table" rows={5} />;
  if (runs.isError)
    return <ErrorState error={runs.error} compact onRetry={() => void runs.refetch()} />;
  const data = runs.data;
  if (!data?.items.length) return <EmptyState compact title="暂无体检历史" />;
  return (
    <>
      <ul className="flex max-h-[42dvh] flex-col gap-1.5 overflow-y-auto">
        {data.items.map((run) => (
          <li
            key={run.runId}
            className={cn(
              'flex flex-wrap items-center gap-x-3 gap-y-1 rounded-sm border px-2.5 py-1.5 text-meta',
              run.runId === currentRunId
                ? 'border-accent bg-accent-soft text-text'
                : 'border-border-soft bg-surface text-text-soft',
            )}
          >
            <span className="font-mono font-medium">{runStatusLabel(run)}</span>
            <span className="text-muted">{formatDateTime(run.startedAt)}</span>
            <span>
              {formatNumber(run.checked ?? 0)}/{formatNumber(run.total ?? 0)}
            </span>
            <span className="ml-auto font-mono text-dim">{run.runId}</span>
          </li>
        ))}
      </ul>
      <ListPagination
        total={data.pagination.total}
        page={data.pagination.page}
        pageSize={data.pagination.pageSize}
        pageCount={data.pagination.totalPages}
        unit="条"
        onPageChange={setPage}
      />
    </>
  );
}
