import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Radar } from 'lucide-react';
import type { Aggregate, JsonObject } from '@/lib/api-types';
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

function Counts({ summary }: { summary: JsonObject }) {
  const entries: [string, string, string][] = [
    ['targets', '目标', 'text-text'],
    ['pass', '通过', 'text-success'],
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
  return {
    ids,
    scope: ids.length ? { mode: 'selected', resourceIds: ids } : { mode: 'all' },
    text: ids.length
      ? `仅检查该聚合引用的 ${ids.length} 个 TVBox 资源`
      : '该聚合没有自定义资源，体检会覆盖全部启用的 TVBox 资源',
  };
}

function useTvboxRun(open: boolean, aggregate: Aggregate | null) {
  const queryClient = useQueryClient();
  const [runId, setRunId] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const run = useQuery({
    queryKey: ['tvbox-check-run', runId],
    queryFn: () => api.tvboxCheckRun(runId),
    enabled: open && Boolean(runId),
    refetchInterval: (query) => (query.state.data?.finished ? false : 2000),
  });
  React.useEffect(() => {
    if (!run.data?.finished) return;
    void queryClient.invalidateQueries({ queryKey: queryKeys.tvboxCheckSummary });
    setBusy(false);
  }, [run.data, queryClient]);
  const start = async () => {
    setBusy(true);
    try {
      const result = await api.runTvboxChecks({
        scope: scopeOf(aggregate).scope,
        sampleChannels: false,
      });
      const runData = result.run as JsonObject | undefined;
      setRunId(String(runData?.runId || ''));
      toast.success('TVBox 体检已发起', '进度会自动刷新。');
    } catch (err) {
      toast.error('发起体检失败', errorMessage(err));
      setBusy(false);
    }
  };
  return { run, busy, start };
}

function TvboxStatus({
  summary,
  run,
  busy,
  scopeText,
  onStart,
}: {
  summary: {
    data?: { summary: JsonObject };
    isPending: boolean;
    isError: boolean;
    error: unknown;
    refetch: () => void;
  };
  run: { data?: JsonObject };
  busy: boolean;
  scopeText: string;
  onStart: () => void;
}) {
  if (summary.isPending) return <LoadingState variant="form" rows={3} />;
  if (summary.isError)
    return <ErrorState compact error={summary.error} onRetry={summary.refetch} />;
  if (!summary.data) return null;
  return (
    <>
      <Counts summary={summary.data.summary || {}} />
      <InlineNote>{scopeText}</InlineNote>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="secondary"
          loading={busy}
          disabled={busy || Boolean(run.data && !run.data.finished)}
          onClick={onStart}
        >
          <Radar aria-hidden className="size-3.5" />
          发起体检
        </Button>
        <Button variant="ghost" size="sm" onClick={summary.refetch}>
          刷新概览
        </Button>
      </div>
      {run.data ? (
        <div className="rounded-sm border border-info/40 bg-info-soft p-3 text-meta text-info">
          {run.data.finished ? '体检完成' : '体检进行中'}：{Number(run.data.checked) || 0}/
          {Number(run.data.total) || 0} · 通过 {Number(run.data.passed) || 0} · 疑似{' '}
          {Number(run.data.suspect) || 0}
        </div>
      ) : null}
    </>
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
          <TvboxStatus
            summary={summary}
            run={runner.run}
            busy={runner.busy}
            scopeText={scopeOf(aggregate).text}
            onStart={() => void runner.start()}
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
