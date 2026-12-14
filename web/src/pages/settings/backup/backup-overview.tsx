import type { ReactNode } from 'react';
import { InlineError } from '@/components/common/inline-error';
import { StatusChip } from '@/components/common/status-chip';
import { formatDateTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import { formatServerDateTime, timezoneLabel } from './backup-format';
import type { BackupConfig, BackupStatus, PassphraseStatus, ServerTimezone } from './backup-model';

const STATE_LABELS: Record<BackupStatus['state'], string> = {
  idle: '空闲',
  running_local: '备份中',
  running_remote: '上传中',
  failed: '失败',
};

const STATE_TONES: Record<BackupStatus['state'], 'neutral' | 'info' | 'danger'> = {
  idle: 'neutral',
  running_local: 'info',
  running_remote: 'info',
  failed: 'danger',
};

interface OverviewValueProps {
  status?: BackupStatus;
  pending: boolean;
  error: boolean;
}

function Skeleton() {
  return (
    <span
      aria-hidden
      className="sd-skeleton mt-1 inline-block h-3.5 w-16 rounded-xs bg-surface-active"
    />
  );
}

function Tile({
  label,
  className,
  title,
  children,
}: {
  label: string;
  className?: string;
  title?: string;
  children: ReactNode;
}) {
  return (
    <div
      title={title}
      className={cn(
        'min-h-16 min-w-0 rounded-sm border border-border-soft bg-surface-sunken px-3 py-2',
        className,
      )}
    >
      <dt className="text-hint text-dim">{label}</dt>
      <dd className="mt-0.5 break-words text-body text-text-soft">{children}</dd>
    </div>
  );
}

function remoteSummary(config: BackupConfig): { text: string; warn: boolean } {
  if (config.remoteEnabled) {
    if (!config.remoteUrl || !config.hasRemoteUsername) return { text: '配置不完整', warn: true };
    return { text: '开启', warn: false };
  }
  if (config.remoteUrl || config.hasRemoteUsername || config.hasRemotePassword) {
    return { text: '关闭', warn: false };
  }
  return { text: '未配置', warn: false };
}

function CurrentStatus({ status, pending }: OverviewValueProps) {
  if (pending && !status) return <Skeleton />;
  if (!status) return <>—</>;
  return (
    <StatusChip tone={STATE_TONES[status.state]} testId="backup-status-chip">
      {STATE_LABELS[status.state]}
    </StatusChip>
  );
}

function LastResult({ status, pending, error }: OverviewValueProps) {
  if (pending && !status) return <Skeleton />;
  if (!status) return <>{error ? '—' : '—'}</>;
  if (!status.lastSuccessAt && !status.lastFailureAt) return <>尚无记录</>;
  return (
    <span className="flex flex-col">
      {status.lastSuccessAt ? (
        <span className="text-success">成功：{formatDateTime(status.lastSuccessAt)}</span>
      ) : null}
      {status.lastFailureAt ? (
        <span className="text-danger">失败：{formatDateTime(status.lastFailureAt)}</span>
      ) : null}
    </span>
  );
}

function NextRun({
  status,
  pending,
  error,
  autoEnabled,
  timezone,
}: OverviewValueProps & { autoEnabled: boolean; timezone: ServerTimezone }) {
  if (pending && !status) return <Skeleton />;
  if (!autoEnabled) return <>自动备份关闭</>;
  if (!status || !status.nextRunAt) return <>{error ? '—' : '—'}</>;
  return (
    <span className="flex flex-col">
      <span>{formatServerDateTime(status.nextRunAt, timezone.name)}</span>
      <span className="text-hint text-dim">{timezoneLabel(timezone)}</span>
    </span>
  );
}

function ConfigTiles({
  config,
  passphrase,
}: {
  config: BackupConfig;
  passphrase: PassphraseStatus;
}) {
  const remote = remoteSummary(config);
  return (
    <>
      <Tile label="自动备份">{config.autoEnabled ? '开启' : '关闭'}</Tile>
      <Tile label="加密">
        <span className="flex flex-col">
          <span>{config.encryptionEnabled ? '开启' : '关闭'}</span>
          {config.encryptionEnabled && passphrase !== 'configured' ? (
            <span className="text-warn">口令不可用</span>
          ) : null}
        </span>
      </Tile>
      <Tile label="异地副本">
        <span className={remote.warn ? 'text-warn' : undefined}>{remote.text}</span>
      </Tile>
    </>
  );
}

function StatusTiles({
  status,
  pending,
  error,
  autoEnabled,
  timezone,
}: OverviewValueProps & { autoEnabled: boolean; timezone: ServerTimezone }) {
  return (
    <>
      <Tile label="当前状态">
        <CurrentStatus status={status} pending={pending} error={error} />
      </Tile>
      <Tile label="上次结果" className="col-span-2 md:col-span-1">
        <LastResult status={status} pending={pending} error={error} />
      </Tile>
      <Tile label="下次执行" className="col-span-2 md:col-span-1" title="按保存后的配置计算">
        <NextRun
          status={status}
          pending={pending}
          error={error}
          autoEnabled={autoEnabled}
          timezone={timezone}
        />
      </Tile>
    </>
  );
}

export function BackupOverview({
  config,
  passphrase,
  timezone,
  status,
  statusPending,
  statusError,
  onRetryStatus,
}: {
  config: BackupConfig;
  passphrase: PassphraseStatus;
  timezone: ServerTimezone;
  status?: BackupStatus;
  statusPending: boolean;
  statusError: boolean;
  onRetryStatus: () => void;
}) {
  return (
    <div className="flex flex-col gap-2">
      {statusError ? (
        <InlineError
          testId="backup-status-error"
          message={status ? '状态刷新失败：显示上次数据；保存前建议重试。' : '备份状态读取失败'}
          onRetry={onRetryStatus}
        />
      ) : null}
      <dl
        aria-label="备份概览"
        data-testid="backup-overview"
        className="grid grid-cols-2 gap-2 md:grid-cols-3"
      >
        <ConfigTiles config={config} passphrase={passphrase} />
        <StatusTiles
          status={status}
          pending={statusPending}
          error={statusError}
          autoEnabled={config.autoEnabled}
          timezone={timezone}
        />
      </dl>
    </div>
  );
}
