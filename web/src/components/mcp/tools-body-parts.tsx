import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/common/empty-state';
import type { EnabledMap, ToolEntry, ToolGroup, ToolsConfigData } from './tools-model';
import type { ReadOnlyPreset } from './tools-readonly';

export type PresetSummary = Omit<ReadOnlyPreset, 'draft'>;

export interface ToolsDialogBodyProps {
  loading: boolean;
  error: unknown;
  data: ToolsConfigData | undefined;
  endpointIsAggregation: boolean;
  builtin: boolean;
  canTestCall: boolean;
  query: string;
  onQueryChange: (value: string) => void;
  onlyEnabled: boolean;
  onOnlyEnabledChange: (value: boolean) => void;
  onClearFilters: () => void;
  groups: ToolGroup[];
  draft: EnabledMap;
  saved: EnabledMap;
  preset: PresetSummary | null;
  saveError: string | null;
  saving: boolean;
  onRetry: () => void;
  onSelectAll: (tools: ToolEntry[]) => void;
  onSelectNone: (tools: ToolEntry[]) => void;
  onApplyPreset: () => void;
  onUndoPreset: () => void;
  onDismissPreset: () => void;
  onReset: () => void;
  onToggleTool: (tool: ToolEntry, enabled: boolean) => void;
  onToggleGroup: (group: ToolGroup, enabled: boolean) => void;
  onTestCall: (tool: ToolEntry) => void;
}

export function ToolsBodyEmptyStates(props: {
  noneAtAll: boolean;
  noMatches: boolean;
  onClearFilters: () => void;
}) {
  return (
    <>
      {props.noneAtAll ? (
        <EmptyState
          title="没有可配置的工具"
          description="请先检查该 MCP 是否可用，或为聚合添加成员。"
        />
      ) : null}
      {props.noMatches ? (
        <EmptyState
          compact
          title="没有匹配的工具"
          description="调整搜索或“仅显示启用”后重试。"
          primary={
            <Button size="sm" variant="secondary" onClick={props.onClearFilters}>
              清除筛选
            </Button>
          }
        />
      ) : null}
    </>
  );
}
