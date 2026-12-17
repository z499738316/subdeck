import { Button } from '@/components/ui/button';
import { DialogBody } from '@/components/ui/dialog';
import { VersionDetailPanel } from './version-detail-panel';
import { VersionDiffPanel } from './version-diff-panel';
import { VersionListPane } from './version-list';
import type { VersionDialogState } from './version-dialog-state';
import { currentSelectionOf, type VersionScope, type VersionTarget } from './version-model';

function VersionListPaneFromState({ state }: { state: VersionDialogState }) {
  const current = currentSelectionOf(state.listData);
  return (
    <VersionListPane
      data={state.listData}
      isPending={state.listQuery.isPending}
      isError={state.listQuery.isError}
      error={state.listQuery.error}
      page={state.page}
      selection={state.selection}
      busy={state.restoring}
      hasCurrent={Boolean(current)}
      revisionReady={state.effectiveRevision !== null}
      revisionLoading={state.revisionLoading}
      onRetry={() => void state.listQuery.refetch()}
      onPageChange={state.setPage}
      onClearSelection={state.clearSelection}
      onToggle={state.toggleSelect}
      onView={state.viewVersion}
      onCompareCurrent={(version) => state.compareCurrent(version, current)}
      onRestore={state.requestRestore}
    />
  );
}

function VersionViewPane({
  state,
  scope,
  target,
  onRefreshList,
}: {
  state: VersionDialogState;
  scope: VersionScope;
  target: VersionTarget | null;
  onRefreshList: () => void;
}) {
  if (state.sorted.length === 0) {
    return (
      <div className="hidden min-h-[200px] items-center justify-center rounded-sm border border-dashed border-border-strong bg-surface/60 px-4 text-center text-body text-muted lg:flex">
        勾选 2 个版本对比，或选择 1 个版本查看内容
      </div>
    );
  }
  const single = state.sorted.length === 1 ? state.sorted[0] : null;
  const pair = state.sorted.length === 2 ? { from: state.sorted[0], to: state.sorted[1] } : null;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex justify-end lg:hidden">
        <Button variant="ghost" size="sm" disabled={state.restoring} onClick={state.clearSelection}>
          收起
        </Button>
      </div>
      {single ? (
        <VersionDetailPanel
          version={single}
          scope={scope}
          target={target}
          query={state.detailQuery}
          onRefreshList={onRefreshList}
        />
      ) : null}
      {pair ? (
        <VersionDiffPanel
          from={pair.from}
          to={pair.to}
          scope={scope}
          target={target}
          query={state.diffQuery}
        />
      ) : null}
    </div>
  );
}

export function VersionDialogBody({
  state,
  scope,
  target,
  onRefreshList,
}: {
  state: VersionDialogState;
  scope: VersionScope;
  target: VersionTarget | null;
  onRefreshList: () => void;
}) {
  return (
    <DialogBody className="min-h-0 flex-1 overflow-y-auto p-0 lg:grid lg:grid-cols-[320px_minmax(0,1fr)] lg:overflow-hidden">
      <div className="flex min-w-0 flex-col gap-3 border-b border-border-soft p-4 lg:min-h-0 lg:overflow-y-auto lg:border-b-0 lg:border-r">
        <VersionListPaneFromState state={state} />
      </div>
      <div className="min-w-0 p-4 lg:min-h-0 lg:overflow-y-auto">
        <VersionViewPane
          state={state}
          scope={scope}
          target={target}
          onRefreshList={onRefreshList}
        />
      </div>
    </DialogBody>
  );
}
