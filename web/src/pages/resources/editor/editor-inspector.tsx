import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { SectionPanel } from '@/components/common/section-panel';
import { StatusChip } from '@/components/common/status-chip';
import { Button } from '@/components/ui/button';
import { formatDuration, formatRelative } from '@/lib/format';
import type { ResourceView } from '@/lib/contracts/generated';
import type { ContentStats } from './editor-stats';

export interface EditorInspectorProps {
  resource: ResourceView;
  stats: ContentStats;
  onOpenVersions: () => void;
}

function publishPanel({ resource }: { resource: ResourceView }) {
  return (
    <SectionPanel title="发布" dense>
      <div className="flex flex-col gap-2 text-meta">
        <div className="flex items-center gap-2">
          <StatusChip tone={resource.enabled ? 'success' : 'neutral'}>
            {resource.enabled ? '启用' : '停用'}
          </StatusChip>
        </div>
        <p className="text-muted">
          资源只作为聚合来源，公开链接请在聚合页创建；资源本身不提供公开链接。
        </p>
        <Button asChild variant="secondary" size="sm" className="self-start">
          <Link to="/aggregates">去聚合发布</Link>
        </Button>
      </div>
    </SectionPanel>
  );
}

const MIN_SOURCE_INTERVAL_SECONDS = 300;
const MAX_SOURCE_INTERVAL_SECONDS = 2592000;
const DEFAULT_SOURCE_INTERVAL_SECONDS = 21600;

function validSourceInterval(value: unknown): number | null {
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  if (seconds < MIN_SOURCE_INTERVAL_SECONDS || seconds > MAX_SOURCE_INTERVAL_SECONDS) return null;
  return seconds;
}

function sourcePanel({ resource }: { resource: ResourceView }) {
  const sourceInterval = validSourceInterval(resource.sourceInterval);
  const effectiveInterval = sourceInterval ?? DEFAULT_SOURCE_INTERVAL_SECONDS;
  const autoUpdateText = resource.sourceAutoUpdate
    ? sourceInterval
      ? `每 ${formatDuration(sourceInterval)}`
      : '每 6 小时（默认）'
    : '关闭';
  return (
    <SectionPanel title="来源与更新" dense>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-meta">
        <dt className="text-muted">来源</dt>
        <dd className="min-w-0 break-all text-text-soft">{resource.sourceUrl || '未配置'}</dd>
        <dt className="text-muted">自动更新</dt>
        <dd className="text-text-soft">{autoUpdateText}</dd>
        <dt className="text-muted">最近同步</dt>
        <dd className="text-text-soft">{formatRelative(resource.sourceSyncedAt)}</dd>
        <dt className="text-muted">最近校验</dt>
        <dd className="text-text-soft">{formatRelative(resource.sourceCheckedAt)}</dd>
      </dl>
      {resource.sourceError ? (
        <>
          <p className="mt-2 break-words rounded-sm border border-danger/40 bg-danger-soft px-2 py-1.5 text-meta text-danger">
            {resource.sourceError}
          </p>
          {resource.sourceAutoUpdate ? (
            <p className="mt-1 text-meta text-muted">
              失败后按每 {formatDuration(effectiveInterval)} 重试
            </p>
          ) : null}
        </>
      ) : null}
    </SectionPanel>
  );
}

function Readout({
  label,
  value,
  hint,
  tone,
}: {
  label: string;
  value: ReactNode;
  hint?: string;
  tone?: 'accent' | 'success';
}) {
  return (
    <div className="min-w-0 rounded-sm bg-surface-sunken px-3 py-2">
      <div className="truncate text-hint text-dim">{label}</div>
      <div
        className={[
          'mt-0.5 truncate font-mono text-[28px] font-semibold leading-[1.1] tabular-nums',
          tone === 'accent' ? 'text-accent' : tone === 'success' ? 'text-success' : 'text-text',
        ].join(' ')}
      >
        {value}
      </div>
      {hint ? <div className="mt-0.5 truncate text-hint text-muted">{hint}</div> : null}
    </div>
  );
}

export function EditorInspector({ resource, stats, onOpenVersions }: EditorInspectorProps) {
  return (
    <aside className="flex min-w-0 flex-col gap-3" aria-label="资源检查器">
      <SectionPanel title="内容统计" dense>
        <div className="grid grid-cols-2 gap-2">
          <Readout label="行数" value={stats.lines} />
          <Readout label="字节" value={stats.bytes} />
          <Readout label="条目" value={stats.entries} />
          <Readout label="版本" value={resource.revision} hint="当前修订号" />
        </div>
      </SectionPanel>
      {publishPanel({ resource })}
      {sourcePanel({ resource })}
      <SectionPanel title="历史" dense>
        <p className="text-meta text-muted">版本保留策略由服务端统一管理，不提供删除版本。</p>
        <Button variant="secondary" size="sm" className="mt-2" onClick={onOpenVersions}>
          查看历史版本
        </Button>
      </SectionPanel>
    </aside>
  );
}
