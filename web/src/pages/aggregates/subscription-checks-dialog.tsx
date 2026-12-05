import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Radar, RefreshCw, XCircle } from 'lucide-react';
import type { CheckRunView, SubscriptionOverviewResponse } from '@/lib/contracts/generated';
import { api } from '@/lib/api';
import { ApiError, errorMessage } from '@/lib/errors';
import { queryKeys } from '@/lib/query-keys';
import { toast } from '@/lib/toast';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { ErrorState } from '@/components/common/error-state';
import { LoadingState } from '@/components/common/loading-state';
import { InlineNote } from './ui-bits';

type Summary = SubscriptionOverviewResponse['meta']['summary'];

const TERMINAL = new Set(['finished', 'failed', 'cancelled']);

function SummaryChips({ summary }: { summary: Summary }) {
  const entries: [keyof Summary, string, string][] = [
    ['total', '总数', 'text-text'],
    ['ok', '正常', 'text-success'],
    ['failed', '失败', 'text-danger'],
    ['attention', '需关注', 'text-warn'],
    ['never', '未体检', 'text-muted'],
    ['running', '进行中', 'text-info'],
  ];
  return (
    <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
      {entries.map(([key, label, tone]) => (
        <div key={key} className="rounded-sm border border-border-soft bg-surface px-2 py-1.5">
          <div className="text-meta text-muted">{label}</div>
          <div className={`font-mono text-title-sm font-semibold num ${tone}`}>
            {Number(summary[key]) || 0}
          </div>
        </div>
      ))}
    </div>
  );
}

function RunProgress({ run }: { run: CheckRunView }) {
  const total = Math.max(1, run.progress.total);
  const done = run.progress.checked;
  const percent = Math.min(100, Math.round((done / total) * 100));
  const items = run.summary.items ?? [];
  return (
    <div className="flex flex-col gap-1 rounded-sm border border-info/40 bg-info-soft p-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-meta">
        <span className="text-info">
          {TERMINAL.has(run.status) ? '本次体检已结束' : '体检进行中'}：{done}/{total}
        </span>
        <span className="font-mono text-muted">
          正常 {Number(run.summary.ok) || 0} · 失败 {Number(run.summary.failed) || 0} · 未完成{' '}
          {Number(run.summary.incomplete) || 0}
        </span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-surface-active">
        <div className="h-full bg-info transition-[width]" style={{ width: `${percent}%` }} />
      </div>
      {items.length ? (
        <ul className="max-h-40 overflow-auto text-meta text-text-soft">
          {items.map((row) => (
            <li
              key={row.subscriptionId || row.name}
              className="flex justify-between gap-2 border-t border-border-soft py-1"
            >
              <span className="truncate">{row.displayName || row.name || ''}</span>
              <span className="shrink-0 font-mono text-muted">{row.status || ''}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {run.error ? <span className="text-meta text-danger">{run.error.message}</span> : null}
    </div>
  );
}

function useSubscriptionCheckRun(open: boolean, activeRunId: string) {
  const queryClient = useQueryClient();
  const [runId, setRunId] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [expired, setExpired] = React.useState(false);

  React.useEffect(() => {
    if (activeRunId) setRunId(activeRunId);
  }, [activeRunId]);

  const runQuery = useQuery({
    queryKey: queryKeys.checkRun(runId),
    queryFn: () => api.checkRun(runId),
    enabled: open && Boolean(runId),
    refetchInterval: (query) =>
      query.state.data && TERMINAL.has(query.state.data.data.status) ? false : 2000,
  });

  React.useEffect(() => {
    if (!(runQuery.error instanceof ApiError) || runQuery.error.status !== 404) return;
    setExpired(true);
    setRunId('');
  }, [runQuery.error]);

  const run = runQuery.data?.data ?? null;

  React.useEffect(() => {
    if (!run || !TERMINAL.has(run.status)) return;
    void queryClient.invalidateQueries({ queryKey: queryKeys.subscriptionChecks });
    void queryClient.invalidateQueries({ queryKey: queryKeys.subscriptions });
    setBusy(false);
  }, [run, queryClient]);

  const runAll = async () => {
    setBusy(true);
    setExpired(false);
    try {
      const created = await api.createCheckRun({ type: 'subscription', scope: { mode: 'all' } });
      setRunId(created.data.id);
      toast.success('全部体检已发起', '后台会并发执行，进度会自动刷新。');
    } catch (err) {
      toast.error('发起全部体检失败', errorMessage(err));
      setBusy(false);
    }
  };

  const cancel = async () => {
    if (!run) return;
    try {
      await api.cancelCheckRun(run.id);
      await runQuery.refetch();
    } catch (err) {
      toast.error('取消失败', errorMessage(err));
    }
  };

  return { busy, expired, run, running: Boolean(run && !TERMINAL.has(run.status)), runAll, cancel };
}

function ChecksContent({
  query,
  runner,
}: {
  query: ReturnType<typeof useSubscriptionOverview>;
  runner: ReturnType<typeof useSubscriptionCheckRun>;
}) {
  if (query.isPending) return <LoadingState variant="form" rows={5} />;
  if (query.isError) return <ErrorState compact error={query.error} onRetry={query.refetch} />;
  if (!query.data) return null;
  const meta = query.data.meta;
  return (
    <>
      <SummaryChips summary={meta.summary} />
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="secondary"
          loading={runner.busy}
          disabled={runner.busy || runner.running}
          onClick={runner.runAll}
        >
          <Radar aria-hidden className="size-3.5" />
          全部体检
        </Button>
        {runner.running ? (
          <Button variant="ghost" size="sm" onClick={() => void runner.cancel()}>
            <XCircle aria-hidden className="size-3.5" />
            取消
          </Button>
        ) : null}
        <Button variant="ghost" size="sm" onClick={() => void query.refetch()}>
          <RefreshCw aria-hidden className="size-3.5" />
          刷新
        </Button>
        <InlineNote>
          上次完成 {meta.lastCheckedAt || '暂无'} · 自动体检{' '}
          {meta.auto?.enabled ? '启用' : '未启用'}
        </InlineNote>
      </div>
      {runner.expired ? <InlineNote>该体检作业已过期，请重新发起。</InlineNote> : null}
      {runner.run ? <RunProgress run={runner.run} /> : null}
      {!meta.engineReady ? <InlineNote>订阅引擎未就绪，当前只展示历史结果。</InlineNote> : null}
    </>
  );
}

function useSubscriptionOverview(open: boolean) {
  return useQuery({
    queryKey: queryKeys.subscriptionChecks,
    queryFn: () => api.subscriptionChecks({}),
    enabled: open,
  });
}

export function SubscriptionChecksDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const query = useSubscriptionOverview(open);
  const activeRun = query.data?.meta.activeRun;
  const activeRunId =
    activeRun && typeof activeRun === 'object' && 'id' in activeRun
      ? String((activeRun as { id?: unknown }).id || '')
      : '';
  const runner = useSubscriptionCheckRun(open, activeRunId);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        size="lg"
        className="max-w-[840px]"
        data-testid="dialog-subscription-checks"
        aria-describedby={undefined}
      >
        <DialogHeader>
          <DialogTitle>代理订阅体检</DialogTitle>
          <DialogDescription>
            只探测订阅首个远程地址；结果不保存完整 URL。手动体检不限频，同一订阅同时只允许一次体检。
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-3">
          <ChecksContent query={query} runner={runner} />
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
