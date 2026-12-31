import type { ReactNode } from 'react';
import { ArrowLeft, CalendarClock, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import type { B4MaintenanceWindowView, B4StatusEventView } from '@/lib/contracts/generated';
import { StatusEventList } from './status-events-list';
import { StatusEventLocate } from './status-event-locate';
import { MaintenanceWindowList } from './maintenance-list';
import { EVENTS_PAGE_SIZE } from './status-events-hooks';
import type { useStatusEventsData } from './status-events-hooks';
import type { View } from './status-events-dialog-model';

function viewTitle(view: View): string {
  if (view.kind === 'event') return view.event ? '编辑事件' : '新建事件';
  if (view.kind === 'progress') return '更新进展';
  if (view.kind === 'window') return view.window ? '编辑维护窗口' : '新建维护窗口';
  return '事件与维护';
}

function viewDescription(view: View): string {
  if (view.kind === 'list') {
    return '公开状态页展示进行中事件与维护窗口；状态页关闭时只保存在管理端。';
  }
  if (view.kind === 'progress') return '状态只向前推进；已恢复为终态。';
  if (view.kind === 'event') return '标题与说明会公开，不要填写地址、密钥或内部信息。';
  return '维护期间继续探测；备注仅管理端可见。';
}

export function DialogHeaderBar({
  view,
  statusPageEnabled,
  onBack,
}: {
  view: View;
  statusPageEnabled: boolean;
  onBack: () => void;
}) {
  return (
    <DialogHeader>
      {view.kind !== 'list' ? (
        <Button type="button" variant="ghost" size="sm" onClick={onBack} className="self-start">
          <ArrowLeft aria-hidden className="size-4" />
          返回列表
        </Button>
      ) : null}
      <DialogTitle className="flex items-center gap-2">
        <CalendarClock aria-hidden className="size-5" />
        {viewTitle(view)}
      </DialogTitle>
      <DialogDescription>{viewDescription(view)}</DialogDescription>
      {view.kind === 'list' && !statusPageEnabled ? (
        <p role="status" className="text-meta text-warn">
          公开状态页未启用；事件与维护不会公开。
        </p>
      ) : null}
    </DialogHeader>
  );
}

function LocateSection({
  locateEventId,
  data,
  onEdit,
  onProgress,
  onEnd,
  onDelete,
}: {
  locateEventId?: number | null;
  data: ReturnType<typeof useStatusEventsData>;
  onEdit: (event: B4StatusEventView) => void;
  onProgress: (event: B4StatusEventView) => void;
  onEnd: (event: B4StatusEventView) => void;
  onDelete: (event: B4StatusEventView) => void;
}): React.ReactElement | null {
  if (locateEventId === null || locateEventId === undefined) return null;
  return (
    <StatusEventLocate
      key={locateEventId}
      eventId={locateEventId}
      query={data.locateQuery}
      onEdit={onEdit}
      onProgress={onProgress}
      onEnd={onEnd}
      onDelete={onDelete}
    />
  );
}

export function EventsTabContent({
  data,
  page,
  setPage,
  locateEventId,
  onCreate,
  onEdit,
  onProgress,
  onEnd,
  onDelete,
}: {
  data: ReturnType<typeof useStatusEventsData>;
  page: number;
  setPage: (page: number) => void;
  locateEventId?: number | null;
  onCreate: () => void;
  onEdit: (event: B4StatusEventView) => void;
  onProgress: (event: B4StatusEventView) => void;
  onEnd: (event: B4StatusEventView) => void;
  onDelete: (event: B4StatusEventView) => void;
}) {
  const total = data.eventsTotal;
  const pageCount = Math.max(1, Math.ceil(total / EVENTS_PAGE_SIZE));
  return (
    <TabsContent value="events" className="mt-2 flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-hint text-warn">标题与说明会公开，不要填写地址、密钥或内部信息。</p>
        <Button variant="primary" size="sm" onClick={onCreate} data-testid="action-create-event">
          <Plus aria-hidden className="size-4" />
          新建事件
        </Button>
      </div>
      <p className="text-hint text-dim">公开页最多 30 秒后更新。</p>
      <LocateSection
        locateEventId={locateEventId}
        data={data}
        onEdit={onEdit}
        onProgress={onProgress}
        onEnd={onEnd}
        onDelete={onDelete}
      />
      <StatusEventList
        events={data.events}
        total={total}
        page={page}
        pageCount={pageCount}
        loading={data.eventsQuery.isPending}
        error={data.eventsQuery.isError}
        pinnedId={locateEventId ?? null}
        onCreate={onCreate}
        onRetry={() => void data.eventsQuery.refetch()}
        onPageChange={setPage}
        onEdit={onEdit}
        onProgress={onProgress}
        onEnd={onEnd}
        onDelete={onDelete}
      />
    </TabsContent>
  );
}

export function MaintenanceTabContent({
  data,
  onCreate,
  onEdit,
  onEnd,
  onDelete,
}: {
  data: ReturnType<typeof useStatusEventsData>;
  onCreate: () => void;
  onEdit: (window: B4MaintenanceWindowView) => void;
  onEnd: (window: B4MaintenanceWindowView) => void;
  onDelete: (window: B4MaintenanceWindowView) => void;
}) {
  return (
    <TabsContent value="maintenance" className="mt-2 flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-hint text-dim">
          维护期间继续探测并计入可用率；暂停会停止探测并从公开页隐藏。
        </p>
        <Button
          variant="primary"
          size="sm"
          onClick={onCreate}
          data-testid="action-create-maintenance"
        >
          <Plus aria-hidden className="size-4" />
          新建维护窗口
        </Button>
      </div>
      <p className="text-hint text-dim">公开页最多 30 秒后更新。</p>
      <MaintenanceWindowList
        windows={data.windows}
        loading={data.windowsQuery.isPending}
        error={data.windowsQuery.isError}
        onCreate={onCreate}
        onRetry={() => void data.windowsQuery.refetch()}
        onEdit={onEdit}
        onEnd={onEnd}
        onDelete={onDelete}
      />
    </TabsContent>
  );
}

export function EventTabs({
  tab,
  onTabChange,
  eventCount,
  windowCount,
  children,
}: {
  tab: string;
  onTabChange: (value: string) => void;
  eventCount: number;
  windowCount: number;
  children: ReactNode;
}) {
  return (
    <Tabs value={tab} onValueChange={onTabChange} className="flex min-h-0 flex-col">
      <TabsList aria-label="事件与维护" className="h-11">
        <TabsTrigger value="events">事件 {eventCount}</TabsTrigger>
        <TabsTrigger value="maintenance">维护窗口 {windowCount}</TabsTrigger>
      </TabsList>
      {children}
    </Tabs>
  );
}
