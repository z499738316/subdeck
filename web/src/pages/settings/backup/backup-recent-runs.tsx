import { EmptyState } from '@/components/common/empty-state';
import { LoadingState } from '@/components/common/loading-state';
import { StatusChip } from '@/components/common/status-chip';
import { formatBytes, formatDateTime } from '@/lib/format';
import { basenameOf, categoryLabel } from './backup-format';
import { REMOTE_RESULT_LABELS, type BackupRun } from './backup-model';

const OUTCOME_LABELS: Record<BackupRun['outcome'], string> = {
  succeeded: '成功',
  failed: '失败',
  interrupted: '中断',
};

const OUTCOME_TONES: Record<BackupRun['outcome'], 'success' | 'danger' | 'warn'> = {
  succeeded: 'success',
  failed: 'danger',
  interrupted: 'warn',
};

function localFileLabel(run: BackupRun): string {
  if (run.outcome === 'interrupted') return '未生成半成品';
  return run.localFileExists ? '本地包保留' : '本地包未生成';
}

function failureLabel(run: BackupRun): string {
  const http = run.httpStatus ? `（HTTP ${run.httpStatus}）` : '';
  return `${categoryLabel(run.category)}${http}`;
}

function RunSegments({ run }: { run: BackupRun }) {
  return (
    <p className="flex flex-wrap gap-x-2 text-meta text-dim">
      <span>{run.encrypted ? '加密' : '未加密'}</span>
      <span aria-hidden>·</span>
      <span>{REMOTE_RESULT_LABELS[run.remoteResult]}</span>
      {run.outcome !== 'succeeded' ? (
        <>
          <span aria-hidden>·</span>
          <span>{localFileLabel(run)}</span>
        </>
      ) : null}
      {run.cleanupWarning ? (
        <>
          <span aria-hidden>·</span>
          <span className="text-warn">清理未完成</span>
        </>
      ) : null}
      {run.outcome === 'failed' ? (
        <>
          <span aria-hidden>·</span>
          <span className="text-danger">{failureLabel(run)}</span>
        </>
      ) : null}
    </p>
  );
}

function RecentRunRow({ run }: { run: BackupRun }) {
  const name = basenameOf(run.filename);
  return (
    <li className="flex flex-col gap-1 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <StatusChip tone={OUTCOME_TONES[run.outcome]}>{OUTCOME_LABELS[run.outcome]}</StatusChip>
        <span className="text-meta text-muted">{formatDateTime(run.startedAt)}</span>
        <span className="ml-auto whitespace-nowrap text-meta text-muted">
          {run.sizeBytes === null ? '—' : formatBytes(run.sizeBytes)}
        </span>
      </div>
      <p className="truncate font-mono text-meta text-text-soft" title={name}>
        {name}
      </p>
      <RunSegments run={run} />
    </li>
  );
}

function RecentRunsList({ runs }: { runs: BackupRun[] }) {
  return (
    <ul aria-label="最近备份记录" className="divide-y divide-border-soft">
      {runs.map((run) => (
        <RecentRunRow key={`${run.startedAt}-${run.outcome}`} run={run} />
      ))}
    </ul>
  );
}

function RecentRunsBody({
  runs,
  pending,
  error,
}: {
  runs?: BackupRun[];
  pending: boolean;
  error: boolean;
}) {
  if (pending && !runs) return <LoadingState variant="table" rows={3} label="正在读取备份记录" />;
  if (error && !runs?.length) {
    return <p className="text-meta text-muted">备份记录不可用；重试状态读取后显示。</p>;
  }
  if (!runs?.length) {
    return (
      <EmptyState
        compact
        testId="backup-recent-empty"
        title="尚无备份记录"
        description="开启自动备份或点「立即备份」生成第一份。"
      />
    );
  }
  return <RecentRunsList runs={runs} />;
}

export function BackupRecentRuns({
  runs,
  pending,
  error,
}: {
  runs?: BackupRun[];
  pending: boolean;
  error: boolean;
}) {
  return (
    <section aria-labelledby="backup-recent-title" data-testid="backup-recent-runs">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h3 id="backup-recent-title" className="text-body font-semibold text-text">
          最近备份
        </h3>
        <span className="text-hint text-dim">最多 5 条</span>
      </div>
      <p className="mb-2 text-hint text-dim">文件名使用 UTC 时间。</p>
      <RecentRunsBody runs={runs} pending={pending} error={error} />
    </section>
  );
}
