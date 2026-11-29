import type { FormEvent } from 'react';
import type { UseFormReturn } from 'react-hook-form';
import { Button } from '@/components/ui/button';
import { DialogFooter } from '@/components/ui/dialog';
import { NewResourceFields } from './new-resource-fields';
import type { CreateKind } from './new-resource-kind-picker';
import type { NewResourceValues } from './new-resource-schema';

export function NewResourceDialogBody({
  form,
  kind,
  importNote,
  error,
  onSubmit,
}: {
  form: UseFormReturn<NewResourceValues>;
  kind: CreateKind;
  importNote: string;
  error: string | null;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}) {
  return (
    <form id="new-resource-form" className="flex flex-col gap-3" noValidate onSubmit={onSubmit}>
      <NewResourceFields form={form} kind={kind} />
      {importNote ? (
        <p role="status" className="text-meta text-info">
          {importNote}
        </p>
      ) : null}
      {error ? (
        <p
          role="alert"
          className="rounded-sm border border-danger/40 bg-danger-soft px-2.5 py-2 text-body text-danger"
        >
          {error}
        </p>
      ) : null}
    </form>
  );
}

export function NewResourceDialogFooter({
  kind,
  busy,
  onCancel,
}: {
  kind: CreateKind;
  busy: boolean;
  onCancel: () => void;
}) {
  return (
    <DialogFooter>
      <Button variant="secondary" size="lg" onClick={onCancel} disabled={busy}>
        取消
      </Button>
      <Button
        type="submit"
        form="new-resource-form"
        size="lg"
        loading={busy}
        loadingLabel="创建中…"
      >
        {kind === 'opml' ? '创建并编辑 OPML' : '创建并编辑'}
      </Button>
    </DialogFooter>
  );
}
