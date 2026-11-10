import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  enabledMap,
  groupTools,
  isDirty,
  resetToDefaults,
  setAllTools,
  toolKey,
  visibleTools,
  type EnabledMap,
  type ToolEntry,
  type ToolsConfigData,
} from './tools-model';
import { listEndpointTools } from './endpoint';
import { useToolsSave } from './use-tools-save';
import { ToolsDialogView } from './tools-dialog-view';
import { ToolsConfirmDialogs } from './tools-confirm-dialogs';
import type { McpDialogProps, McpEndpointRef } from './types';

function useToolsEditor(
  endpoint: McpEndpointRef,
  data: ToolsConfigData | undefined,
  entries: ToolEntry[],
  refetch: () => void,
) {
  const [draft, setDraft] = React.useState<EnabledMap>({});
  const [saved, setSaved] = React.useState<EnabledMap>({});
  const [saveError, setSaveError] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (!data) return;
    const next = enabledMap(visibleTools(data.tools ?? []));
    setDraft(next);
    setSaved(next);
    setSaveError(null);
  }, [data]);
  const builtin = endpoint.type === 'server' && Number(endpoint.id) === 0;
  const { saveMutation, resetMutation } = useToolsSave({
    endpoint,
    entries,
    draft,
    onSaved: setSaved,
    onError: setSaveError,
    onResetDraft: () => {
      if (builtin) {
        void refetch();
        return;
      }
      const next = resetToDefaults(entries);
      setDraft(next);
      setSaved(next);
    },
  });
  const toggleTool = (tool: ToolEntry, enabled: boolean) =>
    setDraft((prev) => ({ ...prev, [toolKey(tool)]: enabled }));
  const toggleGroup = (groupToolsInput: ToolEntry[], enabled: boolean) =>
    setDraft((prev) => setAllTools(prev, groupToolsInput, enabled));
  const resetDraft = (next: EnabledMap = enabledMap(entries)) => {
    setDraft(next);
    setSaved(next);
  };
  return {
    draft,
    saved,
    saveError,
    builtin,
    saveMutation,
    resetMutation,
    toggleTool,
    toggleGroup,
    resetDraft,
  };
}

export function McpToolsDialog({ open, onOpenChange, endpoint }: McpDialogProps) {
  const [query, setQuery] = React.useState('');
  const [onlyEnabled, setOnlyEnabled] = React.useState(false);
  const [resetOpen, setResetOpen] = React.useState(false);
  const [discardOpen, setDiscardOpen] = React.useState(false);
  const toolsQuery = useQuery({
    queryKey: ['mcp', endpoint.type, String(endpoint.id), 'tools'],
    queryFn: () => listEndpointTools(endpoint),
    enabled: open,
  });
  const data = toolsQuery.data as ToolsConfigData | undefined;
  const entries = React.useMemo(() => visibleTools(data?.tools ?? []), [data]);
  const groups = React.useMemo(
    () => groupTools(endpoint, entries, data?.categories ?? []),
    [endpoint, entries, data],
  );
  const editor = useToolsEditor(endpoint, data, entries, toolsQuery.refetch);
  const dirty = isDirty(editor.draft, editor.saved);
  const requestClose = () => (dirty ? setDiscardOpen(true) : onOpenChange(false));
  const confirmReset = () => {
    setResetOpen(false);
    if (editor.builtin) editor.resetMutation.mutate();
    else {
      const next = resetToDefaults(entries);
      editor.resetDraft(next);
    }
  };
  const confirmDiscard = () => {
    setDiscardOpen(false);
    editor.resetDraft();
    onOpenChange(false);
  };
  const selectAll = (tools: ToolEntry[], enabled: boolean) => editor.toggleGroup(tools, enabled);
  return (
    <>
      <ToolsDialogView
        open={open}
        onOpenChange={onOpenChange}
        onRequestClose={requestClose}
        name={endpoint.name}
        endpointIsAggregation={endpoint.type === 'aggregation'}
        loading={toolsQuery.isPending}
        error={toolsQuery.isError ? toolsQuery.error : null}
        data={data}
        query={query}
        onQueryChange={setQuery}
        onlyEnabled={onlyEnabled}
        onOnlyEnabledChange={setOnlyEnabled}
        groups={groups}
        draft={editor.draft}
        saveError={editor.saveError}
        dirty={dirty}
        saving={editor.saveMutation.isPending}
        onRetry={() => void toolsQuery.refetch()}
        onSelectAll={(tools) => selectAll(tools, true)}
        onSelectNone={(tools) => selectAll(tools, false)}
        onReset={() => setResetOpen(true)}
        onToggleTool={editor.toggleTool}
        onToggleGroup={(group, enabled) => selectAll(group.tools, enabled)}
        onSave={() => editor.saveMutation.mutate()}
      />
      <ToolsConfirmDialogs
        resetOpen={resetOpen}
        onResetOpenChange={setResetOpen}
        builtin={editor.builtin}
        resetting={editor.resetMutation.isPending}
        onConfirmReset={confirmReset}
        discardOpen={discardOpen}
        onDiscardOpenChange={setDiscardOpen}
        onConfirmDiscard={confirmDiscard}
      />
    </>
  );
}
