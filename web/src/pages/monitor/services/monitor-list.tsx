import { Fragment, type ReactNode } from 'react';
import { Activity } from 'lucide-react';
import type { MonitorItem } from '../monitor-types';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';
import { MonitorRow } from './monitor-row';

export interface MonitorListProps {
  monitors: MonitorItem[];
  totalCount: number;
  loading: boolean;
  error: unknown;
  onRetry: () => void;
  filtered: boolean;
  onClearFilters: () => void;
  expandedId: number | null;
  now: number;
  onToggle: (monitor: MonitorItem) => void;
  onEdit: (monitor: MonitorItem) => void;
  onTogglePause: (monitor: MonitorItem) => void;
  onDelete: (monitor: MonitorItem) => void;
  renderDetail: (monitor: MonitorItem) => ReactNode;
  onRegisterExpandButton: (id: number, element: HTMLButtonElement | null) => void;
}

function MonitorRowSkeleton() {
  return (
    <div className="msv-skeleton-row" aria-hidden>
      <span className="sd-skeleton h-6 w-16 shrink-0 rounded-full bg-surface-active" />
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <span className="sd-skeleton h-4 w-1/3 rounded-xs bg-surface-active" />
        <span className="sd-skeleton h-3 w-2/3 rounded-xs bg-surface-active" />
        <span className="sd-skeleton h-3 w-1/4 rounded-xs bg-surface-active" />
      </div>
      <span className="sd-skeleton hidden h-[22px] w-[200px] shrink-0 rounded-xs bg-surface-active min-[720px]:block" />
      <span className="sd-skeleton hidden h-8 w-[220px] shrink-0 rounded-xs bg-surface-active min-[900px]:block" />
    </div>
  );
}

function MonitorListSkeleton() {
  return (
    <div
      data-testid="monitor-list-skeleton"
      role="status"
      aria-busy="true"
      aria-label="正在加载监控列表"
      className="msv-list"
    >
      <span className="sr-only">正在加载监控列表</span>
      {Array.from({ length: 6 }).map((_, index) => (
        <MonitorRowSkeleton key={index} />
      ))}
    </div>
  );
}

function MonitorListError({ onRetry }: { onRetry: () => void }) {
  return (
    <div data-testid="monitor-list-error">
      <ErrorState title="监控列表加载失败" message="请确认服务可用后重试。" onRetry={onRetry} />
    </div>
  );
}

function MonitorListEmpty() {
  return (
    <EmptyState
      testId="monitor-empty"
      icon={<Activity aria-hidden />}
      title="还没有监控"
      description="添加要监控的网站、端口或主机，按间隔自动探测并记录可用率。"
    />
  );
}

function MonitorFilteredEmpty({
  filtered,
  onClearFilters,
}: {
  filtered: boolean;
  onClearFilters: () => void;
}) {
  return (
    <EmptyState
      testId="monitor-filtered-empty"
      compact
      title={filtered ? '没有符合条件的监控' : '没有可显示的监控'}
      description={filtered ? '调整搜索、分组或状态筛选。' : '刷新后再试。'}
      primary={
        filtered ? (
          <Button variant="secondary" size="sm" onClick={onClearFilters}>
            清除筛选
          </Button>
        ) : undefined
      }
    />
  );
}

/** 监控列表四态 + 固定行高卡片（02-ui §6.5、§6.12）。 */
export function MonitorList({
  monitors,
  totalCount,
  loading,
  error,
  onRetry,
  filtered,
  onClearFilters,
  expandedId,
  now,
  onToggle,
  onEdit,
  onTogglePause,
  onDelete,
  renderDetail,
  onRegisterExpandButton,
}: MonitorListProps) {
  if (loading) return <MonitorListSkeleton />;
  if (error) return <MonitorListError onRetry={onRetry} />;
  if (totalCount === 0) return <MonitorListEmpty />;
  if (monitors.length === 0) {
    return <MonitorFilteredEmpty filtered={filtered} onClearFilters={onClearFilters} />;
  }

  return (
    <div data-testid="monitor-list" className="msv-list" aria-label="监控列表">
      {monitors.map((monitor) => (
        <Fragment key={monitor.id}>
          <MonitorRow
            monitor={monitor}
            now={now}
            expanded={expandedId === monitor.id}
            onToggle={() => onToggle(monitor)}
            onEdit={() => onEdit(monitor)}
            onTogglePause={() => onTogglePause(monitor)}
            onDelete={() => onDelete(monitor)}
            registerExpandButton={(element) => onRegisterExpandButton(monitor.id, element)}
          />
          {expandedId === monitor.id ? renderDetail(monitor) : null}
        </Fragment>
      ))}
    </div>
  );
}
