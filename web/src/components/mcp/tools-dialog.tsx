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

type ToolsEditor = ReturnType<typeof useToolsDialogState>['editor'];
type ToolsActions = ReturnType<typeof useToolsDialogActions>;

function openResetDialog(editor: ToolsEditor, setResetOpen: (open: boolean) => void) {
  if (editor.saveMutation.isPending || editor.resetMutation.isPending) return;
  editor.clearResetError();
  setResetOpen(true);
}

function ToolsConfirmSection({
  editor,
  resetOpen,
  setResetOpen,
  discardOpen,
  setDiscardOpen,
  actions,
}: {
  editor: ToolsEditor;
  resetOpen: boolean;
  setResetOpen: (open: boolean) => void;
  discardOpen: boolean;
  setDiscardOpen: (open: boolean) => void;
  actions: ToolsActions;
}) {
  const onResetOpenChange = (next: boolean) => {
    if (!next && editor.resetMutation.isPending) return;
    if (!next) editor.clearResetError();
    setResetOpen(next);
  };
  return (
    <ToolsConfirmDialogs
      resetOpen={resetOpen}
      onResetOpenChange={onResetOpenChange}
      builtin={editor.builtin}
      resetting={editor.resetMutation.isPending}
      resetError={editor.resetError}
      onConfirmReset={actions.confirmReset}
      discardOpen={discardOpen}
      onDiscardOpenChange={setDiscardOpen}
      onConfirmDiscard={actions.confirmDiscard}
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
        saving={editor.saveMutation.isPending || editor.resetMutation.isPending}
        onRetry={() => void toolsQuery.refetch()}
        onSelectAll={(tools) => props.actions.selectAll(tools, true)}
        onSelectNone={(tools) => props.actions.selectAll(tools, false)}
        onClearFilters={props.actions.clearFilters}
        onApplyPreset={props.presetActions.applyPreset}
        onUndoPreset={props.presetActions.undoPreset}
        onDismissPreset={props.presetActions.clearPreset}
        onReset={() => openResetDialog(editor, props.setResetOpen)}
        onToggleTool={props.actions.toggleTool}
        onToggleGroup={(group, enabled) => props.actions.toggleGroup(group.allTools, enabled)}
        onTestCall={props.state.setTestTool}
        onSave={() => editor.saveMutation.mutate()}
      />
      <ToolsConfirmSection
        editor={editor}
        resetOpen={props.resetOpen}
        setResetOpen={props.setResetOpen}
        discardOpen={props.discardOpen}
        setDiscardOpen={props.setDiscardOpen}
        actions={props.actions}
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
