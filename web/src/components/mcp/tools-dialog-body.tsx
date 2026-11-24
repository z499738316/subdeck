import * as React from 'react';
import { ListChecks, RotateCcw, Save, ShieldCheck, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  DialogBody,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { ErrorState } from '@/components/common/error-state';
import { LoadingState } from '@/components/common/loading-state';
import { SearchInput } from '@/components/common/search-input';
import { ToolGroupPanel } from './tools-dialog-parts';
import {
  ToolsBodyEmptyStates,
  type PresetSummary,
  type ToolsDialogBodyProps,
} from './tools-body-parts';
import {
  filterGroups,
  groupsAllTools,
  isFilterActive,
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
  selectDisabled: boolean;
  onSelectAll: () => void;
  onSelectNone: () => void;
  onApplyPreset: () => void;
  onReset: () => void;
}

function ToolsToolbar(props: ToolsToolbarProps) {
  const filtered = isFilterActive(props.query, props.onlyEnabled);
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
        <label
          htmlFor="mcp-tools-only-enabled"
          className="flex min-h-10 items-center gap-1.5 text-meta text-text-soft"
        >
          <Checkbox
            id="mcp-tools-only-enabled"
            checked={props.onlyEnabled}
            onCheckedChange={(value) => props.onOnlyEnabledChange(value === true)}
          />
          仅显示已启用
        </label>
      </div>
      <div className="flex flex-wrap gap-1.5">
        <Button
          size="sm"
          variant="secondary"
          disabled={props.disabled || props.selectDisabled}
          aria-label={filtered ? '全选当前筛选结果' : '全选全部工具'}
          onClick={props.onSelectAll}
        >
          {filtered ? '全选结果' : '全选'}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          disabled={props.disabled || props.selectDisabled}
          aria-label={filtered ? '全不选当前筛选结果' : '全不选全部工具'}
          onClick={props.onSelectNone}
        >
          {filtered ? '全不选结果' : '全不选'}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          disabled={props.disabled}
          onClick={props.onApplyPreset}
        >
          <ShieldCheck aria-hidden className="size-3.5" />
          只读预设
        </Button>
        <Button size="sm" variant="ghost" disabled={props.disabled} onClick={props.onReset}>
          <RotateCcw aria-hidden className="size-3.5" />
          恢复默认
        </Button>
      </div>
    </div>
  );
}

function PresetSummaryBar({
  summary,
  onUndo,
  onDismiss,
}: {
  summary: PresetSummary;
  onUndo: () => void;
  onDismiss: () => void;
}) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex items-start gap-2 rounded-sm border border-info/30 bg-info-soft px-2.5 py-2"
    >
      <div className="min-w-0 flex-1 text-meta text-text-soft">
        {summary.selected === 0 ? (
          <p>没有识别到只读工具，草稿已清空；可用「撤销预设」还原。</p>
        ) : (
          <>
            <p>
              已选 {summary.selected} 个，其中上游只读 {summary.declared} 个、推断只读{' '}
              {summary.inferred} 个（需复核）。
            </p>
            <p>推断只读不是安全保证，请复核后再保存。</p>
          </>
        )}
        {summary.unavailable > 0 ? <p>其中 {summary.unavailable} 个当前不可用。</p> : null}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <Button size="sm" variant="ghost" onClick={onUndo}>
          撤销预设
        </Button>
        <Button size="icon-sm" variant="ghost" aria-label="关闭只读预设提示" onClick={onDismiss}>
          <X aria-hidden className="size-3.5" />
        </Button>
      </div>
    </div>
  );
}

function ToolsMeta({
  allTools,
  shownCount,
  draft,
  endpointIsAggregation,
  builtin,
  data,
  filterActive,
}: {
  allTools: ToolEntry[];
  shownCount: number;
  draft: EnabledMap;
  endpointIsAggregation: boolean;
  builtin: boolean;
  data: ToolsConfigData;
  filterActive: boolean;
}) {
  const enabledCount = allTools.filter((tool) => draft[toolKey(tool)]).length;
  const unavailable = allTools.filter(isToolUnavailable).length;
  const hint = builtin
    ? '内置工具按分类管理；联网类工具未声明只读，不在只读预设内。'
    : endpointIsAggregation
      ? '成员工具默认关闭；最终工具名固定为 <成员slug>__<工具名>。'
      : '外部工具默认关闭；只读标记来自上游声明，未声明时按名称推断，推断不是安全保证。';
  return (
    <>
      <p className="text-meta text-muted">
        共 {allTools.length} 个工具 · 已启用 {enabledCount} · 不可用 {unavailable}
        {filterActive ? ` · 当前显示 ${shownCount} 个` : ''}
      </p>
      <p className="text-meta text-dim">{hint}</p>
      {data.lastError ? (
        <p className="text-meta text-warn">
          最近一次获取工具失败，当前展示上次缓存；失败不会清理工具开关。
        </p>
      ) : null}
    </>
  );
}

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

function ToolsBodyContent(props: {
  body: ToolsDialogBodyProps;
  groups: ToolGroup[];
  shownTools: ToolEntry[];
  allTools: ToolEntry[];
  filterActive: boolean;
  noneAtAll: boolean;
  noMatches: boolean;
}) {
  const { body, groups, shownTools, allTools } = props;
  return (
    <>
      <ToolsToolbar
        query={body.query}
        onQueryChange={body.onQueryChange}
        onlyEnabled={body.onlyEnabled}
        onOnlyEnabledChange={body.onOnlyEnabledChange}
        disabled={allTools.length === 0}
        selectDisabled={shownTools.length === 0}
        onSelectAll={() => body.onSelectAll(shownTools)}
        onSelectNone={() => body.onSelectNone(shownTools)}
        onApplyPreset={body.onApplyPreset}
        onReset={body.onReset}
      />
      {body.preset ? (
        <PresetSummaryBar
          summary={body.preset}
          onUndo={body.onUndoPreset}
          onDismiss={body.onDismissPreset}
        />
      ) : null}
      <ToolsMeta
        allTools={allTools}
        shownCount={shownTools.length}
        draft={body.draft}
        endpointIsAggregation={body.endpointIsAggregation}
        builtin={body.builtin}
        data={body.data as ToolsConfigData}
        filterActive={props.filterActive && !props.noneAtAll}
      />
      <ToolsBodyEmptyStates
        noneAtAll={props.noneAtAll}
        noMatches={props.noMatches}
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

export function ToolsDialogBody(props: ToolsDialogBodyProps) {
  const shownGroups = React.useMemo(
    () => filterGroups(props.groups, props.draft, props.query, props.onlyEnabled),
    [props.groups, props.draft, props.query, props.onlyEnabled],
  );
  const shownTools = React.useMemo(
    () => shownGroups.flatMap((group) => group.tools),
    [shownGroups],
  );
  const allTools = React.useMemo(() => groupsAllTools(props.groups), [props.groups]);
  const filterActive = isFilterActive(props.query, props.onlyEnabled);
  const noneAtAll = Boolean(props.data) && allTools.length === 0;
  const noMatches = Boolean(props.data) && allTools.length > 0 && shownTools.length === 0;
  return (
    <DialogBody className="flex flex-col gap-3">
      {props.loading ? <LoadingState variant="table" rows={5} /> : null}
      {props.error ? <ErrorState compact error={props.error} onRetry={props.onRetry} /> : null}
      {props.data ? (
        <ToolsBodyContent
          body={props}
          groups={shownGroups}
          shownTools={shownTools}
          allTools={allTools}
          filterActive={filterActive}
          noneAtAll={noneAtAll}
          noMatches={noMatches}
        />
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
