import type { RefObject } from 'react';
import type { Aggregate, JsonObject, Resource, SubStoreOverview } from '@/lib/api-types';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { useAggregateEditorActions, useAggregateEditorState } from './aggregate-editor-hooks';
import { EditorBody, EditorConfirms, EditorFooter, EditorHeader } from './aggregate-editor-parts';

export interface AggregateEditorDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  returnFocusRef?: RefObject<HTMLElement | null>;
  existing?: Aggregate | null;
  resources: Resource[];
  subscriptions: JsonObject[];
  overview?: SubStoreOverview;
  onSaved?: (aggregate: Aggregate, warnings: string[]) => void;
}

export function AggregateEditorDialog({
  open,
  onOpenChange,
  returnFocusRef,
  existing,
  resources,
  subscriptions,
  overview,
  onSaved,
}: AggregateEditorDialogProps) {
  const state = useAggregateEditorState(open, existing);
  const actions = useAggregateEditorActions({ state, existing, onOpenChange, onSaved });
  return (
    <>
      <Dialog open={open} onOpenChange={(next) => (next ? undefined : actions.requestClose())}>
        <DialogContent
          size="full"
          className="lg:max-w-[1040px]"
          data-testid="dialog-aggregate"
          aria-describedby={undefined}
          onCloseAutoFocus={(event) => {
            // 受控弹窗没有 DialogTrigger；显式把焦点还给打开它的按钮（K-05）。
            const target = returnFocusRef?.current;
            if (target) {
              event.preventDefault();
              target.focus({ preventScroll: true });
            }
          }}
        >
          <EditorHeader editing={Boolean(existing)} />
          <EditorBody
            form={state.form}
            patch={state.patch}
            existing={existing}
            resources={resources}
            subscriptions={subscriptions}
            overview={overview}
            errors={state.errors}
            onKindChange={state.setKind}
            onMcp={() => {
              onOpenChange(false);
              actions.navigateMcp();
            }}
          />
          <EditorFooter
            editing={Boolean(existing)}
            saving={state.saving}
            onDelete={() => state.setDeleteOpen(true)}
            onCancel={actions.requestClose}
            onSave={() => actions.save()}
          />
        </DialogContent>
      </Dialog>
      <EditorConfirms
        existing={existing}
        closeOpen={state.closeOpen}
        onCloseOpenChange={state.setCloseOpen}
        conflictOpen={state.conflictOpen}
        onConflictOpenChange={state.setConflictOpen}
        deleteOpen={state.deleteOpen}
        onDeleteOpenChange={state.setDeleteOpen}
        saving={state.saving}
        deleting={state.deleting}
        onDiscard={() => {
          state.setCloseOpen(false);
          state.setDirty(false);
          onOpenChange(false);
        }}
        onForceSave={() => {
          state.setConflictOpen(false);
          actions.save(true);
        }}
        onDelete={actions.remove}
      />
    </>
  );
}
