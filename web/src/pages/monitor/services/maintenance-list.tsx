import { CalendarClock, MoreHorizontal } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { StatusChip } from '@/components/common/status-chip';
import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';
import { LoadingState } from '@/components/common/loading-state';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { formatDateTime } from '@/lib/format';
import type { B4MaintenanceWindowView } from '@/lib/contracts/generated';
import {
  groupWindows,
  maintenanceStatusLabel,
  maintenanceStatusTone,
  scopeText,
} from './status-events-model';

function SectionTitle({ children, count }: { children: string; count: number }) {
  return (
    <h4 className="mt-2 text-label font-semibold text-text">
      {children}
      <span className="ml-1 text-hint text-dim">{count}</span>
    </h4>
  );
}

function WindowRow({
  window,
  onEdit,
  onEnd,
  onDelete,
}: {
  window: B4MaintenanceWindowView;
  onEdit: () => void;
  onEnd: () => void;
  onDelete: () => void;
}) {
  const scopeLabel =
    window.scopeLabel || scopeText(window.scopeType, window.scopeMonitorIds, window.scopeGroup);
  return (
    <article className="rounded-sm border border-border-soft bg-surface-sunken p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h5 className="min-w-0 break-words text-[15px] font-semibold text-text">
              {window.title}
            </h5>
            <StatusChip tone={maintenanceStatusTone(window.status)}>
              {maintenanceStatusLabel(window.status)}
            </StatusChip>
          </div>
          <p className="mt-1 text-meta text-muted">范围：{scopeLabel}</p>
          <p className="mt-0.5 text-meta text-muted">
            {formatDateTime(window.startsAt)} – {formatDateTime(window.endsAt)}
          </p>
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label={`维护操作：${window.title}`}>
              <MoreHorizontal aria-hidden className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {window.status !== 'ended' ? (
              <DropdownMenuItem onClick={onEdit}>编辑</DropdownMenuItem>
            ) : null}
            {window.status === 'active' ? (
              <DropdownMenuItem onClick={onEnd}>提前结束</DropdownMenuItem>
            ) : null}
            <DropdownMenuItem onClick={onDelete}>删除</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </article>
  );
}

function WindowSection({
  title,
  windows,
  onEdit,
  onEnd,
  onDelete,
}: {
  title: string;
  windows: B4MaintenanceWindowView[];
  onEdit: (window: B4MaintenanceWindowView) => void;
  onEnd: (window: B4MaintenanceWindowView) => void;
  onDelete: (window: B4MaintenanceWindowView) => void;
}) {
  if (windows.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      <SectionTitle count={windows.length}>{title}</SectionTitle>
      {windows.map((window) => (
        <WindowRow
          key={window.id}
          window={window}
          onEdit={() => onEdit(window)}
          onEnd={() => onEnd(window)}
          onDelete={() => onDelete(window)}
        />
      ))}
    </div>
  );
}

function WindowSections({
  groups,
  onEdit,
  onEnd,
  onDelete,
}: {
  groups: ReturnType<typeof groupWindows>;
  onEdit: (window: B4MaintenanceWindowView) => void;
  onEnd: (window: B4MaintenanceWindowView) => void;
  onDelete: (window: B4MaintenanceWindowView) => void;
}) {
  return (
    <>
      <WindowSection
        title="进行中"
        windows={groups.active}
        onEdit={onEdit}
        onEnd={onEnd}
        onDelete={onDelete}
      />
      <WindowSection
        title="即将开始"
        windows={groups.upcoming}
        onEdit={onEdit}
        onEnd={onEnd}
        onDelete={onDelete}
      />
      <WindowSection
        title="已结束"
        windows={groups.ended}
        onEdit={onEdit}
        onEnd={onEnd}
        onDelete={onDelete}
      />
    </>
  );
}

export function MaintenanceWindowList({
  windows,
  loading,
  error,
  onCreate,
  onRetry,
  onEdit,
  onEnd,
  onDelete,
}: {
  windows: B4MaintenanceWindowView[];
  loading: boolean;
  error: boolean;
  onCreate: () => void;
  onRetry: () => void;
  onEdit: (window: B4MaintenanceWindowView) => void;
  onEnd: (window: B4MaintenanceWindowView) => void;
  onDelete: (window: B4MaintenanceWindowView) => void;
}) {
  if (loading) return <LoadingState label="维护窗口读取中" />;
  if (error) return <ErrorState title="维护窗口读取失败" onRetry={onRetry} />;
  if (windows.length === 0) {
    return (
      <EmptyState
        title="还没有维护窗口"
        description="计划维护时创建窗口；期间不发送离线、恢复与证书通知。"
        primary={
          <Button variant="primary" size="sm" onClick={onCreate}>
            新建维护窗口
          </Button>
        }
      />
    );
  }
  const groups = groupWindows(windows);
  return (
    <div className="flex flex-col gap-2">
      <WindowSections groups={groups} onEdit={onEdit} onEnd={onEnd} onDelete={onDelete} />
      <p className="text-hint text-dim">多个窗口重叠时，任一覆盖即处于维护中。</p>
      <p className="text-hint text-dim">结束时仍离线只补发一次离线通知，投递失败稍后重试。</p>
    </div>
  );
}

export function StatusEventsIcon() {
  return <CalendarClock aria-hidden className="size-4" />;
}
