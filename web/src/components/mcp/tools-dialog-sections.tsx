import { ToolGroupPanel } from './tools-dialog-parts';
import { ToolsBodyEmptyStates, type ToolsDialogBodyProps } from './tools-body-parts';
import type { EnabledMap, ToolEntry, ToolGroup } from './tools-model';

interface ToolsGroupsProps {
  groups: ToolGroup[];
  draft: EnabledMap;
  saved: EnabledMap;
  query: string;
  onlyEnabled: boolean;
  builtin: boolean;
  canTestCall: boolean;
  onToggleTool: (tool: ToolEntry, enabled: boolean) => void;
  onToggleGroup: (group: ToolGroup, enabled: boolean) => void;
  onTestCall: (tool: ToolEntry) => void;
}

function ToolsGroups(props: ToolsGroupsProps) {
  return (
    <div className="flex flex-col gap-2 p-0.5">
      {props.groups.map((group) => (
        <ToolGroupPanel
          key={group.key}
          group={group}
          draft={props.draft}
          saved={props.saved}
          query={props.query}
          onlyEnabled={props.onlyEnabled}
          builtin={props.builtin}
          canTestCall={props.canTestCall}
          onToggleTool={props.onToggleTool}
          onToggleGroup={props.onToggleGroup}
          onTestCall={props.onTestCall}
        />
      ))}
    </div>
  );
}

export function ToolsGroupsSection({
  body,
  groups,
  shownTools,
  noneAtAll,
  noMatches,
}: {
  body: ToolsDialogBodyProps;
  groups: ToolGroup[];
  shownTools: ToolEntry[];
  noneAtAll: boolean;
  noMatches: boolean;
}) {
  return (
    <>
      <ToolsBodyEmptyStates
        noneAtAll={noneAtAll}
        noMatches={noMatches}
        onClearFilters={body.onClearFilters}
      />
      {shownTools.length > 0 ? (
        <ToolsGroups
          groups={groups}
          draft={body.draft}
          saved={body.saved}
          query={body.query}
          onlyEnabled={body.onlyEnabled}
          builtin={body.builtin}
          canTestCall={body.canTestCall}
          onToggleTool={body.onToggleTool}
          onToggleGroup={body.onToggleGroup}
          onTestCall={body.onTestCall}
        />
      ) : null}
    </>
  );
}
