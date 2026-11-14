import * as React from 'react';
import { Checkbox } from '@/components/ui/checkbox';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { SearchInput } from '@/components/common/search-input';
import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';
import { LoadingState } from '@/components/common/loading-state';
import { FormField } from '@/components/common/form-field';
import { isToolUnavailable, toolDisplayName, type ToolEntry } from './tools-model';
import { readOnlyState } from './tools-readonly';
import { dedupeToolNames, type TokenCreateValues } from './token-model';
import { ScopeModeChoices, ScopeNotices } from './token-scope-status';

export interface TokenScopeFieldProps {
  values: TokenCreateValues;
  errors: Record<string, string>;
  tools: ToolEntry[];
  loading: boolean;
  error: unknown;
  onRetry: () => void;
  patch: (next: Partial<TokenCreateValues>) => void;
}

function ScopeToolRow({
  tool,
  checked,
  onToggle,
}: {
  tool: ToolEntry;
  checked: boolean;
  onToggle: (checked: boolean) => void;
}) {
  const id = React.useId();
  const name = toolDisplayName(tool);
  const state = readOnlyState(tool);
  return (
    <label
      htmlFor={id}
      className="flex min-h-10 cursor-pointer items-start gap-2 rounded-sm px-2 py-1.5 hover:bg-surface-raised"
    >
      <Checkbox
        id={id}
        className="mt-0.5"
        checked={checked}
        aria-label={`选择工具 ${name}`}
        onCheckedChange={(value) => onToggle(value === true)}
      />
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-1.5">
          <span className="break-all font-mono text-meta text-text">{name}</span>
          {state === 'declared' ? <Badge tone="success">上游只读</Badge> : null}
          {state === 'inferred' ? <Badge tone="warn">推断·需复核</Badge> : null}
          {isToolUnavailable(tool) && tool.unavailableReason ? (
            <span className="text-meta text-warn">{tool.unavailableReason}</span>
          ) : null}
        </span>
        {tool.title && tool.title !== name ? (
          <span className="block text-meta text-muted">{tool.title}</span>
        ) : null}
      </span>
    </label>
  );
}

function useScopeSelection(
  values: TokenCreateValues,
  enabledTools: ToolEntry[],
  patch: (next: Partial<TokenCreateValues>) => void,
) {
  const [query, setQuery] = React.useState('');
  const selected = dedupeToolNames(values.selectedTools ?? []);
  const selectedSet = new Set(selected);
  const needle = query.trim().toLowerCase();
  const filtered = enabledTools.filter((tool) => {
    if (!needle) return true;
    const haystack = `${toolDisplayName(tool)} ${tool.title ?? ''} ${tool.description ?? ''}`;
    return haystack.toLowerCase().includes(needle);
  });
  const filteredNames = filtered.map(toolDisplayName);
  const selectFiltered = (next: boolean) => {
    const set = new Set(selected);
    for (const name of filteredNames) {
      if (next) set.add(name);
      else set.delete(name);
    }
    patch({ selectedTools: [...set] });
  };
  const toggleTool = (name: string, checked: boolean) => {
    const set = new Set(selected);
    if (checked) set.add(name);
    else set.delete(name);
    patch({ selectedTools: [...set] });
  };
  return {
    query,
    setQuery,
    selected,
    selectedSet,
    needle,
    filtered,
    selectFiltered,
    toggleTool,
    clearSearch: () => setQuery(''),
  };
}

function ScopeToolList(props: {
  filtered: ToolEntry[];
  selectedSet: Set<string>;
  onToggle: (name: string, checked: boolean) => void;
  onClearSearch: () => void;
}) {
  if (!props.filtered.length) {
    return (
      <EmptyState
        compact
        title="没有匹配的工具"
        description="调整搜索后重试。"
        primary={
          <Button size="sm" variant="secondary" onClick={props.onClearSearch}>
            清除搜索
          </Button>
        }
      />
    );
  }
  return props.filtered.map((tool) => {
    const name = toolDisplayName(tool);
    return (
      <ScopeToolRow
        key={name}
        tool={tool}
        checked={props.selectedSet.has(name)}
        onToggle={(checked) => props.onToggle(name, checked)}
      />
    );
  });
}

function ScopePanel({
  values,
  enabledTools,
  loading,
  error,
  onRetry,
  patch,
}: Omit<TokenScopeFieldProps, 'errors' | 'tools'> & { enabledTools: ToolEntry[] }) {
  const scope = useScopeSelection(values, enabledTools, patch);
  if (loading) {
    return <LoadingState variant="table" rows={3} label="正在读取工具列表" />;
  }
  if (error) {
    return (
      <div className="flex flex-col gap-2">
        <ErrorState compact error={error} onRetry={onRetry} />
        <p className="text-meta text-warn">
          工具列表读取失败，无法校验所选范围；请重试。“全部已启用工具”仍可提交。
        </p>
      </div>
    );
  }
  const allSelected = scope.selected.length === enabledTools.length && enabledTools.length > 0;
  return (
    <div className="flex flex-col gap-2 rounded-sm border border-border-soft bg-surface p-2">
      <p className="text-meta text-muted">仅可选择当前已启用的工具；未启用的工具不在此列表。</p>
      <div className="flex flex-wrap items-center gap-2">
        <SearchInput
          value={scope.query}
          onChange={scope.setQuery}
          placeholder="搜索工具…"
          label="搜索工具"
          className="min-w-[160px]"
        />
        <span className="font-mono text-meta text-muted">
          {allSelected
            ? '已全选'
            : `已选 ${scope.selected.length} / 共 ${enabledTools.length} 个已启用工具`}
        </span>
      </div>
      <div className="flex flex-wrap gap-1.5">
        <Button size="sm" variant="secondary" onClick={() => scope.selectFiltered(true)}>
          {scope.needle ? '全选结果' : '全选'}
        </Button>
        <Button size="sm" variant="secondary" onClick={() => scope.selectFiltered(false)}>
          {scope.needle ? '全不选结果' : '全不选'}
        </Button>
      </div>
      <div className="max-h-none overflow-visible p-0.5 lg:max-h-64 lg:overflow-y-auto">
        <ScopeToolList
          filtered={scope.filtered}
          selectedSet={scope.selectedSet}
          onToggle={scope.toggleTool}
          onClearSearch={scope.clearSearch}
        />
      </div>
      <p className="text-meta text-dim">未标记 = 未声明只读。</p>
    </div>
  );
}

export function TokenScopeField(props: TokenScopeFieldProps) {
  const { values, errors, tools, loading, error, patch } = props;
  const enabledTools = React.useMemo(
    () => tools.filter((tool) => tool.enabled && tool.mcpExposed !== false),
    [tools],
  );
  const customReason = loading
    ? '正在读取工具列表…'
    : error
      ? '工具列表读取失败，重试后可自定义。'
      : enabledTools.length === 0
        ? '当前没有已启用的工具，自定义范围不可用；请先在工具设置中启用工具。'
        : '';
  const enabledNames = React.useMemo(() => enabledTools.map(toolDisplayName), [enabledTools]);
  const staleCount = dedupeToolNames(values.selectedTools ?? []).filter(
    (name) => !enabledNames.includes(name),
  ).length;
  const cleanupStale = () =>
    patch({
      selectedTools: dedupeToolNames(values.selectedTools ?? []).filter((name) =>
        enabledNames.includes(name),
      ),
    });
  return (
    <FormField label="工具范围" error={errors.toolScope}>
      <div className="flex flex-col gap-3">
        <ScopeModeChoices
          values={values}
          enabledCount={enabledTools.length}
          customDisabled={Boolean(customReason)}
          customReason={customReason}
          patch={patch}
        />
        <ScopeNotices
          values={values}
          error={error}
          enabledCount={enabledTools.length}
          staleCount={staleCount}
          loading={loading}
          onRetry={props.onRetry}
          onCleanup={cleanupStale}
        />
        {values.scopeMode === 'custom' ? (
          <ScopePanel
            values={values}
            enabledTools={enabledTools}
            loading={loading}
            error={error}
            onRetry={props.onRetry}
            patch={patch}
          />
        ) : null}
        <p className="text-meta text-dim">只读标记仅辅助识别；外部端点不会阻止写操作。</p>
      </div>
    </FormField>
  );
}
