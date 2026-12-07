import { Link } from 'react-router-dom';
import type { McpAggregationView } from '@/lib/contracts/generated';
import type { Aggregate, Resource } from '@/pages/aggregates/aggregate-types';
import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';
import { InlineError } from '@/components/common/inline-error';
import { ResourceCardGrid, ResourceCardSkeletons } from '@/components/common/resource-card-grid';
import { Button } from '@/components/ui/button';
import { AggregateCard } from './aggregate-card';
import { AggregationCard } from '@/pages/mcp/aggregations/aggregation-card';
import type { AggregateFilter, AggregateResourcesState } from './aggregate-model';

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
  onRetry: () => void;
  onRetryMcp: () => void;
  onClearFilters: () => void;
  onEdit: (aggregate: Aggregate) => void;
  onFormats: (aggregate: Aggregate) => void;
  onTvboxCheck: (aggregate: Aggregate) => void;
  onAiInfo: (aggregate: Aggregate) => void;
  onKeys: (aggregate: Aggregate) => void;
  onDelete: (aggregate: Aggregate) => void;
  onToggle: (aggregate: Aggregate, enabled: boolean) => void;
  onMcpEdit: (aggregation: McpAggregationView) => void;
  onMcpDelete: (aggregation: McpAggregationView) => void;
  onMcpCheck: (aggregation: McpAggregationView) => void;
  onMcpToggle: (aggregation: McpAggregationView, enabled: boolean) => void;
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

function GridCards({ props }: { props: AggregateGridProps }) {
  const showNormal = props.kind !== 'mcp';
  const showMcp = props.kind === 'all' || props.kind === 'mcp';
  return (
    <ResourceCardGrid testId="aggregates-grid" animate={false}>
      {showNormal
        ? props.aggregates.map((aggregate) => (
            <AggregateCard
              key={`aggregate-${aggregate.id}`}
              aggregate={aggregate}
              resources={props.resources}
              resourcesState={props.resourcesState}
              now={props.now}
              onEdit={props.onEdit}
              onFormats={props.onFormats}
              onTvboxCheck={props.onTvboxCheck}
              onAiInfo={props.onAiInfo}
              onKeys={props.onKeys}
              onDelete={props.onDelete}
              onToggle={props.onToggle}
              toggling={props.togglingId === aggregate.id}
            />
          ))
        : null}
      {showMcp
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
              }}
            />
          ))
        : null}
    </ResourceCardGrid>
  );
}

/** 警告与错误提示：合并视图用内联错误，单视图用整块错误态。 */
function GridNotices({ props }: { props: AggregateGridProps }) {
  const showNormal = props.kind !== 'mcp';
  const showMcp = props.kind === 'all' || props.kind === 'mcp';
  const merged = showNormal && showMcp;
  return (
    <>
      {props.mcpWarning && showMcp ? (
        <p
          className="mb-3 rounded-sm border border-warn bg-warn-soft px-3 py-2 text-label text-warn"
          data-testid="mcp-warning"
        >
          {props.mcpWarning}
        </p>
      ) : null}
      {merged && props.error ? (
        <div className="mb-3">
          <InlineError
            message="普通聚合加载失败"
            onRetry={props.onRetry}
            testId="error-normal-inline"
          />
        </div>
      ) : null}
      {merged && props.mcpError ? (
        <div className="mb-3">
          <InlineError
            message="MCP 聚合加载失败"
            onRetry={props.onRetryMcp}
            testId="error-mcp-inline"
          />
        </div>
      ) : null}
      {showNormal && !merged && props.error ? (
        <div data-testid="state-error">
          <ErrorState error={props.error} onRetry={props.onRetry} />
        </div>
      ) : null}
      {showMcp && !merged && props.mcpError ? (
        <div data-testid="state-mcp-error">
          <ErrorState error={props.mcpError} onRetry={props.onRetryMcp} />
        </div>
      ) : null}
    </>
  );
}

function GridBody({ props }: { props: AggregateGridProps }) {
  const showNormal = props.kind !== 'mcp';
  const showMcp = props.kind === 'all' || props.kind === 'mcp';
  const normalCards = showNormal ? props.aggregates : [];
  const mcpCards = showMcp ? props.mcpAggregations : [];
  const cardCount = normalCards.length + mcpCards.length;
  const anyLoading = (showNormal && props.loading) || (showMcp && props.mcpLoading);
  const anyError = (showNormal && Boolean(props.error)) || (showMcp && Boolean(props.mcpError));
  const showSkeletons = anyLoading && cardCount === 0;
  const filtered =
    props.kind === 'ai'
      ? Boolean(props.search.trim())
      : props.kind !== 'all' || Boolean(props.search.trim());

  return (
    <>
      <GridNotices props={props} />
      {showSkeletons ? <AggregateSkeletons /> : null}
      {!showSkeletons && cardCount > 0 ? <GridCards props={props} /> : null}
      {!showSkeletons && cardCount === 0 && !anyError ? (
        props.kind === 'mcp' ? (
          <McpEmptyState />
        ) : props.kind === 'ai' ? (
          filtered ? (
            <AiFilteredEmptyState onClearFilters={props.onClearFilters} />
          ) : (
            <AiEmptyState />
          )
        ) : filtered ? (
          <FilteredEmptyState onClearFilters={props.onClearFilters} />
        ) : (
          <PageEmptyState />
        )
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
