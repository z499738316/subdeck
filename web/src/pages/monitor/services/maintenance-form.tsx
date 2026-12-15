import { useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/common/form-field';
import { Input, Textarea } from '@/components/ui/input';
import type { B4MaintenanceWindowView } from '@/lib/contracts/generated';
import type { MonitorItem } from '../monitor-types';
import { StatusScopeFields } from './status-scope-fields';
import {
  existingMonitorIds,
  fromLocalInput,
  prepareScope,
  scopeError,
  toLocalInput,
  validateWindowDraft,
  windowScopeFor,
  type ScopeDraft,
} from './status-events-model';

const EMPTY_SCOPE: ScopeDraft = { scopeType: 'all', scopeMonitorIds: [], scopeGroup: '' };

function defaultStart(): string {
  const date = new Date();
  date.setSeconds(0, 0);
  date.setMinutes(Math.ceil(date.getMinutes() / 5) * 5);
  return toLocalInput(date.toISOString());
}

function defaultEnd(start: string): string {
  const ms = fromLocalInput(start);
  if (!ms) return '';
  return toLocalInput(new Date(Date.parse(ms) + 3_600_000).toISOString());
}

interface WindowDraft {
  title: string;
  scope: ScopeDraft;
  startsAt: string;
  endsAt: string;
  note: string;
  scopeTouched: boolean;
  missingCount: number;
  retainedCount: number;
  persistedUnavailable: boolean;
}

function initialDraft(
  window: B4MaintenanceWindowView | undefined,
  monitors: MonitorItem[],
): WindowDraft {
  if (window) {
    const prepared = prepareScope(windowScopeFor(window), monitors);
    return {
      title: window.title,
      scope: prepared.scope,
      startsAt: toLocalInput(window.startsAt),
      endsAt: toLocalInput(window.endsAt),
      note: window.note,
      scopeTouched: false,
      missingCount: prepared.missingCount,
      retainedCount: prepared.retainedCount,
      persistedUnavailable: prepared.persistedUnavailable,
    };
  }
  const startsAt = defaultStart();
  return {
    title: '',
    scope: { ...EMPTY_SCOPE, scopeMonitorIds: [] },
    startsAt,
    endsAt: defaultEnd(startsAt),
    note: '',
    scopeTouched: false,
    missingCount: 0,
    retainedCount: 0,
    persistedUnavailable: false,
  };
}

function WindowPublicNote() {
  return (
    <p
      role="note"
      className="rounded-sm border border-warn/40 bg-warn-soft px-3 py-2 text-meta text-warn"
    >
      标题会公开；备注仅管理端可见。
    </p>
  );
}

function WindowTitleField({
  draft,
  error,
  update,
}: {
  draft: WindowDraft;
  error?: string;
  update: (patch: Partial<WindowDraft>) => void;
}) {
  return (
    <FormField
      label="标题"
      htmlFor="maintenance-title"
      required
      counter={`${draft.title.length} / 80`}
      error={error}
    >
      <Input
        id="maintenance-title"
        value={draft.title}
        maxLength={80}
        onChange={(event) => update({ title: event.target.value })}
        data-testid="field-maintenance-title"
      />
    </FormField>
  );
}

function WindowTimeFields({
  draft,
  errors,
  update,
}: {
  draft: WindowDraft;
  errors: { startsAt?: string; endsAt?: string };
  update: (patch: Partial<WindowDraft>) => void;
}) {
  return (
    <div className="grid grid-cols-1 gap-3 min-[720px]:grid-cols-2">
      <FormField
        label="开始时间"
        htmlFor="maintenance-starts"
        hint="按本地时间录入。"
        error={errors.startsAt}
      >
        <Input
          id="maintenance-starts"
          type="datetime-local"
          value={draft.startsAt}
          onChange={(event) => update({ startsAt: event.target.value })}
          data-testid="field-maintenance-starts"
        />
      </FormField>
      <FormField
        label="结束时间"
        htmlFor="maintenance-ends"
        hint="按本地时间录入。"
        error={errors.endsAt}
      >
        <Input
          id="maintenance-ends"
          type="datetime-local"
          value={draft.endsAt}
          onChange={(event) => update({ endsAt: event.target.value })}
          data-testid="field-maintenance-ends"
        />
      </FormField>
    </div>
  );
}

function WindowNoteField({
  draft,
  error,
  update,
}: {
  draft: WindowDraft;
  error?: string;
  update: (patch: Partial<WindowDraft>) => void;
}) {
  return (
    <>
      <FormField
        label="备注（仅管理端）"
        htmlFor="maintenance-note"
        counter={`${draft.note.length} / 200`}
        hint="不会公开。"
        error={error}
      >
        <Textarea
          id="maintenance-note"
          value={draft.note}
          maxLength={200}
          onChange={(event) => update({ note: event.target.value })}
          data-testid="field-maintenance-note"
        />
      </FormField>
      <p className="text-hint text-dim">
        维护期间继续探测并计入可用率；暂停会停止探测并从公开页隐藏。
      </p>
    </>
  );
}

function WindowFields({
  draft,
  errors,
  monitors,
  groups,
  update,
}: {
  draft: WindowDraft;
  errors: { title?: string; startsAt?: string; endsAt?: string; note?: string; scope?: string };
  monitors: MonitorItem[];
  groups: string[];
  update: (patch: Partial<WindowDraft>) => void;
}) {
  return (
    <>
      <WindowPublicNote />
      <WindowTitleField draft={draft} error={errors.title} update={update} />
      <StatusScopeFields
        scope={draft.scope}
        monitors={monitors}
        groups={groups}
        error={errors.scope}
        missingCount={draft.missingCount}
        retainedCount={draft.retainedCount}
        persistedUnavailable={draft.persistedUnavailable}
        onChange={(scope) => update({ scope, scopeTouched: true })}
      />
      <WindowTimeFields draft={draft} errors={errors} update={update} />
      <WindowNoteField draft={draft} error={errors.note} update={update} />
    </>
  );
}

function windowErrors(draft: WindowDraft, groups: string[]) {
  const allowEmptyDeleted =
    !draft.scopeTouched &&
    draft.retainedCount === 0 &&
    (draft.missingCount > 0 || draft.persistedUnavailable);
  return {
    ...validateWindowDraft(draft),
    scope: scopeError(draft.scope, { groups, allowEmptyDeleted }) ?? undefined,
  };
}

function windowPayload(
  draft: WindowDraft,
  monitors: MonitorItem[],
): Record<string, unknown> | null {
  const startsAt = fromLocalInput(draft.startsAt);
  const endsAt = fromLocalInput(draft.endsAt);
  if (!startsAt || !endsAt) return null;
  return {
    title: draft.title.trim(),
    scopeType: draft.scope.scopeType,
    scopeMonitorIds: existingMonitorIds(draft.scope.scopeMonitorIds, monitors),
    scopeGroup: draft.scope.scopeGroup,
    startsAt,
    endsAt,
    note: draft.note,
  };
}

function useMaintenanceForm(
  window: B4MaintenanceWindowView | undefined,
  monitors: MonitorItem[],
  groups: string[],
  onSubmit: (input: Record<string, unknown>) => Promise<void>,
) {
  const [draft, setDraft] = useState<WindowDraft>(() => initialDraft(window, monitors));
  const [errors, setErrors] = useState<{
    title?: string;
    startsAt?: string;
    endsAt?: string;
    note?: string;
    scope?: string;
  }>({});
  const update = (patch: Partial<WindowDraft>) => {
    setDraft((previous) => ({ ...previous, ...patch }));
    setErrors({});
  };
  const submit = async (formEvent: FormEvent) => {
    formEvent.preventDefault();
    const nextErrors = windowErrors(draft, groups);
    if (
      nextErrors.title ||
      nextErrors.startsAt ||
      nextErrors.endsAt ||
      nextErrors.note ||
      nextErrors.scope
    ) {
      setErrors(nextErrors);
      return;
    }
    const payload = windowPayload(draft, monitors);
    if (payload) await onSubmit(payload);
  };
  return { draft, errors, update, submit };
}

function MaintenanceFormActions({
  window,
  saving,
  onCancel,
}: {
  window?: B4MaintenanceWindowView;
  saving: boolean;
  onCancel: () => void;
}) {
  return (
    <div className="flex justify-end gap-2">
      <Button type="button" variant="ghost" onClick={onCancel} disabled={saving}>
        取消
      </Button>
      <Button
        type="submit"
        variant="primary"
        loading={saving}
        data-testid="action-save-maintenance"
      >
        {window ? '保存修改' : '创建窗口'}
      </Button>
    </div>
  );
}

export function MaintenanceForm({
  window,
  monitors,
  groups,
  saving,
  serverError,
  onSubmit,
  onCancel,
}: {
  window?: B4MaintenanceWindowView;
  monitors: MonitorItem[];
  groups: string[];
  saving: boolean;
  serverError: string | null;
  onSubmit: (input: Record<string, unknown>) => Promise<void>;
  onCancel: () => void;
}) {
  const form = useMaintenanceForm(window, monitors, groups, onSubmit);
  return (
    <form onSubmit={form.submit} className="flex flex-col gap-3" noValidate>
      {serverError ? (
        <p role="alert" className="text-meta text-danger">
          {serverError}
        </p>
      ) : null}
      <WindowFields
        draft={form.draft}
        errors={form.errors}
        monitors={monitors}
        groups={groups}
        update={form.update}
      />
      <MaintenanceFormActions window={window} saving={saving} onCancel={onCancel} />
    </form>
  );
}
