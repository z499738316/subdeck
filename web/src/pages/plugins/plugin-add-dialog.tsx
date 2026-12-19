import { Dialog, DialogBody, DialogContent } from '@/components/ui/dialog';
import { usePluginAddDialogController } from './plugin-add-dialog-hooks';
import {
  AddDialogFooter,
  AddDialogForm,
  AddDialogHeader,
  AddResultPanel,
} from './plugin-add-dialog-parts';
import type { PluginAddDialogProps } from './plugin-add-dialog-model';

export type { AddDialogResult, PluginAddDialogProps } from './plugin-add-dialog-model';

export function PluginAddDialog({ open, onOpenChange, upgradeId, onResult }: PluginAddDialogProps) {
  const { state, previewMutation, submitMutation, current, isUpgrade, canSubmit, close, onTab } =
    usePluginAddDialogController(open, upgradeId, onOpenChange);
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? onOpenChange(true) : close())}>
      <DialogContent size="md" data-testid="dialog-plugin-add" hideClose={submitMutation.isPending}>
        <AddDialogHeader isUpgrade={isUpgrade} />
        <DialogBody className="space-y-4">
          {state.result ? (
            <AddResultPanel
              result={state.result}
              onClose={() => onOpenChange(false)}
              onResult={onResult}
            />
          ) : (
            <AddDialogForm
              state={state}
              current={current}
              isUpgrade={isUpgrade}
              onTab={onTab}
              previewError={previewMutation}
              submitState={submitMutation}
            />
          )}
        </DialogBody>
        {!state.result ? (
          <AddDialogFooter
            state={state}
            current={current}
            isUpgrade={isUpgrade}
            canSubmit={canSubmit}
            previewPending={previewMutation.isPending}
            submitPending={submitMutation.isPending}
            onClose={close}
            onPreview={() => previewMutation.mutate(state)}
            onSubmit={() => submitMutation.mutate({ state, upgradeId })}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
