import type { Ref } from 'react';
import { AlertTriangle, CheckCircle2, XCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { formatBytes, formatMs } from '@/lib/format';
import { cn } from '@/lib/utils';
import { basenameOf, categoryLabel } from './backup-format';
import {
  REMOTE_RESULT_LABELS,
  STAGE_LABELS,
  type BackupRun,
  type RunFeedback,
} from './backup-model';

const BOX_CLASS = 'flex flex-col gap-1 rounded-sm border px-3 py-2 text-meta text-text-soft';

function RunMeta({ run }: { run: BackupRun }) {
  const size = run.sizeBytes === null ? '—' : formatBytes(run.sizeBytes);
  const duration = run.durationMs === null ? '—' : formatMs(run.durationMs);
  return (
    <p className="break-words">
      {basenameOf(run.filename)} · {size} · 耗时 {duration} · {run.encrypted ? '加密' : '未加密'} ·{' '}
      {REMOTE_RESULT_LABELS[run.remoteResult]}
    </p>
  );
}

function FailureReason({ run }: { run: BackupRun }) {
  const stage = run.stage ? STAGE_LABELS[run.stage] : '本地备份';
  const http = run.httpStatus ? `（HTTP ${run.httpStatus}）` : '';
  if (run.stage === 'remote') {
    return (
      <p className="break-words">
        上传失败：{categoryLabel(run.category)}
        {http}
      </p>
    );
  }
  return (
    <p className="break-words">
      阶段：{stage} · 原因：{categoryLabel(run.category)}
      {http}
    </p>
  );
}

function RetryButton({
  onRetry,
  retryRef,
  disabled,
}: {
  onRetry?: () => void;
  retryRef?: Ref<HTMLButtonElement>;
  disabled?: boolean;
}) {
  if (!onRetry) return null;
  return (
    <div className="mt-1">
      <Button
        ref={retryRef}
        type="button"
        variant="secondary"
        size="sm"
        onClick={onRetry}
        disabled={disabled}
      >
        重试
      </Button>
    </div>
  );
}

function RunSuccess({ run }: { run: BackupRun }) {
  return (
    <div
      role="status"
      data-testid="backup-run-result"
      className={cn(BOX_CLASS, 'border-success/40 bg-success-soft')}
    >
      <div className="flex items-center gap-1.5 text-body font-semibold text-text">
        <CheckCircle2 aria-hidden className="size-4 text-success" />
        备份成功
      </div>
      <RunMeta run={run} />
      {run.cleanupWarning ? (
        <p className="text-warn">清理未完成：超出份数的旧包仍在，下次运行重试。</p>
      ) : null}
    </div>
  );
}

function RunFailure({ run, onRetry, retryRef, retryDisabled }: RunBlockProps) {
  if (run.outcome === 'interrupted') {
    return (
      <div
        role="alert"
        data-testid="backup-run-result"
        className={cn(BOX_CLASS, 'border-warn/50 bg-warn-soft')}
      >
        <div className="flex items-center gap-1.5 text-body font-semibold text-text">
          <AlertTriangle aria-hidden className="size-4 text-warn" />
          上次运行中断
        </div>
        <p>未生成半成品；临时文件会在下次运行前清理。</p>
        <RetryButton onRetry={onRetry} retryRef={retryRef} disabled={retryDisabled} />
      </div>
    );
  }
  const remote = run.stage === 'remote';
  return (
    <div
      role="alert"
      data-testid="backup-run-result"
      className={cn(
        BOX_CLASS,
        remote ? 'border-warn/50 bg-warn-soft' : 'border-danger/40 bg-danger-soft',
      )}
    >
      <div className="flex items-center gap-1.5 text-body font-semibold text-text">
        {remote ? (
          <AlertTriangle aria-hidden className="size-4 text-warn" />
        ) : (
          <XCircle aria-hidden className="size-4 text-danger" />
        )}
        {remote ? '本地备份成功，上传失败' : '备份失败'}
      </div>
      <FailureReason run={run} />
      {remote ? (
        <p>本地包保留；下次运行生成新包，不补传旧包。</p>
      ) : (
        <p>{run.stage === 'encrypt' ? '未生成半成品。' : '本地包未生成。'}修正后重试。</p>
      )}
      <RetryButton onRetry={onRetry} retryRef={retryRef} disabled={retryDisabled} />
    </div>
  );
}

interface RunBlockProps {
  run: BackupRun;
  onRetry?: () => void;
  retryRef?: Ref<HTMLButtonElement>;
  retryDisabled?: boolean;
}

function NoticeBlock({
  tone,
  title,
  text,
}: {
  tone: 'danger' | 'warn';
  title: string;
  text: string;
}) {
  return (
    <div
      role="alert"
      data-testid="backup-run-result"
      className={cn(
        BOX_CLASS,
        tone === 'danger' ? 'border-danger/40 bg-danger-soft' : 'border-warn/50 bg-warn-soft',
      )}
    >
      <div className="flex items-center gap-1.5 text-body font-semibold text-text">
        {tone === 'danger' ? (
          <XCircle aria-hidden className="size-4 text-danger" />
        ) : (
          <AlertTriangle aria-hidden className="size-4 text-warn" />
        )}
        {title}
      </div>
      <p>{text}</p>
    </div>
  );
}

export function BackupRunResult({
  feedback,
  onRetry,
  retryRef,
  retryDisabled,
}: {
  feedback: RunFeedback | null;
  onRetry?: () => void;
  retryRef?: Ref<HTMLButtonElement>;
  retryDisabled?: boolean;
}) {
  if (!feedback) return null;
  if (feedback.kind === 'conflict') {
    return (
      <NoticeBlock tone="danger" title="备份未开始" text="已有备份在进行中，请等待本次完成。" />
    );
  }
  if (feedback.kind === 'rate_limited') {
    return (
      <NoticeBlock
        tone="warn"
        title="手动备份过于频繁"
        text="10 分钟内最多手动备份 3 次，请稍后重试。"
      />
    );
  }
  if (feedback.kind === 'request_failed') {
    return <NoticeBlock tone="danger" title="备份请求失败" text="备份请求失败，请稍后重试。" />;
  }
  if (feedback.run.outcome === 'succeeded') {
    return <RunSuccess run={feedback.run} />;
  }
  return (
    <RunFailure
      run={feedback.run}
      onRetry={onRetry}
      retryRef={retryRef}
      retryDisabled={retryDisabled}
    />
  );
}
