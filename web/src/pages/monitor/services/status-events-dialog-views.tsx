import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { errorMessage } from '@/lib/errors';
import type { MonitorItem } from '../monitor-types';
import { MaintenanceForm } from './maintenance-form';
import { StatusEventForm } from './status-event-form';
import { StatusEventProgressForm } from './status-event-progress-form';
import type { useStatusEventsData } from './status-events-hooks';
import { CONFIRM_COPY, type ConfirmState, type View } from './status-events-dialog-model';
import { runConfirm, type useDialogMutations } from './status-events-dialog-hooks';

type Mutations = ReturnType<typeof useDialogMutations>;

function EventViewForm({
  view,
  mutations,
  monitors,
  groups,
  saving,
  serverError,
  setSaving,
  setServerError,
  toList,
}: {
  view: Extract<View, { kind: 'event' }>;
  mutations: Mutations;
  monitors: MonitorItem[];
  groups: string[];
  saving: boolean;
  serverError: string | null;
  setSaving: (value: boolean) => void;
  setServerError: (value: string | null) => void;
  toList: () => void;
}) {
  return (
    <StatusEventForm
      event={view.event}
      monitors={monitors}
      groups={groups}
      saving={saving}
      serverError={serverError}
      onSubmit={async (input) => {
        const ok = await mutations.saveEvent(view.event, input, setSaving, setServerError);
        if (ok) toList();
      }}
      onCancel={toList}
    />
  );
}

function ProgressViewForm({
  view,
  mutations,
  saving,
  serverError,
  setSaving,
  setServerError,
  toList,
}: {
  view: Extract<View, { kind: 'progress' }>;
  mutations: Mutations;
  saving: boolean;
  serverError: string | null;
  setSaving: (value: boolean) => void;
  setServerError: (value: string | null) => void;
  toList: () => void;
}) {
  return (
    <StatusEventProgressForm
      event={view.event}
      presetStatus={view.preset}
      saving={saving}
      serverError={serverError}
      onSubmit={async (input) => {
        const ok = await mutations.progressEvent(view.event, input, setSaving, setServerError);
        if (ok) toList();
      }}
      onCancel={toList}
    />
  );
}

function WindowViewForm({
  view,
  mutations,
  monitors,
  groups,
  saving,
  serverError,
  setSaving,
  setServerError,
  toList,
}: {
  view: Extract<View, { kind: 'window' }>;
  mutations: Mutations;
  monitors: MonitorItem[];
  groups: string[];
  saving: boolean;
  serverError: string | null;
  setSaving: (value: boolean) => void;
  setServerError: (value: string | null) => void;
  toList: () => void;
}) {
  return (
    <MaintenanceForm
      window={view.window}
      monitors={monitors}
      groups={groups}
      saving={saving}
      serverError={serverError}
      onSubmit={async (input) => {
        const ok = await mutations.saveWindow(view.window, input, setSaving, setServerError);
        if (ok) toList();
      }}
      onCancel={toList}
    />
  );
}

export function DialogFormView({
  view,
  data,
  mutations,
  monitors,
  groups,
  saving,
  serverError,
  setSaving,
  setServerError,
  toList,
}: {
  view: View;
  data: ReturnType<typeof useStatusEventsData>;
  mutations: Mutations;
  monitors: MonitorItem[];
  groups: string[];
  saving: boolean;
  serverError: string | null;
  setSaving: (value: boolean) => void;
  setServerError: (value: string | null) => void;
  toList: () => void;
}) {
  const props = {
    data,
    mutations,
    monitors,
    groups,
    saving,
    serverError,
    setSaving,
    setServerError,
    toList,
  };
  if (view.kind === 'event') return <EventViewForm view={view} {...props} />;
  if (view.kind === 'progress') return <ProgressViewForm view={view} {...props} />;
  if (view.kind === 'window') return <WindowViewForm view={view} {...props} />;
  return null;
}

export function DialogConfirm({
  confirm,
  data,
  setConfirm,
  confirmSaving,
  setConfirmSaving,
  confirmError,
  setConfirmError,
}: {
  confirm: ConfirmState | null;
  data: ReturnType<typeof useStatusEventsData>;
  setConfirm: (value: ConfirmState | null) => void;
  confirmSaving: boolean;
  setConfirmSaving: (value: boolean) => void;
  confirmError: string | null;
  setConfirmError: (value: string | null) => void;
}) {
  const copy = confirm ? CONFIRM_COPY[confirm.kind] : null;
  const confirmAction = async () => {
    if (!confirm) return;
    setConfirmSaving(true);
    setConfirmError(null);
    try {
      await runConfirm(confirm, data);
      setConfirm(null);
    } catch (error) {
      setConfirmError(errorMessage(error));
    } finally {
      setConfirmSaving(false);
    }
  };
  return (
    <ConfirmDialog
      open={Boolean(confirm)}
      onOpenChange={(next) => {
        if (!next) {
          setConfirm(null);
          setConfirmError(null);
        }
      }}
      title={copy?.title ?? ''}
      description={copy?.description ?? ''}
      confirmLabel={copy?.label}
      tone={copy?.tone}
      loading={confirmSaving}
      error={confirmError}
      onConfirm={() => void confirmAction()}
    />
  );
}
