import { Link } from 'react-router-dom';
import type { McpAggregationView } from '@/lib/contracts/generated';
import type { Aggregate, Resource } from '@/pages/aggregates/aggregate-types';
import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';
import { ListPagination } from '@/components/common/list-pagination';
import { ResourceCardGrid, ResourceCardSkeletons } from '@/components/common/resource-card-grid';
import { Button } from '@/components/ui/button';
import { AggregateCard } from './aggregate-card';
import { AggregationCard } from '@/pages/mcp/aggregations/aggregation-card';
import type { AggregateFilter, AggregateResourcesState } from './aggregate-model';

export interface AggregateGridPagination {
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
}

export interface AggregateGridProps {
  aggregates: Aggregate[];
  mcpAggregations: McpAggregationView[];
  kind: AggregateFilter;
  search: string;
  loading: boolean;
  error: unknown;
  mcpLoading: boolean;
  mcpError: unknown;
  mcpWarning?: string;
  /** AI 卡静态健康派生；其他 kind 不读取。 */
  resources?: Resource[] | null;
  resourcesState?: AggregateResourcesState;
  /** 页面统一的到期时钟；缺省取各卡渲染时刻。 */
  now?: number;
  togglingId: number | null;
  mcpTogglingId: number | null;
  checkingId: number | null;
  /** 当前来源的服务端分页；仅成功且 total>0 时渲染。 */
  pagination?: AggregateGridPagination | null;
  onPageChange?: (page: number) => void;
  onRetry: () => void;
  onRetryMcp: () => void;
  onClearFilters: () => void;
  onEdit: (aggregate: Aggregate) => void;
  onFormats: (aggregate: Aggregate) => void;
  onSpeedTest?: (aggregate: Aggregate) => void;
  onTvboxCheck: (aggregate: Aggregate) => void;
  onAiInfo: (aggregate: Aggregate) => void;
  onKeys: (aggregate: Aggregate) => void;
  onVersions?: (aggregate: Aggregate) => void;
  onDelete: (aggregate: Aggregate) => void;
  onToggle: (aggregate: Aggregate, enabled: boolean) => void;
  onMcpEdit: (aggregation: McpAggregationView) => void;
  onMcpDelete: (aggregation: McpAggregationView) => void;
  onMcpCheck: (aggregation: McpAggregationView) => void;
  onMcpToggle: (aggregation: McpAggregationView, enabled: boolean) => void;
  onMcpVersions?: (aggregation: McpAggregationView) => void;
}

/** 骨架与真实网格同列同高，数据到达后不跳版（02-ui §6.4）。 */
function AggregateSkeletons() {
  return <ResourceCardSkeletons label="正在加载聚合" />;
}

/** 页面级空态：只留说明，创建入口统一在搜索行右侧的 `+`。 */
function PageEmptyState() {
  return (
    <div data-testid="state-empty">
      <EmptyState
        testId="empty-state-panel"
        title="还没有聚合。"
        description="点击右上角 +，先选择类型再创建。"
      />
    </div>
  );
}

function McpEmptyState() {
  return (
    <div data-testid="state-mcp-empty">
      <EmptyState
        testId="empty-state-panel"
        title="还没有 MCP 聚合。"
        description="点击右上角 + 新建 MCP 聚合。"
      />
    </div>
  );
}

function AiEmptyState() {
  return (
    <div data-testid="state-ai-empty">
      <EmptyState
        testId="empty-state-panel"
        title="还没有 AI 聚合。"
        description="点击右上角 + 新建 AI 聚合。"
      />
    </div>
  );
}

function AiFilteredEmptyState({ onClearFilters }: { onClearFilters: () => void }) {
  return (
    <div data-testid="state-filtered-empty">
      <EmptyState
        compact
        title="没有匹配的 AI 聚合。"
        description="换个关键词或清空搜索。"
        primary={
          <Button variant="secondary" onClick={onClearFilters}>
            清除筛选
          </Button>
        }
      />
    </div>
  );
}

function FilteredEmptyState({ onClearFilters }: { onClearFilters: () => void }) {
  return (
    <div data-testid="state-filtered-empty">
      <EmptyState
        compact
        title="没有匹配的结果。"
        description="换个类型或清空搜索关键词。筛选与搜索都保存在 URL 中。"
        primary={
          <Button variant="secondary" onClick={onClearFilters}>
            清除筛选
          </Button>
        }
        secondary={
          <Button asChild variant="ghost">
            <Link to="/aggregates">查看全部聚合</Link>
          </Button>
        }
      />
    </div>
  );
}

function McpFilteredEmptyState({ onClearFilters }: { onClearFilters: () => void }) {
  return (
    <div data-testid="state-filtered-empty">
      <EmptyState
        compact
        testId="empty-state-panel"
        title="没有匹配的 MCP 聚合。"
        description="换个关键词或清空搜索。"
        primary={
          <Button variant="secondary" onClick={onClearFilters}>
            清除筛选
          </Button>
        }
      />
    </div>
  );
}

function sourceCards(props: AggregateGridProps) {
  return props.kind === 'mcp' ? props.mcpAggregations : props.aggregates;
}

function GridCards({ props }: { props: AggregateGridProps }) {
  return (
    <ResourceCardGrid testId="aggregates-grid" animate={false}>
      {props.kind === 'mcp'
        ? props.mcpAggregations.map((aggregation) => (
            <AggregationCard
              key={`mcp-${aggregation.id}`}
              aggregation={aggregation}
              checking={props.checkingId === aggregation.id}
              updating={props.mcpTogglingId === aggregation.id}
              now={props.now}
              callbacks={{
                onEdit: props.onMcpEdit,
                onDelete: props.onMcpDelete,
                onCheck: props.onMcpCheck,
                onToggleEnabled: props.onMcpToggle,
                onVersions: props.onMcpVersions,
              }}
            />
          ))
        : props.aggregates.map((aggregate) => (
            <AggregateCard
              key={`aggregate-${aggregate.id}`}
              aggregate={aggregate}
              resources={props.resources}
              resourcesState={props.resourcesState}
              now={props.now}
              onEdit={props.onEdit}
              onFormats={props.onFormats}
              onSpeedTest={props.onSpeedTest}
              onTvboxCheck={props.onTvboxCheck}
              onAiInfo={props.onAiInfo}
              onKeys={props.onKeys}
              onVersions={props.onVersions}
              onDelete={props.onDelete}
              onToggle={props.onToggle}
              toggling={props.togglingId === aggregate.id}
            />
          ))}
    </ResourceCardGrid>
  );
}

/** 单源错误/提示：普通与 MCP 各自独立，「全部」不再合并另一来源的错误条。 */
function GridNotices({
  kind,
  error,
  mcpError,
  mcpWarning,
  onRetry,
  onRetryMcp,
}: {
  kind: AggregateFilter;
  error: unknown;
  mcpError: unknown;
  mcpWarning?: string;
  onRetry: () => void;
  onRetryMcp: () => void;
}) {
  const showMcp = kind === 'mcp';
  const showMcpWarning = kind === 'all' || kind === 'mcp';
  return (
    <>
      {showMcpWarning && mcpWarning ? (
        <p
          className="mb-3 rounded-sm border border-warn bg-warn-soft px-3 py-2 text-label text-warn"
          data-testid="mcp-warning"
        >
          {mcpWarning}
        </p>
      ) : null}
      {showMcp ? (
        mcpError ? (
          <div data-testid="state-mcp-error">
            <ErrorState error={mcpError} onRetry={onRetryMcp} />
          </div>
        ) : null
      ) : error ? (
        <div data-testid="state-error">
          <ErrorState error={error} onRetry={onRetry} />
        </div>
      ) : null}
    </>
  );
}

function GridEmpty({ props, filtered }: { props: AggregateGridProps; filtered: boolean }) {
  if (props.kind === 'mcp') {
    return filtered ? (
      <McpFilteredEmptyState onClearFilters={props.onClearFilters} />
    ) : (
      <McpEmptyState />
    );
  }
  if (props.kind === 'ai') {
    return filtered ? (
      <AiFilteredEmptyState onClearFilters={props.onClearFilters} />
    ) : (
      <AiEmptyState />
    );
  }
  return filtered ? (
    <FilteredEmptyState onClearFilters={props.onClearFilters} />
  ) : (
    <PageEmptyState />
  );
}

function GridBody({ props }: { props: AggregateGridProps }) {
  const showMcp = props.kind === 'mcp';
  const cards = sourceCards(props);
  const loading = showMcp ? props.mcpLoading : props.loading;
  const error = showMcp ? props.mcpError : props.error;
  const searching = Boolean(props.search.trim());
  const filtered =
    props.kind === 'ai' || props.kind === 'mcp' ? searching : props.kind !== 'all' || searching;
  const outOfRange = Boolean(
    props.pagination &&
    props.pagination.total > 0 &&
    props.pagination.page > props.pagination.pageCount,
  );
  const showSkeletons = loading || outOfRange;
  const showPagination = Boolean(
    props.pagination &&
    props.pagination.total > 0 &&
    props.onPageChange &&
    !loading &&
    !outOfRange &&
    !error &&
    cards.length > 0,
  );

  return (
    <>
      <GridNotices
        kind={props.kind}
        error={props.error}
        mcpError={props.mcpError}
        mcpWarning={props.mcpWarning}
        onRetry={props.onRetry}
        onRetryMcp={props.onRetryMcp}
      />
      {showSkeletons ? <AggregateSkeletons /> : null}
      {!showSkeletons && !error && cards.length > 0 ? <GridCards props={props} /> : null}
      {!showSkeletons && !error && cards.length === 0 ? (
        <GridEmpty props={props} filtered={filtered} />
      ) : null}
      {showPagination && props.pagination && props.onPageChange ? (
        <ListPagination
          className="mt-6"
          total={props.pagination.total}
          page={props.pagination.page}
          pageSize={props.pagination.pageSize}
          pageCount={props.pagination.pageCount}
          unit="个"
          onPageChange={props.onPageChange}
        />
      ) : null}
    </>
  );
}

export function AggregateGrid(props: AggregateGridProps) {
  return (
    <section aria-label="聚合列表" className="mt-8">
      <GridBody props={props} />
    </section>
  );
}
