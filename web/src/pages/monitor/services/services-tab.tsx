import { useEffect } from 'react';
import {
  useExpandedRow,
  useMonitorFormActions,
  useMonitorRowActions,
  useMonitorTarget,
  useServicesDialogs,
  useServicesQuery,
  type MonitorFormActions,
  type MonitorRowActions,
  type MonitorTargetState,
  type ServicesDialogsState,
  type ServicesQuery,
} from './services-tab-hooks';
import {
  ServicesDialogsSection,
  ServicesListSection,
  ServicesStatusSection,
  ServicesToolbarSection,
} from './services-tab-sections';
import './services.css';

function ServicesTabView({
  query,
  dialogs,
  expanded,
  target,
  form,
  rowActions,
}: {
  query: ServicesQuery;
  dialogs: ServicesDialogsState;
  expanded: ReturnType<typeof useExpandedRow>;
  target: MonitorTargetState;
  form: MonitorFormActions;
  rowActions: MonitorRowActions;
}) {
  return (
    <>
      <ServicesStatusSection query={query} />
      <ServicesToolbarSection
        query={query}
        createButtonRef={dialogs.createButtonRef}
        onCreate={form.openCreate}
        onStatusPage={() => dialogs.setStatusOpen(true)}
        onStatusEvents={() => dialogs.setEventsOpen(true)}
      />
      <ServicesListSection
        query={query}
        expandedId={expanded.expandedId}
        registerExpandButton={expanded.registerExpandButton}
        onToggle={rowActions.toggleExpanded}
        onEdit={form.openEdit}
        onTogglePause={rowActions.togglePause}
        onDelete={dialogs.setDeleteTarget}
        historyOpen={dialogs.historyOpen}
        onHistoryOpenChange={dialogs.setHistoryOpen}
      />
      <ServicesDialogsSection
        dialogs={dialogs}
        query={query}
        target={target}
        form={form}
        rowActions={rowActions}
      />
    </>
  );
}

export default function ServicesTab({ active }: { active: boolean }) {
  const query = useServicesQuery(active);
  const dialogs = useServicesDialogs(query.eventId);
  const expanded = useExpandedRow(
    query.monitors,
    Boolean(query.monitorsQuery.data),
    dialogs.dialogsOpenRef,
  );
  const target = useMonitorTarget();

  // 详情被收起/删除/过滤后，历史对话框随详情卸载，避免 dialogsOpen 卡在 true 挡住后续 Esc 收起。
  const { setHistoryOpen } = dialogs;
  useEffect(() => {
    if (expanded.expandedId === null) setHistoryOpen(false);
  }, [expanded.expandedId, setHistoryOpen]);

  const form = useMonitorFormActions({
    total: query.total,
    editing: dialogs.editing,
    setEditing: dialogs.setEditing,
    setFormOpen: dialogs.setFormOpen,
    resetTarget: target.resetTarget,
    loadTarget: target.loadTarget,
    invalidateMonitors: query.invalidateMonitors,
  });
  const rowActions = useMonitorRowActions({
    monitors: query.monitors,
    expandedId: expanded.expandedId,
    setExpandedId: expanded.setExpandedId,
    deleteTarget: dialogs.deleteTarget,
    setDeleteTarget: dialogs.setDeleteTarget,
    invalidateMonitors: query.invalidateMonitors,
    createButtonRef: dialogs.createButtonRef,
  });

  return (
    <ServicesTabView
      query={query}
      dialogs={dialogs}
      expanded={expanded}
      target={target}
      form={form}
      rowActions={rowActions}
    />
  );
}
