import type { HostItem } from '../monitor-types';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';
import { ListPagination } from '@/components/common/list-pagination';
import { RESOURCE_CARD_GRID_CLASS, ResourceCardGrid } from '@/components/common/resource-card-grid';
import { HostCard, HostCardSkeleton, type HostCardActions } from './host-card';
import type { HostsPagination } from './use-hosts-data';

export type HostsContentMode = 'loading' | 'error' | 'empty' | 'filtered-empty' | 'ready';

function HostsLoading() {
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label="正在加载主机"
      data-testid="hosts-loading"
      className={RESOURCE_CARD_GRID_CLASS}
    >
      {Array.from({ length: 6 }, (_, index) => (
        <HostCardSkeleton key={index} />
      ))}
    </div>
  );
}

function HostsError({ onRetry }: { onRetry: () => void }) {
  return (
    <ErrorState
      title="主机列表加载失败"
      message="请确认服务可用后重试。"
      onRetry={onRetry}
      className="min-h-[480px] max-[719px]:min-h-[440px]"
    />
  );
}

function HostsEmpty() {
  return (
    <EmptyState
      testId="hosts-empty"
      title="还没有主机"
      description="点击工具条「新增主机」创建第一台主机。"
      className="min-h-[480px] max-[719px]:min-h-[440px]"
    />
  );
}

function HostsFilterEmpty({ onClear }: { onClear: () => void }) {
  return (
    <EmptyState
      compact
      testId="hosts-filter-empty"
      title="没有符合条件的主机"
      description="换个关键词，或清除筛选。"
      primary={
        <Button variant="secondary" size="sm" onClick={onClear}>
          清除筛选
        </Button>
      }
    />
  );
}

interface HostsGridProps {
  hosts: HostItem[];
  actions: HostCardActions;
  latestVersion: string;
  copyingIds: ReadonlySet<number>;
  copiedId: number | null;
  pagination: HostsPagination | null;
  onPageChange: (page: number) => void;
}

function HostsGrid({
  hosts,
  actions,
  latestVersion,
  copyingIds,
  copiedId,
  pagination,
  onPageChange,
}: HostsGridProps) {
  return (
    <section aria-label="主机列表">
      <ResourceCardGrid testId="hosts-grid" className="host-grid">
        {hosts.map((host) => (
          <HostCard
            key={host.id}
            host={host}
            actions={actions}
            latestVersion={latestVersion}
            copying={copyingIds.has(host.id)}
            copied={copiedId === host.id}
          />
        ))}
      </ResourceCardGrid>
      {pagination ? (
        <ListPagination
          total={pagination.total}
          page={pagination.page}
          pageSize={pagination.pageSize}
          pageCount={pagination.totalPages}
          unit="台"
          testId="hosts-pagination"
          onPageChange={onPageChange}
          className="mt-4"
        />
      ) : null}
    </section>
  );
}

/** 主机列表四态 + 筛选空态 + 分页；错误/骨架区域与一张卡同高（480/440）。 */
export function HostsContent({
  mode,
  hosts,
  pagination,
  actions,
  latestVersion,
  copyingIds,
  copiedId,
  onRetry,
  onClearFilters,
  onPageChange,
}: {
  mode: HostsContentMode;
  hosts: HostItem[];
  pagination: HostsPagination | null;
  actions: HostCardActions;
  latestVersion: string;
  copyingIds: ReadonlySet<number>;
  copiedId: number | null;
  onRetry: () => void;
  onClearFilters: () => void;
  onPageChange: (page: number) => void;
}) {
  if (mode === 'loading') return <HostsLoading />;
  if (mode === 'error') return <HostsError onRetry={onRetry} />;
  if (mode === 'empty') return <HostsEmpty />;
  if (mode === 'filtered-empty') return <HostsFilterEmpty onClear={onClearFilters} />;
  return (
    <HostsGrid
      hosts={hosts}
      actions={actions}
      latestVersion={latestVersion}
      copyingIds={copyingIds}
      copiedId={copiedId}
      pagination={pagination}
      onPageChange={onPageChange}
    />
  );
}
