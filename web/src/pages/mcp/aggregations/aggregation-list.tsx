import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ConsoleBand } from '@/components/common/console-band';
import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';
import { LoadingState } from '@/components/common/loading-state';
import { SearchInput } from '@/components/common/search-input';
import { Toolbar, ToolbarSpacer } from '@/components/common/toolbar';
import { SceneHeader } from '@/components/effects/scene-header';
import { WarmParticles } from '@/components/effects/warm-particles';
import { useIsExpanded } from '@/hooks/use-ui';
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
    <Toolbar className="mt-2">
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

/* 5/4/3 斜向节奏（02-ui §2.3）：i % 6 = 0→5、1→4、2→3、3→3、4→5、5→4。 */
const EXTERNAL_SPANS = [
  'xl:col-span-5',
  'xl:col-span-4',
  'xl:col-span-3',
  'xl:col-span-3',
  'xl:col-span-5',
  'xl:col-span-4',
];
const COMPACT_SPANS = new Set([2, 3]);

function externalSpanClass(count: number, index: number): string {
  if (count === 1) return 'md:col-span-2 xl:col-span-12';
  if (count === 2) return 'xl:col-span-6';
  return EXTERNAL_SPANS[index % EXTERNAL_SPANS.length];
}

function AggregationListEmpty({
  query,
  onClearSearch,
  onCreate,
}: {
  query: string;
  onClearSearch: () => void;
  onCreate: () => void;
}) {
  const searching = Boolean(query.trim());
  const empty = (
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
  if (searching) return empty;
  return (
    <div className="relative overflow-hidden rounded-lg">
      <WarmParticles />
      <div className="relative z-10 py-6">{empty}</div>
    </div>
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
  const expanded = useIsExpanded();
  const usesSpans = visible.length >= 3;
  if (visible.length) {
    return (
      <div className="sd-list-enter grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-12 xl:items-start">
        {visible.map((aggregation, index) => (
          <AggregationCard
            key={aggregation.id}
            aggregation={aggregation}
            checking={checking(aggregation)}
            updating={updating(aggregation)}
            compact={expanded && usesSpans && COMPACT_SPANS.has(index % EXTERNAL_SPANS.length)}
            className={externalSpanClass(visible.length, index)}
            callbacks={callbacks}
          />
        ))}
      </div>
    );
  }
  return <AggregationListEmpty query={query} onClearSearch={onClearSearch} onCreate={onCreate} />;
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
      <div className="flex flex-col">
        <SceneHeader
          variant="full"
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
          pill={props.pending ? undefined : `${total} 个聚合`}
        />
        <ConsoleBand className="mb-3">
          <AggregationToolbar
            query={props.query}
            onQueryChange={props.onQueryChange}
            pending={props.pending}
            total={total}
            filtered={props.visible.length}
          />
        </ConsoleBand>
      </div>
      {warning ? (
        <p className="mb-3 rounded-sm border border-warn/50 bg-warn-soft px-3 py-2 text-body text-warn">
          {warning}
        </p>
      ) : null}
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
