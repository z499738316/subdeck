import { Dialog, DialogContent } from '@/components/ui/dialog';
import { isLastActiveTokenFromSummary } from './token-model';
import { TokenDialogBody } from './token-dialog-body';
import {
  TokenAuxDialogs,
  TokenConfirmations,
  TokenDialogFooter,
  TokenDialogHeader,
} from './token-dialog-parts';
import type { TokenDialogState } from './token-dialog-state';

function renderTokenConfirmations(props: TokenDialogState) {
  const summary = props.tokensQuery.data?.meta.summary;
  return (
    <TokenConfirmations
      rotateTarget={props.rotateTarget}
      revokeTarget={props.revokeTarget}
      lastActive={
        props.revokeTarget ? isLastActiveTokenFromSummary(summary, props.revokeTarget) : false
      }
      actionError={props.actionError}
      rotating={props.rotateMutation.isPending}
      revoking={props.revokeMutation.isPending}
      onRotateOpenChange={(next) => !next && props.setRotateTarget(null)}
      onRevokeOpenChange={(next) => !next && props.setRevokeTarget(null)}
      onConfirmRotate={() => props.rotateTarget && props.rotateMutation.mutate(props.rotateTarget)}
      onConfirmRevoke={() => props.revokeTarget && props.revokeMutation.mutate(props.revokeTarget)}
    />
  );
}

function renderTokenBody(props: TokenDialogState, resetAction: () => void) {
  return (
    <TokenDialogBody
      loading={props.tokensQuery.isPending}
      error={props.tokensQuery.isError ? props.tokensQuery.error : null}
      data={props.tokensQuery.data}
      builtin={props.builtin}
      query={props.query}
      outOfRange={props.outOfRange}
      oneTime={props.oneTime}
      actionError={props.actionError}
      onQueryChange={props.onQueryChange}
      onClearSearch={props.onClearSearch}
      onPageChange={props.onPageChange}
      onRetry={() => void props.tokensQuery.refetch()}
      onDismissOneTime={() => props.setOneTime(null)}
      onRotate={(token) => {
        resetAction();
        props.setRotateTarget(token);
      }}
      onRevoke={(token) => {
        resetAction();
        props.setRevokeTarget(token);
      }}
      onPreview={props.setPreviewToken}
    />
  );
}

export function renderTokenDialog(props: TokenDialogState) {
  const resetAction = () => props.setActionError(null);
  return (
    <Dialog
      open={props.open}
      onOpenChange={(next) => (next ? props.onOpenChange(true) : props.close())}
    >
      <DialogContent size="xl" className="max-w-[840px]" data-testid="dialog-mcp-token">
        <TokenDialogHeader name={props.endpoint.name} />
        {renderTokenBody(props, resetAction)}
        <TokenDialogFooter onClose={props.close} onCreate={() => props.setCreateOpen(true)} />
      </DialogContent>
      <TokenAuxDialogs
        createOpen={props.createOpen}
        onCreateOpenChange={props.setCreateOpen}
        endpoint={props.endpoint}
        profiles={props.tokensQuery.data?.meta.profiles ?? []}
        onCreated={(value, name) => {
          props.setOneTime({ name, value });
          void props.tokensQuery.refetch();
        }}
        previewToken={props.previewToken}
        onPreviewChange={props.setPreviewToken}
      />
      {renderTokenConfirmations(props)}
    </Dialog>
  );
}
