import * as React from 'react';
import { ListChecks, RotateCcw, Save } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  DialogBody,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';
import { LoadingState } from '@/components/common/loading-state';
import { SearchInput } from '@/components/common/search-input';
import { ToolGroupPanel } from './tools-dialog-parts';
import {
  filterTools,
  isToolUnavailable,
  toolKey,
  type EnabledMap,
  type ToolEntry,
  type ToolGroup,
  type ToolsConfigData,
} from './tools-model';

interface ToolsToolbarProps {
  query: string;
  onQueryChange: (value: string) => void;
  onlyEnabled: boolean;
  onOnlyEnabledChange: (value: boolean) => void;
  disabled: boolean;
  onSelectAll: () => void;
  onSelectNone: () => void;
  onReset: () => void;
}

function ToolsToolbar(props: ToolsToolbarProps) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <SearchInput
          value={props.query}
          onChange={props.onQueryChange}
          debounceMs={120}
          placeholder="搜索工具名称/说明"
          label="搜索工具"
          className="min-w-[200px]"
        />
        <label className="flex items-center gap-1.5 text-meta text-text-soft">
          <Checkbox
            checked={props.onlyEnabled}
            onCheckedChange={(value) => props.onOnlyEnabledChange(value === true)}
          />
          仅显示已启用
        </label>
      </div>
      <div className="flex flex-wrap gap-1.5">
        <Button size="sm" variant="secondary" disabled={props.disabled} onClick={props.onSelectAll}>
          全选
        </Button>
        <Button
          size="sm"
          variant="secondary"
          disabled={props.disabled}
          onClick={props.onSelectNone}
        >
          全不选
        </Button>
        <Button size="sm" variant="ghost" disabled={props.disabled} onClick={props.onReset}>
          <RotateCcw aria-hidden className="size-3.5" />
          恢复默认
        </Button>
      </div>
    </div>
  );
}

interface ToolsGroupsProps {
  groups: ToolGroup[];
  draft: EnabledMap;
  onToggleTool: (tool: ToolEntry, enabled: boolean) => void;
  onToggleGroup: (group: ToolGroup, enabled: boolean) => void;
}

function ToolsGroups(props: ToolsGroupsProps) {
  if (!props.groups.length) {
    return (
      <EmptyState compact title="没有匹配的工具" description="调整搜索或“仅显示已启用”后重试。" />
    );
  }
  return (
    <div className="flex flex-col gap-2">
      {props.groups.map((group) => (
        <ToolGroupPanel
          key={group.key}
          group={group}
          draft={props.draft}
          onToggleTool={props.onToggleTool}
          onToggleGroup={props.onToggleGroup}
        />
      ))}
    </div>
  );
}

interface ToolsMetaProps {
  allTools: ToolEntry[];
  draft: EnabledMap;
  endpointIsAggregation: boolean;
  data: ToolsConfigData;
}

function ToolsMeta(props: ToolsMetaProps) {
  const enabledCount = props.allTools.filter((tool) => props.draft[toolKey(tool)]).length;
  const unavailable = props.allTools.filter(isToolUnavailable).length;
  return (
    <>
      <p className="text-meta text-muted">
        共 {props.allTools.length} 个工具 · 已启用 {enabledCount} · 不可用 {unavailable}
        {props.endpointIsAggregation ? ' · 工具名固定为 <成员slug>__<工具名>' : ''}
      </p>
      {props.data.notice ? <p className="text-meta text-dim">{props.data.notice}</p> : null}
      {props.data.lastError ? (
        <p className="text-meta text-warn">最近一次获取工具失败：{props.data.lastError}</p>
      ) : null}
    </>
  );
}

interface ToolsDialogBodyProps {
  loading: boolean;
  error: unknown;
  data: ToolsConfigData | undefined;
  endpointIsAggregation: boolean;
  query: string;
  onQueryChange: (value: string) => void;
  onlyEnabled: boolean;
  onOnlyEnabledChange: (value: boolean) => void;
  groups: ToolGroup[];
  draft: EnabledMap;
  saveError: string | null;
  onRetry: () => void;
  onSelectAll: (tools: ToolEntry[]) => void;
  onSelectNone: (tools: ToolEntry[]) => void;
  onReset: () => void;
  onToggleTool: (tool: ToolEntry, enabled: boolean) => void;
  onToggleGroup: (group: ToolGroup, enabled: boolean) => void;
}

export function ToolsDialogBody(props: ToolsDialogBodyProps) {
  const groups = React.useMemo(
    () =>
      props.groups
        .map((group) => ({
          ...group,
          tools: filterTools(group.tools, props.query, props.onlyEnabled, props.draft),
        }))
        .filter((group) => group.tools.length > 0),
    [props.groups, props.query, props.onlyEnabled, props.draft],
  );
  const allTools = groups.flatMap((group) => group.tools);
  return (
    <DialogBody className="flex flex-col gap-3">
      {props.loading ? <LoadingState variant="table" rows={5} /> : null}
      {props.error ? <ErrorState compact error={props.error} onRetry={props.onRetry} /> : null}
      {props.data ? (
        <>
          <ToolsToolbar
            query={props.query}
            onQueryChange={props.onQueryChange}
            onlyEnabled={props.onlyEnabled}
            onOnlyEnabledChange={props.onOnlyEnabledChange}
            disabled={allTools.length === 0}
            onSelectAll={() => props.onSelectAll(allTools)}
            onSelectNone={() => props.onSelectNone(allTools)}
            onReset={props.onReset}
          />
          <ToolsMeta
            allTools={allTools}
            draft={props.draft}
            endpointIsAggregation={props.endpointIsAggregation}
            data={props.data}
          />
          {allTools.length === 0 ? (
            <EmptyState
              compact
              title="没有可配置的工具"
              description="请先检查该 MCP 是否可用，或为聚合添加成员。"
            />
          ) : (
            <ToolsGroups
              groups={groups}
              draft={props.draft}
              onToggleTool={props.onToggleTool}
              onToggleGroup={props.onToggleGroup}
            />
          )}
        </>
      ) : null}
      {props.saveError ? (
        <p
          role="alert"
          className="rounded-sm border border-danger/40 bg-danger-soft px-2.5 py-2 text-body text-danger"
        >
          {props.saveError}
        </p>
      ) : null}
    </DialogBody>
  );
}

export function ToolsDialogHeader({ name }: { name: string }) {
  return (
    <DialogHeader>
      <DialogTitle className="flex items-center gap-2">
        <ListChecks aria-hidden className="size-4 text-accent" />
        MCP 工具 · {name}
      </DialogTitle>
      <DialogDescription>
        工具开关只影响 MCP 暴露，不删除工具定义；保存后通知已连接客户端。
      </DialogDescription>
    </DialogHeader>
  );
}

interface ToolsDialogFooterProps {
  dirty: boolean;
  saving: boolean;
  onClose: () => void;
  onSave: () => void;
}

export function ToolsDialogFooter(props: ToolsDialogFooterProps) {
  return (
    <DialogFooter>
      <Button variant="secondary" onClick={props.onClose}>
        关闭
      </Button>
      <Button
        variant="primary"
        disabled={!props.dirty}
        loading={props.saving}
        onClick={props.onSave}
      >
        <Save aria-hidden className="size-3.5" />
        保存工具开关
      </Button>
    </DialogFooter>
  );
}
