import { LayoutGrid, Table2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ConsoleBand } from '@/components/common/console-band';
import { SearchInput } from '@/components/common/search-input';
import type { FilterCounts } from '@/lib/resource-type-filters';
import type { ResourceView } from './constants';
import { searchPlaceholder, type AiTypeFilter, type FilterKey } from './resource-filters';
import { ResourcesFilterBar } from './resources-filter-bar';

export interface McpToolbarState {
  /** 内置（存在时 1）+ 外部。 */
  total: number;
  /** 命中搜索的外部数；内置不参与搜索。 */
  filtered: number;
  pending: boolean;
}

function ViewToggle({
  view,
  onChange,
}: {
  view: ResourceView;
  onChange: (view: ResourceView) => void;
}) {
  return (
    <div
      className="ml-auto inline-flex items-center gap-0.5 rounded-sm border border-border bg-surface p-0.5"
      role="group"
      aria-label="视图切换"
    >
      <Button
        size="sm"
        variant={view === 'grid' ? 'secondary' : 'ghost'}
        aria-pressed={view === 'grid'}
        onClick={() => onChange('grid')}
        data-testid="view-grid"
      >
        <LayoutGrid aria-hidden className="size-3.5" />
        卡片
      </Button>
      <Button
        size="sm"
        variant={view === 'table' ? 'secondary' : 'ghost'}
        aria-pressed={view === 'table'}
        onClick={() => onChange('table')}
        data-testid="view-table"
      >
        <Table2 aria-hidden className="size-3.5" />
        表格
      </Button>
    </div>
  );
}

function mcpResultText(mcp: McpToolbarState, query: string): string {
  if (mcp.pending) return '加载中…';
  const base = `共 ${mcp.total} 个 MCP（含内置）`;
  return query.trim() ? `${base} · 筛选出 ${mcp.filtered} 个` : base;
}

interface McpToolbarBandProps {
  filter: FilterKey;
  query: string;
  onQueryChange: (value: string) => void;
  aiType: AiTypeFilter;
  onAiTypeChange: (value: AiTypeFilter) => void;
  counts: FilterCounts;
  aiCounts: Record<AiTypeFilter, number | string>;
  mcp: McpToolbarState;
}

function McpToolbarBand(props: McpToolbarBandProps) {
  return (
    <ConsoleBand className="flex flex-col gap-2">
      <ResourcesFilterBar
        filter={props.filter}
        aiType={props.aiType}
        counts={props.counts}
        aiCounts={props.aiCounts}
        onAiTypeChange={props.onAiTypeChange}
      />
      <div className="flex flex-wrap items-center gap-2">
        <SearchInput
          id="mcp-search"
          value={props.query}
          onChange={props.onQueryChange}
          debounceMs={200}
          placeholder="搜索 MCP 名称或标识"
          label="搜索 MCP"
          className="max-w-[380px]"
        />
        <span className="text-meta text-muted" aria-live="polite">
          {mcpResultText(props.mcp, props.query)}
        </span>
      </div>
    </ConsoleBand>
  );
}

function resourceToolbarBand({
  filter,
  query,
  onQueryChange,
  aiType,
  onAiTypeChange,
  counts,
  aiCounts,
  view,
  onViewChange,
  resultCount,
  loading,
}: {
  filter: FilterKey;
  query: string;
  onQueryChange: (value: string) => void;
  aiType: AiTypeFilter;
  onAiTypeChange: (value: AiTypeFilter) => void;
  counts: FilterCounts;
  aiCounts: Record<AiTypeFilter, number | string>;
  view: ResourceView;
  onViewChange: (view: ResourceView) => void;
  resultCount: number;
  loading: boolean;
}) {
  return (
    <ConsoleBand className="flex flex-col gap-2">
      <ResourcesFilterBar
        filter={filter}
        aiType={aiType}
        counts={counts}
        aiCounts={aiCounts}
        onAiTypeChange={onAiTypeChange}
      />
      <div className="flex flex-wrap items-center gap-2">
        {filter === 'subscriptions' ? null : (
          <>
            <SearchInput
              id="resource-search"
              value={query}
              onChange={onQueryChange}
              placeholder={searchPlaceholder(filter)}
              label="搜索资源"
              className="max-w-[380px]"
            />
            <span className="text-meta text-muted" aria-live="polite">
              {loading ? '加载中…' : `${resultCount} 个结果`}
            </span>
            <ViewToggle view={view} onChange={onViewChange} />
          </>
        )}
      </div>
    </ConsoleBand>
  );
}

/** 资源配置页与 MCP 类型子视图共用工具栏；MCP 只有卡片视图，隐藏表格切换。 */
export function ResourcesPageToolbar({
  filter,
  query,
  onQueryChange,
  aiType,
  onAiTypeChange,
  counts,
  aiCounts,
  view,
  onViewChange,
  resultCount,
  loading,
  mcp,
}: {
  filter: FilterKey;
  query: string;
  onQueryChange: (value: string) => void;
  aiType: AiTypeFilter;
  onAiTypeChange: (value: AiTypeFilter) => void;
  counts: FilterCounts;
  aiCounts: Record<AiTypeFilter, number | string>;
  view: ResourceView;
  onViewChange: (view: ResourceView) => void;
  resultCount: number;
  loading: boolean;
  mcp?: McpToolbarState;
}) {
  if (mcp) {
    return (
      <McpToolbarBand
        filter={filter}
        query={query}
        onQueryChange={onQueryChange}
        aiType={aiType}
        onAiTypeChange={onAiTypeChange}
        counts={counts}
        aiCounts={aiCounts}
        mcp={mcp}
      />
    );
  }
  return resourceToolbarBand({
    filter,
    query,
    onQueryChange,
    aiType,
    onAiTypeChange,
    counts,
    aiCounts,
    view,
    onViewChange,
    resultCount,
    loading,
  });
}
