import * as React from 'react';
import { ChevronDown } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import {
  isToolUnavailable,
  toolDisplayName,
  toolKey,
  type ToolEntry,
  type ToolGroup,
} from './tools-model';
import type { EnabledMap } from './tools-model';

export function ToolRow({
  tool,
  enabled,
  onToggle,
}: {
  tool: ToolEntry;
  enabled: boolean;
  onToggle: (enabled: boolean) => void;
}) {
  const unavailable = isToolUnavailable(tool);
  return (
    <div className="flex items-start gap-2.5 border-t border-border-soft px-3 py-2 first:border-t-0">
      <Checkbox
        className="mt-0.5"
        checked={enabled}
        aria-label={`启用工具 ${toolDisplayName(tool)}`}
        onCheckedChange={(value) => onToggle(value === true)}
      />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="break-all font-mono text-meta text-text">{toolDisplayName(tool)}</span>
          {tool.finalName && tool.name !== tool.finalName ? (
            <span className="text-meta text-dim">原名 {tool.name}</span>
          ) : null}
          {!enabled ? <Badge>已关闭</Badge> : <Badge tone="accent">已启用</Badge>}
          {tool.permission === 'read' || tool.permission === 'write' ? (
            <Badge tone={tool.permission === 'write' ? 'danger' : 'neutral'}>
              {tool.permission === 'write' ? '写' : '只读'}
            </Badge>
          ) : null}
          {tool.risk ? <Badge tone="warn">风险 {tool.risk}</Badge> : null}
          {tool.memberEnabled === false ? <Badge tone="danger">成员已停用</Badge> : null}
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
      </div>
    </div>
  );
}

export function ToolGroupPanel({
  group,
  draft,
  onToggleTool,
  onToggleGroup,
}: {
  group: ToolGroup;
  draft: EnabledMap;
  onToggleTool: (tool: ToolEntry, enabled: boolean) => void;
  onToggleGroup: (group: ToolGroup, enabled: boolean) => void;
}) {
  const [open, setOpen] = React.useState(true);
  const enabledCount = group.tools.filter((tool) => draft[toolKey(tool)]).length;
  const allEnabled = enabledCount === group.tools.length && group.tools.length > 0;
  const checked = enabledCount === 0 ? false : allEnabled ? true : 'indeterminate';
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <div className="overflow-hidden rounded-sm border border-border-soft bg-surface">
        <div className="flex items-center gap-2 bg-surface-sunken px-3 py-2">
          <Checkbox
            checked={checked}
            aria-label={`切换分类 ${group.label}`}
            onCheckedChange={() => onToggleGroup(group, !allEnabled)}
          />
          <CollapsibleTrigger className="flex min-w-0 flex-1 items-center gap-2 text-left">
            <ChevronDown
              aria-hidden
              className={`size-3.5 shrink-0 text-muted transition-transform ${open ? '' : '-rotate-90'}`}
            />
            <span className="truncate text-label font-medium text-text">{group.label}</span>
            <span className="font-mono text-meta text-muted">
              {enabledCount}/{group.tools.length}
            </span>
          </CollapsibleTrigger>
        </div>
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
              onToggle={(enabled) => onToggleTool(tool, enabled)}
            />
          ))}
        </CollapsibleContent>
      </div>
    </Collapsible>
  );
}
