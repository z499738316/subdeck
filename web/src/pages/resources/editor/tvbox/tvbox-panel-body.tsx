import { Button } from '@/components/ui/button';
import { StatusLamp } from '@/components/common/status-lamp';
import { formatDateTime, formatDuration, formatNumber } from '@/lib/format';
import type { TvboxRun, TvboxSummary } from './types';
import { runDurationMs, runProgress, runScopeLabel, runStatusLabel } from './types';

export function TvboxPanelBody({
  summary,
  onCancel,
  onOpenDetail,
}: {
  summary: TvboxSummary;
  onCancel: (run: TvboxRun) => void;
  onOpenDetail: (runId: string) => void;
}) {
  const active = summary.activeRun ?? null;
  return (
    <div className="flex flex-col gap-3">
      <TvboxSummaryStrip summary={summary} />
      {active ? <TvboxActiveRun run={active} onCancel={onCancel} /> : null}
      <TvboxLastRun
        run={summary.lastRun ?? null}
        onOpen={() => summary.lastRun?.runId && onOpenDetail(summary.lastRun.runId)}
      />
      <p className="text-meta text-dim">
        体检会请求站点与直播源；同一时间只允许一个批次，结果保留最近若干批。
      </p>
    </div>
  );
}

function TvboxSummaryStrip({ summary }: { summary: TvboxSummary }) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-1.5 text-meta">
        <StatusLamp status="ok" label={`通过 ${formatNumber(summary.passed ?? 0)}`} />
        <StatusLamp status="warn" label={`疑似 ${formatNumber(summary.suspect ?? 0)}`} />
        <StatusLamp status="busy" label={`未知 ${formatNumber(summary.unknown ?? 0)}`} />
        <StatusLamp status="idle" label={`未体检 ${formatNumber(summary.unchecked ?? 0)}`} />
        {summary.templateResources ? (
          <span className="rounded-xs border border-border-soft bg-surface-sunken px-1.5 py-0.5 text-muted">
            模板 {summary.templateResources} 个
          </span>
        ) : null}
        <span className="ml-auto text-dim">
          最近 {summary.lastCheckedAt ? formatDateTime(summary.lastCheckedAt) : '尚未体检'}
        </span>
      </div>
      {summary.parseErrors?.length ? (
        <p className="rounded-sm border border-warn/40 bg-warn-soft px-2 py-1.5 text-meta text-warn">
          {summary.parseErrors.length} 个资源无法解析，已跳过
        </p>
      ) : null}
    </div>
  );
}

function TvboxActiveRun({ run, onCancel }: { run: TvboxRun; onCancel: (run: TvboxRun) => void }) {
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
          data-testid="action-cancel-tvbox-check"
        >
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
        {runScopeLabel(run)} · 已用时 {formatDuration(runDurationMs(run) / 1000)}
      </p>
    </div>
  );
}

function TvboxLastRun({ run, onOpen }: { run: TvboxRun | null; onOpen: () => void }) {
  if (!run) return <p className="text-meta text-muted">尚未运行体检；可先点「立即体检」。</p>;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-sm border border-border-soft bg-surface px-2.5 py-2 text-meta">
      <span className="text-text-soft">最近批次</span>
      <span className="text-text">{runStatusLabel(run)}</span>
      <span className="text-muted">{formatDateTime(run.startedAt)}</span>
      <span className="text-success">通过 {formatNumber(run.passed ?? 0)}</span>
      <span className="text-warn">疑似 {formatNumber(run.suspect ?? 0)}</span>
      <Button variant="link" size="sm" className="ml-auto h-auto p-0" onClick={onOpen}>
        查看详情
      </Button>
    </div>
  );
}
