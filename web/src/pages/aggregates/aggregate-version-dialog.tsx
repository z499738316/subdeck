import { useQueryClient } from '@tanstack/react-query';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { VersionDialogBody } from './version-dialog-body';
import { useVersionDialogState, type VersionDialogState } from './version-dialog-state';
import { RestoreConfirmDialog, ConflictDialog } from './version-restore-confirm';
import type { VersionScope, VersionTarget } from './version-model';

export interface AggregateVersionDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  scope: VersionScope;
  target: VersionTarget | null;
  draftDirty?: boolean;
  onRestored?: () => void;
}

function VersionDialogLayers({
  state,
  draftDirty,
}: {
  state: VersionDialogState;
  draftDirty?: boolean;
}) {
  return (
    <>
      <RestoreConfirmDialog
        open={Boolean(state.restoreTarget)}
        onOpenChange={state.closeRestore}
        version={state.restoreTarget}
        currentVersionNo={state.listData?.currentVersionNo ?? null}
        draftDirty={draftDirty}
        busy={state.restoring}
        revisionLoading={state.revisionLoading}
        revisionReady={state.effectiveRevision !== null}
        error={state.restoreError}
        onConfirm={state.confirmRestore}
      />
      <ConflictDialog
        open={state.conflictOpen}
        onOpenChange={(open) => {
          if (!open) state.setConflictOpen(false);
        }}
        refreshing={state.conflictRefreshing}
        onRefresh={state.refreshConflict}
      />
    </>
  );
}

function refreshVersionList(busy: boolean, state: VersionDialogState): void {
  if (busy) return;
  state.clearSelection();
  void state.listQuery.refetch();
}

function VersionDialogPanel({
  open,
  onOpenChange,
  scope,
  target,
  state,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  scope: VersionScope;
  target: VersionTarget;
  state: VersionDialogState;
}) {
  const busy = state.restoring;
  const handleOpenChange = (next: boolean) => {
    if (!next && busy) return;
    onOpenChange(next);
  };
  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        size="full"
        className="md:max-w-[840px] lg:max-w-[1080px]"
        data-testid="dialog-version-history"
        aria-busy={busy || undefined}
        onEscapeKeyDown={(event) => {
          if (busy) event.preventDefault();
        }}
        onInteractOutside={(event) => {
          if (busy) event.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle className="break-words">{target.name} 版本历史</DialogTitle>
          <DialogDescription>
            仅保存配置快照；访问密钥、Token 与预算不进入快照。恢复会记录为新版本。
          </DialogDescription>
        </DialogHeader>
        <VersionDialogBody
          state={state}
          scope={scope}
          target={target}
          onRefreshList={() => refreshVersionList(busy, state)}
        />
        <DialogFooter>
          <Button
            variant="secondary"
            onClick={() => handleOpenChange(false)}
            disabled={busy}
            data-testid="version-dialog-close"
          >
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function VersionDialogSurface({
  open,
  onOpenChange,
  scope,
  target,
  state,
  draftDirty,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  scope: VersionScope;
  target: VersionTarget;
  state: VersionDialogState;
  draftDirty?: boolean;
}) {
  return (
    <>
      <VersionDialogPanel
        open={open}
        onOpenChange={onOpenChange}
        scope={scope}
        target={target}
        state={state}
      />
      <VersionDialogLayers state={state} draftDirty={draftDirty} />
    </>
  );
}

export function AggregateVersionDialog({
  open,
  onOpenChange,
  scope,
  target,
  draftDirty,
  onRestored,
}: AggregateVersionDialogProps) {
  const queryClient = useQueryClient();
  const state = useVersionDialogState({ open, scope, target, queryClient, onRestored });
  if (!target) return null;
  return (
    <VersionDialogSurface
      open={open}
      onOpenChange={onOpenChange}
      scope={scope}
      target={target}
      state={state}
      draftDirty={draftDirty}
    />
  );
}
