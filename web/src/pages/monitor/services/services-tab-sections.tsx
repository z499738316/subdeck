import { RefreshCw } from 'lucide-react';
import type { MonitorItem } from '../monitor-types';
import { Button } from '@/components/ui/button';
import { formatDateTime } from '@/lib/format';
import { MonitorDetail } from './monitor-detail';
import { MonitorList } from './monitor-list';
import { ServiceDeleteDialog } from './service-delete-dialog';
import { ServiceMonitorFormDialog } from './service-monitor-form-dialog';
import { ServiceNotifyNotice } from './service-notify-notice';
import { ServicesStatusStrip } from './services-status-strip';
import { ServicesToolbar } from './services-toolbar';
import { StatusPageDialog } from './status-page-dialog';
import { StatusEventsDialog } from './status-events-dialog';
import { MONITOR_LIMIT } from './service-form-model';
import { queryPatch } from './services-url-state';
import type {
  MonitorFormActions,
  MonitorRowActions,
  MonitorTargetState,
  ServicesDialogsState,
  ServicesQuery,
} from './services-tab-hooks';

export function RefreshFailedBanner({
  lastSuccessAt,
  refreshing,
  onRetry,
}: {
  lastSuccessAt: Date | null;
  refreshing: boolean;
  onRetry: () => void;
}) {
  return (
    <div
      data-testid="services-refresh-banner"
      role="status"
      className="mb-4 flex flex-wrap items-center gap-2 rounded-[10px] border border-warn/40 bg-warn-soft px-3.5 py-2.5 text-[13px] text-text-soft"
    >
      <span>刷新失败，数据可能不是最新</span>
      {lastSuccessAt ? (
        <span className="text-dim">最后成功刷新 {formatDateTime(lastSuccessAt.toISOString())}</span>
      ) : null}
      <Button
        variant="secondary"
        size="sm"
        className="ml-auto"
        onClick={onRetry}
        loading={refreshing}
      >
        <RefreshCw aria-hidden className="size-4" />
        重试
      </Button>
    </div>
  );
}

export function ServicesStatusSection({ query }: { query: ServicesQuery }) {
  const { monitorsQuery } = query;
  return (
    <>
      {monitorsQuery.refreshFailed ? (
        <RefreshFailedBanner
          lastSuccessAt={monitorsQuery.lastSuccessAt}
          refreshing={monitorsQuery.refreshing}
          onRetry={() => void monitorsQuery.refresh()}
        />
      ) : null}
      <ServicesStatusStrip
        summary={monitorsQuery.summary}
        loading={monitorsQuery.isLoading}
        failed={monitorsQuery.firstLoadFailed}
        stale={monitorsQuery.refreshFailed}
      />
      {monitorsQuery.data?.meta.notifyMissing ? <ServiceNotifyNotice /> : null}
    </>
  );
}

export function ServicesToolbarSection({
  query,
  createButtonRef,
  onCreate,
  onStatusPage,
  onStatusEvents,
}: {
  query: ServicesQuery;
  createButtonRef: ServicesDialogsState['createButtonRef'];
  onCreate: () => void;
  onStatusPage: () => void;
  onStatusEvents: () => void;
}) {
  const { filters, patch, groups, total, visible, monitorsQuery } = query;
  return (
    <ServicesToolbar
      filters={filters}
      groups={groups}
      total={total}
      visibleCount={visible.length}
      filtersDisabled={monitorsQuery.isLoading || monitorsQuery.firstLoadFailed || total === 0}
      refreshing={monitorsQuery.refreshing}
      createDisabled={total >= MONITOR_LIMIT}
      monitorsLoading={monitorsQuery.isLoading}
      monitorsLoadFailed={monitorsQuery.firstLoadFailed}
      onQuery={(value) => patch(queryPatch(value), { replace: true })}
      onGroup={(value) => patch({ group: value || null })}
      onStatus={(value) => patch({ status: value || null })}
      onSort={(value) => patch({ sort: value === 'default' ? null : value })}
      onRefresh={() => void monitorsQuery.refresh()}
      onStatusPage={onStatusPage}
      onStatusEvents={onStatusEvents}
      onCreate={onCreate}
      createButtonRef={createButtonRef}
    />
  );
}

export function ServicesListSection({
  query,
  expandedId,
  registerExpandButton,
  onToggle,
  onEdit,
  onTogglePause,
  onDelete,
  historyOpen,
  onHistoryOpenChange,
}: {
  query: ServicesQuery;
  expandedId: number | null;
  registerExpandButton: (id: number, element: HTMLButtonElement | null) => void;
  onToggle: (monitor: MonitorItem) => void;
  onEdit: (monitor: MonitorItem) => void;
  onTogglePause: (monitor: MonitorItem) => void;
  onDelete: (monitor: MonitorItem) => void;
  historyOpen: boolean;
  onHistoryOpenChange: (open: boolean) => void;
}) {
  const { total, visible, filtering, clearFilters, monitorsQuery, now } = query;
  return (
    <MonitorList
      monitors={visible}
      totalCount={total}
      loading={monitorsQuery.isLoading}
      error={monitorsQuery.firstLoadFailed ? monitorsQuery.error : null}
      onRetry={() => void monitorsQuery.refresh()}
      filtered={filtering}
      onClearFilters={clearFilters}
      expandedId={expandedId}
      now={now}
      onToggle={onToggle}
      onEdit={onEdit}
      onTogglePause={onTogglePause}
      onDelete={onDelete}
      onRegisterExpandButton={registerExpandButton}
      renderDetail={(monitor) => (
        <MonitorDetail
          monitor={monitor}
          now={now}
          onEdit={() => onEdit(monitor)}
          onTogglePause={() => onTogglePause(monitor)}
          onDelete={() => onDelete(monitor)}
          historyOpen={historyOpen}
          onHistoryOpenChange={onHistoryOpenChange}
        />
      )}
    />
  );
}

export function ServicesDialogsSection({
  dialogs,
  query,
  target,
  form,
  rowActions,
}: {
  dialogs: ServicesDialogsState;
  query: ServicesQuery;
  target: MonitorTargetState;
  form: MonitorFormActions;
  rowActions: MonitorRowActions;
}) {
  const { editing, formOpen, deleteTarget, statusOpen, eventsOpen } = dialogs;
  return (
    <>
      <ServiceMonitorFormDialog
        open={formOpen}
        monitor={editing}
        initialTarget={target.editTarget}
        initialAssertions={target.editAssertions}
        targetLoading={target.targetLoading}
        targetError={target.targetError}
        existingNames={query.monitors
          .filter((item) => item.id !== editing?.id)
          .map((item) => item.name)}
        limitReached={!editing && query.total >= MONITOR_LIMIT}
        onRetryTarget={() => (editing ? void target.loadTarget(editing) : undefined)}
        onClose={form.closeForm}
        onSave={form.saveMonitor}
      />
      <ServiceDeleteDialog
        monitor={deleteTarget}
        onClose={() => dialogs.setDeleteTarget(null)}
        onConfirm={rowActions.confirmDelete}
      />
      <StatusPageDialog open={statusOpen} onClose={() => dialogs.setStatusOpen(false)} />
      <StatusEventsDialog
        open={eventsOpen}
        onClose={() => {
          dialogs.setEventsOpen(false);
          // U3：关闭弹窗（按钮 / Esc / 遮罩）若地址仍含 event → replace 清参（历史栈不新增）。
          if (query.eventId !== null) query.patch({ event: null }, { replace: true });
        }}
        locateEventId={query.eventId}
        monitors={query.monitors}
        groups={query.groups}
        statusPageEnabled={Boolean(query.monitorsQuery.data?.meta.statusPage.enabled)}
      />
    </>
  );
}
