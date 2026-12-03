import {
  useExpandedRow,
  useMonitorFormActions,
  useMonitorRowActions,
  useMonitorTarget,
  useServicesDialogs,
  useServicesQuery,
} from './services-tab-hooks';
import {
  ServicesDialogsSection,
  ServicesListSection,
  ServicesStatusSection,
  ServicesToolbarSection,
} from './services-tab-sections';
import './services.css';

export default function ServicesTab({ active }: { active: boolean }) {
  const query = useServicesQuery(active);
  const dialogs = useServicesDialogs();
  const expanded = useExpandedRow(
    query.monitors,
    Boolean(query.monitorsQuery.data),
    dialogs.dialogsOpenRef,
  );
  const target = useMonitorTarget();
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
    <>
      <ServicesStatusSection query={query} />
      <ServicesToolbarSection
        query={query}
        createButtonRef={dialogs.createButtonRef}
        onCreate={form.openCreate}
        onStatusPage={() => dialogs.setStatusOpen(true)}
      />
      <ServicesListSection
        query={query}
        expandedId={expanded.expandedId}
        registerExpandButton={expanded.registerExpandButton}
        onToggle={rowActions.toggleExpanded}
        onEdit={form.openEdit}
        onTogglePause={rowActions.togglePause}
        onDelete={dialogs.setDeleteTarget}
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
