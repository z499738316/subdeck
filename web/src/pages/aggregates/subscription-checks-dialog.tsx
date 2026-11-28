import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Radar, RefreshCw } from 'lucide-react';
import type { JsonObject } from '@/lib/api-types';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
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

function SummaryChips({ summary }: { summary: JsonObject }) {
  const entries: [string, string, string][] = [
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

function RunProgress({ run }: { run: JsonObject }) {
  const total = Math.max(1, Number(run.total) || 0);
  const done = Number(run.done) || 0;
  const percent = Math.min(100, Math.round((done / total) * 100));
  return (
    <div className="flex flex-col gap-1 rounded-sm border border-info/40 bg-info-soft p-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-meta">
        <span className="text-info">
          {run.finished ? '本次体检已完成' : '体检进行中'}：{done}/{total}
        </span>
        <span className="font-mono text-muted">
          正常 {Number(run.ok) || 0} · 失败 {Number(run.failed) || 0} · 未完成{' '}
          {Number(run.incomplete) || 0}
        </span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-surface-active">
        <div className="h-full bg-info transition-[width]" style={{ width: `${percent}%` }} />
      </div>
      {Array.isArray(run.items) ? (
        <ul className="max-h-40 overflow-auto text-meta text-text-soft">
          {run.items.map((item) => {
            const row = item as JsonObject;
            return (
              <li
                key={String(row.name)}
                className="flex justify-between gap-2 border-t border-border-soft py-1"
              >
                <span className="truncate">{String(row.displayName || row.name || '')}</span>
                <span className="shrink-0 font-mono text-muted">{String(row.status || '')}</span>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}

function useSubscriptionCheckRun(open: boolean, activeRun: JsonObject | null) {
  const queryClient = useQueryClient();
  const [runId, setRunId] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => {
    if (activeRun?.runId && !activeRun.finished) setRunId(String(activeRun.runId));
  }, [activeRun]);
  const runQuery = useQuery({
    queryKey: ['subscription-check-run', runId],
    queryFn: () => api.subscriptionCheckRun(runId),
    enabled: open && Boolean(runId),
    refetchInterval: (run) => (run.state.data?.finished ? false : 2000),
  });
  React.useEffect(() => {
    if (!runQuery.data?.finished) return;
    void queryClient.invalidateQueries({ queryKey: queryKeys.subscriptionChecks });
    void queryClient.invalidateQueries({ queryKey: queryKeys.subscriptions });
    setBusy(false);
  }, [runQuery.data, queryClient]);
  const runAll = async () => {
    setBusy(true);
    try {
      const run = await api.runAllSubscriptionChecks();
      setRunId(String(run.runId || ''));
      toast.success('全部体检已发起', '后台会并发执行，进度会自动刷新。');
    } catch (err) {
      toast.error('发起全部体检失败', errorMessage(err));
      setBusy(false);
    }
  };
  return { busy, runAll, activeRun: runQuery.data || activeRun };
}

function ChecksContent({
  query,
  busy,
  activeRun,
  onRunAll,
}: {
  query: {
    data?: {
      summary: unknown;
      lastCheckedAt: string;
      auto?: { enabled?: boolean };
      engineReady: boolean;
    };
    isPending: boolean;
    isError: boolean;
    error: unknown;
    refetch: () => void;
  };
  busy: boolean;
  activeRun: JsonObject | null;
  onRunAll: () => void;
}) {
  if (query.isPending) return <LoadingState variant="form" rows={5} />;
  if (query.isError) return <ErrorState compact error={query.error} onRetry={query.refetch} />;
  if (!query.data) return null;
  return (
    <>
      <SummaryChips summary={query.data.summary as unknown as JsonObject} />
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="secondary"
          loading={busy}
          disabled={busy || Boolean(activeRun && !activeRun.finished)}
          onClick={onRunAll}
        >
          <Radar aria-hidden className="size-3.5" />
          全部体检
        </Button>
        <Button variant="ghost" size="sm" onClick={query.refetch}>
          <RefreshCw aria-hidden className="size-3.5" />
          刷新
        </Button>
        <InlineNote>
          上次完成 {query.data.lastCheckedAt || '暂无'} · 自动体检{' '}
          {query.data.auto?.enabled ? '已启用' : '未启用'}
        </InlineNote>
      </div>
      {activeRun ? <RunProgress run={activeRun} /> : null}
      {!query.data.engineReady ? (
        <InlineNote>订阅引擎未就绪，当前只展示历史结果。</InlineNote>
      ) : null}
    </>
  );
}

export function SubscriptionChecksDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const query = useQuery({
    queryKey: queryKeys.subscriptionChecks,
    queryFn: () => api.subscriptionChecks(),
    enabled: open,
  });
  const activeRun = (query.data?.activeRun as JsonObject | null) || null;
  const runner = useSubscriptionCheckRun(open, activeRun);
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
          <ChecksContent
            query={query}
            busy={runner.busy}
            activeRun={runner.activeRun}
            onRunAll={() => void runner.runAll()}
          />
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
