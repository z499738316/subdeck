import { Dialog, DialogContent } from '@/components/ui/dialog';
import { ToolsDialogBody, ToolsDialogFooter, ToolsDialogHeader } from './tools-dialog-body';
import type { EnabledMap, ToolEntry, ToolGroup, ToolsConfigData } from './tools-model';
import type { ReadOnlyPreset } from './tools-readonly';

interface ToolsDialogViewProps {
  name: string;
  endpointIsAggregation: boolean;
  builtin: boolean;
  canTestCall: boolean;
  loading: boolean;
  error: unknown;
  data: ToolsConfigData | undefined;
  query: string;
  onQueryChange: (value: string) => void;
  onlyEnabled: boolean;
  onOnlyEnabledChange: (value: boolean) => void;
  groups: ToolGroup[];
  draft: EnabledMap;
  saved: EnabledMap;
  preset: Omit<ReadOnlyPreset, 'draft'> | null;
  saveError: string | null;
  dirty: boolean;
  saving: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRequestClose: () => void;
  onRetry: () => void;
  onSelectAll: (tools: ToolEntry[]) => void;
  onSelectNone: (tools: ToolEntry[]) => void;
  onClearFilters: () => void;
  onApplyPreset: () => void;
  onUndoPreset: () => void;
  onDismissPreset: () => void;
  onReset: () => void;
  onToggleTool: (tool: ToolEntry, enabled: boolean) => void;
  onToggleGroup: (group: ToolGroup, enabled: boolean) => void;
  onTestCall: (tool: ToolEntry) => void;
  onSave: () => void;
}

export function ToolsDialogView(props: ToolsDialogViewProps) {
  return (
    <Dialog
      open={props.open}
      onOpenChange={(next) => (next ? props.onOpenChange(true) : props.onRequestClose())}
    >
      <DialogContent size="xl" className="max-w-[840px]" data-testid="dialog-mcp-tools">
        <ToolsDialogHeader name={props.name} />
        <ToolsDialogBody
          loading={props.loading}
          error={props.error}
          data={props.data}
          endpointIsAggregation={props.endpointIsAggregation}
          builtin={props.builtin}
          canTestCall={props.canTestCall}
          query={props.query}
          onQueryChange={props.onQueryChange}
          onlyEnabled={props.onlyEnabled}
          onOnlyEnabledChange={props.onOnlyEnabledChange}
          groups={props.groups}
          draft={props.draft}
          saved={props.saved}
          preset={props.preset}
          saveError={props.saveError}
          saving={props.saving}
          onRetry={props.onRetry}
          onSelectAll={props.onSelectAll}
          onSelectNone={props.onSelectNone}
          onClearFilters={props.onClearFilters}
          onApplyPreset={props.onApplyPreset}
          onUndoPreset={props.onUndoPreset}
          onDismissPreset={props.onDismissPreset}
          onReset={props.onReset}
          onToggleTool={props.onToggleTool}
          onToggleGroup={props.onToggleGroup}
          onTestCall={props.onTestCall}
        />
        <ToolsDialogFooter
          dirty={props.dirty}
          saving={props.saving}
          onClose={props.onRequestClose}
          onSave={props.onSave}
        />
      </DialogContent>
    </Dialog>
  );
}
