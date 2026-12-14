import { useMemo, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/common/form-field';
import { NativeSelect, Textarea } from '@/components/ui/input';
import { StatusChip } from '@/components/common/status-chip';
import type { B4StatusEventView } from '@/lib/contracts/generated';
import {
  eventNextOptions,
  eventStatusLabel,
  eventStatusTone,
  validateEventNote,
  type EventStatus,
} from './status-events-model';

function NextStatusSelect({
  current,
  value,
  onChange,
}: {
  current: EventStatus;
  value: string;
  onChange: (value: EventStatus) => void;
}) {
  const options = useMemo(() => eventNextOptions(current), [current]);
  return (
    <FormField label="下一步" htmlFor="event-next-status">
      <NativeSelect
        id="event-next-status"
        value={value}
        onChange={(event) => onChange(event.target.value as EventStatus)}
        data-testid="field-event-next-status"
      >
        {options.map((status) => (
          <option key={status} value={status}>
            {status === current ? '仅追加说明' : eventStatusLabel(status)}
          </option>
        ))}
      </NativeSelect>
    </FormField>
  );
}

function ProgressNoteField({
  note,
  error,
  onChange,
}: {
  note: string;
  error: string | null;
  onChange: (value: string) => void;
}) {
  return (
    <FormField
      label="说明"
      htmlFor="event-progress-note"
      counter={`${note.length} / 500`}
      error={error}
    >
      <Textarea
        id="event-progress-note"
        value={note}
        maxLength={500}
        onChange={(event) => onChange(event.target.value)}
        data-testid="field-event-progress-note"
      />
    </FormField>
  );
}

function ProgressFields({
  event,
  status,
  note,
  error,
  onStatus,
  onNote,
}: {
  event: B4StatusEventView;
  status: EventStatus;
  note: string;
  error: string | null;
  onStatus: (status: EventStatus) => void;
  onNote: (note: string) => void;
}) {
  return (
    <>
      <NextStatusSelect current={event.status} value={status} onChange={onStatus} />
      <ProgressNoteField note={note} error={error} onChange={onNote} />
    </>
  );
}

function ProgressSummary({ event }: { event: B4StatusEventView }) {
  return (
    <p className="text-meta text-muted">
      当前状态：
      <StatusChip tone={eventStatusTone(event.status)}>{eventStatusLabel(event.status)}</StatusChip>
      <span className="ml-2 text-hint text-dim">更新 {event.updateCount}/50</span>
    </p>
  );
}

function ProgressActions({
  status,
  resolved,
  saving,
  onCancel,
}: {
  status: EventStatus;
  resolved: boolean;
  saving: boolean;
  onCancel: () => void;
}) {
  return (
    <div className="flex justify-end gap-2">
      <Button type="button" variant="ghost" onClick={onCancel} disabled={saving}>
        取消
      </Button>
      {!resolved ? (
        <Button type="submit" variant="primary" loading={saving} data-testid="action-save-progress">
          {status === 'resolved' ? '标记恢复' : '更新进展'}
        </Button>
      ) : null}
    </div>
  );
}

function useProgressForm(
  event: B4StatusEventView,
  presetStatus: EventStatus | undefined,
  onSubmit: (input: Record<string, unknown>) => Promise<void>,
) {
  const options = eventNextOptions(event.status);
  const [status, setStatus] = useState<EventStatus>(() => {
    if (presetStatus && options.includes(presetStatus)) return presetStatus;
    return event.status;
  });
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const resolved = event.status === 'resolved';
  const submit = async (formEvent: FormEvent) => {
    formEvent.preventDefault();
    if (resolved) return;
    if (status === event.status && !note.trim()) {
      setError('仅追加说明时需要填写说明');
      return;
    }
    const noteError = validateEventNote(note);
    if (noteError) {
      setError(noteError);
      return;
    }
    setError(null);
    await onSubmit({ status, note });
  };
  const changeNote = (value: string) => {
    setNote(value);
    setError(null);
  };
  return { status, setStatus, note, error, resolved, submit, changeNote };
}

export function StatusEventProgressForm({
  event,
  presetStatus,
  saving,
  serverError,
  onSubmit,
  onCancel,
}: {
  event: B4StatusEventView;
  presetStatus?: EventStatus;
  saving: boolean;
  serverError: string | null;
  onSubmit: (input: Record<string, unknown>) => Promise<void>;
  onCancel: () => void;
}) {
  const form = useProgressForm(event, presetStatus, onSubmit);
  return (
    <form onSubmit={form.submit} className="flex flex-col gap-3" noValidate>
      {serverError ? (
        <p role="alert" className="text-meta text-danger">
          {serverError}
        </p>
      ) : null}
      <ProgressSummary event={event} />
      {form.resolved ? (
        <p className="text-meta text-muted">已恢复不可再更新。</p>
      ) : (
        <ProgressFields
          event={event}
          status={form.status}
          note={form.note}
          error={form.error}
          onStatus={form.setStatus}
          onNote={form.changeNote}
        />
      )}
      <ProgressActions
        status={form.status}
        resolved={form.resolved}
        saving={saving}
        onCancel={onCancel}
      />
    </form>
  );
}
