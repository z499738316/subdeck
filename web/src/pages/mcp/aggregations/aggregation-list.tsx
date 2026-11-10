import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';
import { LoadingState } from '@/components/common/loading-state';
import { PageHeader } from '@/components/common/page-header';
import { SearchInput } from '@/components/common/search-input';
import { Toolbar, ToolbarSpacer } from '@/components/common/toolbar';
import type { McpAggregation, McpAggregationListResponse } from '@/lib/api-types';
import { AggregationCard, type AggregationCallbacks } from './aggregation-card';

function AggregationToolbar({
  query,
  onQueryChange,
  pending,
  total,
  filtered,
}: {
  query: string;
  onQueryChange: (value: string) => void;
  pending: boolean;
  total: number;
  filtered: number;
}) {
  return (
    <Toolbar className="mb-3">
      <SearchInput
        value={query}
        onChange={onQueryChange}
        placeholder="搜索聚合名称、slug 或说明"
        label="搜索 MCP 聚合"
        debounceMs={200}
        className="max-w-[360px]"
      />
      <ToolbarSpacer />
      <span className="text-meta text-muted">
        {pending ? '—' : `共 ${total} 个 MCP 聚合`}
        {query.trim() && !pending ? ` · 筛选出 ${filtered} 个` : ''}
      </span>
    </Toolbar>
  );
}

function AggregationGrid({
  visible,
  query,
  callbacks,
  checking,
  updating,
  onCreate,
  onClearSearch,
}: {
  visible: McpAggregation[];
  query: string;
  callbacks: AggregationCallbacks;
  checking: (aggregation: McpAggregation) => boolean;
  updating: (aggregation: McpAggregation) => boolean;
  onCreate: () => void;
  onClearSearch: () => void;
}) {
  if (visible.length) {
    return (
      <div className="grid gap-3 md:grid-cols-2 2xl:grid-cols-3">
        {visible.map((aggregation) => (
          <AggregationCard
            key={aggregation.id}
            aggregation={aggregation}
            checking={checking(aggregation)}
            updating={updating(aggregation)}
            callbacks={callbacks}
          />
        ))}
      </div>
    );
  }
  const searching = Boolean(query.trim());
  return (
    <EmptyState
      title={searching ? '没有匹配的聚合' : '还没有 MCP 聚合'}
      description={
        searching
          ? '换一个名称或 slug 试试。'
          : '聚合多个自建 MCP，对外只暴露一个地址；成员工具名固定为 <成员slug>__<工具名>。'
      }
      primary={
        searching ? (
          <Button variant="secondary" onClick={onClearSearch}>
            清除搜索
          </Button>
        ) : (
          <Button variant="primary" onClick={onCreate}>
            新建聚合
          </Button>
        )
      }
    />
  );
}

export interface AggregationListSectionProps {
  query: string;
  onQueryChange: (value: string) => void;
  data: McpAggregationListResponse | undefined;
  pending: boolean;
  error: unknown;
  visible: McpAggregation[];
  callbacks: AggregationCallbacks;
  checking: (aggregation: McpAggregation) => boolean;
  updating: (aggregation: McpAggregation) => boolean;
  onCreate: () => void;
  onRetry: () => void;
}

export function AggregationListSection(props: AggregationListSectionProps) {
  const warning =
    props.data?.warning ||
    (props.data?.publicUrlAvailable === false ? '对外地址未配置，公开链接使用相对路径' : '');
  const total = props.data?.items.length ?? 0;
  return (
    <>
      <PageHeader
        index="02"
        eyebrow="MCP 聚合"
        title="MCP 聚合"
        description="把多个自建 MCP 组成一个端点，统一管理成员、工具与 Token。"
        actions={
          <Button variant="primary" onClick={props.onCreate}>
            <Plus aria-hidden className="size-3.5" />
            新建聚合
          </Button>
        }
      />
      {warning ? (
        <p className="mb-3 rounded-sm border border-warn/50 bg-warn-soft px-3 py-2 text-body text-warn">
          {warning}
        </p>
      ) : null}
      <AggregationToolbar
        query={props.query}
        onQueryChange={props.onQueryChange}
        pending={props.pending}
        total={total}
        filtered={props.visible.length}
      />
      {props.pending ? (
        <LoadingState variant="card" rows={3} />
      ) : props.error ? (
        <ErrorState error={props.error} onRetry={props.onRetry} />
      ) : (
        <AggregationGrid
          visible={props.visible}
          query={props.query}
          callbacks={props.callbacks}
          checking={props.checking}
          updating={props.updating}
          onCreate={props.onCreate}
          onClearSearch={() => props.onQueryChange('')}
        />
      )}
    </>
  );
}
