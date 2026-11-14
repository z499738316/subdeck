import * as React from 'react';
import { ToolsDialogView } from './tools-dialog-view';
import { ToolsConfirmDialogs } from './tools-confirm-dialogs';
import { McpToolTestCallDialog } from './tool-test-call-dialog';
import {
  useToolsDialogActions,
  useToolsDialogState,
  useToolsPresetActions,
} from './tools-dialog-controller';
import type { McpDialogProps } from './types';

export function McpToolsDialog({ open, onOpenChange, endpoint }: McpDialogProps) {
  const [resetOpen, setResetOpen] = React.useState(false);
  const [discardOpen, setDiscardOpen] = React.useState(false);
  const state = useToolsDialogState(endpoint, open);
  const presetActions = useToolsPresetActions(state);
  const actions = useToolsDialogActions({
    state,
    presetActions,
    onOpenChange,
    setResetOpen,
    setDiscardOpen,
  });
  const { editor, groups, toolsQuery, data, preset } = state;
  return (
    <>
      <ToolsDialogView
        open={open}
        onOpenChange={onOpenChange}
        onRequestClose={actions.requestClose}
        name={endpoint.name}
        endpointIsAggregation={endpoint.type === 'aggregation'}
        builtin={state.builtin}
        canTestCall={state.canTestCall}
        loading={toolsQuery.isPending}
        error={toolsQuery.isError ? toolsQuery.error : null}
        data={data}
        query={state.query}
        onQueryChange={state.setQuery}
        onlyEnabled={state.onlyEnabled}
        onOnlyEnabledChange={state.setOnlyEnabled}
        groups={groups}
        draft={editor.draft}
        saved={editor.saved}
        preset={preset?.summary ?? null}
        saveError={editor.saveError}
        dirty={state.dirty}
        saving={editor.saveMutation.isPending}
        onRetry={() => void toolsQuery.refetch()}
        onSelectAll={(tools) => actions.selectAll(tools, true)}
        onSelectNone={(tools) => actions.selectAll(tools, false)}
        onClearFilters={actions.clearFilters}
        onApplyPreset={presetActions.applyPreset}
        onUndoPreset={presetActions.undoPreset}
        onDismissPreset={presetActions.clearPreset}
        onReset={() => setResetOpen(true)}
        onToggleTool={actions.toggleTool}
        onToggleGroup={(group, enabled) => actions.toggleGroup(group.allTools, enabled)}
        onTestCall={state.setTestTool}
        onSave={() => editor.saveMutation.mutate()}
      />
      <ToolsConfirmDialogs
        resetOpen={resetOpen}
        onResetOpenChange={setResetOpen}
        builtin={editor.builtin}
        resetting={editor.resetMutation.isPending}
        onConfirmReset={actions.confirmReset}
        discardOpen={discardOpen}
        onDiscardOpenChange={setDiscardOpen}
        onConfirmDiscard={actions.confirmDiscard}
      />
      <McpToolTestCallDialog
        open={Boolean(state.testTool)}
        onOpenChange={(next) => !next && state.setTestTool(null)}
        endpoint={endpoint}
        tool={state.testTool}
        serverEnabled={Boolean(
          (data?.server as { enabled?: boolean } | undefined)?.enabled ?? true,
        )}
      />
    </>
  );
}
