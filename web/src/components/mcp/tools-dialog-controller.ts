import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { queryKeys } from '@/lib/query-keys';
import {
  enabledMap,
  groupTools,
  groupsAllTools,
  isDirty,
  setAllTools,
  toolKey,
  visibleTools,
  type EnabledMap,
  type ToolEntry,
  type ToolsConfigData,
} from './tools-model';
import { buildReadOnlyPreset, type ReadOnlyPreset } from './tools-readonly';
import { listEndpointTools } from './endpoint';
import { useToolsSave, type ToolsResetOutcome } from './use-tools-save';
import type { McpEndpointRef } from './types';

function applyResetOutcome(
  outcome: ToolsResetOutcome,
  refetch: () => void,
  setDraft: (next: EnabledMap) => void,
  setSaved: (next: EnabledMap) => void,
) {
  if (outcome.builtin) {
    void refetch();
    return;
  }
  if (outcome.defaults) {
    setDraft(outcome.defaults);
    setSaved(outcome.defaults);
  }
}

function useToolsEditor(
  endpoint: McpEndpointRef,
  data: ToolsConfigData | undefined,
  entries: ToolEntry[],
  refetch: () => void,
  onSavedExtra: () => void,
) {
  const [draft, setDraft] = React.useState<EnabledMap>({});
  const [saved, setSaved] = React.useState<EnabledMap>({});
  const [saveError, setSaveError] = React.useState<string | null>(null);
  const [resetError, setResetError] = React.useState<string | null>(null);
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
    onSaved: (next) => {
      setSaved(next);
      onSavedExtra();
    },
    onError: setSaveError,
    onResetSuccess: (outcome) => applyResetOutcome(outcome, refetch, setDraft, setSaved),
    onResetError: setResetError,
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
    resetError,
    builtin,
    saveMutation,
    resetMutation,
    toggleTool,
    toggleGroup,
    resetDraft,
    clearResetError: () => setResetError(null),
    restoreDraft: setDraft,
  };
}

export function useToolsDialogState(endpoint: McpEndpointRef, open: boolean) {
  const [query, setQuery] = React.useState('');
  const [onlyEnabled, setOnlyEnabled] = React.useState(false);
  const [preset, setPreset] = React.useState<{
    summary: Omit<ReadOnlyPreset, 'draft'>;
    previous: EnabledMap;
  } | null>(null);
  const [testTool, setTestTool] = React.useState<ToolEntry | null>(null);
  const toolsQuery = useQuery({
    queryKey: queryKeys.mcpResourceTools(endpoint.type, endpoint.id),
    queryFn: () => listEndpointTools(endpoint),
    enabled: open,
  });
  const data = toolsQuery.data as ToolsConfigData | undefined;
  const entries = React.useMemo(() => visibleTools(data?.tools ?? []), [data]);
  const groups = React.useMemo(
    () => groupTools(endpoint, entries, data?.categories ?? []),
    [endpoint, entries, data],
  );
  const editor = useToolsEditor(endpoint, data, entries, toolsQuery.refetch, () => setPreset(null));
  const builtin = endpoint.type === 'server' && Number(endpoint.id) === 0;
  React.useEffect(() => {
    setPreset(null);
  }, [data]);
  React.useEffect(() => {
    if (open) return;
    setPreset(null);
    setTestTool(null);
  }, [open]);
  return {
    query,
    setQuery,
    onlyEnabled,
    setOnlyEnabled,
    preset,
    setPreset,
    testTool,
    setTestTool,
    toolsQuery,
    data,
    entries,
    groups,
    editor,
    dirty: isDirty(editor.draft, editor.saved),
    builtin,
    canTestCall: endpoint.type === 'server' && Number(endpoint.id) !== 0,
  };
}

type ToolsDialogState = ReturnType<typeof useToolsDialogState>;

export function useToolsPresetActions(state: ToolsDialogState) {
  const { groups, editor, preset, setPreset, setQuery, setOnlyEnabled } = state;
  const applyPreset = () => {
    const result = buildReadOnlyPreset(groupsAllTools(groups));
    setPreset({
      summary: {
        declared: result.declared,
        inferred: result.inferred,
        selected: result.selected,
        unavailable: result.unavailable,
      },
      previous: editor.draft,
    });
    editor.restoreDraft(result.draft);
    setQuery('');
    setOnlyEnabled(false);
  };
  const undoPreset = () => {
    if (!preset) return;
    editor.restoreDraft(preset.previous);
    setPreset(null);
  };
  return { applyPreset, undoPreset, clearPreset: () => setPreset(null) };
}

type PresetActions = ReturnType<typeof useToolsPresetActions>;

export function useToolsDialogActions(options: {
  state: ToolsDialogState;
  presetActions: PresetActions;
  onOpenChange: (open: boolean) => void;
  setResetOpen: (open: boolean) => void;
  setDiscardOpen: (open: boolean) => void;
}) {
  const { state, presetActions, onOpenChange, setResetOpen, setDiscardOpen } = options;
  const { editor } = state;
  const toggleTool = (tool: ToolEntry, enabled: boolean) => {
    presetActions.clearPreset();
    editor.toggleTool(tool, enabled);
  };
  const toggleGroup = (tools: ToolEntry[], enabled: boolean) => {
    presetActions.clearPreset();
    editor.toggleGroup(tools, enabled);
  };
  const clearFilters = () => {
    state.setQuery('');
    state.setOnlyEnabled(false);
  };
  const requestClose = () => (state.dirty ? setDiscardOpen(true) : onOpenChange(false));
  const confirmReset = () => {
    presetActions.clearPreset();
    if (editor.builtin) {
      setResetOpen(false);
      editor.resetMutation.mutate();
      return;
    }
    editor.resetMutation.mutate(undefined, {
      onSuccess: () => setResetOpen(false),
    });
  };
  const confirmDiscard = () => {
    setDiscardOpen(false);
    editor.resetDraft();
    onOpenChange(false);
  };
  return {
    toggleTool,
    toggleGroup,
    clearFilters,
    requestClose,
    confirmReset,
    confirmDiscard,
    selectAll: (tools: ToolEntry[], enabled: boolean) => toggleGroup(tools, enabled),
  };
}
