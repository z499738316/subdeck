/**
 * 事件与维护弹窗 · 置顶定位块（4.38.0 遗留清尾 U3 / N2-S4）：
 * 复用既有单条 GET（statusEventsGet；auth:true、ai:false、PAT 可读，本批零变化）取事件，
 * 不随列表分页；复用既有 EventRow 与同一组 handlers（更新进展 / 编辑 / 结束 / 删除）；
 * 不存在（404）提示「事件不存在或超出保留期」；读取失败可重试。
 */
import { InlineError } from '@/components/common/inline-error';
import type { B4StatusEventView } from '@/lib/contracts/generated';
import { EventRow } from './status-events-list';
import type { useStatusEventsData } from './status-events-hooks';

type LocateQuery = ReturnType<typeof useStatusEventsData>['locateQuery'];

export interface StatusEventLocateProps {
  eventId: number;
  query: LocateQuery | undefined;
  onEdit: (event: B4StatusEventView) => void;
  onProgress: (event: B4StatusEventView) => void;
  onEnd: (event: B4StatusEventView) => void;
  onDelete: (event: B4StatusEventView) => void;
}

export function StatusEventLocate({
  eventId,
  query,
  onEdit,
  onProgress,
  onEnd,
  onDelete,
}: StatusEventLocateProps) {
  const event = query?.data?.data;
  const status = (query?.error as { status?: number } | null | undefined)?.status;
  return (
    <section data-testid="status-event-locate" aria-labelledby="status-event-locate-title">
      <p id="status-event-locate-title" className="mb-1 text-meta text-muted">
        定位到事件 #<span className="font-mono">{eventId}</span>
      </p>
      {query === undefined || query.isPending ? (
        <div
          role="status"
          aria-busy="true"
          data-testid="status-event-locate-skeleton"
          className="space-y-1.5 rounded-sm border border-border-soft p-3"
        >
          <div className="sd-skeleton h-5 w-40" />
          <div className="sd-skeleton h-4 w-full" />
        </div>
      ) : query.isError ? (
        status === 404 ? (
          <p
            role="status"
            className="rounded-sm border border-warn/40 bg-warn-soft px-3 py-2 text-meta text-warn"
            data-testid="status-event-locate-missing"
          >
            事件不存在或超出保留期
          </p>
        ) : (
          <InlineError
            message="事件读取失败"
            onRetry={() => void query.refetch()}
            testId="status-event-locate-error"
          />
        )
      ) : event ? (
        <div data-testid="status-event-locate-row">
          <EventRow
            event={event}
            defaultExpanded
            highlighted
            onEdit={() => onEdit(event)}
            onProgress={() => onProgress(event)}
            onEnd={() => onEnd(event)}
            onDelete={() => onDelete(event)}
          />
        </div>
      ) : null}
    </section>
  );
}
