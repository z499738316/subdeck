import type { Ref } from 'react';
import { Archive, FileText } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { BackupSaveNote } from './use-backup-config';

function RestoreButton({
  onRestore,
  restoreRef,
}: {
  onRestore: () => void;
  restoreRef?: Ref<HTMLButtonElement>;
}) {
  return (
    <Button
      ref={restoreRef}
      type="button"
      variant="ghost"
      size="sm"
      onClick={onRestore}
      data-testid="action-backup-restore"
      className="max-md:w-full"
    >
      <FileText aria-hidden className="size-3.5" />
      恢复说明
    </Button>
  );
}

function RunButton({
  running,
  runPending,
  cooldownActive,
  disabled,
  runLabel,
  onRun,
  runRef,
}: {
  running: boolean;
  runPending: boolean;
  cooldownActive: boolean;
  disabled: boolean;
  runLabel: string;
  onRun: () => void;
  runRef?: Ref<HTMLButtonElement>;
}) {
  return (
    <Button
      ref={runRef}
      type="button"
      variant="secondary"
      size="lg"
      onClick={onRun}
      disabled={disabled || running || runPending || cooldownActive}
      loading={running || runPending}
      loadingLabel={runLabel}
      data-testid="action-backup-run"
      className="max-md:w-full"
    >
      <Archive aria-hidden className="size-4" />
      立即备份
    </Button>
  );
}

function SaveButton({
  saving,
  saveRef,
  formId,
}: {
  saving: boolean;
  saveRef?: Ref<HTMLButtonElement>;
  formId?: string;
}) {
  return (
    <Button
      ref={saveRef}
      type="submit"
      form={formId}
      variant="primary"
      size="lg"
      loading={saving}
      loadingLabel="保存中…"
      data-testid="action-backup-save"
      className="max-md:w-full"
    >
      保存配置
    </Button>
  );
}

function ActionNotes({ dirty, note }: { dirty: boolean; note: BackupSaveNote | null }) {
  return (
    <>
      {dirty ? <p className="text-hint text-dim">有未保存的修改；先保存再立即备份。</p> : null}
      {note ? (
        <p
          role={note.tone === 'error' ? 'alert' : 'status'}
          className={note.tone === 'error' ? 'text-meta text-danger' : 'text-meta text-success'}
        >
          {note.text}
        </p>
      ) : null}
    </>
  );
}

export function BackupActions({
  dirty,
  saving,
  running,
  runPending,
  cooldownActive,
  runLabel,
  note,
  onRun,
  onRestore,
  restoreRef,
  runRef,
  saveRef,
  formId,
}: {
  dirty: boolean;
  saving: boolean;
  running: boolean;
  runPending: boolean;
  cooldownActive: boolean;
  runLabel: string;
  note: BackupSaveNote | null;
  onRun: () => void;
  onRestore: () => void;
  restoreRef?: Ref<HTMLButtonElement>;
  runRef?: Ref<HTMLButtonElement>;
  saveRef?: Ref<HTMLButtonElement>;
  formId?: string;
}) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2 max-md:flex-col max-md:items-stretch md:justify-end">
        <RestoreButton onRestore={onRestore} restoreRef={restoreRef} />
        <RunButton
          running={running}
          runPending={runPending}
          cooldownActive={cooldownActive}
          disabled={dirty}
          runLabel={runLabel}
          onRun={onRun}
          runRef={runRef}
        />
        <SaveButton saving={saving} saveRef={saveRef} formId={formId} />
      </div>
      <ActionNotes dirty={dirty} note={note} />
    </div>
  );
}
