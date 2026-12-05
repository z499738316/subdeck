import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Radar, XCircle } from 'lucide-react';
import type { CheckRunView, TvboxSummaryResponse } from '@/lib/contracts/generated';
import type { Aggregate } from './aggregate-types';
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

type TvboxSummary = TvboxSummaryResponse['data'];
const TERMINAL = new Set(['finished', 'failed', 'cancelled']);

function Counts({ summary }: { summary: TvboxSummary }) {
  const entries: [keyof TvboxSummary, string, string][] = [
    ['targets', '目标', 'text-text'],
    ['passed', '通过', 'text-success'],
    ['suspect', '疑似失效', 'text-warn'],
    ['unknown', '未知', 'text-muted'],
    ['unchecked', '未体检', 'text-dim'],
  ];
  return (
    <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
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

function scopeOf(aggregate: Aggregate | null) {
  const ids = Array.isArray(aggregate?.config?.customResourceIds)
    ? aggregate!.config.customResourceIds
    : [];
  const numeric = ids.map(Number).filter((id) => Number.isInteger(id) && id > 0);
  return {
    scope:
      numeric.length > 0
        ? { mode: 'selected' as const, resourceIds: numeric }
        : { mode: 'all' as const },
    text:
      numeric.length > 0
        ? `仅检查该聚合引用的 ${numeric.length} 个 TVBox 资源`
        : '该聚合没有自定义资源，体检会覆盖全部启用的 TVBox 资源',
  };
}

/** 终态：刷新汇总/列表并解除按钮 busy；与轮询解耦便于控制函数行数。 */
function useTvboxRunTerminal(
  run: CheckRunView | null,
  queryClient: ReturnType<typeof useQueryClient>,
  setBusy: (value: boolean) => void,
) {
  React.useEffect(() => {
    if (!run || !TERMINAL.has(run.status)) return;
    void queryClient.invalidateQueries({ queryKey: queryKeys.tvboxCheckSummary });
    void queryClient.invalidateQueries({ queryKey: queryKeys.checkRuns({ type: 'tvbox' }) });
    setBusy(false);
  }, [run, queryClient, setBusy]);
}

function useTvboxRun(open: boolean, aggregate: Aggregate | null) {
  const queryClient = useQueryClient();
  const [runId, setRunId] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [expired, setExpired] = React.useState(false);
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
  useTvboxRunTerminal(run, queryClient, setBusy);

  const start = async () => {
    setBusy(true);
    setExpired(false);
    try {
      const created = await api.createCheckRun({
        type: 'tvbox',
        scope: { ...scopeOf(aggregate).scope, sampleChannels: false },
      });
      setRunId(created.data.id);
      toast.success('TVBox 体检已发起', '进度会自动刷新。');
    } catch (err) {
      toast.error('发起体检失败', errorMessage(err));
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

  return {
    run,
    busy,
    expired,
    running: Boolean(run && !TERMINAL.has(run.status)),
    start,
    cancel,
  };
}

function TvboxStatus({
  summary,
  runner,
  scopeText,
}: {
  summary: {
    data?: TvboxSummaryResponse;
    isPending: boolean;
    isError: boolean;
    error: unknown;
    refetch: () => void;
  };
  runner: ReturnType<typeof useTvboxRun>;
  scopeText: string;
}) {
  if (summary.isPending) return <LoadingState variant="form" rows={3} />;
  if (summary.isError)
    return <ErrorState compact error={summary.error} onRetry={summary.refetch} />;
  if (!summary.data) return null;
  return (
    <>
      <Counts summary={summary.data.data} />
      <InlineNote>{scopeText}</InlineNote>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="secondary"
          loading={runner.busy}
          disabled={runner.busy || runner.running}
          onClick={() => void runner.start()}
        >
          <Radar aria-hidden className="size-3.5" />
          发起体检
        </Button>
        {runner.running ? (
          <Button variant="ghost" size="sm" onClick={() => void runner.cancel()}>
            <XCircle aria-hidden className="size-3.5" />
            取消
          </Button>
        ) : null}
        <Button variant="ghost" size="sm" onClick={summary.refetch}>
          刷新概览
        </Button>
      </div>
      {runner.expired ? <InlineNote>该体检作业已过期，请重新发起。</InlineNote> : null}
      {runner.run ? <RunLine run={runner.run} /> : null}
    </>
  );
}

function RunLine({ run }: { run: CheckRunView }) {
  return (
    <div className="rounded-sm border border-info/40 bg-info-soft p-3 text-meta text-info">
      {TERMINAL.has(run.status) ? '体检完成' : '体检进行中'}：{run.progress.checked}/
      {run.progress.total} · 通过 {Number(run.summary.passed) || 0} · 疑似{' '}
      {Number(run.summary.suspect) || 0}
      {run.error ? <div className="text-danger">{run.error.message}</div> : null}
    </div>
  );
}

export function TvboxCheckDialog({
  open,
  onOpenChange,
  aggregate,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  aggregate: Aggregate | null;
}) {
  const summary = useQuery({
    queryKey: queryKeys.tvboxCheckSummary,
    queryFn: () => api.tvboxCheckSummary(),
    enabled: open,
  });
  const runner = useTvboxRun(open, aggregate);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        size="md"
        className="max-w-[840px]"
        data-testid="dialog-tvbox-check"
        aria-describedby={undefined}
      >
        <DialogHeader>
          <DialogTitle>TVBox 体检</DialogTitle>
          <DialogDescription>{aggregate?.name || 'TVBox 聚合'}</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-3">
          <TvboxStatus summary={summary} runner={runner} scopeText={scopeOf(aggregate).text} />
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
