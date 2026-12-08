import { useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/common/form-field';
import { Input, Textarea } from '@/components/ui/input';
import { StatusChip } from '@/components/common/status-chip';
import type { B4StatusEventView } from '@/lib/contracts/generated';
import type { MonitorItem } from '../monitor-types';
import { StatusScopeFields } from './status-scope-fields';
import {
  eventScopeFor,
  eventStatusTone,
  scopeError,
  validateEventNote,
  validateEventTitle,
  type ScopeDraft,
} from './status-events-model';

type EventDraft = {
  title: string;
  scope: ScopeDraft;
  note: string;
};

type EventErrors = { title?: string; scope?: string; note?: string };

const EMPTY_EVENT_SCOPE: ScopeDraft = { scopeType: 'all', scopeMonitorIds: [], scopeGroup: '' };

function EventPublicNote() {
  return (
    <p
      role="note"
      className="rounded-sm border border-warn/40 bg-warn-soft px-3 py-2 text-meta text-warn"
    >
      标题与说明会公开，不要填写地址、密钥或内部信息。
    </p>
  );
}

function EventTitleField({
  draft,
  error,
  update,
}: {
  draft: EventDraft;
  error?: string;
  update: (patch: Partial<EventDraft>) => void;
}) {
  return (
    <FormField
      label="标题"
      htmlFor="event-title"
      required
      counter={`${draft.title.length} / 80`}
      error={error}
    >
      <Input
        id="event-title"
        value={draft.title}
        maxLength={80}
        onChange={(event) => update({ title: event.target.value })}
        data-testid="field-event-title"
      />
    </FormField>
  );
}

function EventNoteField({
  draft,
  error,
  update,
}: {
  draft: EventDraft;
  error?: string;
  update: (patch: Partial<EventDraft>) => void;
}) {
  return (
    <FormField
      label="初始说明"
      htmlFor="event-note"
      counter={`${draft.note.length} / 500`}
      hint="会公开展示。"
      error={error}
    >
      <Textarea
        id="event-note"
        value={draft.note}
        maxLength={500}
        onChange={(event) => update({ note: event.target.value })}
        data-testid="field-event-note"
      />
    </FormField>
  );
}

function EventCreateStatus() {
  return (
    <p className="text-meta text-muted">
      当前状态：
      <StatusChip tone={eventStatusTone('investigating')}>调查中</StatusChip>
      <span className="ml-2 text-hint text-dim">创建后只能向前推进。</span>
    </p>
  );
}

function EventFields({
  draft,
  errors,
  monitors,
  groups,
  showNote,
  update,
}: {
  draft: EventDraft;
  errors: EventErrors;
  monitors: MonitorItem[];
  groups: string[];
  showNote: boolean;
  update: (patch: Partial<EventDraft>) => void;
}) {
  return (
    <>
      <EventPublicNote />
      <EventTitleField draft={draft} error={errors.title} update={update} />
      <StatusScopeFields
        scope={draft.scope}
        monitors={monitors}
        groups={groups}
        error={errors.scope}
        onChange={(scope) => update({ scope })}
      />
      {showNote ? (
        <EventNoteField draft={draft} error={errors.note} update={update} />
      ) : (
        <EventCreateStatus />
      )}
    </>
  );
}

function useEventDraft(event?: B4StatusEventView) {
  const [draft, setDraft] = useState<EventDraft>(() => ({
    title: event?.title ?? '',
    scope: event ? eventScopeFor(event) : EMPTY_EVENT_SCOPE,
    note: '',
  }));
  const [errors, setErrors] = useState<EventErrors>({});
  const update = (patch: Partial<EventDraft>) => {
    setDraft((previous) => ({ ...previous, ...patch }));
    setErrors((previous) => ({
      ...previous,
      ...(patch.title !== undefined ? { title: undefined } : {}),
      ...(patch.scope !== undefined ? { scope: undefined } : {}),
      ...(patch.note !== undefined ? { note: undefined } : {}),
    }));
  };
  return { draft, errors, setErrors, update };
}

function eventDraftErrors(draft: EventDraft): EventErrors {
  return {
    title: validateEventTitle(draft.title) ?? undefined,
    scope: scopeError(draft.scope) ?? undefined,
    note: validateEventNote(draft.note) ?? undefined,
  };
}

function eventPayload(draft: EventDraft, editing: boolean): Record<string, unknown> {
  const input: Record<string, unknown> = {
    title: draft.title.trim(),
    scopeType: draft.scope.scopeType,
    scopeMonitorIds: draft.scope.scopeMonitorIds,
    scopeGroup: draft.scope.scopeGroup,
  };
  if (!editing && draft.note.trim()) input.note = draft.note;
  return input;
}

export function StatusEventForm({
  event,
  monitors,
  groups,
  saving,
  serverError,
  onSubmit,
  onCancel,
}: {
  event?: B4StatusEventView;
  monitors: MonitorItem[];
  groups: string[];
  saving: boolean;
  serverError: string | null;
  onSubmit: (input: Record<string, unknown>) => Promise<void>;
  onCancel: () => void;
}) {
  const { draft, errors, setErrors, update } = useEventDraft(event);
  const editing = Boolean(event);
  const submit = async (formEvent: FormEvent) => {
    formEvent.preventDefault();
    const nextErrors = eventDraftErrors(draft);
    if (nextErrors.title || nextErrors.scope || nextErrors.note) {
      setErrors(nextErrors);
      return;
    }
    await onSubmit(eventPayload(draft, editing));
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-3" noValidate>
      {serverError ? (
        <p role="alert" className="text-meta text-danger">
          {serverError}
        </p>
      ) : null}
      <EventFields
        draft={draft}
        errors={errors}
        monitors={monitors}
        groups={groups}
        showNote={!editing}
        update={update}
      />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onCancel} disabled={saving}>
          取消
        </Button>
        <Button type="submit" variant="primary" loading={saving} data-testid="action-save-event">
          {editing ? '保存修改' : '创建事件'}
        </Button>
      </div>
    </form>
  );
}
