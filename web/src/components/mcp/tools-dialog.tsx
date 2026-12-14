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

interface ToolsDialogRenderProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  resetOpen: boolean;
  setResetOpen: (open: boolean) => void;
  discardOpen: boolean;
  setDiscardOpen: (open: boolean) => void;
  endpoint: McpDialogProps['endpoint'];
  state: ReturnType<typeof useToolsDialogState>;
  actions: ReturnType<typeof useToolsDialogActions>;
  presetActions: ReturnType<typeof useToolsPresetActions>;
}

function renderToolsTestCallDialog({
  state,
  endpoint,
  data,
}: {
  state: ReturnType<typeof useToolsDialogState>;
  endpoint: McpDialogProps['endpoint'];
  data: ReturnType<typeof useToolsDialogState>['data'];
}) {
  return (
    <McpToolTestCallDialog
      open={Boolean(state.testTool)}
      onOpenChange={(next) => !next && state.setTestTool(null)}
      endpoint={endpoint}
      tool={state.testTool}
      serverEnabled={Boolean((data?.server as { enabled?: boolean } | undefined)?.enabled ?? true)}
    />
  );
}

function renderToolsDialog(props: ToolsDialogRenderProps) {
  const { editor, groups, toolsQuery, data, preset } = props.state;
  return (
    <>
      <ToolsDialogView
        open={props.open}
        onOpenChange={props.onOpenChange}
        onRequestClose={props.actions.requestClose}
        name={props.endpoint.name}
        endpointIsAggregation={props.endpoint.type === 'aggregation'}
        builtin={props.state.builtin}
        canTestCall={props.state.canTestCall}
        loading={toolsQuery.isPending}
        error={toolsQuery.isError ? toolsQuery.error : null}
        data={data}
        query={props.state.query}
        onQueryChange={props.state.setQuery}
        onlyEnabled={props.state.onlyEnabled}
        onOnlyEnabledChange={props.state.setOnlyEnabled}
        groups={groups}
        draft={editor.draft}
        saved={editor.saved}
        preset={preset?.summary ?? null}
        saveError={editor.saveError}
        dirty={props.state.dirty}
        saving={editor.saveMutation.isPending}
        onRetry={() => void toolsQuery.refetch()}
        onSelectAll={(tools) => props.actions.selectAll(tools, true)}
        onSelectNone={(tools) => props.actions.selectAll(tools, false)}
        onClearFilters={props.actions.clearFilters}
        onApplyPreset={props.presetActions.applyPreset}
        onUndoPreset={props.presetActions.undoPreset}
        onDismissPreset={props.presetActions.clearPreset}
        onReset={() => props.setResetOpen(true)}
        onToggleTool={props.actions.toggleTool}
        onToggleGroup={(group, enabled) => props.actions.toggleGroup(group.allTools, enabled)}
        onTestCall={props.state.setTestTool}
        onSave={() => editor.saveMutation.mutate()}
      />
      <ToolsConfirmDialogs
        resetOpen={props.resetOpen}
        onResetOpenChange={props.setResetOpen}
        builtin={editor.builtin}
        resetting={editor.resetMutation.isPending}
        onConfirmReset={props.actions.confirmReset}
        discardOpen={props.discardOpen}
        onDiscardOpenChange={props.setDiscardOpen}
        onConfirmDiscard={props.actions.confirmDiscard}
      />
      {renderToolsTestCallDialog({ state: props.state, endpoint: props.endpoint, data })}
    </>
  );
}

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
  return renderToolsDialog({
    open,
    onOpenChange,
    resetOpen,
    setResetOpen,
    discardOpen,
    setDiscardOpen,
    endpoint,
    state,
    actions,
    presetActions,
  });
}
