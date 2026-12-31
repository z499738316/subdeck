import { useEffect } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogBody, DialogContent, DialogFooter } from '@/components/ui/dialog';
import type { B4MaintenanceWindowView } from '@/lib/contracts/generated';
import type { MonitorItem } from '../monitor-types';
import { useStatusEventsData } from './status-events-hooks';
import type { ConfirmState, View } from './status-events-dialog-model';
import { useDialogMutations, useDialogViewState } from './status-events-dialog-hooks';
import { DialogConfirm, DialogFormView } from './status-events-dialog-views';
import {
  DialogHeaderBar,
  EventsTabContent,
  EventTabs,
  MaintenanceTabContent,
} from './status-events-tabs';

function DialogListBody({
  data,
  tab,
  setTab,
  page,
  setPage,
  locateEventId,
  setView,
  setConfirm,
}: {
  data: ReturnType<typeof useStatusEventsData>;
  tab: string;
  setTab: (value: string) => void;
  page: number;
  setPage: (page: number) => void;
  locateEventId: number | null;
  setView: (view: View) => void;
  setConfirm: (confirm: ConfirmState) => void;
}) {
  return (
    <EventTabs
      tab={tab}
      onTabChange={setTab}
      eventCount={data.eventsTotal}
      windowCount={data.windows.length}
    >
      <EventsTabContent
        data={data}
        page={page}
        setPage={setPage}
        locateEventId={locateEventId}
        onCreate={() => setView({ kind: 'event' })}
        onEdit={(event) => setView({ kind: 'event', event })}
        onProgress={(event) => setView({ kind: 'progress', event })}
        onEnd={(event) => setConfirm({ kind: 'end-event', event })}
        onDelete={(event) => setConfirm({ kind: 'delete-event', event })}
      />
      <MaintenanceTabContent
        data={data}
        onCreate={() => setView({ kind: 'window' })}
        onEdit={(window: B4MaintenanceWindowView) => setView({ kind: 'window', window })}
        onEnd={(window: B4MaintenanceWindowView) => setConfirm({ kind: 'end-window', window })}
        onDelete={(window: B4MaintenanceWindowView) =>
          setConfirm({ kind: 'delete-window', window })
        }
      />
    </EventTabs>
  );
}

function DialogBodyContent({
  view,
  data,
  mutations,
  monitors,
  groups,
  state,
  locateEventId,
}: {
  view: View;
  data: ReturnType<typeof useStatusEventsData>;
  mutations: ReturnType<typeof useDialogMutations>;
  monitors: MonitorItem[];
  groups: string[];
  state: ReturnType<typeof useDialogViewState>;
  locateEventId: number | null;
}) {
  if (view.kind === 'list') {
    return (
      <DialogListBody
        data={data}
        tab={state.tab}
        setTab={state.setTab}
        page={state.page}
        setPage={state.setPage}
        locateEventId={locateEventId}
        setView={state.setView}
        setConfirm={state.setConfirm}
      />
    );
  }
  return (
    <DialogFormView
      view={view}
      data={data}
      mutations={mutations}
      monitors={monitors}
      groups={groups}
      saving={state.saving}
      serverError={state.serverError}
      setSaving={state.setSaving}
      setServerError={state.setServerError}
      toList={state.toList}
    />
  );
}

function useLocateEventTab(locateEventId: number | null, setTab: (value: string) => void): void {
  useEffect(() => {
    if (locateEventId !== null) setTab('events');
  }, [locateEventId, setTab]);
}

export function StatusEventsDialog({
  open,
  onClose,
  locateEventId = null,
  monitors,
  groups,
  statusPageEnabled,
}: {
  open: boolean;
  onClose: () => void;
  /** U3：地址 event 参数定位（合法正整数；null 无定位槽）。 */
  locateEventId?: number | null;
  monitors: MonitorItem[];
  groups: string[];
  statusPageEnabled: boolean;
}) {
  const state = useDialogViewState(onClose);
  useLocateEventTab(locateEventId, state.setTab);
  const data = useStatusEventsData(open, state.page, locateEventId);
  const mutations = useDialogMutations(data);
  return (
    <>
      <Dialog open={open} onOpenChange={(next) => (!next ? state.close() : undefined)}>
        <DialogContent data-testid="dialog-status-events" size="xl" hideClose={state.saving}>
          <DialogHeaderBar
            view={state.view}
            statusPageEnabled={statusPageEnabled}
            onBack={state.toList}
          />
          <DialogBody className="flex min-h-0 flex-col gap-3">
            <DialogBodyContent
              view={state.view}
              data={data}
              mutations={mutations}
              monitors={monitors}
              groups={groups}
              state={state}
              locateEventId={locateEventId}
            />
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={state.close} disabled={state.saving}>
              关闭
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <DialogConfirm
        confirm={state.confirm}
        data={data}
        setConfirm={state.setConfirm}
        confirmSaving={state.confirmSaving}
        setConfirmSaving={state.setConfirmSaving}
        confirmError={state.confirmError}
        setConfirmError={state.setConfirmError}
      />
    </>
  );
}
