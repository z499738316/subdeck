import { useState } from 'react';
import { ChevronDown, MoreHorizontal } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { StatusChip } from '@/components/common/status-chip';
import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';
import { LoadingState } from '@/components/common/loading-state';
import { TablePagination } from '@/components/common/data-table-parts';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { formatDateTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { B4StatusEventView } from '@/lib/contracts/generated';
import { eventStatusLabel, eventStatusTone, groupEvents } from './status-events-model';

function SectionTitle({ children, count }: { children: string; count: number }) {
  return (
    <h4 className="mt-2 text-label font-semibold text-text">
      {children}
      <span className="ml-1 text-hint text-dim">{count}</span>
    </h4>
  );
}

function EventRowActions({
  event,
  onEdit,
  onProgress,
  onEnd,
  onDelete,
}: {
  event: B4StatusEventView;
  onEdit: () => void;
  onProgress: () => void;
  onEnd: () => void;
  onDelete: () => void;
}) {
  const resolved = event.status === 'resolved';
  return (
    <div className="flex flex-wrap items-center gap-1">
      {!resolved ? (
        <Button
          variant="secondary"
          size="sm"
          onClick={onProgress}
          data-testid={`event-progress-${event.id}`}
        >
          更新进展
        </Button>
      ) : null}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon-sm" aria-label={`事件操作：${event.title}`}>
            <MoreHorizontal aria-hidden className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {!resolved ? <DropdownMenuItem onClick={onEdit}>编辑</DropdownMenuItem> : null}
          {!resolved ? <DropdownMenuItem onClick={onEnd}>结束事件</DropdownMenuItem> : null}
          <DropdownMenuItem onClick={onDelete}>删除</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

function EventHead({
  event,
  onEdit,
  onProgress,
  onEnd,
  onDelete,
}: {
  event: B4StatusEventView;
  onEdit: () => void;
  onProgress: () => void;
  onEnd: () => void;
  onDelete: () => void;
}) {
  const lastUpdate = event.updates[event.updates.length - 1];
  return (
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <h5
            id={`event-title-${event.id}`}
            className="min-w-0 break-words text-[15px] font-semibold text-text"
          >
            {event.title}
          </h5>
          <StatusChip tone={eventStatusTone(event.status)}>
            {eventStatusLabel(event.status)}
          </StatusChip>
        </div>
        <p className="mt-1 text-meta text-muted">
          影响：{event.scopeLabel} ·{' '}
          {event.status === 'resolved'
            ? `结束于 ${formatDateTime(event.resolvedAt)}`
            : `更新于 ${formatDateTime(event.updatedAt)}`}
        </p>
        {lastUpdate?.note ? (
          <p className="mt-1 truncate text-meta text-text-soft" title={lastUpdate.note}>
            {lastUpdate.note}
          </p>
        ) : null}
      </div>
      <EventRowActions
        event={event}
        onEdit={onEdit}
        onProgress={onProgress}
        onEnd={onEnd}
        onDelete={onDelete}
      />
    </div>
  );
}

function EventTimeline({ event, expanded }: { event: B4StatusEventView; expanded: boolean }) {
  if (!expanded) return null;
  return (
    <ol
      id={`event-timeline-${event.id}`}
      aria-label={`进展记录：${event.title}`}
      className="mt-2 max-h-60 overflow-auto border-l border-border-soft pl-3"
    >
      {event.updates.map((update, index) => (
        <li key={`${update.createdAt}-${index}`} className="py-1 text-meta">
          <div className="flex flex-wrap items-center gap-2">
            <StatusChip tone={eventStatusTone(update.status)}>{update.statusLabel}</StatusChip>
            <time dateTime={update.createdAt} className="text-dim">
              {formatDateTime(update.createdAt)}
            </time>
          </div>
          {update.note ? <p className="mt-0.5 break-words text-text-soft">{update.note}</p> : null}
        </li>
      ))}
    </ol>
  );
}

export function EventRow({
  event,
  onEdit,
  onProgress,
  onEnd,
  onDelete,
  defaultExpanded = false,
  highlighted = false,
}: {
  event: B4StatusEventView;
  onEdit: () => void;
  onProgress: () => void;
  onEnd: () => void;
  onDelete: () => void;
  defaultExpanded?: boolean;
  highlighted?: boolean;
}) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  return (
    <article
      aria-labelledby={`event-title-${event.id}`}
      className={cn(
        'rounded-sm border bg-surface-sunken p-3',
        highlighted ? 'border-accent' : 'border-border-soft',
      )}
    >
      <EventHead
        event={event}
        onEdit={onEdit}
        onProgress={onProgress}
        onEnd={onEnd}
        onDelete={onDelete}
      />
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Button
          variant="ghost"
          size="sm"
          aria-expanded={expanded}
          aria-controls={`event-timeline-${event.id}`}
          onClick={() => setExpanded((previous) => !previous)}
        >
          进展记录 <span className="text-dim">更新 {event.updateCount}/50</span>
          <ChevronDown
            aria-hidden
            className={cn('size-4 transition-transform', expanded && 'rotate-180')}
          />
        </Button>
      </div>
      <EventTimeline event={event} expanded={expanded} />
    </article>
  );
}

function EventSection({
  title,
  events,
  onEdit,
  onProgress,
  onEnd,
  onDelete,
}: {
  title: string;
  events: B4StatusEventView[];
  onEdit: (event: B4StatusEventView) => void;
  onProgress: (event: B4StatusEventView) => void;
  onEnd: (event: B4StatusEventView) => void;
  onDelete: (event: B4StatusEventView) => void;
}) {
  if (events.length === 0) return null;
  return (
    <>
      <SectionTitle count={events.length}>{title}</SectionTitle>
      {events.map((event) => (
        <EventRow
          key={event.id}
          event={event}
          onEdit={() => onEdit(event)}
          onProgress={() => onProgress(event)}
          onEnd={() => onEnd(event)}
          onDelete={() => onDelete(event)}
        />
      ))}
    </>
  );
}

function EventListState({
  loading,
  error,
  total,
  onCreate,
  onRetry,
}: {
  loading: boolean;
  error: boolean;
  total: number;
  onCreate: () => void;
  onRetry: () => void;
}) {
  if (loading) return <LoadingState label="事件读取中" />;
  if (error) return <ErrorState title="事件读取失败" onRetry={onRetry} />;
  if (total > 0) return null;
  return (
    <EmptyState
      title="还没有事件"
      description="创建事件后，公开页会展示最新进展。"
      primary={
        <Button variant="primary" size="sm" onClick={onCreate}>
          新建事件
        </Button>
      }
    />
  );
}

function EventListBody({
  events,
  total,
  page,
  pageCount,
  handlers,
  pinnedId,
  onPageChange,
}: {
  events: B4StatusEventView[];
  total: number;
  page: number;
  pageCount: number;
  handlers: {
    onEdit: (event: B4StatusEventView) => void;
    onProgress: (event: B4StatusEventView) => void;
    onEnd: (event: B4StatusEventView) => void;
    onDelete: (event: B4StatusEventView) => void;
  };
  pinnedId?: number | null;
  onPageChange: (page: number) => void;
}) {
  // U3：定位槽已展示的事件从列表去重（分组前过滤，保证 DOM id 唯一）。
  const visibleEvents =
    pinnedId === null || pinnedId === undefined
      ? events
      : events.filter((event) => event.id !== pinnedId);
  const { active, resolved } = groupEvents(visibleEvents);
  return (
    <div className="flex flex-col gap-2">
      <EventSection title="进行中" events={active} {...handlers} />
      <EventSection title="已恢复" events={resolved} {...handlers} />
      {visibleEvents.length === 0 ? (
        <p className="text-meta text-muted">这一页没有事件，请返回第一页。</p>
      ) : null}
      <TablePagination
        count={total}
        page={page}
        pageCount={pageCount}
        onPageChange={onPageChange}
      />
    </div>
  );
}

export function StatusEventList({
  events,
  total,
  page,
  pageCount,
  loading,
  error,
  pinnedId,
  onCreate,
  onRetry,
  onPageChange,
  onEdit,
  onProgress,
  onEnd,
  onDelete,
}: {
  events: B4StatusEventView[];
  total: number;
  page: number;
  pageCount: number;
  loading: boolean;
  error: boolean;
  pinnedId?: number | null;
  onCreate: () => void;
  onRetry: () => void;
  onPageChange: (page: number) => void;
  onEdit: (event: B4StatusEventView) => void;
  onProgress: (event: B4StatusEventView) => void;
  onEnd: (event: B4StatusEventView) => void;
  onDelete: (event: B4StatusEventView) => void;
}) {
  const handlers = { onEdit, onProgress, onEnd, onDelete };
  if (loading || error || total === 0) {
    return (
      <EventListState
        loading={loading}
        error={error}
        total={total}
        onCreate={onCreate}
        onRetry={onRetry}
      />
    );
  }
  return (
    <EventListBody
      events={events}
      total={total}
      page={page}
      pageCount={pageCount}
      handlers={handlers}
      pinnedId={pinnedId}
      onPageChange={onPageChange}
    />
  );
}
