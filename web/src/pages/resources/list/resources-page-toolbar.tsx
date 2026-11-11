import { LayoutGrid, Table2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ConsoleBand } from '@/components/common/console-band';
import { SearchInput } from '@/components/common/search-input';
import type { FilterCounts } from '@/lib/resource-type-filters';
import type { ResourceView } from './constants';
import { searchPlaceholder, type AiTypeFilter, type FilterKey } from './resource-filters';
import { ResourcesFilterBar } from './resources-filter-bar';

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
  const subscriptionView = filter === 'subscriptions';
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
        {subscriptionView ? null : (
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
