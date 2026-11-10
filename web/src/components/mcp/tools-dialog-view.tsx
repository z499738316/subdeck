import { Dialog, DialogContent } from '@/components/ui/dialog';
import { ToolsDialogBody, ToolsDialogFooter, ToolsDialogHeader } from './tools-dialog-body';
import type { EnabledMap, ToolEntry, ToolGroup, ToolsConfigData } from './tools-model';

interface ToolsDialogViewProps {
  name: string;
  endpointIsAggregation: boolean;
  loading: boolean;
  error: unknown;
  data: ToolsConfigData | undefined;
  query: string;
  onQueryChange: (value: string) => void;
  onlyEnabled: boolean;
  onOnlyEnabledChange: (value: boolean) => void;
  groups: ToolGroup[];
  draft: EnabledMap;
  saveError: string | null;
  dirty: boolean;
  saving: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRequestClose: () => void;
  onRetry: () => void;
  onSelectAll: (tools: ToolEntry[]) => void;
  onSelectNone: (tools: ToolEntry[]) => void;
  onReset: () => void;
  onToggleTool: (tool: ToolEntry, enabled: boolean) => void;
  onToggleGroup: (group: ToolGroup, enabled: boolean) => void;
  onSave: () => void;
}

export function ToolsDialogView(props: ToolsDialogViewProps) {
  return (
    <Dialog
      open={props.open}
      onOpenChange={(next) => (next ? props.onOpenChange(true) : props.onRequestClose())}
    >
      <DialogContent size="xl" data-testid="dialog-mcp-tools">
        <ToolsDialogHeader name={props.name} />
        <ToolsDialogBody
          loading={props.loading}
          error={props.error}
          data={props.data}
          endpointIsAggregation={props.endpointIsAggregation}
          query={props.query}
          onQueryChange={props.onQueryChange}
          onlyEnabled={props.onlyEnabled}
          onOnlyEnabledChange={props.onOnlyEnabledChange}
          groups={props.groups}
          draft={props.draft}
          saveError={props.saveError}
          onRetry={props.onRetry}
          onSelectAll={props.onSelectAll}
          onSelectNone={props.onSelectNone}
          onReset={props.onReset}
          onToggleTool={props.onToggleTool}
          onToggleGroup={props.onToggleGroup}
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
