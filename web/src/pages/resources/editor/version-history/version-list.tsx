import type { useQuery } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';
import { LoadingState } from '@/components/common/loading-state';
import { StatusLamp } from '@/components/common/status-lamp';
import type { ResourceVersionMeta } from '@/lib/contracts/generated';
import type { api } from '@/lib/api';
import { formatBytes, formatDateTime } from '@/lib/format';
import { cn } from '@/lib/utils';

function versionListPager({
  page,
  hasMore,
  currentPage,
  onPage,
}: {
  page: number;
  hasMore: boolean;
  currentPage: number;
  onPage: (page: number) => void;
}) {
  return (
    <div className="mt-auto flex items-center justify-between gap-2">
      <Button variant="secondary" size="sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>
        <ChevronLeft aria-hidden className="size-3.5" />
        上一页
      </Button>
      <span className="font-mono text-meta text-muted">第 {currentPage} 页</span>
      <Button variant="secondary" size="sm" disabled={!hasMore} onClick={() => onPage(page + 1)}>
        下一页
        <ChevronRight aria-hidden className="size-3.5" />
      </Button>
    </div>
  );
}

export function VersionList({
  query,
  page,
  selection,
  onSelect,
  onPage,
  onRestore,
}: {
  query: ReturnType<typeof useQuery<Awaited<ReturnType<typeof api.resourceVersions>>>>;
  page: number;
  selection: ResourceVersionMeta[];
  onSelect: (version: ResourceVersionMeta) => void;
  onPage: (page: number) => void;
  onRestore: (version: ResourceVersionMeta) => void;
}) {
  if (query.isPending) return <LoadingState variant="table" rows={8} />;
  if (query.isError) {
    return <ErrorState error={query.error} compact onRetry={() => void query.refetch()} />;
  }
  const data = query.data;
  const versions = data?.data ?? [];
  if (!versions.length) {
    return <EmptyState compact title="暂无历史版本" description="保存资源后会生成首个版本。" />;
  }
  return (
    <div className="flex min-h-0 flex-col gap-2 lg:overflow-y-auto">
      <div className="flex items-center justify-between text-meta text-muted">
        <span>
          当前 v{data.meta.currentVersionNo ?? '—'} · 共 {data.pagination.total} 个
        </span>
        <span>
          保留 {data.meta.retention.count} 个 / {data.meta.retention.days} 天
        </span>
      </div>
      <ul className="flex flex-col gap-1.5">
        {versions.map((version) => (
          <VersionListItem
            key={version.id}
            version={version}
            selected={selection.some((item) => item.id === version.id)}
            onSelect={onSelect}
            onRestore={onRestore}
          />
        ))}
      </ul>
      {versionListPager({
        page,
        hasMore: data.pagination.hasMore,
        currentPage: data.pagination.page,
        onPage,
      })}
    </div>
  );
}

function VersionListItem({
  version,
  selected,
  onSelect,
  onRestore,
}: {
  version: ResourceVersionMeta;
  selected: boolean;
  onSelect: (version: ResourceVersionMeta) => void;
  onRestore: (version: ResourceVersionMeta) => void;
}) {
  return (
    <li>
      <div
        className={cn(
          'rounded-sm border bg-surface p-2',
          selected ? 'border-accent bg-accent-soft' : 'border-border',
        )}
      >
        <button
          type="button"
          onClick={() => onSelect(version)}
          aria-pressed={selected}
          className="flex w-full flex-col gap-1 rounded-xs text-left outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          <span className="flex flex-wrap items-center gap-1.5">
            <span className="font-mono text-body font-semibold text-text">
              v{version.versionNo ?? '—'}
            </span>
            {version.isCurrent ? (
              <span className="rounded-xs bg-success-soft px-1.5 py-0.5 text-meta text-success">
                当前
              </span>
            ) : null}
            <StatusLamp status="idle" label={version.source || 'manual'} />
          </span>
          <span className="text-meta text-muted">
            {formatDateTime(version.createdAt)} · {version.actor || '未知'} ·{' '}
            {formatBytes(version.contentBytes)}
          </span>
        </button>
        {!version.isCurrent ? (
          <Button
            variant="link"
            size="sm"
            className="mt-1 h-auto p-0"
            onClick={() => onRestore(version)}
          >
            <RotateCcw aria-hidden className="size-3" />
            恢复此版本
          </Button>
        ) : null}
      </div>
    </li>
  );
}
