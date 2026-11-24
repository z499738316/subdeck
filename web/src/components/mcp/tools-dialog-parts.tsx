import * as React from 'react';
import { ChevronDown, Play } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import {
  groupState,
  isFilterActive,
  isToolUnavailable,
  toolDisplayName,
  toolKey,
  type EnabledMap,
  type ToolEntry,
  type ToolGroup,
} from './tools-model';
import { readOnlyState } from './tools-readonly';

const PERMISSION_LABELS: Record<string, string> = {
  read: '读取',
  write: '写',
  propose: '提案',
  admin: '管理',
};

const RISK_LABELS: Record<string, string> = { low: '低', medium: '中', high: '高' };

function ToolBadges({
  tool,
  enabled,
  builtin,
}: {
  tool: ToolEntry;
  enabled: boolean;
  builtin: boolean;
}) {
  if (builtin) {
    return (
      <>
        {enabled ? <Badge tone="accent">已启用</Badge> : <Badge>已关闭</Badge>}
        {tool.permission ? (
          <Badge>{PERMISSION_LABELS[tool.permission] || tool.permission}</Badge>
        ) : null}
        {tool.risk ? <Badge tone="warn">风险 {RISK_LABELS[tool.risk] || tool.risk}</Badge> : null}
      </>
    );
  }
  const state = readOnlyState(tool);
  return (
    <>
      {enabled ? <Badge tone="accent">已启用</Badge> : <Badge>已关闭</Badge>}
      {state === 'declared' ? <Badge tone="success">上游只读</Badge> : null}
      {state === 'inferred' ? <Badge tone="warn">推断·需复核</Badge> : null}
      {tool.memberEnabled === false ? <Badge tone="danger">成员已停用</Badge> : null}
      {tool.available === false && tool.memberEnabled !== false ? (
        <Badge tone="danger">资源已停用</Badge>
      ) : null}
    </>
  );
}

function ToolTestCall({
  tool,
  enabled,
  savedEnabled,
  canTestCall,
  onTestCall,
}: {
  tool: ToolEntry;
  enabled: boolean;
  savedEnabled: boolean;
  canTestCall: boolean;
  onTestCall: (tool: ToolEntry) => void;
}) {
  if (!canTestCall || !enabled || isToolUnavailable(tool)) return null;
  const name = toolDisplayName(tool);
  if (!savedEnabled) {
    return (
      <div className="mt-1 flex flex-wrap items-center gap-2">
        <Button size="sm" variant="ghost" disabled aria-label={`试调用 ${name}`}>
          <Play aria-hidden className="size-3.5" />
          试调用
        </Button>
        <span className="text-meta text-warn">保存后可试调用</span>
      </div>
    );
  }
  return (
    <div className="mt-1">
      <Button
        size="sm"
        variant="ghost"
        aria-label={`试调用 ${name}`}
        onClick={() => onTestCall(tool)}
      >
        <Play aria-hidden className="size-3.5" />
        试调用
      </Button>
    </div>
  );
}

function renderToolInfo({
  tool,
  enabled,
  savedEnabled,
  builtin,
  canTestCall,
  onTestCall,
}: {
  tool: ToolEntry;
  enabled: boolean;
  savedEnabled: boolean;
  builtin: boolean;
  canTestCall: boolean;
  onTestCall: (tool: ToolEntry) => void;
}) {
  const unavailable = isToolUnavailable(tool);
  return (
    <div className="min-w-0 flex-1 py-1">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="break-all font-mono text-meta text-text">{toolDisplayName(tool)}</span>
        {tool.finalName && tool.name !== tool.finalName ? (
          <span className="text-meta text-dim">原名 {tool.name}</span>
        ) : null}
        <ToolBadges tool={tool} enabled={enabled} builtin={builtin} />
        {unavailable && tool.unavailableReason ? (
          <span className="text-meta text-warn">{tool.unavailableReason}</span>
        ) : null}
      </div>
      {tool.title && tool.title !== toolDisplayName(tool) ? (
        <div className="text-meta text-text-soft">{tool.title}</div>
      ) : null}
      {tool.description ? (
        <p className="mt-0.5 line-clamp-2 text-meta text-muted">{tool.description}</p>
      ) : null}
      {tool.lastUsedAt ? (
        <p className="mt-0.5 text-meta text-dim">最近使用 {tool.lastUsedAt}</p>
      ) : null}
      <ToolTestCall
        tool={tool}
        enabled={enabled}
        savedEnabled={savedEnabled}
        canTestCall={canTestCall}
        onTestCall={onTestCall}
      />
    </div>
  );
}

export function ToolRow({
  tool,
  enabled,
  savedEnabled,
  builtin,
  canTestCall,
  onToggle,
  onTestCall,
}: {
  tool: ToolEntry;
  enabled: boolean;
  savedEnabled: boolean;
  builtin: boolean;
  canTestCall: boolean;
  onToggle: (enabled: boolean) => void;
  onTestCall: (tool: ToolEntry) => void;
}) {
  const id = React.useId();
  return (
    <div className="flex items-start gap-2 border-t border-border-soft px-2 py-1.5 first:border-t-0">
      <label
        htmlFor={id}
        className="flex size-10 shrink-0 cursor-pointer items-center justify-center rounded-xs"
      >
        <Checkbox
          id={id}
          checked={enabled}
          aria-label={`启用工具 ${toolDisplayName(tool)}`}
          onCheckedChange={(value) => onToggle(value === true)}
        />
      </label>
      {renderToolInfo({ tool, enabled, savedEnabled, builtin, canTestCall, onTestCall })}
    </div>
  );
}

function ToolGroupHeader(props: {
  group: ToolGroup;
  state: ReturnType<typeof groupState>;
  open: boolean;
  allEnabled: boolean;
  query: string;
  onlyEnabled: boolean;
  onToggleGroup: (group: ToolGroup, enabled: boolean) => void;
}) {
  const { group, state, open } = props;
  return (
    <div className="flex min-h-10 items-center gap-1.5 rounded-t-sm bg-surface-sunken px-1.5 py-1">
      <span className="flex size-10 shrink-0 items-center justify-center">
        <Checkbox
          checked={state.checked}
          aria-label={`切换分组 ${group.label}（已启用 ${state.enabledCount}/${state.totalCount}）`}
          onCheckedChange={() => props.onToggleGroup(group, !props.allEnabled)}
        />
      </span>
      <CollapsibleTrigger className="flex min-h-10 min-w-0 flex-1 items-center gap-2 text-left">
        <ChevronDown
          aria-hidden
          className={`size-3.5 shrink-0 text-muted transition-transform ${open ? '' : '-rotate-90'}`}
        />
        <span
          className="truncate font-mono text-meta font-medium text-text"
          title={group.label}
          aria-label={group.label}
        >
          {group.label}
        </span>
        <span className="shrink-0 font-mono text-meta text-muted">
          {state.enabledCount}/{state.totalCount}
        </span>
        {isFilterActive(props.query, props.onlyEnabled) ? (
          <span className="shrink-0 font-mono text-meta text-dim">
            当前显示 {group.tools.length}
          </span>
        ) : null}
      </CollapsibleTrigger>
    </div>
  );
}

function renderGroupTools({
  group,
  draft,
  saved,
  builtin,
  canTestCall,
  onToggleTool,
  onTestCall,
}: {
  group: ToolGroup;
  draft: EnabledMap;
  saved: EnabledMap;
  builtin: boolean;
  canTestCall: boolean;
  onToggleTool: (tool: ToolEntry, enabled: boolean) => void;
  onTestCall: (tool: ToolEntry) => void;
}) {
  return (
    <CollapsibleContent>
      {group.description ? (
        <p className="border-t border-border-soft px-3 py-1.5 text-meta text-dim">
          {group.description}
        </p>
      ) : null}
      {group.tools.map((tool) => (
        <ToolRow
          key={`${group.key}:${toolKey(tool)}`}
          tool={tool}
          enabled={Boolean(draft[toolKey(tool)])}
          savedEnabled={Boolean(saved[toolKey(tool)])}
          builtin={builtin}
          canTestCall={canTestCall}
          onToggle={(enabled) => onToggleTool(tool, enabled)}
          onTestCall={onTestCall}
        />
      ))}
    </CollapsibleContent>
  );
}

export function ToolGroupPanel({
  group,
  draft,
  saved,
  query,
  onlyEnabled,
  builtin,
  canTestCall,
  onToggleTool,
  onToggleGroup,
  onTestCall,
}: {
  group: ToolGroup;
  draft: EnabledMap;
  saved: EnabledMap;
  query: string;
  onlyEnabled: boolean;
  builtin: boolean;
  canTestCall: boolean;
  onToggleTool: (tool: ToolEntry, enabled: boolean) => void;
  onToggleGroup: (group: ToolGroup, enabled: boolean) => void;
  onTestCall: (tool: ToolEntry) => void;
}) {
  const [open, setOpen] = React.useState(true);
  const state = groupState(group, draft);
  const allEnabled = state.enabledCount === state.totalCount && state.totalCount > 0;
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <div className="rounded-sm border border-border-soft bg-surface">
        <ToolGroupHeader
          group={group}
          state={state}
          open={open}
          allEnabled={allEnabled}
          query={query}
          onlyEnabled={onlyEnabled}
          onToggleGroup={onToggleGroup}
        />
        {renderGroupTools({
          group,
          draft,
          saved,
          builtin,
          canTestCall,
          onToggleTool,
          onTestCall,
        })}
      </div>
    </Collapsible>
  );
}
